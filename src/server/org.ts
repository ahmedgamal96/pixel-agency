import type { Task } from "./board.js";
import type { Capability } from "./capabilities.js";
import { parseWhen } from "./schedules.js";

// The HR department's data: how the team is doing (from the board), and proposals HR makes for Ahmed to decide.
// Pure: the office (index.ts) keeps proposals in hr.json and applies an approved one through its own hire / edit / fire code.

export interface MemberStats { id: string; name: string; department?: string; done: number; review: number; blocked: number; open: number; limitParks: number; lastActive: number }

export type ProposalKind = "hire" | "edit" | "retire" | "appoint_manager";
export interface ScheduleSpec { when: string; title: string; detail: string; review: boolean }
export interface HireSpec {
  name: string; role: string; department: string; prompt: string; model?: string; fallbackModel?: string;
  permissionMode: "default" | "plan" | "acceptEdits"; capabilities: string[]; schedules: ScheduleSpec[];
}
export type Change = Partial<Pick<HireSpec, "role" | "department" | "prompt" | "model" | "fallbackModel" | "capabilities" | "schedules">>;
export interface Proposal {
  id: number; kind: ProposalKind; by: string; reason: string; status: "pending" | "approved" | "rejected";
  created: number; decided?: number; result?: string; group?: number; hire?: HireSpec; target?: string; change?: Change;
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

type Ctx = { employeeIds: string[]; headcount: number; max: number; pending: Proposal[]; founderId?: string; capabilities: Capability[]; knownModel?: (m: string) => boolean };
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

// What the founder may propose. Fields are copied one by one, so nothing else (manager, founder, permission mode on an edit) can ride along.
export function validateProposal(p: unknown, ctx: Ctx): { ok: true; value: Omit<Proposal, "id" | "status" | "created"> } | Err {
  const x = (p ?? {}) as Record<string, unknown>;
  const kind = x.kind, by = str(x.by, 60), reason = str(x.reason, 2000);
  const group = Number.isInteger(x.group) ? { group: x.group as number } : {};
  if (kind !== "hire" && kind !== "edit" && kind !== "retire" && kind !== "appoint_manager") return { ok: false, error: "kind must be hire, edit, retire or appoint_manager" };
  if (!reason) return { ok: false, error: "a reason is required" };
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
    const pendingHires = ctx.pending.filter((q) => q.status === "pending" && q.kind === "hire");
    if (ctx.headcount + pendingHires.length >= ctx.max) return { ok: false, error: `the team is at its cap of ${ctx.max} employees (pending hires count)` };
    if (pendingHires.some((q) => q.hire?.role.toLowerCase() === spec.role.toLowerCase())) return { ok: false, error: `a hire for "${spec.role}" is already waiting for a decision` };
    const model = str(h.model, 120), fallbackModel = str(h.fallbackModel, 120);
    for (const m of [model, fallbackModel]) if (m && ctx.knownModel && !ctx.knownModel(m)) return { ok: false, error: `unknown model: ${m}` };
    return { ok: true, value: { kind, by, reason, ...group, hire: { ...spec, permissionMode: mode as HireSpec["permissionMode"], capabilities, schedules, ...(model ? { model } : {}), ...(fallbackModel ? { fallbackModel } : {}) } } };
  }
  const target = str(x.target, 60);
  if (!ctx.employeeIds.includes(target)) return { ok: false, error: `unknown employee: ${target || "-"}` };
  if (ctx.founderId && target === ctx.founderId) return { ok: false, error: "the founder cannot propose changes to itself" };
  if (kind === "edit") {
    const c = (x.change ?? {}) as Record<string, unknown>;
    for (const k of Object.keys(c)) if (!["role", "department", "prompt", "model", "fallbackModel", "capabilities", "schedules"].includes(k)) return { ok: false, error: `an edit cannot change ${k}` };
    for (const k of ["role", "department", "model", "fallbackModel"]) if (oneLine(c[k])) return { ok: false, error: `change.${k} must be one line` };
    const change: Change = {};
    for (const [k, max] of [["role", 80], ["department", 40], ["prompt", 20000], ["model", 120], ["fallbackModel", 120]] as const) { const v = str(c[k], max); if (v) change[k] = v; }
    for (const m of [change.model, change.fallbackModel]) if (m && ctx.knownModel && !ctx.knownModel(m)) return { ok: false, error: `unknown model: ${m}` };
    if (c.capabilities !== undefined) { const caps = checkCaps(c.capabilities, ctx.capabilities); if (isErr(caps)) return caps; change.capabilities = caps; }
    if (c.schedules !== undefined) { const sc = checkSchedules(c.schedules); if (isErr(sc)) return sc; change.schedules = sc; }
    if (!Object.keys(change).length) return { ok: false, error: "an edit needs at least one change" };
    return { ok: true, value: { kind, by, reason, ...group, target, change } };
  }
  return { ok: true, value: { kind, by, reason, ...group, target } };
}
