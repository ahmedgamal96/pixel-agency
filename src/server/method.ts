import type { Task } from "./board.js";
import type { Criterion } from "./skills-lib.js";

export type Stage = "brief" | "plan" | "work" | "self_check" | "ready";
export interface SelfCheck {
  ts: number;
  results: Array<{ n: number; pass: boolean; note: string }>;
  score: number;
  passed: boolean;
  missing?: number[];
  outputHash?: string;
  skillHash?: string;
  briefHash?: string;
}
export interface WorkMethod {
  brief?: { understood: string; questions: string[]; answers: string[]; askedAt?: number };
  plan?: string[];
  output?: string;
  outputModel?: string;
  checks: SelfCheck[];
  checkStart?: number;
  sentBack?: number;
  sendBacks?: number[];
  approvedAt?: number;
  failed?: number[];
  noCriteria?: boolean;
}

export function scoreCheck(criteria: Criterion[], results: SelfCheck["results"], pass: number) {
  const answers = new Map<number, boolean>();
  const duplicates = new Set<number>();
  for (const r of results) {
    if (answers.has(r.n)) duplicates.add(r.n);
    answers.set(r.n, r.pass);
  }
  const missing = criteria.filter(c => !answers.has(c.n) || duplicates.has(c.n)).map(c => c.n);
  const failedMust = criteria.filter(c => c.must && answers.get(c.n) === false).map(c => c.n);
  const total = criteria.reduce((sum, c) => sum + c.weight, 0);
  const earned = criteria.reduce((sum, c) => sum + (answers.get(c.n) && !duplicates.has(c.n) ? c.weight : 0), 0);
  const ratio = total ? earned * 100 / total : 0;
  return { score: Math.round(ratio * 100) / 100, passed: !!total && !missing.length && !failedMust.length && ratio >= pass, missing, failedMust };
}

export function canFinish(task: Task, criteria: Criterion[]): { ok: true } | { ok: false; why: string[] } {
  if (!(task.review || task.exam) || !criteria.length) return { ok: true };
  const checks = task.method?.checks.slice(task.method.checkStart ?? 0) ?? [], last = checks.at(-1);
  const why = [];
  if (!task.method?.output) why.push("output");
  if (!last) why.push("self_check");
  else if (!last.passed && checks.filter(x => !x.passed).length < 2) {
    const missing = last.missing ?? criteria.filter(c => !last.results.some(r => r.n === c.n)).map(c => c.n);
    why.push(...(missing.length ? missing.map(String) : ["self_check_failed"]));
  }
  return why.length ? { ok: false, why } : { ok: true };
}
