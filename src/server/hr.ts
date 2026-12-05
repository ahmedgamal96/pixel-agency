import type { Task } from "./board.js";

// The HR department's data: how the team is doing (from the board), and proposals HR makes for Ahmed to decide.
// Pure: the office (index.ts) keeps proposals in hr.json and applies an approved one through its own hire / edit / fire code.

export interface MemberStats { id: string; name: string; department?: string; done: number; review: number; blocked: number; open: number; limitParks: number; lastActive: number }

export type ProposalKind = "hire" | "edit" | "retire";
export interface HireSpec { name: string; role: string; department: string; prompt: string; model?: string; fallbackModel?: string; permissionMode: "default" | "plan" | "acceptEdits" }
export interface Proposal {
  id: number; kind: ProposalKind; by: string; reason: string; status: "pending" | "approved" | "rejected";
  created: number; decided?: number; result?: string; hire?: HireSpec; target?: string; prompt?: string;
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

// What HR may propose. Fields are copied one by one, so nothing else (integrations, chrome, manager, hr) can ride along.
export function validateProposal(p: unknown, ctx: { employeeIds: string[]; headcount: number; max: number; pending: Proposal[]; hrId?: string }):
  { ok: true; value: Omit<Proposal, "id" | "status" | "created"> } | { ok: false; error: string } {
  const x = (p ?? {}) as Record<string, unknown>;
  const kind = x.kind, by = str(x.by, 60), reason = str(x.reason, 2000);
  if (kind !== "hire" && kind !== "edit" && kind !== "retire") return { ok: false, error: "kind must be hire, edit or retire" };
  if (!reason) return { ok: false, error: "a reason is required" };
  if (kind === "hire") {
    const h = (x.hire ?? {}) as Record<string, unknown>;
    const spec = { name: str(h.name, 60), role: str(h.role, 80), department: str(h.department, 40), prompt: str(h.prompt, 8000) };
    for (const [k, v] of Object.entries(spec)) if (!v) return { ok: false, error: `hire.${k} is required` };
    for (const k of ["name", "role", "department", "model", "fallbackModel"]) if (typeof h[k] === "string" && /[\r\n\u2028\u2029]/.test(h[k] as string)) return { ok: false, error: `hire.${k} must be one line` };
    const mode = h.permissionMode === undefined || h.permissionMode === "" ? "default" : h.permissionMode;
    if (!PERMS.includes(mode as (typeof PERMS)[number])) return { ok: false, error: `permissionMode must be one of ${PERMS.join(", ")}` };
    const pendingHires = ctx.pending.filter((q) => q.status === "pending" && q.kind === "hire");
    if (ctx.headcount + pendingHires.length >= ctx.max) return { ok: false, error: `the team is at its cap of ${ctx.max} employees (pending hires count)` };
    if (pendingHires.some((q) => q.hire?.role.toLowerCase() === spec.role.toLowerCase())) return { ok: false, error: `a hire for "${spec.role}" is already waiting for a decision` };
    const model = str(h.model, 120), fallbackModel = str(h.fallbackModel, 120);
    return { ok: true, value: { kind, by, reason, hire: { ...spec, permissionMode: mode as HireSpec["permissionMode"], ...(model ? { model } : {}), ...(fallbackModel ? { fallbackModel } : {}) } } };
  }
  const target = str(x.target, 60);
  if (!ctx.employeeIds.includes(target)) return { ok: false, error: `unknown employee: ${target || "-"}` };
  if (ctx.hrId && target === ctx.hrId) return { ok: false, error: "HR cannot propose changes to itself" };
  if (kind === "edit") {
    const prompt = str(x.prompt, 8000);
    if (!prompt) return { ok: false, error: "an edit needs the new instructions (prompt)" };
    return { ok: true, value: { kind, by, reason, target, prompt } };
  }
  return { ok: true, value: { kind, by, reason, target } };
}
