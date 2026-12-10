import fs from "node:fs";
import path from "node:path";
import { writeFileAtomicSync } from "./fsutil.js";
import { qualityId } from "./skills-lib.js";
import type { Task } from "./board.js";

export interface Lesson { client?: string; ts: number; skill?: string; task?: number; note: string; absorbed?: boolean }
const lessonFile = (dir: string) => path.join(dir, "lessons.md");
const read = (file: string) => fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
const date = (ts: number) => new Date(ts).toISOString().slice(0, 10);

function parseLine(line: string): Lesson | undefined {
  const m = /^- \[(\d{4}-\d{2}-\d{2})\]\s+(?:\(([a-z0-9_-]+)\)\s+)?(.+?)(?:\s+<!-- ts:(\d+)(?: task:(\d+))?(?: client:([a-z0-9_-]+))? -->)?\s*$/.exec(line);
  if (!m) return;
  const ts = Number(m[4] ?? Date.parse(m[1]));
  if (!Number.isFinite(ts)) return;
  const absorbed = m[3].startsWith("~~") && m[3].endsWith("~~");
  return { ts, ...(m[2] ? { skill: m[2] } : {}), ...(m[5] ? { task: Number(m[5]) } : {}), ...(m[6] ? { client: m[6] } : {}), note: absorbed ? m[3].slice(2, -2) : m[3], ...(absorbed ? { absorbed } : {}) };
}
function lineOf(l: Lesson) {
  const note = l.note.replace(/[\r\n]+/g, " ").replace(/<!--/g, "&lt;!--").trim();
  return `- [${date(l.ts)}] ${l.skill ? `(${l.skill}) ` : ""}${l.absorbed ? `~~${note}~~` : note} <!-- ts:${l.ts}${l.task ? ` task:${l.task}` : ""}${l.client ? ` client:${l.client}` : ""} -->`;
}
export function readLessons(dir: string): Lesson[] { return read(lessonFile(dir)).split("\n").flatMap(line => parseLine(line) ?? []); }
export function appendLesson(dir: string, lesson: Lesson) {
  const file = lessonFile(dir), original = read(file).trimEnd();
  const ts = Math.max(lesson.ts, ...readLessons(dir).map(l => l.ts + 1));
  writeFileAtomicSync(file, `${original ? original + "\n" : "# دروس من ملاحظات أحمد\n\n"}${lineOf({ ...lesson, ts })}\n`);
}
export function absorbLessons(dir: string, skill: string, times: number[]) {
  const file = lessonFile(dir), original = read(file);
  const next = original.split("\n").map((line) => {
    const l = parseLine(line);
    return l?.skill === skill && times.includes(l.ts) && !l.absorbed ? lineOf({ ...l, absorbed: true }) : line;
  }).join("\n");
  if (next !== original) writeFileAtomicSync(file, next);
}
export function lessonsForPrompt(ls: Lesson[], max = 20): string {
  return ls.filter(l => !l.absorbed).sort((a, b) => b.ts - a.ts).slice(0, max).map(l => `- ${l.skill ? `(${l.skill}) ` : ""}${l.note}`).join("\n");
}

export function examplePaths(cwd: string, skill: string): string[] {
  if (!qualityId(skill)) return [];
  const root = path.join(cwd, "company", "examples", skill);
  if (!fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return [];
  return fs.readdirSync(root, { withFileTypes: true }).filter(x => x.isFile() && /^\d{4}-\d{2}-\d{2}-\d+\.md$/.test(x.name))
    .map(x => x.name).sort((a, b) => b.slice(0, 10).localeCompare(a.slice(0, 10)) || parseInt(b.slice(11)) - parseInt(a.slice(11)))
    .map(name => path.join("company", "examples", skill, name));
}
export function saveExample(cwd: string, task: Task, output: string, now = Date.now()) {
  if (!qualityId(task.skill)) return;
  const file = path.join(cwd, "company", "examples", task.skill, `${date(now)}-${task.id}.md`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const brief = task.method?.brief;
  const answers = brief?.answers?.join("\n") ?? "";
  const plan = task.method?.plan?.map(step => `- ${step}`).join("\n") ?? "";
  writeFileAtomicSync(file, `# ${task.title}\n\n## البريف\n\n${task.detail}\n\n${brief?.understood ?? ""}\n${answers}\n\n## الخطة\n\n${plan}\n\n## المخرج\n\n${output}\n`);
  for (const old of examplePaths(cwd, task.skill).slice(10)) fs.unlinkSync(path.join(cwd, old));
}
