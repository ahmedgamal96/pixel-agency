import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { writeJsonAtomicSync } from "./fsutil.js";

export interface Criterion { n: number; text: string; must: boolean; weight: number }
export interface OfficeSkill { name: string; description: string; dir: string; pass: number; inputs: string[]; criteria: Criterion[]; hash: string }
type ParsedSkill = Omit<OfficeSkill, "dir" | "hash">;
export const SKILL_SECTIONS = ["متى تستخدمها", "المدخلات المطلوبة", "الخطوات", "قالب المخرج", "معايير الجودة", "أخطاء شائعة", "أمثلة"];
export const qualityId = (value: unknown): value is string => typeof value === "string" && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value);
export const skillRoot = (cwd: string) => path.join(cwd, "company", "skills");

export function splitMarkdown(md: string) {
  const source = md.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const front = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(source);
  const fields = new Map<string, string>();
  for (const line of (front?.[1] ?? "").split("\n")) {
    const pair = /^([a-z][a-z_-]*):\s*(.*?)\s*$/i.exec(line);
    if (pair) fields.set(pair[1], pair[2].replace(/^(["'])(.*)\1$/, "$2"));
  }
  const body = source.slice(front?.[0].length ?? 0);
  const headings = [...body.matchAll(/^##\s+([^\n]+?)\s*$/gm)];
  const sections = new Map(headings.map((h, i) => [h[1], body.slice(h.index! + h[0].length, headings[i + 1]?.index ?? body.length).trim()]));
  return { fields, sections };
}

export function markdownItems(text = ""): string[] {
  return text.split("\n").map((line) => line.trim().replace(/^(?:[-*+]\s+|\d+[.)]\s+)/, "").replace(/^\[[ xX]\]\s*/, "")).filter(Boolean);
}

const criterionLine = /^(\d+)[.)]\s+\[(لازم|مهم)\]\s+(.+?)(?:\s+\((\d+(?:\.\d+)?)\))?$/;
function readRubric(text = ""): Criterion[] {
  return text.split("\n").flatMap((line) => {
    const m = criterionLine.exec(line.trim());
    if (!m || !Number.isSafeInteger(Number(m[1])) || Number(m[1]) < 1 || Number(m[4] ?? 1) <= 0) return [];
    return [{ n: Number(m[1]), must: m[2] === "لازم", text: m[3].trim(), weight: Number(m[4] ?? 1) }];
  });
}

export function parseSkill(md: string): ParsedSkill {
  const { fields, sections } = splitMarkdown(md);
  const pass = Number(fields.get("pass") ?? 80);
  return { name: fields.get("name") ?? "", description: fields.get("description") ?? "", pass: pass >= 1 && pass <= 100 ? pass : 80,
    inputs: markdownItems(sections.get("المدخلات المطلوبة")), criteria: readRubric(sections.get("معايير الجودة")) };
}

export function lintSkill(md: string): string[] {
  const { fields, sections } = splitMarkdown(md);
  const problems = SKILL_SECTIONS.filter((name) => !sections.has(name));
  if (!qualityId(fields.get("name"))) problems.push("name");
  if (!fields.get("description")) problems.push("description");
  const pass = Number(fields.get("pass") ?? 80);
  if (!(pass >= 1 && pass <= 100)) problems.push("pass: 1–100");
  const rubric = sections.get("معايير الجودة");
  if (rubric !== undefined) {
    const criteria = readRubric(rubric);
    for (const line of rubric.split("\n").map(x => x.trim()).filter(Boolean)) if (!readRubric(line).length) problems.push(`معايير الجودة: ${line}`);
    if (!criteria.length) problems.push("معايير الجودة: [لازم|مهم]");
    if (new Set(criteria.map(c => c.n)).size !== criteria.length) problems.push("معايير الجودة: duplicate numbers");
  }
  return problems;
}

function filesOf(root: string, sub = ""): string[] {
  return fs.readdirSync(path.join(root, sub), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap((entry) => {
    if (entry.name.startsWith(".")) return [];
    const rel = path.join(sub, entry.name);
    return entry.isDirectory() ? filesOf(root, rel) : entry.isFile() ? [rel] : [];
  });
}

export function listOfficeSkills(root: string): OfficeSkill[] {
  if (!fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return [];
  return fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap((entry) => {
    if (!entry.isDirectory() || !qualityId(entry.name)) return [];
    const dir = path.join(root, entry.name), file = path.join(dir, "SKILL.md");
    if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return [];
    const hash = createHash("sha256");
    for (const rel of filesOf(dir)) hash.update(rel).update("\0").update(fs.readFileSync(path.join(dir, rel))).update("\0");
    return [{ ...parseSkill(fs.readFileSync(file, "utf8")), name: entry.name, dir, hash: hash.digest("hex") }];
  });
}

export function officeSkillText(skill: OfficeSkill): string { return fs.readFileSync(path.join(skill.dir, "SKILL.md"), "utf8"); }

export function copySkill(source: string, dest: string, include: (relative: string) => boolean = () => true) {
  fs.mkdirSync(dest, { recursive: true });
  for (const rel of filesOf(source).filter(include)) {
    const file = path.join(dest, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.copyFileSync(path.join(source, rel), file);
  }
}

export function syncSkills(employeeDir: string, names: string[], root: string) {
  const changes = { added: [] as string[], updated: [] as string[], removed: [] as string[] };
  const dest = path.join(employeeDir, "skills");
  if (fs.lstatSync(dest, { throwIfNoEntry: false }) && !fs.lstatSync(dest).isDirectory()) return changes;
  const source = new Map(listOfficeSkills(root).filter(s => names.includes(s.name)).map(s => [s.name, s]));
  const officeCopy = (dir: string): { vendor?: string; hash?: string } => {
    try { return JSON.parse(fs.readFileSync(path.join(dir, ".po-skill.json"), "utf8")) ?? {}; } catch { return {}; }
  };
  for (const entry of fs.existsSync(dest) ? fs.readdirSync(dest, { withFileTypes: true }) : []) {
    if (!entry.isDirectory() || !qualityId(entry.name)) continue;
    const dir = path.join(dest, entry.name), marker = officeCopy(dir);
    if (marker.vendor !== "office") continue;
    const next = source.get(entry.name);
    if (!next) { fs.rmSync(dir, { recursive: true }); changes.removed.push(entry.name); }
  }
  for (const skill of source.values()) {
    const dir = path.join(dest, skill.name), exists = fs.lstatSync(dir, { throwIfNoEntry: false });
    const marker = exists?.isDirectory() ? officeCopy(dir) : {};
    if (exists && (marker.vendor !== "office" || marker.hash === skill.hash)) continue;
    fs.mkdirSync(dest, { recursive: true });
    const temp = fs.mkdtempSync(path.join(dest, ".office-skill-"));
    const replacement = path.join(temp, "new"), prior = path.join(temp, "old");
    try {
      const imported = fs.lstatSync(path.join(skill.dir, "source.json"), { throwIfNoEntry: false })?.isFile();
      copySkill(skill.dir, replacement, rel => !imported || (rel !== "source.json" && rel.split(path.sep)[0] !== "upstream"));
      writeJsonAtomicSync(path.join(replacement, ".po-skill.json"), { vendor: "office", hash: skill.hash });
      if (exists) fs.renameSync(dir, prior);
      try { fs.renameSync(replacement, dir); }
      catch (err) { if (exists) fs.renameSync(prior, dir); throw err; }
      (exists ? changes.updated : changes.added).push(skill.name);
    } finally { fs.rmSync(temp, { recursive: true, force: true }); }
  }
  return changes;
}
