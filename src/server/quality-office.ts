import fs from "node:fs";
import { checkClientPath, saveClientFile } from "./client-guard.js";
import type { ClientOffice, DeliveryKind } from "./clients.js";
import path from "node:path";
import { createHash } from "node:crypto";
import type { Board, Task, TaskStatus } from "./board.js";
import type { Employee } from "./employee.js";
import { gradeCase, listCases, type ExamCase, type ExamResult } from "./exams.js";
import { readJsonSafe, writeFileAtomicSync, writeJsonAtomicSync } from "./fsutil.js";
import { absorbLessons, appendLesson, readLessons, saveExample } from "./lessons.js";
import { canFinish } from "./method.js";
import type { SkillProposal } from "./org.js";
import { qualityStats } from "./quality.js";
import { t } from "./runtime.js";
import { lintSkill, listOfficeSkills, officeSkillText, skillRoot, splitMarkdown, syncSkills } from "./skills-lib.js";

type Run = { id: number; employee: string; skill: string; cases: ExamCase[]; batch?: number; previous?: number };
export interface Regression { id: number; skill: string; lower: Array<{ employee: string; before: number; after: number }> }
type ScopedTraining = { employee: string; skill: string; minRun: number; batch?: number };
interface ExamsDoc { scoped?: ScopedTraining[]; next: number; runs: Run[]; results: ExamResult[]; regressions: Regression[] }
const MAX_OUTPUT = 20_000_000;
const MAX_CHECK_TEXT = 120_000;
const methodOf = (task: Task) => task.method ?? { checks: [] };
const pendingBrief = (task: Task) => task.stage === "brief" && !!task.method?.brief?.questions.length;
const briefHash = (task: Task) => createHash("sha256").update(JSON.stringify([task.detail, task.method?.brief?.understood, task.method?.brief?.questions, task.method?.brief?.answers])).digest("hex");

export function taskArtifact(cwd: string, relative: string) {
  if (!relative || relative.length > 1000 || path.isAbsolute(relative) || relative.split(/[\\/]/).some(part => part.startsWith(".") || !part)) return;
  try {
    const root = fs.realpathSync(cwd), file = fs.realpathSync(path.join(root, relative));
    const rel = path.relative(root, file);
    if (!rel || path.isAbsolute(rel) || rel.split(path.sep).some(part => part.startsWith("."))) return;
    const info = fs.statSync(file);
    if (!info.isFile() || info.size >= MAX_OUTPUT) return;
    const bytes = fs.readFileSync(file);
    const text = bytes.toString("utf8");
    return { file, rel, bytes, text: text.includes("\ufffd") || text.includes("\0") ? undefined : text, hash: createHash("sha256").update(bytes).digest("hex") };
  } catch { return; }
}

export class QualityOffice {
  private checking = new Set<number>();
  private skills?: Map<string, string>;
  private examsFile: string;

  constructor(private cwd: () => string, data: string, private board: Board, private employees: Map<string, Employee>, private launch: (task: Task) => void, private clients?: ClientOffice) {
    this.examsFile = path.join(data, "exams.json");
  }

  library() { return listOfficeSkills(skillRoot(this.cwd())); }
  catalogue() {
    return this.library().map(s => ({ name: s.name, description: s.description, criteria: s.criteria.length, lint: lintSkill(officeSkillText(s)), holders: [...this.employees.values()].filter(e => e.cfg.officeSkills?.includes(s.name)).map(e => e.cfg.id) }));
  }
  readSkill(name: string) { const skill = this.library().find(s => s.name === name); return skill && officeSkillText(skill); }
  validSkill(employee: Employee, skill: string) { return !!employee.cfg.officeSkills?.includes(skill) && this.library().some(s => s.name === skill); }
  listLessons(skill?: string, includeAbsorbed = false) {
    return [...this.employees.values()].flatMap(e => e.cfg.dir ? readLessons(e.cfg.dir).filter(l => !l.client && (includeAbsorbed || !l.absorbed) && (!skill || l.skill === skill)).map(l => ({ ...l, employee: e.cfg.id })) : []).sort((a, b) => b.ts - a.ts);
  }
  sync(e: Employee) {
    if (!e.cfg.pluginDir) return;
    const { added, updated, removed } = syncSkills(e.cfg.pluginDir, e.cfg.officeSkills ?? [], skillRoot(this.cwd()));
    if (added.length || updated.length || removed.length) e.setConfigQuietly({ ...e.cfg });
  }
  syncLibrary() {
    const library = this.library();
    if (this.skills && library.length === this.skills.size && library.every(s => this.skills?.get(s.name) === s.hash)) return;
    for (const employee of this.employees.values()) this.sync(employee);
    this.skills = new Map(library.map(s => [s.name, s.hash]));
  }
  applySkill(proposal: SkillProposal, batch: number) {
    const dir = path.join(skillRoot(this.cwd()), proposal.name);
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.lstatSync(dir).isDirectory()) throw Error(t("server.method.badSkill"));
    writeFileAtomicSync(path.join(dir, "SKILL.md"), proposal.content.trimEnd() + "\n");
    for (const [id, employee] of this.employees) if (employee.cfg.dir) {
      absorbLessons(employee.cfg.dir, proposal.name, (proposal.absorbs ?? []).filter(l => l.employee === id).map(l => l.ts));
    }
    this.syncLibrary();
    for (const employee of this.employees.values()) {
      if (!employee.cfg.trainee && employee.cfg.officeSkills?.includes(proposal.name)) this.startExam(employee, proposal.name, batch);
    }
  }
  cases(skill: string) { return listCases(path.join(this.cwd(), "company", "exams"), skill); }
  writeExam(skill: string, cases: ExamCase[]) {
    const dir = path.join(this.cwd(), "company", "exams", skill);
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.lstatSync(dir).isDirectory()) throw Error(t("server.method.badSkill"));
    for (const c of cases) {
      const required = c.required.map(point => `- ${point}`).join("\n");
      writeFileAtomicSync(path.join(dir, `${c.id}.md`), `---\ntitle: ${c.title}\n---\n\n## البريف\n${c.brief}\n\n## نقاط لازم تكون موجودة\n${required}\n`);
    }
  }

  private owned(employee: Employee, id: number) {
    const task = this.board.tasks.find(k => k.id === id && k.owner === employee.cfg.id && k.status === "doing");
    if (!task || (employee.currentTask !== undefined && employee.currentTask !== task.id)) throw Error(t("server.method.ownTask"));
    return task;
  }
  brief(employee: Employee, id: number, understood: string, questions: string[]) {
    const k = this.owned(employee, id), method = methodOf(k);
    const list = questions.map(x => x.trim().slice(0, 500)).filter(Boolean);
    if (k.exam && list.length) throw Error(t("server.method.examQuestions"));
    this.board.recordMethod(k, list.length ? "brief" : "plan", { ...method, brief: { understood: understood.trim().slice(0, 4000), questions: list, answers: method.brief?.answers ?? [], ...(list.length ? { askedAt: Date.now() } : {}) } });
    if (list.length) this.board.updateTask(id, { status: "blocked" }, "system");
    return k.method;
  }
  answer(id: number, answer: string, askedAt?: number) {
    const k = this.board.tasks.find(task => task.id === id);
    if (!k || k.status !== "blocked" || !pendingBrief(k) || (askedAt !== undefined && k.method?.brief?.askedAt !== askedAt)) return;
    const method = methodOf(k), brief = method.brief!;
    this.board.recordMethod(k, "plan", { ...method, brief: { ...brief, answers: [...brief.answers, answer.trim().slice(0, 4000)] } });
    this.board.updateTask(id, { status: "todo", note: answer }, "user");
    this.launch(k);
    return k;
  }
  plan(employee: Employee, id: number, steps: string[]) {
    const k = this.owned(employee, id), method = methodOf(k);
    if (!method.brief || pendingBrief(k)) throw Error(t("server.method.needBrief"));
    const plan = steps.map(x => x.trim().slice(0, 500)).filter(Boolean);
    if (!plan.length) throw Error(t("server.method.needPlan"));
    this.board.recordMethod(k, "work", { ...method, plan });
    return k.method;
  }
  deliver(employee: Employee, id: number, kind: DeliveryKind, name: string, bytes: Buffer) {
    const task = this.owned(employee, id);
    if (!task.client || !this.clients || !employee.cfg.clients?.includes(task.client)) throw Error("مهمة العميل مش متاحة.");
    if (!task.method?.plan?.length) throw Error(t("server.method.needPlan"));
    const root = this.clients.base(task.client);
    const relative = saveClientFile(root, this.clients.map(task.client).deliver[kind], name, bytes);
    this.clients.record(task.client, id, relative);
    return this.output(employee, id, relative);
  }
  output(employee: Employee, id: number, file: string) {
    const k = this.owned(employee, id), method = methodOf(k);
    if (!method.plan?.length) throw Error(t("server.method.needPlan"));
    const artifact = k.client ? (() => {
      if (!this.clients || !employee.cfg.clients?.includes(k.client)) return;
      const root = this.clients.base(k.client);
      const recorded = this.clients.deliveries(k.client).find(d => d.task === id && (d.path === file || !file.includes("/") && path.basename(d.path) === file));
      if (!recorded) return;
      checkClientPath(root, recorded.path);
      return taskArtifact(root, recorded.path);
    })() : taskArtifact(employee.taskDirectory(k), file);
    if (!artifact) throw Error(t("server.method.badOutput"));
    this.board.recordMethod(k, "self_check", { ...method, output: artifact.rel, outputModel: employee.modelOnTask(k) ?? "" });
    return { output: artifact.rel };
  }
  async check(employee: Employee, id: number) {
    const k = this.owned(employee, id), method = methodOf(k);
    const skill = this.library().find(s => s.name === k.skill);
    if (!skill?.criteria.length) {
      this.recordNoCriteria(k);
      return { skipped: t("server.method.noCriteria") };
    }
    const artifact = this.artifact(k);
    if (!artifact) throw Error(t("server.method.badOutput"));
    if (this.checking.has(id)) throw Error(t("server.method.checkRunning"));
    const brief = briefHash(k);
    const previous = method.checks.slice(method.checkStart ?? 0).filter(c => c.skillHash === skill.hash && c.briefHash === brief);
    const last = previous.at(-1);
    if (last?.skillHash === skill.hash && last.outputHash === artifact.hash && last.passed) return last;
    if (previous.filter(c => !c.passed).length >= 2) throw Error(t("server.method.checkLimit"));
    this.checking.add(id);
    try {
      const check = await employee.selfCheck(k, skill, artifact);
      if (k.owner !== employee.cfg.id || k.status !== "doing" || this.artifact(k)?.hash !== artifact.hash || briefHash(k) !== brief) throw Error(t("server.method.changedOutput"));
      check.briefHash = brief;
      const checks = [...method.checks, check], finished = check.passed || previous.filter(x => !x.passed).length >= 1;
      this.board.recordMethod(k, finished ? "ready" : "work", { ...methodOf(k), checks });
      return check;
    } finally { this.checking.delete(id); }
  }
  finish(k: Task) {
    if (pendingBrief(k)) throw Error(t("server.method.needBrief"));
    if (k.client && !this.artifact(k)) throw Error("سجّل ملف تسليم من مجلد العميل الأول.");
    if (!(k.review || k.exam) || !k.skill) return;
    const skill = this.library().find(s => s.name === k.skill), criteria = skill?.criteria ?? [];
    const method = methodOf(k), brief = briefHash(k);
    const current = method.checks.slice(method.checkStart ?? 0).filter(c => c.skillHash === skill?.hash && c.briefHash === brief);
    const gate = canFinish({ ...k, method: { ...method, checks: current, checkStart: 0 } }, criteria);
    if (!gate.ok) throw Error(t("server.method.incomplete", { items: gate.why.map(key => /^\d+$/.test(key) ? key : t(`server.method.missing.${key}`)).join(", ") }));
    if (!criteria.length) {
      if (k.exam) throw Error(t("server.method.noCriteria"));
      this.recordNoCriteria(k);
      return;
    }
    const last = current.at(-1)!;
    if (this.artifact(k)?.hash !== last.outputHash || skill?.hash !== last.skillHash) throw Error(t("server.method.changedOutput"));
    const failed = criteria.filter(c => !last.results.some(r => r.n === c.n && r.pass) || last.missing?.includes(c.n)).map(c => c.n);
    if (!last.passed) {
      this.board.recordMethod(k, "ready", { ...method, failed });
      this.board.updateTask(k.id, { note: t("server.method.failed", { criteria: failed.map(n => criteria.find(c => c.n === n)!.text).join("، ") }) }, "system");
    }
  }
  private recordNoCriteria(k: Task) {
    if (k.method?.noCriteria) return;
    this.board.recordMethod(k, "ready", { ...methodOf(k), noCriteria: true });
    this.board.updateTask(k.id, { note: t("server.method.noCriteria") }, "system");
  }
  artifact(k: Task) {
    const employee = this.employees.get(k.owner);
    if (!employee || !k.method?.output) return;
    if (!k.client) return taskArtifact(employee.taskDirectory(k), k.method.output);
    try {
      const root = this.clients?.base(k.client);
      if (!root) return;
      checkClientPath(root, k.method.output);
      return taskArtifact(root, k.method.output);
    } catch { return; }
  }
  lesson(employee: Employee | undefined, note: string | undefined, task?: Task) {
    if (!employee?.cfg.dir || !note?.trim()) return;
    if (task?.client) {
      try { this.clients?.note(task.client, "lessons", `#${task.id} · ${note}`); } catch { /* Keep the employee's scoped copy if the mirror is unavailable. */ }
    }
    appendLesson(employee.cfg.dir, { ts: Date.now(), skill: task?.skill, client: task?.client, task: task?.id, note });
    employee.note(t("server.method.lesson"));
    employee.setConfigQuietly({ ...employee.cfg });
  }
  review(k: Task, previous: TaskStatus, by: string, note?: string) {
    if (previous !== "review" || k.exam || by !== "user") return;
    const method = methodOf(k);
    if (k.status === "done") {
      this.board.recordMethod(k, "ready", { ...method, approvedAt: Date.now() });
      const artifact = this.artifact(k);
      if (artifact && (!method.checks.length || method.checks.at(-1)?.outputHash === artifact.hash)) {
        if (k.client) this.clients?.record(k.client, k.id, artifact.rel, true);
        else saveExample(this.cwd(), k, artifact.text?.slice(0, MAX_CHECK_TEXT) ?? artifact.file);
      }
    } else if (k.status === "todo" || k.status === "blocked") {
      this.board.recordMethod(k, "work", { ...method, sentBack: (method.sentBack ?? 0) + 1, sendBacks: [...method.sendBacks ?? [], Date.now()], checkStart: method.checks.length, failed: undefined, approvedAt: undefined });
      this.lesson(this.employees.get(k.owner), note, k);
    }
  }

  private load(): ExamsDoc {
    return readJsonSafe<ExamsDoc>(this.examsFile, () => ({ next: 1, runs: [], results: [], regressions: [] }), { validate: d => !!d && Array.isArray((d as ExamsDoc).runs) && Array.isArray((d as ExamsDoc).results), label: "exams" });
  }
  private save(doc: ExamsDoc) { writeJsonAtomicSync(this.examsFile, doc); }
  publicState() {
    const { results, regressions, scoped } = this.load();
    return { results, regressions, ...(scoped?.length ? { scoped } : {}) };
  }
  trainingStatus(employee: Employee, skill?: string) {
    return !!skill && this.load().scoped?.some(s => s.employee === employee.cfg.id && s.skill === skill) === true;
  }
  enrollSkill(employee: Employee, skill: string, batch?: number) {
    if (!this.validSkill(employee, skill) || !this.cases(skill).length) return;
    const doc = this.load();
    doc.scoped = [...(doc.scoped ?? []).filter(x => x.employee !== employee.cfg.id || x.skill !== skill),
      { employee: employee.cfg.id, skill, minRun: doc.next, batch }];
    this.save(doc);
    return this.startExam(employee, skill, batch);
  }
  decideSkillExam(employee: Employee, resultId: number, approve: boolean, note?: string) {
    const doc = this.load();
    const result = doc.results.find(r => r.id === resultId && r.employee === employee.cfg.id);
    const scoped = doc.scoped?.find(s => s.employee === employee.cfg.id && s.skill === result?.skill);
    if (!result || !scoped || result.id < scoped.minRun ||
      doc.runs.some(r => r.employee === employee.cfg.id && r.skill === result.skill && r.id > resultId)) return false;
    if (approve) {
      if (!result.passed) return false;
      doc.scoped = (doc.scoped ?? []).filter(s => s !== scoped);
      this.save(doc);
      return true;
    }
    const tasks = this.enrollSkill(employee, result.skill);
    if (tasks?.length) this.lesson(employee, note, tasks[0]);
    return !!tasks?.length;
  }
  stats(days: number) {
    const now = Date.now(), counts = new Map<string, number>();
    for (const l of this.listLessons(undefined, true)) if (l.skill && l.ts >= now - days * 86400e3) counts.set(l.skill, (counts.get(l.skill) ?? 0) + 1);
    const results = this.load().results;
    const trends = Array.from({ length: 4 }, (_, i) => {
      const end = now - (3 - i) * 7 * 86400e3;
      const week = this.board.tasks.filter(k => {
        const at = k.method?.approvedAt ?? 0;
        return at > end - 7 * 86400e3 && at <= end;
      }).map(k => ({ ...k, updated: k.method!.approvedAt! }));
      const rows = qualityStats(week, [], end, 7).filter(r => !r.skill && r.finished);
      return { end, rows };
    });
    return { rows: qualityStats(this.board.tasks, results, now, days), trends, lessons: [...counts].sort((a, b) => b[1] - a[1]).map(([skill, count]) => ({ skill, count })) };
  }
  startExam(employee: Employee, skill: string, batch?: number) {
    const cases = employee.cfg.officeSkills?.includes(skill) ? this.cases(skill) : [];
    if (!cases.length || !this.library().some(s => s.name === skill && s.criteria.length)) return;
    const doc = this.load(), active = doc.runs.find(r => r.employee === employee.cfg.id && r.skill === skill && !doc.results.some(x => x.id === r.id));
    if (active && (batch === undefined || active.batch === batch)) return;
    const previous = doc.results.filter(r => r.employee === employee.cfg.id && r.skill === skill).at(-1)?.score;
    const run = { id: doc.next++, employee: employee.cfg.id, skill, cases, batch, previous };
    doc.runs.push(run);
    this.save(doc);
    const tasks = this.examTasks(run);
    if (!active) this.launch(tasks[0]);
    return tasks;
  }
  private examTasks(run: Run) {
    return run.cases.map(c => this.board.tasks.find(k => k.exam?.run === run.id && k.exam.case === c.id) ?? this.board.addTask(run.employee, c.title, c.brief, "exam", false, [], undefined, { skill: run.skill, exam: { skill: run.skill, case: c.id, run: run.id } }));
  }
  examTick() {
    const saved = this.load();
    for (const entry of saved.scoped ?? []) {
      const employee = this.employees.get(entry.employee);
      if (employee && !saved.runs.some(run => run.employee === entry.employee && run.skill === entry.skill && run.id >= entry.minRun)) {
        this.startExam(employee, entry.skill, entry.batch);
      }
    }
    const doc = this.load();
    const added: ExamResult[] = [];
    let changed = false;
    for (const run of doc.runs) {
      if (doc.results.some(x => x.id === run.id)) continue;
      const owner = this.employees.get(run.employee);
      if (!owner) continue;
      if (doc.runs.some(prior => prior.id < run.id && prior.employee === run.employee && prior.skill === run.skill && !doc.results.some(result => result.id === prior.id))) continue;
      const tasks = this.examTasks(run);
      const pending = tasks.find(k => k.status !== "done" && k.status !== "blocked");
      if (pending) {
        if (!owner.busy && !owner.holdsTask(pending.id)) this.launch(pending);
        continue;
      }
      if (tasks.some(k => k.limitWaitUntil)) continue;
      const cases = tasks.map((task, i) => {
        const check = task.method?.checks.at(-1) ?? { score: 0, passed: false };
        const artifact = this.artifact(task);
        const valid = task.status === "done" && artifact && task.method?.checks.at(-1)?.outputHash === artifact.hash;
        const result = gradeCase(run.cases[i], artifact?.text ?? "", valid ? check : { score: 0, passed: false });
        return { id: run.cases[i].id, task: task.id, ...result };
      });
      const score = Math.round(cases.reduce((sum, c) => sum + c.score, 0) / cases.length * 100) / 100;
      const result = { id: run.id, ts: Date.now(), employee: run.employee, skill: run.skill, score, passed: cases.every(c => c.passed), cases };
      doc.results.push(result);
      added.push(result);
      changed = true;
    }
    const batches = [...new Set(doc.runs.flatMap(run => run.batch ?? []))];
    for (const id of batches) {
      if (doc.regressions.some(r => r.id === id)) continue;
      const runs = doc.runs.filter(run => run.batch === id);
      if (!runs.every(run => !this.employees.has(run.employee) || doc.results.some(result => result.id === run.id))) continue;
      const lower = runs.flatMap(run => {
        const after = doc.results.find(result => result.id === run.id)?.score;
        return after !== undefined && run.previous !== undefined && after < run.previous ? [{ employee: run.employee, before: run.previous, after }] : [];
      });
      doc.regressions.push({ id, skill: runs[0].skill, lower });
      changed = true;
    }
    if (changed) this.save(doc);
    return added;
  }
  training(employee: Employee) { return (employee.cfg.officeSkills ?? []).filter(skill => this.cases(skill).length && this.library().some(s => s.name === skill && s.criteria.length)); }
  examDecision(employee: Employee, approve: boolean, note?: string) {
    const doc = this.load(), skills = this.training(employee);
    if (!skills.length) return false;
    if (approve) return employee.cfg.trainee && skills.every(skill => doc.results.filter(r => r.employee === employee.cfg.id && r.skill === skill).at(-1)?.passed)
      && !doc.runs.some(run => run.employee === employee.cfg.id && !doc.results.some(r => r.id === run.id));
    for (const skill of skills) {
      const tasks = this.startExam(employee, skill);
      if (tasks?.length) this.lesson(employee, note, tasks[0]);
    }
    return true;
  }
}

export function skillChanges(before: string | undefined, after: string) {
  const a = splitMarkdown(before ?? "").sections, b = splitMarkdown(after).sections;
  return [...new Set([...a.keys(), ...b.keys()])].filter(key => a.get(key) !== b.get(key)).map(name => ({ name, before: (a.get(name) ?? "").slice(0, 600), after: (b.get(name) ?? "").slice(0, 600) }));
}
