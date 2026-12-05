import type { Task } from "../server/board.js";
import type { Quota, Window } from "../server/quota.js";
import type { Proposal } from "../server/org.js";

// What the bot says. Pure: boards, quotas and clocks come in, text and button payloads go out. The bot has one reader
// (Ahmed), so the Arabic texts live here instead of in locales/.

export interface Member { id: string; name: string; department?: string | null }
export interface BoardView { tasks: Task[] }
export interface Button { text: string; data: string }

export const ALREADY_CLOSED = "المهمة دي اتقفلت خلاص، مفيش حاجة اتغيرت.";
export const APPROVED = "✅ اتوافق عليها";
export const REJECTED = "❌ اترفضت";

const STATUS: Record<string, string> = { todo: "مستنية", doing: "شغالة", review: "مستنية موافقتك", blocked: "واقفة", done: "خلصت" };
const hhmm = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
const nameOf = (employees: Member[], id: string) => employees.find((e) => e.id === id)?.name ?? id;
const lastNote = (k: Task) => k.notes[k.notes.length - 1]?.text.replace(/\s+/g, " ").slice(0, 300) ?? "";

function windowLine(label: string, w: Window | null | undefined): string | undefined {
  if (!w) return undefined;
  return `${label}: ${Math.round(w.pct)}%${w.resetsAt > 0 ? ` (يتجدد ${hhmm(w.resetsAt)})` : ""}`;
}

export function usageLines(quota: Quota): string[] {
  const lines = [
    windowLine("Claude (5 ساعات)", quota.claude?.fiveHour), windowLine("Claude (أسبوع)", quota.claude?.week),
    windowLine("Codex", quota.codex?.primary), windowLine("Codex (أسبوع)", quota.codex?.secondary),
  ].filter((x): x is string => !!x);
  return lines.length ? lines : ["لسه مفيش أرقام استهلاك."];
}

export function morningReport(board: BoardView, quota: Quota, employees: Member[]): string {
  const out = ["☀️ صباح الخير، ده شغل النهارده:", ""];
  const depts = [...new Set(employees.map((e) => e.department || ""))];
  for (const d of depts) {
    const people = employees.filter((e) => (e.department || "") === d)
      .map((e) => ({ e, open: board.tasks.filter((k) => k.owner === e.id && (k.status === "todo" || k.status === "doing")) }))
      .filter((x) => x.open.length);
    if (!people.length) continue;
    if (d) out.push(`🏢 ${d}`);
    for (const { e, open } of people) {
      out.push(`👤 ${e.name}`);
      for (const k of open) out.push(`  • #${k.id} ${k.title} (${STATUS[k.status]})`);
    }
  }
  if (out.length === 2) out.push("مفيش مهام مفتوحة.");
  out.push("", "📊 الاستهلاك:", ...usageLines(quota));
  return out.join("\n");
}

export function eveningReport(board: BoardView, quota: Quota, employees: Member[], since: number): string {
  const moved = board.tasks.filter((k) => k.updated >= since && (k.status === "done" || k.status === "review" || k.status === "blocked"));
  const out = ["🌙 تقرير آخر اليوم:", ""];
  for (const st of ["done", "review", "blocked"] as const) {
    const list = moved.filter((k) => k.status === st);
    if (!list.length) continue;
    out.push(`${st === "done" ? "✅" : st === "review" ? "👀" : "⚠️"} ${STATUS[st]}:`);
    for (const k of list) out.push(`  • #${k.id} ${k.title} (${nameOf(employees, k.owner)})`);
  }
  if (out.length === 2) out.push("مفيش مهام اتحركت النهارده.");
  out.push("", "📊 الاستهلاك:", ...usageLines(quota));
  return out.join("\n");
}

export function reviewCard(task: Task, ownerName: string): { text: string; buttons: Button[] } {
  const note = lastNote(task);
  return {
    text: `👀 مهمة #${task.id} «${task.title}» من ${ownerName} مستنية موافقتك.${note ? `\n\n${note}` : ""}`,
    buttons: [
      { text: "✅ موافق", data: `ap:${task.id}` },
      { text: "❌ رفض", data: `rj:${task.id}` },
      { text: "✏️ رجعها بتعديل", data: `sb:${task.id}` },
    ],
  };
}

export function problemCard(task: Task | null, quota: Quota): string {
  if (!task) return ["⚠️ في مشكلة في المكتب.", "", "📊 الاستهلاك:", ...usageLines(quota)].join("\n");
  const note = lastNote(task);
  return `⚠️ مهمة #${task.id} «${task.title}» واقفة.${note ? `\n${note}` : ""}${task.limitWaitUntil ? `\nهتبدأ تاني لوحدها الساعة ${hhmm(task.limitWaitUntil)}.` : ""}`;
}

export type CallbackAct = "ap" | "rj" | "sb" | "ha" | "hx";
// ap / rj / sb: a task in review (approve, reject, send back); ha / hx: an HR proposal (approve, reject)
export const parseCallback = (data: string): { act: CallbackAct; id: number } | null => {
  const m = /^(ap|rj|sb|ha|hx):(\d+)$/.exec(data ?? "");
  return m ? { act: m[1] as CallbackAct, id: Number(m[2]) } : null;
};

// An HR proposal for Ahmed: what, for whom, HR's reason, and for a hire the start of the instructions.
export function proposalCard(p: Proposal, names: Member[]): { text: string; buttons: Button[] } {
  const who = nameOf(names, p.by), target = nameOf(names, p.target ?? "");
  const head = p.kind === "hire" ? "تعيين موظف جديد" : p.kind === "edit" ? `تعديل تعليمات ${target}` : `إنهاء خدمة ${target}`;
  const lines = [`🧑‍💼 اقتراح HR #${p.id} من ${who}: ${head}`];
  if (p.kind === "hire" && p.hire) lines.push(`الاسم: ${p.hire.name}`, `الوظيفة: ${p.hire.role} — القسم: ${p.hire.department}`);
  lines.push("", `السبب: ${p.reason}`);
  const prompt = p.kind === "hire" ? p.hire?.prompt : p.kind === "edit" ? p.change?.prompt : undefined;
  if (prompt) lines.push("", `التعليمات${p.kind === "edit" ? " الجديدة" : ""}: ${prompt.slice(0, 400)}${prompt.length > 400 ? "…" : ""}`);
  return { text: lines.join("\n"), buttons: [{ text: "✅ موافق", data: `ha:${p.id}` }, { text: "❌ رفض", data: `hx:${p.id}` }] };
}
