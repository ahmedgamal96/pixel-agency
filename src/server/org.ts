import type { Task } from "./board.js";
import type { Capability } from "./capabilities.js";
import { parseWhen } from "./schedules.js";
import { lintSkill, parseSkill, qualityId } from "./skills-lib.js";
import type { ExamCase } from "./exams.js";
import { isRestrictedFlag, normalizeSource, remoteAllowed, sourceKey, type RemoteSkill, type SkillSource } from "./skill-sources.js";
import { cleanAdaptation } from "./skill-scout.js";
import type { Flag } from "./skills.js";
import { validateClientDraft, type ClientDraft } from "./clients.js";

// The HR department's data: how the team is doing (from the board), and proposals HR makes for Ahmed to decide.
// Pure: the office (index.ts) keeps proposals in hr.json and applies an approved one through its own hire / edit / fire code.

export interface MemberStats { id: string; name: string; department?: string; done: number; review: number; blocked: number; open: number; limitParks: number; lastActive: number }

export type ProposalKind = "hire" | "edit" | "retire" | "appoint_manager" | "skill" | "exam" | "retrain" | "skill_import" | "skill_update" | "skill_source" | "client" | "client_prefs";
export interface ScheduleSpec { when: string; title: string; detail: string; review: boolean }
export interface HireSpec {
  name: string; role: string; department: string; prompt: string; model?: string; fallbackModel?: string;
  permissionMode: "default" | "plan" | "acceptEdits"; capabilities: string[]; schedules: ScheduleSpec[]; skills?: string[]; clients?: string[];
}
export type Change = Partial<Pick<HireSpec, "role" | "department" | "prompt" | "model" | "fallbackModel" | "capabilities" | "schedules" | "skills" | "clients">>;
export interface SkillProposal { name: string; content: string; absorbs?: Array<{ employee: string; ts: number }>; before?: string; baseHash?: string }
export interface ScoutProposal {
  name: string; source: RemoteSkill; adapted: string; assign: string[]; cases?: ExamCase[]; flags: Flag[]; scripts: string[];
  matched: string[]; baseHash?: string; conflicts?: string[]; changes?: { heading: string; before: string; after: string }[];
}
export interface Proposal {
  id: number; kind: ProposalKind; by: string; reason: string; status: "pending" | "approved" | "rejected";
  created: number; decided?: number; result?: string; group?: number; hire?: HireSpec; target?: string; change?: Change;
  skill?: SkillProposal;
  exam?: { skill: string; cases: ExamCase[] };
  retrain?: { skill: string };
  client?: ClientDraft & { hires?: HireSpec[] };
  clientPrefs?: { id: string; text: string };
  scouting?: ScoutProposal;
  skillSource?: SkillSource;
  delegated?: true; // The office re-checks delegated authority when the owner decides.
}

const DAY = 86400e3;
const DEFAULT_PARK = (text: string) => /Both plans are used up/i.test(text);

// Counts over the board tasks updated within `days`. `open` = todo + doing; `limitParks` = tasks parked on a used-up plan in the
// window (`isParkNote` tells the park note, which is in the office's language); `unowned` = open tasks of someone not on the team.
export function teamStats(tasks: Task[], members: Array<{ id: string; name: string; department?: string; lastActivity: number }>, now: number, days = 7, isParkNote: (text: string) => boolean = DEFAULT_PARK): { members: MemberStats[]; unowned: number } {
  const since = now - days * DAY;
  const recent = tasks.filter((k) => k.updated >= since);
  const ids = new Set(members.map((m) => m.id));
  const out = members.map((m): MemberStats => {
    const own = recent.filter((k) => k.owner === m.id);
    const n = (s: string) => own.filter((k) => k.status === s).length;
    return {
      id: m.id, name: m.name, ...(m.department ? { department: m.department } : {}),
      done: n("done"), review: n("review"), blocked: n("blocked"), open: n("todo") + n("doing"),
      limitParks: own.filter((k) => k.notes.some((x) => x.ts >= since && x.by === "system" && isParkNote(x.text))).length,
      lastActive: m.lastActivity,
    };
  });
  const unowned = recent.filter((k) => !ids.has(k.owner) && (k.status === "todo" || k.status === "doing")).length;
  return { members: out, unowned };
}

const PERMS = ["default", "plan", "acceptEdits"] as const;
const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const oneLine = (v: unknown) => typeof v === "string" && /[\r\n\u2028\u2029]/.test(v);

type Ctx = { employeeIds: string[]; headcount: number; max: number; pending: Proposal[]; founderId?: string; capabilities: Capability[]; knownModel?: (m: string) => boolean; knownSkill?: (m: string) => boolean; sketchedSkill?: (m: string) => boolean; sources?: SkillSource[]; knownSource?: (r: RemoteSkill) => boolean; knownClient?: (id: string) => boolean; clientFolder?: (folder: string) => string };
type Err = { ok: false; error: string };

// Capability ids: each one in the catalogue and available now (Ahmed sees them by title on the card).
function checkCaps(v: unknown, caps: Capability[]): string[] | Err {
  if (v === undefined) return [];
  if (!Array.isArray(v)) return { ok: false, error: "capabilities must be a list of ids" };
  const out: string[] = [];
  for (const id of v) {
    const c = caps.find((x) => x.id === id);
    if (!c) return { ok: false, error: `unknown capability: ${String(id)}` };
    if (!c.available) return { ok: false, error: `capability ${c.id} is not available: ${c.why ?? "not set up"}` };
    if (!out.includes(c.id)) out.push(c.id);
  }
  return out;
}
function checkSchedules(v: unknown): ScheduleSpec[] | Err {
  if (v === undefined) return [];
  if (!Array.isArray(v)) return { ok: false, error: "schedules must be a list" };
  const out: ScheduleSpec[] = [];
  for (const raw of v.slice(0, 20)) {
    const x = (raw ?? {}) as Record<string, unknown>;
    const s = { when: str(x.when, 40), title: str(x.title, 160), detail: str(x.detail, 4000), review: x.review !== false };
    if (!parseWhen(s.when)) return { ok: false, error: `schedule "${s.title || "-"}": "${s.when}" is not like "daily 09:00", "weekdays 09:00" or "weekly thu 11:00"` };
    if (!s.title) return { ok: false, error: "every schedule needs a title" };
    if (oneLine(x.title)) return { ok: false, error: "a schedule title must be one line" };
    out.push(s);
  }
  return out;
}
const isErr = (x: unknown): x is Err => !!x && typeof x === "object" && (x as Err).ok === false;
function checkSkills(value: unknown, ctx: Ctx): string[] | Err {
  if (!Array.isArray(value) || value.length > 30) return { ok: false, error: "skills must be a list of up to 30 office skill ids" };
  for (const id of value) if (!qualityId(id) || !ctx.knownSkill?.(id)) return { ok: false, error: `unknown office skill: ${String(id)}` };
  return [...new Set(value as string[])];
}

function checkExamCases(skill: string, values: unknown): ExamCase[] | Err {
  if (!Array.isArray(values) || !values.length || values.length > 12) return { ok: false, error: "supply 1–12 exam cases" };
  const cases: ExamCase[] = [];
  for (const c of values) {
    if (!qualityId(c?.id) || cases.some(x => x.id === c.id) || !str(c.title, 160) || oneLine(c.title) || !str(c.brief, 8000)
      || !Array.isArray(c.required) || c.required.length > 30 || c.required.some((r: unknown) => !str(r, 240) || oneLine(r))) {
      return { ok: false, error: "invalid exam case or duplicate id" };
    }
    cases.push({ skill, id: c.id, title: str(c.title, 160), brief: str(c.brief, 8000), required: c.required.map((r: string) => str(r, 240)) });
  }
  return cases;
}

// What the founder may propose. Fields are copied one by one, so nothing else (manager, founder, permission mode on an edit) can ride along.
export function validateProposal(p: unknown, ctx: Ctx): { ok: true; value: Omit<Proposal, "id" | "status" | "created"> } | Err {
  const x = (p ?? {}) as Record<string, unknown>;
  const kind = x.kind, by = str(x.by, 60), reason = str(x.reason, 2000);
  const group = Number.isInteger(x.group) ? { group: x.group as number } : {};
  if (!reason) return { ok: false, error: "a reason is required" };
  if (kind === "client" || kind === "client_prefs") {
    if (!ctx.founderId || by !== ctx.founderId) return { ok: false, error: "founder only" };
    if (kind === "client_prefs") {
      const p = x.clientPrefs as Proposal["clientPrefs"];
      if (!p || !ctx.knownClient?.(p.id) || !str(p.text, 4000)) return { ok: false, error: "client and preferences required" };
      return { ok: true, value: { kind, by, reason, clientPrefs: { id: p.id, text: str(p.text, 4000) } } };
    }
    try {
      const client = validateClientDraft(x.client) as NonNullable<Proposal["client"]>;
      const raw = x.client as { team?: { hire?: unknown[] }; hires?: unknown[] };
      const hires = raw.hires ?? raw.team?.hire;
      if (!ctx.clientFolder || client.team.some(e => !ctx.employeeIds.includes(e.employee))) throw Error("unknown client folder or employee");
      if (ctx.pending.some(p => p.status === "pending" && p.client?.folder === client.folder)) throw Error("client already has a pending proposal");
      const identity = ctx.clientFolder(client.folder);
      if (client.folderIdentity && client.folderIdentity !== identity) throw Error("client folder changed");
      client.folderIdentity = identity;
      if (hires !== undefined) {
        if (!Array.isArray(hires) || !hires.length || hires.length > 10) throw Error("invalid client hires");
        const valid = [];
        for (const draft of hires) {
          const result = validateProposal({ kind: "hire", by, reason, hire: draft }, { ...ctx, pending: [...ctx.pending, ...valid] });
          if (!result.ok) throw Error(result.error);
          valid.push({ ...result.value, id: -1, status: "pending" as const, created: 0 });
        }
        client.hires = valid.map(v => v.hire!);
      }
      return { ok: true, value: { kind, by, reason, client } };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
  }
  if (kind === "skill_source") {
    const skillSource = normalizeSource(x.skillSource);
    if (!ctx.founderId || by !== ctx.founderId || !skillSource) return { ok: false, error: "invalid founder skill source proposal" };
    if ((ctx.sources ?? []).some(s => sourceKey(s) === sourceKey(skillSource)) ||
      ctx.pending.some(p => p.status === "pending" && p.skillSource && sourceKey(p.skillSource) === sourceKey(skillSource))) {
      return { ok: false, error: "skill source already exists or is pending" };
    }
    return { ok: true, value: { kind, by, reason, skillSource } };
  }
  if (kind === "skill_import" || kind === "skill_update") {
    const s = x.scouting as ScoutProposal | undefined;
    if (!ctx.founderId || by !== ctx.founderId || !s || !qualityId(s.name) || !remoteAllowed(s.source, ctx.sources ?? []) ||
      typeof s.adapted !== "string" || s.adapted.length > 60_000) return { ok: false, error: "invalid skill or unapproved source/licence" };
    if (!Array.isArray(s.flags) || s.flags.some(f => !f || typeof f.flag !== "string" || typeof f.file !== "string" || isRestrictedFlag(f))) {
      return { ok: false, error: "blocked skill scan flag" };
    }
    if (!Array.isArray(s.scripts) || s.scripts.some(file => !s.source.files.some(([p]) => p === file))) return { ok: false, error: "invalid script list" };
    if (!Array.isArray(s.assign) || s.assign.length > 30 || s.assign.some(id => !ctx.employeeIds.includes(id))) return { ok: false, error: "unknown skill assignee" };
    if (kind === "skill_import" && (ctx.knownSkill?.(s.name) || ctx.knownSource?.(s.source))) return { ok: false, error: "skill already installed" };
    if (kind === "skill_update" && (!ctx.knownSkill?.(s.name) || !ctx.knownSource?.(s.source))) return { ok: false, error: "installed skill not found" };
    if (ctx.pending.some(p => p.status === "pending" && (p.skill?.name === s.name || p.scouting &&
      (p.scouting.name === s.name || sourceKey(p.scouting.source) === sourceKey(s.source))))) return { ok: false, error: "this skill already has a pending proposal" };
    let adapted: string;
    try { adapted = cleanAdaptation(s.adapted); }
    catch (error) { return { ok: false, error: (error as Error).message }; }
    const problems = lintSkill(adapted);
    if (parseSkill(adapted).name !== s.name) problems.push("frontmatter name must match the skill id");
    if (problems.length) return { ok: false, error: problems.join(" · ") };
    const cases = s.cases === undefined ? undefined : checkExamCases(s.name, s.cases);
    if (isErr(cases)) return cases;
    return { ok: true, value: { kind, by, reason, scouting: { ...s, adapted, assign: [...new Set(s.assign)], cases } } };
  }
  if (kind === "skill") {
    const s = (x.skill ?? {}) as Record<string, unknown>;
    if (!qualityId(s.name) || typeof s.content !== "string" || s.content.length > 60_000) return { ok: false, error: "a skill needs a valid name and SKILL.md" };
    const problems = lintSkill(s.content);
    if (parseSkill(s.content).name !== s.name) problems.push("frontmatter name must match the skill id");
    if (problems.length) return { ok: false, error: problems.join(" · ") };
    const absorbs = s.absorbs;
    if (absorbs !== undefined && (!Array.isArray(absorbs) || absorbs.length > 100 || absorbs.some(l => !ctx.employeeIds.includes(l?.employee) || !Number.isSafeInteger(l?.ts) || l.ts <= 0))) return { ok: false, error: "invalid lessons to absorb" };
    if (ctx.pending.some(p => p.status === "pending" && (p.skill?.name === s.name || p.scouting?.name === s.name))) return { ok: false, error: "this skill already has a pending proposal" };
    return { ok: true, value: { kind, by, reason, skill: { name: s.name, content: s.content, ...(absorbs ? { absorbs: absorbs.map(l => ({ employee: l.employee, ts: l.ts })) } : {}) } } };
  }
  if (kind === "exam") {
    const e = (x.exam ?? {}) as Record<string, unknown>;
    if (!qualityId(e.skill) || !(ctx.sketchedSkill?.(e.skill) ?? ctx.knownSkill?.(e.skill))) return { ok: false, error: "an exam needs an approved skill with quality criteria" };
    const cases = checkExamCases(e.skill, e.cases);
    if (isErr(cases)) return cases;
    return { ok: true, value: { kind, by, reason, exam: { skill: e.skill, cases } } };
  }
  if (kind !== "hire" && kind !== "edit" && kind !== "retire" && kind !== "appoint_manager" && kind !== "retrain") return { ok: false, error: "unknown proposal kind" };
  if (kind === "hire") {
    const h = (x.hire ?? {}) as Record<string, unknown>;
    const spec = { name: str(h.name, 60), role: str(h.role, 80), department: str(h.department, 40), prompt: str(h.prompt, 20000) };
    for (const [k, v] of Object.entries(spec)) if (!v) return { ok: false, error: `hire.${k} is required` };
    for (const k of ["name", "role", "department", "model", "fallbackModel"]) if (oneLine(h[k])) return { ok: false, error: `hire.${k} must be one line` };
    const mode = h.permissionMode === undefined || h.permissionMode === "" ? "default" : h.permissionMode;
    if (!PERMS.includes(mode as (typeof PERMS)[number])) return { ok: false, error: `permissionMode must be one of ${PERMS.join(", ")}` };
    const capabilities = checkCaps(h.capabilities, ctx.capabilities);
    if (isErr(capabilities)) return capabilities;
    const schedules = checkSchedules(h.schedules);
    if (isErr(schedules)) return schedules;
    const clients = h.clients === undefined ? undefined : h.clients;
    if (clients !== undefined && (!Array.isArray(clients) || clients.length > 40 || clients.some(id => typeof id !== "string" || !ctx.knownClient?.(id)))) return { ok: false, error: "unknown assigned client" };
    const skills = h.skills === undefined ? undefined : checkSkills(h.skills, ctx);
    if (isErr(skills)) return skills;
    const pendingHires = ctx.pending.filter((q) => q.status === "pending" && q.kind === "hire");
    if (ctx.headcount + pendingHires.length >= ctx.max) return { ok: false, error: `the team is at its cap of ${ctx.max} employees (pending hires count)` };
    if (pendingHires.some((q) => q.hire?.role.toLowerCase() === spec.role.toLowerCase())) return { ok: false, error: `a hire for "${spec.role}" is already waiting for a decision` };
    const model = str(h.model, 120), fallbackModel = str(h.fallbackModel, 120);
    for (const m of [model, fallbackModel]) if (m && ctx.knownModel && !ctx.knownModel(m)) return { ok: false, error: `unknown model: ${m}` };
    return { ok: true, value: { kind, by, reason, ...group, hire: { ...spec, permissionMode: mode as HireSpec["permissionMode"], capabilities, schedules, ...(skills ? { skills } : {}), ...(Array.isArray(clients) ? { clients: [...new Set(clients as string[])] } : {}), ...(model ? { model } : {}), ...(fallbackModel ? { fallbackModel } : {}) } } };
  }
  const target = str(x.target, 60);
  if (!ctx.employeeIds.includes(target)) return { ok: false, error: `unknown employee: ${target || "-"}` };
  if (ctx.founderId && target === ctx.founderId) return { ok: false, error: "the founder cannot propose changes to itself" };
  if (kind === "retrain") {
    const skill = (x.retrain as { skill?: unknown } | undefined)?.skill;
    if (!qualityId(skill) || !ctx.sketchedSkill?.(skill)) return { ok: false, error: "retraining needs an office skill with quality criteria" };
    if (ctx.pending.some(p => p.kind === "retrain" && p.target === target && p.retrain?.skill === skill)) return { ok: false, error: "retraining already awaits a decision" };
    return { ok: true, value: { kind, by, reason, target, retrain: { skill } } };
  }
  if (kind === "edit") {
    const c = (x.change ?? {}) as Record<string, unknown>;
    for (const k of Object.keys(c)) if (!["role", "department", "prompt", "model", "fallbackModel", "capabilities", "schedules", "skills"].includes(k)) return { ok: false, error: `an edit cannot change ${k}` };
    for (const k of ["role", "department", "model", "fallbackModel"]) if (oneLine(c[k])) return { ok: false, error: `change.${k} must be one line` };
    const change: Change = {};
    for (const [k, max] of [["role", 80], ["department", 40], ["prompt", 20000], ["model", 120], ["fallbackModel", 120]] as const) { const v = str(c[k], max); if (v) change[k] = v; }
    for (const m of [change.model, change.fallbackModel]) if (m && ctx.knownModel && !ctx.knownModel(m)) return { ok: false, error: `unknown model: ${m}` };
    if (c.capabilities !== undefined) { const caps = checkCaps(c.capabilities, ctx.capabilities); if (isErr(caps)) return caps; change.capabilities = caps; }
    if (c.schedules !== undefined) { const sc = checkSchedules(c.schedules); if (isErr(sc)) return sc; change.schedules = sc; }
    if (c.clients !== undefined) {
      if (!Array.isArray(c.clients) || c.clients.length > 40 || c.clients.some(id => typeof id !== "string" || !ctx.knownClient?.(id))) return { ok: false, error: "unknown assigned client" };
      change.clients = [...new Set(c.clients as string[])];
    }
    if (c.skills !== undefined) { const skills = checkSkills(c.skills, ctx); if (isErr(skills)) return skills; change.skills = skills; }
    if (!Object.keys(change).length) return { ok: false, error: "an edit needs at least one change" };
    return { ok: true, value: { kind, by, reason, ...group, target, change } };
  }
  return { ok: true, value: { kind, by, reason, ...group, target } };
}
