import fs from "node:fs";
import path from "node:path";
import { readJsonSafe, writeJsonAtomicSync } from "./fsutil.js";
import { SKILL_SECTIONS, splitMarkdown, type OfficeSkill } from "./skills-lib.js";
import { catalogueFolders, fetchSkill, isRestrictedFlag, licenseAllowed, listSkillFolders, RateLimited, remoteAllowed, skillHeader, SkillRequests, sourceKey, type RemoteFolder, type RemoteSkill, type ScannedSkill, type SkillSource } from "./skill-sources.js";
import { stripAllowedTools, scanText } from "./skills.js";

export interface Need { text: string; weight: number; from: "goal" | "role" | "lesson" | "failed_check" | "ahmed" }
export interface StoredSource { source: RemoteSkill; importedAt: number }
export interface Candidate { skill: ScannedSkill; score: number; matched: string[] }
type Pending = { status?: string; skill?: { name: string }; scouting?: { name: string; source: RemoteSkill } };
export interface Update { name: string; from: string; to: string; skill: ScannedSkill }

export function installedSource(skill: Pick<OfficeSkill, "dir">): RemoteSkill | undefined {
  try {
    const file = path.join(skill.dir, "source.json");
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > 120_000) return;
    const record = JSON.parse(fs.readFileSync(file, "utf8")) as StoredSource;
    return record.source?.hash && record.source?.sha ? record.source : undefined;
  } catch { return; }
}

const synonyms = [
  ["إعلانات", "ads", "advertising", "ad", "ppc", "paid"],
  ["كتابة", "writing", "copy", "copywriting", "writer", "copywriter"],
  ["محتوى", "content", "publishing"], ["حملات", "campaign", "campaigns"],
  ["تصميم", "design", "designer", "graphic", "creative"], ["فيديو", "video", "reels", "ريلز"],
  ["بحث", "research", "market", "سوق"], ["تحليل", "analysis", "analytics", "reporting", "تقارير"],
  ["عملاء", "customer", "customers", "client", "clients"], ["مبيعات", "sales", "leads", "lead"],
  ["مهارات", "skill", "skills", "training", "تدريب"],
];
const stop = new Set(["and", "the", "for", "with", "that", "this", "from", "في", "من", "على", "الى", "مع"]);
const words = (text: string) => {
  const tokens = new Set(text.toLowerCase().replace(/[أإآ]/g, "ا").replace(/[\u064b-\u065f\u0640]/g, "").match(/[\p{L}\p{N}]{2,}/gu)?.filter(w => !stop.has(w)) ?? []);
  for (const group of synonyms) {
    const values = group.map(w => w.replace(/[أإآ]/g, "ا"));
    if (values.some(w => tokens.has(w))) tokens.add(values[0]);
  }
  return tokens;
};
export function rankCandidates<T extends RemoteFolder>(cands: T[], needs: Need[], library: OfficeSkill[], pending: Pending[], limit = 10) {
  const known = new Set(library.map(s => s.name)), keys = new Set(library.flatMap(s => {
    const installed = installedSource(s);
    return installed ? [sourceKey(installed)] : [];
  }));
  for (const p of pending) if (!p.status || p.status === "pending") {
    if (p.skill) known.add(p.skill.name);
    if (p.scouting) { known.add(p.scouting.name); keys.add(sourceKey(p.scouting.source)); }
  }
  const requirements = needs.map(need => ({ ...need, tokens: words(need.text) }));
  const matching = cands.flatMap(skill => {
    if (known.has(skill.name) || keys.has(sourceKey(skill))) return [];
    const tokens = words(skill.name + " " + skill.description);
    let score = 0;
    const matched: string[] = [];
    for (const need of requirements) {
      const shared = [...need.tokens].filter(word => tokens.has(word));
      if (!shared.length) continue;
      score += Math.min(shared.length, 4) * need.weight;
      if (matched.length < 8 && !matched.includes(need.text)) matched.push(need.text);
    }
    return score ? [{ skill, score, matched }] : [];
  }).sort((a, b) => b.score - a.score || a.skill.name.localeCompare(b.skill.name));
  const added = new Set<string>();
  return matching.filter(r => {
    const name = r.skill.name;
    if (added.has(name)) return false;
    added.add(name);
    return true;
  }).slice(0, limit);
}

export function updatesFor(library: OfficeSkill[], remote: ScannedSkill[]): Update[] {
  return library.flatMap(item => {
    const old = installedSource(item);
    const next = old && remote.find(r => sourceKey(r) === sourceKey(old) && r.sha !== old.sha && r.hash !== old.hash);
    return old && next ? [{ name: item.name, from: old.sha, to: next.sha, skill: next }] : [];
  });
}

export function mergeUpstream(previous: string, currentOffice: string, next: string, suggested: string) {
  const clean = (md: string) => stripAllowedTools(md).text.replace(/\r\n/g, "\n");
  const prior = splitMarkdown(previous).sections, office = splitMarkdown(currentOffice).sections, fresh = splitMarkdown(next).sections;
  const officeKeys = [...office.keys()].filter(key => SKILL_SECTIONS.includes(key) || !prior.has(key) || office.get(key) !== prior.get(key));
  const conflicts = officeKeys.filter(key => fresh.has(key) && fresh.get(key) !== prior.get(key) && fresh.get(key) !== office.get(key));
  const output = clean(suggested);
  const front = /^---\n[\s\S]*?\n---\n/.exec(output)?.[0] ?? "";
  const body = output.slice(front.length);
  const intro = body.split(/^##\s+/m)[0].trim();
  const candidate = splitMarkdown(output).sections;
  // Retained office additions are applied deterministically. A conflicting upstream change remains visible in the proposal.
  for (const key of officeKeys) candidate.set(key, office.get(key)!);
  for (const key of prior.keys()) if (!officeKeys.includes(key) && !fresh.has(key) && candidate.get(key) === prior.get(key)) candidate.delete(key);
  for (const [key, value] of fresh) if (!officeKeys.includes(key) && (!candidate.has(key) || candidate.get(key) === prior.get(key))) candidate.set(key, value);
  const changes = [...new Set([...prior.keys(), ...fresh.keys()])].filter(k => prior.get(k) !== fresh.get(k)).map(heading => ({
    heading, before: (prior.get(heading) ?? "").slice(0, 500), after: (fresh.get(heading) ?? "").slice(0, 500),
  }));
  const prefix = (md: string) => md.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").split(/^##\s+/m)[0].trim();
  if (prefix(previous) !== prefix(next)) changes.unshift({ heading: "مقدمة المصدر", before: prefix(previous).slice(0, 500), after: prefix(next).slice(0, 500) });
  return { adapted: front + (intro ? "\n" + intro + "\n" : "") + [...candidate].map(([heading, text]) => `\n## ${heading}\n\n${text}\n`).join(""), conflicts, changes: changes.slice(0, 20) };
}

export function cleanAdaptation(md: string) {
  const source = stripAllowedTools(md.replace(/^\uFEFF/, "")).text.replace(/\r\n/g, "\n");
  const fields = splitMarkdown(source).fields;
  const body = source.replace(/^---\n[\s\S]*?\n---(?:\n|$)/, "").trimEnd();
  if (/!\s*`/.test(body)) throw Error("dynamic shell commands are not allowed in imported skills");
  const safe = ["name", "description", "pass"].filter(key => fields.has(key))
        .map(key => {
      const value = fields.get(key)!.replace(/[\r\n]+/g, " ");
      return `${key}: ${key === "description" ? JSON.stringify(value.replace(/["\\]/g, "")) : value}`;
    });
  const adapted = `---\n${safe.join("\n")}\n---\n${body}\n`;
  const blocked = scanText(adapted, "SKILL.md").filter(isRestrictedFlag);
  if (blocked.length) throw new Error(blocked.map(flag => flag.flag).join(", "));
  return adapted;
}

export interface ScoutReport {
  ts: number; candidates: Candidate[]; updates: Update[]; refused: { name: string; reason: string }[];
  stoppedAt?: string; retryAfter?: number; requests: number;
}
interface ScoutDoc { wants: Need[]; last?: ScoutReport; cursor?: number }
const day = (now: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", dateStyle: "short" }).format(now);

export class SkillScout {
  private readonly file: string;
  private running?: Promise<ScoutReport>;
  constructor(dir: string, private sources: () => SkillSource[], private library: () => OfficeSkill[], private pending: () => Pending[]) {
    this.file = path.join(dir, "skill-scout.json");
  }
  private doc() {
    return readJsonSafe<ScoutDoc>(this.file, () => ({ wants: [] }), { validate: d => Array.isArray((d as ScoutDoc)?.wants), label: "skill scout" });
  }
  wants() { return this.doc().wants; }
  report() { return this.doc().last; }

  want(text: string) {
    const doc = this.doc(), value = text.trim().slice(0, 500);
    if (!value || doc.wants.some(need => need.text.toLowerCase() === value.toLowerCase())) return false;
    doc.wants = [...doc.wants.slice(-29), { text: value, weight: 5, from: "ahmed" }];
    writeJsonAtomicSync(this.file, doc);
    return true;
  }

  scan(needs: Need[], now = Date.now(), f: typeof fetch = fetch): Promise<ScoutReport> {
    if (this.running) return this.running;
    const saved = this.doc();
    if (saved.last && day(saved.last.ts) === day(now)) return Promise.resolve(saved.last);
    this.running = this.run(needs, saved.cursor ?? 0, now, f).then(({ report, cursor }) => {
      writeJsonAtomicSync(this.file, { ...this.doc(), last: report, cursor });
      return report;
    }).finally(() => { this.running = undefined; });
    return this.running;
  }

  private async run(needs: Need[], cursor: number, now: number, f: typeof fetch) {
    const requests = new SkillRequests(f), library = this.library(), pending = this.pending();
    const report: ScoutReport = { ts: now, candidates: [], updates: [], refused: [], requests: 0 };
    const refuse = (name: string, error: unknown) => report.refused.push({ name, reason: String((error as Error).message).slice(0, 400) });
    let location = "catalogue", offset = cursor;
    const inventory = catalogueFolders();
    let fromRepositories: RemoteFolder[] = [];
    try {
      for (const source of this.sources()) {
        location = source.repo;
        try { fromRepositories.push(...await listSkillFolders(source, requests)); }
        catch (err) { if (err instanceof RateLimited) throw err; refuse(source.repo, err); }
      }
      const installed = library.flatMap(skill => installedSource(skill) ?? []);
      const scan = async (folder: RemoteFolder) => {
        location = sourceKey(folder);
        // A large collection should not consume the whole run without a single proposal.
        if (folder.files.length > requests.limit - 4) { refuse(folder.name, new Error("manifest exceeds the request budget")); return; }
        if (folder.files.length > requests.remaining + 1) throw new RateLimited(now + 86400_000);
        try {
          const remote = await skillHeader(folder, requests);
          const content = await fetchSkill(remote, requests);
          return { ...remote, hash: content.hash, flags: content.flags, scripts: content.scripts };
        } catch (err) { if (err instanceof RateLimited) throw err; refuse(folder.name, err); }
      };
      const updatedFiles = fromRepositories.filter(r => installed.some(i => sourceKey(i) === sourceKey(r) && i.sha !== r.sha));
      for (const folder of updatedFiles.slice(0, 5)) {
        const fresh = await scan(folder);
        if (fresh) report.updates.push(...updatesFor(library, [fresh]).filter(u => !pending.some(p => p.scouting?.name === u.name && p.status === "pending")));
      }
      // Resolve folder descriptions at the pinned commit. Rotate the repository part on the next daily run.
      fromRepositories = fromRepositories.filter(r => !installed.some(i => sourceKey(i) === sourceKey(r)));
      const index = fromRepositories.length ? cursor % fromRepositories.length : 0;
      const order = [...fromRepositories.slice(index), ...fromRepositories.slice(0, index)];
      const descriptions: RemoteFolder[] = [];
      for (const folder of order.slice(0, Math.min(20, Math.floor(requests.remaining / 2)))) {
        location = sourceKey(folder);
        try { descriptions.push(await skillHeader(folder, requests)); }
        catch (err) { if (err instanceof RateLimited) throw err; refuse(folder.name, err); }
        offset++;
      }
      const ranked = rankCandidates([...descriptions, ...inventory], needs, library, pending, 30);
      for (const candidate of ranked) {
        if (report.candidates.length >= 10) break;
        const fresh = await scan(candidate.skill);
        if (fresh) report.candidates.push({ ...candidate, skill: fresh });
      }
    } catch (err) {
      if (!(err instanceof RateLimited)) throw err;
      report.stoppedAt = location;
      report.retryAfter = err.retryAfter;
    }
    report.requests = requests.limit - requests.remaining;
    return { report, cursor: offset };
  }

  picked(source: string, folder: string, sha?: string) {
    const report = this.report();
    return [...report?.candidates.map(c => c.skill) ?? [], ...report?.updates.map(u => u.skill) ?? []]
      .find(s => (s.source === source || s.repo === source) && s.path === folder && (!sha || s.sha === sha) && remoteAllowed(s, this.sources()));
  }

  async read(skill: RemoteSkill) {
    if (!remoteAllowed(skill, this.sources())) throw new Error("GitHub source or licence is no longer approved");
    return fetchSkill(skill);
  }
}
