import type { Task } from "../server/board.js";
import type { Quota, Window } from "../server/quota.js";
import type { Proposal, HireSpec, ScheduleSpec, Change } from "../server/org.js";
import type { Capability } from "../server/capabilities.js";
import type { Action } from "../server/approvals.js";

// What the bot says. Pure: boards, quotas and clocks come in, text and button payloads go out. The bot has one reader
// (Ahmed), so the Arabic texts live here instead of in locales/.

export interface Member { id: string; name: string; department?: string | null; role?: string; model?: string | null; capabilities?: string[]; founder?: boolean; manager?: boolean; status?: string }
export interface BoardView { tasks: Task[] }
export interface Button { text: string; data: string }

export const ALREADY_CLOSED = "المهمة دي اتقفلت خلاص، مفيش حاجة اتغيرت.";
export const APPROVED = "✅ اتوافق عليها";
export const REJECTED = "❌ اترفضت";

const STATUS: Record<string, string> = { todo: "مستنية", doing: "شغالة", review: "مستنية موافقتك", blocked: "واقفة", done: "خلصت" };
const hhmm = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
const nameOf = (employees: Member[], id: string) => employees.find((e) => e.id === id)?.name ?? id;
const lastNote = (k: Task) => k.notes[k.notes.length - 1]?.text.replace(/\s+/g, " ").slice(0, 300) ?? "";
export const taskLine = (k: Task, employees: Member[]) => `#${k.id} ${k.title} — ${nameOf(employees, k.owner)} (${STATUS[k.status]})`;

export function statusReport(board: BoardView, quota: Quota, employees: Member[]): string {
  const out = [`📋 المكتب فيه ${employees.length} موظف`];
  for (const state of ["doing", "todo", "review", "blocked", "done"] as const) {
    const tasks = board.tasks.filter((k) => k.status === state).sort((a, b) => b.updated - a.updated);
    out.push(`• ${STATUS[state]}: ${tasks.length}`);
    for (const task of tasks.slice(0, 2)) out.push(`  ${taskLine(task, employees)}`);
  }
  return [...out, "", "القائمة: /tasks · الفريق: /employees · الموافقات: /approvals", "", "📊 الاستهلاك:", ...usageLines(quota)].join("\n");
}

export function taskDetail(task: Task, employees: Member[]): { text: string; buttons: Button[] } {
  if (task.status === "review") return reviewCard(task, nameOf(employees, task.owner));
  const buttons: Button[] = [];
  if (task.status === "todo" || task.status === "blocked") buttons.push({ text: "▶️ ابدأ", data: `ts:${task.id}` });
  if (task.status === "doing") buttons.push({ text: "⏹ وقف", data: `tx:${task.id}` });
  return { text: [taskLine(task, employees), task.detail.slice(0, 2600), lastNote(task)].filter(Boolean).join("\n\n"), buttons };
}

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

export type CallbackAct = "ap" | "rj" | "sb" | "oa" | "or" | "ga" | "gr" | "xa" | "xr" | "xs" | "ts" | "tx";
// ap / rj / sb: a task in review (approve, reject, send back); oa / or: one founder proposal; ga / gr: a whole team (its group);
// xa / xr / xs: a request through the approval gate (approve, reject, send back)
export const parseCallback = (data: string): { act: CallbackAct; id: number; ref?: string } | null => {
  const m = /^(ap|rj|sb|oa|or|ga|gr|xa|xr|xs|ts|tx):(\d+)(?::([a-f0-9]{24}))?$/.exec(data ?? "");
  return m ? { act: m[1] as CallbackAct, id: Number(m[2]), ...(m[3] ? { ref: m[3] } : {}) } : null;
};

const DAY_AR: Record<string, string> = { sat: "سبت", sun: "حد", mon: "اتنين", tue: "تلات", wed: "أربع", thu: "خميس", fri: "جمعة" };
// "weekly thu 11:00" → "كل خميس 11:00"; "daily 09:00" → "كل يوم 09:00"; "weekdays 09:00" → "أيام الشغل (الحد–الخميس) 09:00"
export function whenWords(when: string): string {
  const m = /^\s*(daily|weekdays|weekly\s+([a-z]{3}))\s+(\d{1,2}):(\d{2})\s*$/i.exec(when ?? "");
  if (!m) return when;
  const at = `${m[3].padStart(2, "0")}:${m[4]}`, kind = m[1].toLowerCase();
  if (kind === "daily") return `كل يوم ${at}`;
  if (kind === "weekdays") return `أيام الشغل (الحد–الخميس) ${at}`;
  return `كل ${DAY_AR[m[2].toLowerCase()] ?? m[2]} ${at}`;
}
const capsWords = (ids: string[] | undefined, caps: Capability[]) => ids?.length ? ids.map((id) => caps.find((c) => c.id === id)?.title ?? id).join("، ") : "ولا حاجة";
const scheduleLines = (list: ScheduleSpec[] | undefined, pad = "") => (list ?? []).map((x) => `${pad}🗓 ${whenWords(x.when)} — ${x.title}${x.review ? " (مستنية موافقتك)" : ""}`);
const clip = (v: string, n = 400) => v.length > n ? `${v.slice(0, n)}…` : v;

function hireLines(h: HireSpec, caps: Capability[], pad = ""): string[] {
  return [
    `${pad}الوظيفة: ${h.role} — القسم: ${h.department}`,
    `${pad}الموديل: ${h.model ?? "الافتراضي"}${h.fallbackModel ? ` (البديل: ${h.fallbackModel})` : ""}`,
    `${pad}الصلاحيات: ${capsWords(h.capabilities, caps)}`,
    ...scheduleLines(h.schedules, pad),
  ];
}

// An edit: one line per field that changes, before → after (the instructions only as the new text).
function changeLines(c: Change, now: Member | undefined, caps: Capability[]): string[] {
  const out: string[] = [];
  const arrow = (label: string, before: string | undefined | null, after: string) => out.push(`${label}: ${before || "—"} → ${after}`);
  if (c.role !== undefined) arrow("الوظيفة", now?.role, c.role);
  if (c.department !== undefined) arrow("القسم", now?.department, c.department);
  if (c.model !== undefined) arrow("الموديل", now?.model, c.model);
  if (c.fallbackModel !== undefined) out.push(`الموديل البديل: → ${c.fallbackModel || "مفيش"}`);
  if (c.capabilities !== undefined) arrow("الصلاحيات", capsWords(now?.capabilities, caps), capsWords(c.capabilities, caps));
  if (c.schedules !== undefined) out.push(c.schedules.length ? "المواعيد الجديدة (بدل القديمة):" : "المواعيد: هتتلغي كلها", ...scheduleLines(c.schedules, "  "));
  if (c.prompt !== undefined) out.push("", `التعليمات الجديدة: ${clip(c.prompt)}`);
  return out;
}

// One founder proposal for Ahmed: what, for whom, the founder's reason, and what exactly changes.
export function proposalCard(p: Proposal, names: Member[], caps: Capability[] = []): { text: string; buttons: Button[] } {
  const who = nameOf(names, p.by), target = nameOf(names, p.target ?? "");
  const head = p.kind === "hire" ? "تعيين موظف جديد" : p.kind === "edit" ? `تعديل ${target}` : p.kind === "retire" ? `إنهاء خدمة ${target}` : `تعيين ${target} مدير`;
  const lines = [`🧑‍💼 ${p.delegated ? "اقتراح التوظيف" : "اقتراح المؤسِّس"} #${p.id} من ${who}: ${head}`];
  if (p.kind === "hire" && p.hire) lines.push(`الاسم: ${p.hire.name}`, ...hireLines(p.hire, caps));
  if (p.kind === "edit" && p.change) lines.push(...changeLines(p.change, names.find((m) => m.id === p.target), caps));
  lines.push("", `السبب: ${p.reason}`);
  if (p.kind === "hire" && p.hire?.prompt) lines.push("", `التعليمات: ${clip(p.hire.prompt)}`);
  return { text: lines.join("\n"), buttons: [{ text: "✅ موافق", data: `oa:${p.id}` }, { text: "❌ رفض", data: `or:${p.id}` }] };
}

// A team the founder proposed in one go: the reason once, then every hire. Approve all / reject all; each hire also has its own card.
export function teamCard(group: Proposal[], caps: Capability[]): { text: string; buttons: Button[] } {
  const g = group[0]?.group ?? 0;
  const proposer = group[0]?.delegated ? "مسؤول التوظيف" : "المؤسِّس";
  const lines = [`👥 فريق مقترح من ${proposer} (${group.length} ${group.length > 2 && group.length < 11 ? "موظفين" : "موظف"})`, "", `السبب: ${group[0]?.reason ?? ""}`];
  group.forEach((p, i) => {
    if (!p.hire) return;
    lines.push("", `${i + 1}. ${p.hire.name} (#${p.id})`, ...hireLines(p.hire, caps, "   "));
  });
  lines.push("", "تقدر توافق على الكل مرة واحدة، أو ترفض واحد بس من الكارت بتاعه.");
  return { text: lines.join("\n"), buttons: [{ text: "✅ وافق على الكل", data: `ga:${g}` }, { text: "❌ ارفض الكل", data: `gr:${g}` }] };
}

// A request through the approval gate: who asks, for what (the capability's title), what exactly goes out, and when.
const dayTime = (ms: number) => { const d = new Date(ms); return `${d.getDate()}/${d.getMonth() + 1} ${hhmm(ms)}`; };
// The card for a request. Ahmed approves exactly what runs, so the whole text is shown: on the card when it fits, else in
// parts sent before it (Telegram takes 4096 characters a message).
const CARD_TEXT = 3000, PART = 3500;
export function actionCard(a: Action, employeeName: string, caps: Capability[] = []): { text: string; buttons: Button[]; parts: string[] } {
  const what = a.kind === "manual" ? "طلب موافقة" : caps.find((c) => c.id === a.capability)?.title ?? a.capability;
  const lines = [`🔐 طلب #${a.id} من ${employeeName} — ${what}`, "", a.summary];
  if (a.account) {
    const [page, instagram] = a.account.split(":");
    lines.push(`حساب Meta — Facebook: ${page}${instagram ? ` · Instagram: ${instagram}` : ""}`);
  }
  if (a.at) lines.push(`🕒 الميعاد: ${dayTime(a.at)}`);
  const n = a.preview.images.length;
  if (n) lines.push(`🖼 ${n} صورة (فوق)`);
  const parts: string[] = [];
  if (a.preview.text.length <= CARD_TEXT) { if (a.preview.text) lines.push("", a.preview.text); }
  else {
    let start = 0;
    while (start < a.preview.text.length) {
      let end = Math.min(start + PART, a.preview.text.length);
      const lastUnit = a.preview.text.charCodeAt(end - 1);
      if (end < a.preview.text.length && lastUnit >= 0xd800 && lastUnit <= 0xdbff) end--;
      parts.push(a.preview.text.slice(start, end));
      start = end;
    }
    lines.push("", `📝 النص كامل في ${parts.length} رسايل فوق`);
  }
  const id = a.approvalRef ? `${a.id}:${a.approvalRef}` : String(a.id);
  return { text: lines.join("\n"), parts, buttons: [{ text: "✅ موافق", data: `xa:${id}` }, { text: "❌ رفض", data: `xr:${id}` }, { text: "✏️ رجّعه بتعديل", data: `xs:${id}` }] };
}
export function actionOutcome(a: Action): string | undefined {
  if (a.status === "done") return `✅ الطلب #${a.id} اتنفذ: ${a.summary}${a.result?.text ? `\n${a.result.text}` : ""}${a.result?.links.length ? `\n${a.result.links.join("\n")}` : ""}`;
  if (a.status === "failed") {
    const links = Object.values(a.progress ?? {}).flatMap((step) => step && typeof step === "object" && "url" in step && typeof step.url === "string" ? [step.url] : []);
    return `⚠️ الطلب #${a.id}: ${a.error ?? "التنفيذ فشل"}${a.retry && a.tries < 3 ? " (هيتجرب تاني لوحده)" : ""}${links.length ? `\nاللي اتنشر بالفعل:\n${links.join("\n")}` : ""}`;
  }
  return undefined;
}
