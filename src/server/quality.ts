import type { Task } from "./board.js";
import type { ExamResult } from "./exams.js";

export interface QualityRow { employee: string; skill?: string; finished: number; firstPass: number; sentBack: number; avgSelfCheck: number; failedSelfCheck: number; lastExam?: number }
export function qualityStats(tasks: Task[], exams: ExamResult[], now: number, days = 30): QualityRow[] {
  const since = now - days * 86400e3;
  type Group = { row: QualityRow; scores: number[]; examAt: number };
  const groups = new Map<string, Group>();
  function of(employee: string, skill?: string) {
    const id = JSON.stringify([employee, skill]);
    const existing = groups.get(id);
    if (existing) return existing;
    const group: Group = { row: { employee, ...(skill ? { skill } : {}), finished: 0, firstPass: 0, sentBack: 0, avgSelfCheck: 0, failedSelfCheck: 0 }, scores: [], examAt: 0 };
    groups.set(id, group);
    return group;
  }
  for (const task of tasks) {
    if (task.exam || task.updated < since || task.updated > now) continue;
    const method = task.method, check = method?.checks.filter(c => c.ts >= since && c.ts <= now).at(-1);
    for (const skill of task.skill ? [undefined, task.skill] : [undefined]) {
      const group = of(task.owner, skill), row = group.row;
      if (task.status === "done" && task.review && (method?.approvedAt ?? 0) >= since) {
        row.finished++;
        if (method?.approvedAt && !method.sentBack) row.firstPass++;
      }
      row.sentBack += method?.sendBacks?.filter(ts => ts >= since && ts <= now).length ?? method?.sentBack ?? 0;
      if (check) { group.scores.push(check.score); if (!check.passed) row.failedSelfCheck++; }
    }
  }
  for (const exam of exams) for (const skill of [undefined, exam.skill]) {
    const group = of(exam.employee, skill);
    if (exam.ts >= group.examAt && exam.ts <= now) { group.examAt = exam.ts; group.row.lastExam = exam.score; }
  }
  return [...groups.values()].map(({ row, scores }) => ({ ...row, avgSelfCheck: scores.length ? Math.round(scores.reduce((sum, n) => sum + n, 0) * 100 / scores.length) / 100 : 0 }));
}
