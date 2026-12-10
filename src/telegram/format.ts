import { remoteSkillUrl } from "../server/skill-sources.js";
import type { Task } from "../server/board.js";
import type { Quota, Window } from "../server/quota.js";
import type { Proposal, HireSpec, ScheduleSpec, Change } from "../server/org.js";
import type { Capability } from "../server/capabilities.js";
import type { Action } from "../server/approvals.js";
import type { ExamResult } from "../server/exams.js";
import type { QualityOffice, Regression } from "../server/quality-office.js";
import { skillChanges } from "../server/quality-office.js";

// What the bot says. Pure: boards, quotas and clocks come in, text and button payloads go out. The bot has one reader
// (Ahmed), so the Arabic texts live here instead of in locales/.

export interface Member { id: string; name: string; department?: string | null; role?: string; model?: string | null; capabilities?: string[]; founder?: boolean; manager?: boolean; status?: string; skills?: string[]; clients?: string[]; trainee?: boolean }
export interface BoardView { tasks: Task[] }
export interface Button { text: string; data: string }

export const ALREADY_CLOSED = "المهمة دي اتقفلت خلاص، مفيش حاجة اتغيرت.";
export const APPROVED = "✅ اتوافق عليها";
export const REJECTED = "❌ اترفضت";

const STATUS: Record<string, string> = { todo: "مستنية", doing: "شغالة", review: "مستنية موافقتك", blocked: "واقفة", done: "خلصت" };
const hhmm = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
const nameOf = (employees: Member[], id: string) => employees.find((e) => e.id === id)?.name ?? id;
const lastNote = (k: Task) => k.notes[k.notes.length - 1]?.text.replace(/\s+/g, " ").slice(0, 300) ?? "";
const clientTitle = (item: { client?: string; clientName?: string }) => item.client ? `العميل · ${item.clientName ?? item.client}\n` : "";
export const taskLine = (k: Task, employees: Member[]) => `${k.client ? `[${k.clientName ?? k.client}] ` : ""}#${k.id} ${k.title} — ${nameOf(employees, k.owner)} (${STATUS[k.status]})`;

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

function clientReport(tasks: Task[], employees: Member[]) {
  const clients = new Map<string, Task[]>();
  for (const task of tasks) {
    const key = task.clientName ?? task.client ?? "شغل المكتب";
    const current = clients.get(key) ?? [];
    current.push(task);
    clients.set(key, current);
  }
  return [...clients].flatMap(([name, rows]) => [`🏢 ${name}`, ...rows.map(task => "  • " + taskLine({ ...task, client: undefined }, employees))]).join("\n");
}
export function morningReport(board: BoardView, quota: Quota, employees: Member[]): string {
  const out = ["☀️ صباح الخير، ده شغل النهارده:", ""];
  const active = board.tasks.filter(k => k.status === "todo" || k.status === "doing");
  if (active.some(k => k.client)) return [...out, clientReport(active, employees), "", "📊 الاستهلاك:", ...usageLines(quota)].join("\n");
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
  if (moved.some(k => k.client)) return [...out, clientReport(moved, employees), "", "📊 الاستهلاك:", ...usageLines(quota)].join("\n");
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
  const check = task.method?.checks.at(-1);
  const method = [task.method?.output && `المخرج · ${task.method.output.split("/").at(-1)}`,
    check && `الفحص الذاتي · ${check.score}/100`, task.method?.noCriteria && "الفحص الذاتي اتخطّى عشان المهارة مفيهاش معايير.",
    task.method?.failed?.length && `لم يجتز الفحص الذاتي · المعايير ${task.method.failed.join("، ")}`,
  ].filter(Boolean).join("\n");
  return {
    text: `${clientTitle(task)}👀 مهمة #${task.id} «${task.title}» من ${ownerName} مستنية موافقتك.${method ? `\n${method}` : ""}${note ? `\n\n${note}` : ""}`,
    buttons: [
      { text: "✅ موافق", data: `ap:${task.id}` },
      { text: "❌ رفض", data: `rj:${task.id}` },
      { text: "✏️ رجعها بتعديل", data: `sb:${task.id}` },
    ],
  };
}

export const qualityHelp = ["/quality — تقرير جودة الشغل لآخر 7 أيام", "/exam <id الموظف> <skill> — شغّل امتحان مهارة", "/action-edit <رقم الطلب> <النص> — عدّل نص طلب مستني الموافقة"];
export const briefReplyPrompt = "اكتب إجابات البريف في رسالة واحدة. المكتب هيكمّل نفس المهمة بعدها.";
export const briefResumed = (id: number) => `إجابات البريف اتحفظت للمهمة #${id}، والمهمة رجعت للتنفيذ.`;
export const examNotePrompt = "ابعت ملاحظتك في رسالة واحدة عشان تتسجل ونعيد الامتحان.";
export const examDecisionText = (approve: boolean) => approve ? "تم اعتماد الامتحانات وتفعيل شغل الموظف." : "ملاحظتك اتسجلت والامتحان اتطلب تاني.";
export const examUsage = "اكتب /exam <id الموظف> <skill>.";
export const examStarted = (count: number) => `اتجهز ${count} اختبار للموظف.`;
export const actionEditUsage = "اكتب /action-edit <رقم الطلب> <النص الجديد>.";
export const actionEdited = "تم تعديل النص. هيوصلك كارت جديد للموافقة.";

export function briefCard(k: Task, names: Member[]) {
  const brief = k.method?.brief;
  return { text: [`${clientTitle(k)}أسئلة البريف · #${k.id} ${k.title} · ${nameOf(names, k.owner)}`, ...(brief?.questions ?? []).map((q, i) => `${i + 1}. ${q}`)].join("\n").slice(0, 3800),
    buttons: [{ text: "جاوب على الأسئلة", data: `qa:${k.id}:${brief?.askedAt ?? 0}` }] };
}

export function examCard(r: ExamResult, names: Member[], scoped = false) {
  const trainee = names.find(member => member.id === r.employee)?.trainee;
  const label = r.passed ? "اجتاز الامتحان" : "الامتحان محتاج إعادة";
  const rows = r.cases.map(c => `${c.id} · ${c.score}/100${c.missingPoints.length ? ` · ناقص ${c.missingPoints.join("، ")}` : ""}`);
  return { text: [`${label} · ${nameOf(names, r.employee)} · ${r.skill} · ${r.score}/100`, ...rows].join("\n").slice(0, 3800),
    buttons: scoped ? [
      ...(r.passed ? [{ text: "اعتمد المهارة", data: `eas:${r.id}` }] : []),
      { text: "إعادة امتحان المهارة", data: `ers:${r.id}` },
    ] : [ ...(trainee && r.passed ? [{ text: "اعتمد النتيجة", data: `ea:${r.employee}` }] : []), { text: "إعادة الامتحان", data: `er:${r.employee}` } ] };
}

export function regressionReport(r: Regression, names: Member[]) {
  return [`نتيجة امتحان نزلت بعد تعديل ${r.skill}`, ...r.lower.map(item => `${nameOf(names, item.employee)} · ${item.before}/100 → ${item.after}/100`)].join("\n");
}

export function weeklyQuality(stats: ReturnType<QualityOffice["stats"]>, names: Member[]) {
  const rows = stats.rows.filter(row => !row.skill);
  const lines = names.map(name => {
    const row = rows.find(x => x.employee === name.id);
    const rate = row?.finished ? `${Math.round(row.firstPass * 100 / row.finished)}%` : "—";
    return `${name.name} · قبول من أول مرة ${rate} · رجعت ${row?.sentBack ?? 0} · متوسط الفحص ${row?.avgSelfCheck || "—"} · آخر امتحان ${row?.lastExam ?? "—"}`;
  });
  const lessons = stats.lessons.slice(0, 8).map(({ skill, count }) => `${skill} (${count})`);
  return ["جودة الشغل · آخر 7 أيام", ...lines, ...(lessons.length ? [`أكتر مهارات اتسجل عليها دروس · ${lessons.join("، ")}`] : [])].join("\n");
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
    ...(h.skills?.length ? [`${pad}مهارات المكتب · ${h.skills.join("، ")}`] : []),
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
  if (c.skills !== undefined) arrow("المهارات", now?.skills?.join("، "), c.skills.join("، ") || "—");
  if (c.schedules !== undefined) out.push(c.schedules.length ? "المواعيد الجديدة (بدل القديمة):" : "المواعيد: هتتلغي كلها", ...scheduleLines(c.schedules, "  "));
  if (c.prompt !== undefined) out.push("", `التعليمات الجديدة: ${clip(c.prompt)}`);
  return out;
}

// One founder proposal for Ahmed: what, for whom, the founder's reason, and what exactly changes.
export interface ProposalCard { text: string; buttons: Button[]; parts?: string[] }
export function skillCard(p: Proposal): ProposalCard {
  const skill = p.skill!;
  const parts = skillChanges(skill.before, skill.content).map(section => `${section.name}\nقبل\n${section.before || "—"}\nبعد\n${section.after || "—"}`);
  return { text: `اقتراح #${p.id} · ${skill.before ? "تعديل" : "مهارة جديدة"} · ${skill.name}\n${p.reason}`, parts,
    buttons: [{ text: "✅ موافق", data: `oa:${p.id}` }, { text: "❌ رفض", data: `or:${p.id}` }] };
}

const scoutFlags: Record<string, string> = {
  allowedTools: "صلاحيات أدوات متشالة من نسخة المكتب", download: "تعليمات تنزيل", pipeToShell: "تنزيل موصول بأمر Shell",
  eval: "تنفيذ ديناميكي", encoded: "فك ترميز", destructive: "أوامر حذف أو كتابة حساسة", privilege: "أوامر بصلاحيات مرتفعة",
};

export function importCard(p: Proposal, names: Member[]): ProposalCard {
  const s = p.scouting!;
  const title = p.kind === "skill_update" ? "تحديث مهارة" : "استيراد مهارة";
  const parts: string[] = [];
  const lines = [`اقتراح #${p.id} · ${title} · ${s.name}`, `${s.source.repo}@${s.source.sha.slice(0, 7)}`, remoteSkillUrl(s.source),
    `الرخصة · ${s.source.license}`, `السبب · ${p.reason.slice(0, 800)}`];
  if (s.matched.length) lines.push(`احتياج الفريق · ${s.matched.join(" · ").slice(0, 500)}`);
  const who = p.kind === "skill_update" ? names.filter(e => e.skills?.includes(s.name)).map(e => e.name) : s.assign.map(id => nameOf(names, id));
  if (who.length) lines.push(`التدريب · ${who.join("، ").slice(0, 500)}`);
  if (s.cases?.length) lines.push(`الامتحان · ${s.cases.length} حالات`);
  if (s.flags.length) lines.push("فحص الملفات · " + [...new Set(s.flags.map(f => scoutFlags[f.flag] ?? f.flag))].join("، "));
  if (s.scripts.length) {
    lines.push(`${s.scripts.length} ملفات Scripts محفوظة في أرشيف المصدر، من غير تشغيل.`);
    for (let i = 0; i < s.scripts.length; i += 10) parts.push("ملفات المصدر التنفيذية\n" + s.scripts.slice(i, i + 10).join("\n"));
  }
  if (s.conflicts?.length) lines.push("أقسام محتاجة مراجعتك · " + s.conflicts.join("، ").slice(0, 500));
  for (const change of s.changes ?? []) parts.push(`${change.heading}\nقبل\n${change.before || "—"}\nبعد\n${change.after || "—"}`);
  return { text: lines.join("\n").slice(0, 3800), parts, buttons: [
    { text: "شوف المهارة", data: `os:${p.id}` }, { text: "✅ موافق", data: `oa:${p.id}` }, { text: "❌ رفض", data: `or:${p.id}` },
  ] };
}

export function sourceCard(p: Proposal): ProposalCard {
  const source = p.skillSource!;
  return { text: [`اقتراح مصدر GitHub #${p.id}`, source.repo, `المجلد · ${source.path || "/"}`, source.note, p.reason].filter(Boolean).join("\n"),
    buttons: [{ text: "✅ موافق", data: `oa:${p.id}` }, { text: "❌ رفض", data: `or:${p.id}` }] };
}

export function clientCard(p: Proposal): ProposalCard {
  const client = p.client!;
  const map = Object.entries(client.map.deliver).map(([key, val]) => `${key} → ${val}`);
  return { text: [`العميل · ${client.name}`, `تجهيز عميل #${p.id} · ${client.kind === "leads" ? "Leads" : "عميل"}`, client.folder,
    `الخدمات · ${client.services.join("، ") || "—"}`, `KPIs · ${client.kpis.join("، ") || "مش معروف — اسأل أحمد"}`,
    `الفريق · ${[...client.team.map(e => e.employee + " · " + e.role), ...client.hires?.map(e => e.name + " · " + e.role) ?? []].join("، ")}`,
    ...map, p.reason].join("\n").slice(0, 3800),
    buttons: [{ text: "✅ موافق", data: `oa:${p.id}` }, { text: "❌ رفض", data: `or:${p.id}` }, { text: "رجّع بملاحظة", data: `cr:${p.id}` }] };
}

export function proposalCard(p: Proposal, names: Member[], caps: Capability[] = []): ProposalCard {
  if (p.client) return clientCard(p);
  if (p.clientPrefs) return { text: `تفضيلات العميل · ${p.clientPrefs.id}\n${p.clientPrefs.text}\n${p.reason}`.slice(0, 3800),
    buttons: [{ text: "✅ موافق", data: `oa:${p.id}` }, { text: "❌ رفض", data: `or:${p.id}` }] };
  if (p.scouting) return importCard(p, names);
  if (p.skillSource) return sourceCard(p);
  if (p.skill) return skillCard(p);
  const who = nameOf(names, p.by), target = nameOf(names, p.target ?? "");
  const head = p.retrain ? `إعادة تدريب ${target} · ${p.retrain.skill}` : p.exam ? `امتحان ${p.exam.skill}` : p.kind === "hire" ? "تعيين موظف جديد" : p.kind === "edit" ? `تعديل ${target}` : p.kind === "retire" ? `إنهاء خدمة ${target}` : `تعيين ${target} مدير`;
  const lines = [`🧑‍💼 ${p.delegated ? "اقتراح التوظيف" : "اقتراح المؤسِّس"} #${p.id} من ${who}: ${head}`];
  if (p.kind === "hire" && p.hire) lines.push(`الاسم: ${p.hire.name}`, ...hireLines(p.hire, caps));
  if (p.kind === "edit" && p.change) lines.push(...changeLines(p.change, names.find((m) => m.id === p.target), caps));
  if (p.exam) lines.push(...p.exam.cases.map(c => `• ${c.title} · ${c.required.length} نقاط مطلوبة`));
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
  return { text: clientTitle(a) + lines.join("\n"), parts, buttons: [{ text: "✅ موافق", data: `xa:${id}` }, { text: "❌ رفض", data: `xr:${id}` }, { text: "✏️ رجّعه بتعديل", data: `xs:${id}` }] };
}
export function actionOutcome(a: Action): string | undefined {
  if (a.status === "done") return `✅ الطلب #${a.id} اتنفذ: ${a.summary}${a.result?.text ? `\n${a.result.text}` : ""}${a.result?.links.length ? `\n${a.result.links.join("\n")}` : ""}`;
  if (a.status === "failed") {
    const links = Object.values(a.progress ?? {}).flatMap((step) => step && typeof step === "object" && "url" in step && typeof step.url === "string" ? [step.url] : []);
    return `⚠️ الطلب #${a.id}: ${a.error ?? "التنفيذ فشل"}${a.retry && a.tries < 3 ? " (هيتجرب تاني لوحده)" : ""}${links.length ? `\nاللي اتنشر بالفعل:\n${links.join("\n")}` : ""}`;
  }
  return undefined;
}
