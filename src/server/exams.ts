import fs from "node:fs";
import path from "node:path";
import { markdownItems, qualityId, splitMarkdown } from "./skills-lib.js";
import type { SelfCheck } from "./method.js";

export interface ExamCase { skill: string; id: string; title: string; brief: string; required: string[] }
export interface ExamCaseResult { id: string; task: number; score: number; missingPoints: string[]; passed: boolean }
export interface ExamResult { id: number; ts: number; employee: string; skill: string; score: number; passed: boolean; cases: ExamCaseResult[] }
export function listCases(root: string, skill: string): ExamCase[] {
  if (!qualityId(skill)) return [];
  const dir = path.join(root, skill);
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
    const id = entry.name.slice(0, -3);
    if (!entry.isFile() || !entry.name.endsWith(".md") || !qualityId(id)) return [];
    const { fields, sections } = splitMarkdown(fs.readFileSync(path.join(dir, entry.name), "utf8"));
    const brief = sections.get("البريف"), title = fields.get("title");
    return title && brief ? [{ skill, id, title, brief, required: markdownItems(sections.get("نقاط لازم تكون موجودة")) }] : [];
  });
}
export function gradeCase(c: ExamCase, output: string, check: Pick<SelfCheck, "score" | "passed">) {
  const text = output.toLowerCase();
  const missingPoints = c.required.filter(point => !text.includes(point.toLowerCase()));
  const share = c.required.length ? 1 - missingPoints.length / c.required.length : 1;
  return { score: Math.round(check.score * share * 100) / 100, missingPoints, passed: check.passed && !missingPoints.length };
}
