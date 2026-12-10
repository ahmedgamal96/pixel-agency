import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import type { Task } from "../server/board.js";
import type { Quota } from "../server/quota.js";
import { CHAT_IMAGE_MAX, type ImageInput } from "../server/chat-images.js";
import { officeClient, telegramClient, type OfficeClient, type TelegramClient } from "./api.js";
import type { Proposal } from "../server/org.js";
import type { Capability } from "../server/capabilities.js";
import { type Button, type Member, ALREADY_CLOSED, APPROVED, REJECTED, actionCard, actionOutcome, eveningReport, morningReport, parseCallback, problemCard, proposalCard, reviewCard, statusReport, taskDetail, taskLine, teamCard } from "./format.js";
import { actionEdited, actionEditUsage, briefCard, briefReplyPrompt, briefResumed, examCard, examDecisionText, examNotePrompt, examStarted, examUsage, qualityHelp, regressionReport, weeklyQuality, type ProposalCard } from "./format.js";
import type { Action } from "../server/approvals.js";
import { UNCONFIRMED_DELIVERY } from "../server/approvals.js";
import { readJsonSafe, writeJsonAtomicSync } from "../server/fsutil.js";
import { HR_CAPABILITY } from "../server/capabilities.js";

// The Telegram bot: Ahmed follows the office and approves work from his phone. A separate process that talks to the office
// only through its local REST API. It answers one chat (TELEGRAM_CHAT_ID); everything else is ignored without a word.

export interface Deps {
  office: OfficeClient;
  tg: TelegramClient;
  chatId: string;
  approverId?: string;
  now(): Date;
  state?: BotState;
  saveActions?(): void;
}

export interface BotState {
  awaitingClientNote?: number;
  awaitingNote?: number; // after "send back": the next text is the note for this task
  awaitingTeamNote?: number; // after "reject all" on a team: the next text is the note to the founder
  awaitingActionNote?: number; // after "send back" on a request: the next text is the note to the employee
  awaitingActionRef?: string;
  awaitingBrief?: { task: number; askedAt?: number };
  awaitingExamNote?: string | number;
  qualitySeen?: Set<string>;
  chatEmployee?: string; // ordinary messages go to this employee until /endchat
  actionCards?: Map<string, number>; // request ref → the message id of its card (results reply to it)
  actionPreviews?: Map<string, { photos: boolean; parts: number }>;
  actionsSeen?: Set<string>; // what the watcher already sent: "card:<id>" and "<id>:<status>:<tries>"
  actionsPrimed?: boolean;
  quiet?: Set<number>;   // tasks the bot itself just changed: the next board diff sends no card for them
}

// deliberately loose: Telegram's update objects
type Update = { update_id: number; message?: any; callback_query?: any };

const HELP = [
  "الأوامر:",
  "/status — حالة المكتب والمهام",
  "/employees — الفريق وأرقام الموظفين",
  "/model — الموديلات المتاحة واختيار كل موظف",
  "/model <all|id الموظف> <model-id|auto> — غيّر الموديل أو ارجع للإعداد السابق",
  "/clients — العملاء والشغل المفتوح",
  "/client <الاسم> [pref <تفضيل>|pause|resume] — تفاصيل عميل",
  "/skills [want <احتياج>] — تطوير مهارات الفريق",
  "/usage — توكنات كل موديل في المكتب النهاردة وآخر 7 أيام",
  ...qualityHelp,
  "/chat <id الموظف> [رسالة] — افتح شات مباشر مع موظف",
  "ابعت صورة أو screenshot جوّه الشات المفتوح، ومعاها سؤالك اختياريًا",
  "/endchat — اقفل وضع الشات المباشر",
  "/tasks [open|done] — آخر المهام، أو فلتر مفتوحة/خلصت",
  "/task <رقم المهمة> — التفاصيل وأزرار التشغيل والمراجعة",
  "/task <id الموظف> <العنوان> | <التفاصيل> — أضف وابدأ مهمة",
  "/assign <رقم المهمة> <id الموظف> — غيّر صاحب المهمة",
  "/hire <الدور والمطلوب منه> — ابعت طلب توظيف لمسؤول التوظيف",
  "/approvals — التعيينات والمهام والإجراءات المستنية موافقتك",
  "/goal <الهدف> — هدف الشركة الجديد (المؤسِّس بيبني الفريق عليه)",
  "/goal — الهدف الحالي",
  "/help — الرسالة دي",
].join("\n");

const launchLabel = (launch: "started" | "queued" | "waiting") => ({ started: "بدأت", queued: "دخلت طابور الموظف", waiting: "هتبدأ بعد ما المهام اللي بتعتمد عليها تخلص" }[launch]);

async function sendLines(tg: TelegramClient, lines: string[]) {
  let message = "";
  for (const line of lines) {
    if (message.length + line.length >= 3500) { await tg.send(message); message = ""; }
    message += `${line}\n`;
  }
  await tg.send(message);
}

async function usageCommand(deps: Deps) {
  const { byModel } = await deps.office.usage();
  if (!byModel?.length) { await deps.tg.send("لسه مفيش استهلاك مسجّل للموديلات في المكتب ده."); return; }
  const count = (n: number | null) => n == null ? "—" : n.toLocaleString("en-US");
  const rows = byModel.map((m) => `${m.model || "موديل غير معروف"} · ${m.engine}${m.incomplete ? " *" : ""}\nالنهاردة ${count(m.today)}  |  آخر 7 أيام ${count(m.total)}\nInput ${count(m.input)}  |  Output ${count(m.output)} آخر 7 أيام`);
  const notes = ["الأرقام بتعدّ التوكنات اللي المكتب سجّلها. الـ limit والـ reset بتوع الاشتراك في /status."];
  if (byModel.some((m) => m.incomplete)) notes.push("* السجلات القديمة للموديل ده ممكن يكون فيها عدد توكنات ناقص.");
  await sendLines(deps.tg, ["استهلاك الموديلات في المكتب", "", ...rows, "", ...notes]);
}

async function modelCommand(deps: Deps, args: string[]) {
  if (!args.length) {
    const { platform, models, employees } = await deps.office.models();
    const team = employees.map((e) => `${e.name} (${e.id}) · ${e.primary ?? "Auto"}${e.manual ? " · اختيار خاص" : ""}`);
    const available = models.map((m) => `${m.id} · ${m.provider}`);
    const lines = [`المنصّة · ${platform ?? "Auto"}`, ...team, "", "الموديلات المتاحة", ...(available.length ? available : ["مفيش موديلات متصلة حاليًا"]), "", "/model <all|id الموظف> <model-id|auto>"];
    await sendLines(deps.tg, lines);
    return;
  }
  if (args.length !== 2) { await deps.tg.send("استخدم /model <all|id الموظف> <model-id|auto>. ابعت /model عشان تشوف الاختيارات."); return; }
  const [scope, id] = args;
  const employeeId = scope === "all" ? undefined : scope;
  try {
    const result = await deps.office.setModel(id === "auto" ? null : id, employeeId);
    const employee = result.employees.find((e) => e.id === employeeId);
    const target = employee?.name ?? "المنصّة";
    const primary = employee ? employee.primary : result.platform;
    await deps.tg.send(`تم حفظ اختيار ${target}\nالموديل الأساسي · ${primary ?? "Auto"}\nالاختيارات الخاصة بالموظفين لها الأولوية. المهام الجديدة تستخدم الإعداد بعد الحفظ.`);
  } catch (err) {
    const issue = (err as Error).message;
    await deps.tg.send(/^404\b/.test(issue) ? "الموظف مش موجود في المكتب ده. شوف الـ IDs من /model."
      : /^400\b/.test(issue) ? "الموديل ده مش متاح. شوف الـ IDs المتصلة من /model."
      : "المكتب مقدرش يحفظ الاختيار. ابعت /model وراجع الحالة الحالية.");
  }
}

async function chatWith(deps: Deps, employee: Member, message: string, replyTo?: number, image?: ImageInput) {
  try {
    const result = image ? await deps.office.chat(employee.id, message, [image]) : await deps.office.chat(employee.id, message);
    const issue = result.issue === "busy" ? "مشغول بمهمة أو محادثة دلوقتي. جرّب تاني لما يفضى."
      : result.issue === "approval" ? "مستني إذن أو إجابة من واجهة المكتب. افتح شات الموظف من المكتب وراجع الطلب."
      : result.issue === "unanswered" ? "لسه مفيش رد مؤكد. راجع شات الموظف في المكتب." : undefined;
    const title = `💬 ${employee.name}${result.model ? ` · ${result.model}` : ""}`;
    for (const part of (issue ?? result.reply).match(/[\s\S]{1,1800}/gu) ?? []) await deps.tg.send(`${title}\n\n${part}`, undefined, replyTo);
  } catch {
    await deps.tg.send(`مقدرتش أجيب رد ${employee.name} من المكتب. جرّب /status.`, undefined, replyTo);
  }
}

async function imageChat(deps: Deps, state: BotState, message: any) {
  const replyTo = Number(message.message_id) || undefined;
  const caption = String(message.caption ?? "").trim();
  const command = /^\/chat(?:@\w+)?\s+(\S+)(?:\s+([\s\S]*))?$/.exec(caption);
  const id = command ? command[1] : state.chatEmployee;
  if (!id) { await deps.tg.send("افتح شات مع موظف الأول بـ /chat <id الموظف> وبعدين ابعت الصورة.", undefined, replyTo); return; }
  const employee = (await deps.office.employees()).find((e) => e.id === id);
  if (!employee) { await deps.tg.send("الموظف ده مش موجود. شوف الـ IDs من /employees.", undefined, replyTo); return; }
  const file = Array.isArray(message.photo) ? [...message.photo].reverse().find((p) => p?.file_id && (p.file_size ?? 0) <= CHAT_IMAGE_MAX) : message.document;
  if (!file?.file_id || (file.file_size ?? 0) > CHAT_IMAGE_MAX) {
    await deps.tg.send("ابعت صورة حجمها لحد 5 MB.", undefined, replyTo);
    return;
  }
  let image: ImageInput;
  try { image = await deps.tg.downloadImage(file.file_id); }
  catch {
    await deps.tg.send("مقدرتش أقرأ الملف. جرّب تبعت الصورة تاني بصيغة PNG أو JPEG وحجم لحد 5 MB.", undefined, replyTo);
    return;
  }
  state.chatEmployee = employee.id;
  void chatWith(deps, employee, command ? command[2] ?? "" : caption, replyTo, image).catch(() => console.error("[bot] could not deliver image chat response"));
}

export async function handleUpdate(update: Update, deps: Deps): Promise<void> {
  const cq = update.callback_query;
  const chat = String(cq ? cq.message?.chat?.id ?? cq.from?.id : update.message?.chat?.id ?? "");
  if (!chat || chat !== String(deps.chatId)) return; // Review Focus 4: not Ahmed's chat → silence, no office call
  if (deps.approverId && String((cq ?? update.message)?.from?.id ?? "") !== deps.approverId) return;
  const state = (deps.state ??= {});
  if (cq) return onButton(cq, deps, state);
  if (update.message?.photo?.length || update.message?.document) return imageChat(deps, state, update.message);
  const text = String(update.message?.text ?? "").trim();
  if (!text) return;
  if (!text.startsWith("/") && state.awaitingClientNote !== undefined) {
    const id = state.awaitingClientNote;
    state.awaitingClientNote = undefined;
    try { await deps.office.rejectProposal(id, text); await deps.tg.send("اقتراح العميل رجع للمؤسّس بملاحظتك."); }
    catch (error) { await deps.tg.send(errorText(error)); }
    return;
  }
  if (!text.startsWith("/") && state.awaitingBrief) {
    const pending = state.awaitingBrief;
    try { await deps.office.briefAnswer(pending.task, text, pending.askedAt); }
    catch (err) { if (/^409\b/.test((err as Error).message)) state.awaitingBrief = undefined; await deps.tg.send(errorText(err)); return; }
    state.awaitingBrief = undefined;
    await deps.tg.send(briefResumed(pending.task));
    return;
  }
  if (!text.startsWith("/") && state.awaitingExamNote) {
    const employee = state.awaitingExamNote;
    try { if (typeof employee === "number") await deps.office.skillExamDecision(employee, false, text); else await deps.office.examDecision(employee, false, text); }
    catch (err) { await deps.tg.send(errorText(err)); return; }
    state.awaitingExamNote = undefined;
    await deps.tg.send(examDecisionText(false));
    return;
  }
  if (!text.startsWith("/") && state.awaitingActionNote !== undefined) {
    const id = state.awaitingActionNote;
    try { await deps.office.sendBackAction(id, text, state.awaitingActionRef); }
    catch (err) {
      if (/^409\b/.test((err as Error).message)) { state.awaitingActionNote = undefined; await deps.tg.send(ALREADY_CLOSED); }
      else await deps.tg.send("المكتب مردّش على التعديل. ابعت نفس الرسالة تاني.");
      return;
    }
    state.awaitingActionNote = undefined;
    await deps.tg.send(`↩️ الطلب #${id} رجع للموظف بملاحظتك.`);
    return;
  }
  if (!text.startsWith("/") && state.awaitingTeamNote !== undefined) {
    const g = state.awaitingTeamNote;
    state.awaitingTeamNote = undefined;
    try { await deps.office.rejectGroup(g, text); } catch { await deps.tg.send(ALREADY_CLOSED); return; } // decided meanwhile
    await deps.tg.send(`${REJECTED}: الفريق المقترح كله، وصاحب الاقتراح هيوصله تعليقك.`);
    return;
  }
  if (!text.startsWith("/") && state.awaitingNote !== undefined) {
    const id = state.awaitingNote;
    state.awaitingNote = undefined;
    const k = (await deps.office.board()).tasks.find((x) => x.id === id);
    if (!k || k.status !== "review") { await deps.tg.send(ALREADY_CLOSED); return; } // closed in the office meanwhile
    await deps.office.updateTask(id, { status: "todo", note: text });
    await deps.office.startTask(id);
    await deps.tg.send(`↩️ رجعت #${id} بالتعديل وبدأت تاني.`);
    return;
  }
  if (text.startsWith("/")) {
    state.awaitingNote = state.awaitingTeamNote = state.awaitingActionNote = undefined;
    state.awaitingBrief = state.awaitingExamNote = state.awaitingClientNote = undefined;
  }
  const [cmd, ...rest] = text.split(/\s+/);
  if (cmd === "/model") return modelCommand(deps, rest);
  if (cmd === "/usage") return usageCommand(deps);
  if (cmd === "/skills") {
    try {
      if (rest[0] === "want") {
        const need = rest.slice(1).join(" ");
        if (!need) { await deps.tg.send("اكتب /skills want وبعده المهارة المطلوبة."); return; }
        const result = await deps.office.wantSkill(need);
        await deps.tg.send(`${result.added ? "اتسجل احتياج الفريق" : "الاحتياج موجود بالفعل"} · متابعة المؤسّس #${result.task}`);
      } else {
        const info = await deps.office.skillDevelopment();
        await sendLines(deps.tg, [`تطوير المهارات · ${info.skills} في المكتبة`, `${info.pending.length} اقتراح مستني الموافقة`,
          ...info.training.map(s => `متدرّب · ${s.name} · ${s.skill}`),
          ...info.scout?.updates.map(u => `تحديث متاح · ${u.name}`) ?? [],
          ...(info.scout?.stoppedAt ? [`آخر بحث وقف عند ${info.scout.stoppedAt}`] : []),
          "/skills want <الاحتياج>",
        ]);
        if (info.pending.length) {
          const members = await deps.office.employees();
          for (const p of info.pending.slice(0, 10)) await sendProposal(deps, proposalCard(p, members));
        }
      }
    } catch (err) { await deps.tg.send(errorText(err)); }
    return;
  }
  if (cmd === "/quality") { await sendLines(deps.tg, weeklyQuality(await deps.office.quality(7), await deps.office.employees()).split("\n")); return; }
  if (cmd === "/exam") {
    if (rest.length !== 2) { await deps.tg.send(examUsage); return; }
    try { const result = await deps.office.runExam(rest[0], rest[1]); await deps.tg.send(examStarted(result.tasks.length)); }
    catch (err) { await deps.tg.send(errorText(err)); }
    return;
  }
  if (cmd === "/action-edit") {
    const args = /^\/action-edit\s+(\d+)\s+([\s\S]+)$/.exec(text);
    if (!args) { await deps.tg.send(actionEditUsage); return; }
    try { await deps.office.editAction(Number(args[1]), args[2]); await deps.tg.send(actionEdited); }
    catch (err) { await deps.tg.send(errorText(err)); }
    return;
  }
  if (cmd === "/endchat") {
    state.chatEmployee = undefined;
    await deps.tg.send("الشات المباشر اتقفل. استخدم /chat لما تحب تكلّم موظف تاني.");
    return;
  }
  if (cmd === "/chat" || (!text.startsWith("/") && state.chatEmployee)) {
    const selected = cmd === "/chat" ? rest[0] : state.chatEmployee;
    const employees = await deps.office.employees();
    const employee = employees.find(e => e.id === selected);
    if (!employee) { await deps.tg.send("اختار موظف من /employees، واكتب /chat <id الموظف> [رسالة]."); return; }
    const followup = cmd !== "/chat";
    state.chatEmployee = employee.id;
    const message = followup ? text : text.slice(cmd.length).trimStart().slice(employee.id.length).trimStart();
    if (!message) { await deps.tg.send(`الشات مع ${employee.name} مفتوح. ابعت رسالتك هنا، أو استخدم /endchat.`); return; }
    // The model can take a while. Keep polling so task and approval commands still work during a chat turn.
    void chatWith(deps, employee, message, Number(update.message?.message_id) || undefined).catch(() => console.error("[bot] could not deliver chat response"));
    return;
  }
  if (cmd === "/employees") {
    const people = await deps.office.employees();
    await deps.tg.send(people.length ? ["👥 فريق المكتب", ...people.map(e => `• ${e.name} — ${e.role ?? ""} (${e.id})${e.manager ? " · مدير المكتب" : ""}${e.model ? ` · ${e.model}` : ""}`)].join("\n") : "لسه مفيش موظفين.");
    return;
  }
  if (cmd === "/tasks") {
    const [filter] = rest;
    if (filter && !["open", "done"].includes(filter)) { await deps.tg.send("اكتب /tasks أو /tasks open أو /tasks done."); return; }
    const [board, employees] = await Promise.all([deps.office.board(), deps.office.employees()]);
    const tasks = board.tasks.filter(k => !filter || (filter === "done" ? k.status === "done" : k.status !== "done"));
    const lines = tasks.sort((a, b) => b.updated - a.updated || b.id - a.id).slice(0, 15).map(k => taskLine(k, employees));
    await deps.tg.send([`📋 المهام (${lines.length} من ${tasks.length})`, ...lines, "", "التفاصيل والأزرار: /task <رقم المهمة>"].join("\n"));
    return;
  }
  if (cmd === "/clients" || cmd === "/client") {
    try {
      const info = await deps.office.clients();
      if (cmd === "/clients") {
        await sendLines(deps.tg, info.configured ? ["العملاء", ...info.clients.map(c => `${c.name} · ${c.status} · ${c.open} مفتوحة · ${c.waiting} موافقة · آخر تسليم: ${c.lastDelivery?.path ?? "—"}`)] : ["مجلد Active Clients لسه مش متوصل."]);
      } else {
        const input = rest.join(" "), parts = /^(.+?)\s+pref\s+(.+)$/i.exec(input);
        const status = /^(.+?)\s+(pause|resume)$/i.exec(input);
        const wanted = (parts?.[1] ?? status?.[1] ?? input).trim();
        const client = info.clients.find(c => c.id === wanted || c.name.toLowerCase() === wanted.toLowerCase());
        if (!client) { await deps.tg.send("اكتب اسم العميل الموجود في /clients."); return; }
        if (parts) { await deps.office.clientPreference(client.id, parts[2]); await deps.tg.send("تفضيل العميل اتحفظ."); }
        else if (status) { await deps.office.clientStatus(client.id, status[2] === "pause" ? "paused" : "active"); await deps.tg.send("حالة العميل اتحدّثت."); }
        else {
          const detail = await deps.office.client(client.id);
          await sendLines(deps.tg, [detail.name, detail.status, `الفريق · ${detail.team.map(e => e.name).join("، ")}`, detail.summary.slice(0, 1800), ...detail.tasks.slice(0, 10).map(t => `#${t.id} ${t.title}`)]);
        }
      }
    } catch (error) { await deps.tg.send(errorText(error)); }
    return;
  }
  if (cmd === "/task") {
    if (rest.length === 1 && /^\d+$/.test(rest[0])) {
      const [board, employees] = await Promise.all([deps.office.board(), deps.office.employees()]);
      const task = board.tasks.find(k => k.id === Number(rest[0]));
      if (!task) { await deps.tg.send("مش لاقي المهمة دي."); return; }
      if (task.stage === "brief" && task.status === "blocked" && task.method?.brief?.questions.length) {
        const card = briefCard(task, employees);
        await deps.tg.send(card.text, card.buttons);
        return;
      }
      if (task.status === "review" && task.method?.output) await sendOutput(deps, task.id);
      const card = taskDetail(task, employees);
      await deps.tg.send(card.text, card.buttons);
      return;
    }
    const clientToken = rest[0]?.startsWith("@") ? rest.shift()!.slice(1).replaceAll("_", " ") : undefined;
    const [ownerToken, ...words] = rest;
    const skill = words[0]?.startsWith("skill:") ? words.shift()!.slice(6) : undefined;
    const [subject, ...details] = words.join(" ").split("|");
    const title = subject.trim(), detail = details.join("|").trim();
    const employees = await deps.office.employees();
    const owner = employees.find(e => e.id === ownerToken || e.name === ownerToken)?.id;
    if (!owner || !title) {
      await deps.tg.send(`اكتبها كده: /task <id الموظف> <العنوان>\nالموظفين: ${employees.map((e) => `${e.id} (${e.name})`).join("، ")}`);
      return;
    }
    try {
      let client: string | undefined;
      if (clientToken) {
        const info = await deps.office.clients();
        const selected = info.clients.find(c => c.id === clientToken || c.name.toLowerCase() === clientToken.toLowerCase() || c.folder.toLowerCase() === clientToken.toLowerCase());
        if (!selected) { await deps.tg.send("العميل مش موجود في /clients."); return; }
        if (!selected.team.some(e => e.id === owner)) {
          await deps.tg.send(`الموظف مش ضمن فريق ${selected.name}. الفريق · ${selected.team.map(e => e.name).join("، ") || "—"}`);
          return;
        }
        client = selected.id;
      }
      const k = await deps.office.addTask({ owner, title, review: true, ...(client ? { client } : {}), ...(skill ? { skill } : {}), ...(detail ? { detail } : {}) });
      const started = await deps.office.startTask(k.id);
      await deps.tg.send(`🆕 #${k.id} «${k.title || title}» راحت لـ ${employees.find((e) => e.id === owner)!.name} و${launchLabel(started.launch)}.`);
    } catch (err) { await deps.tg.send(errorText(err)); }
    return;
  }
  if (cmd === "/assign") {
    const [id, owner] = rest;
    if (!id || !/^\d+$/.test(id) || !owner) { await deps.tg.send("اكتب /assign <رقم المهمة> <id الموظف>."); return; }
    try { await deps.office.updateTask(Number(id), { owner }); }
    catch (err) { await deps.tg.send(`التكليف متغيرش. ${errorText(err)}`); return; }
    await deps.tg.send(`المهمة #${id} اتنقلت لـ ${owner}.`);
    return;
  }
  if (cmd === "/hire") {
    const request = text.slice(cmd.length).trim();
    if (!request) { await deps.tg.send("اكتب /hire <الدور والمطلوب منه>."); return; }
    const employees = await deps.office.employees();
    const hr = employees.find(e => e.capabilities?.includes(HR_CAPABILITY)) ?? employees.find(e => e.founder);
    if (!hr) { await deps.tg.send("لسه مفيش مسؤول توظيف أو مؤسّس في المكتب."); return; }
    const task = await deps.office.addTask({ owner: hr.id, title: "راجع طلب تعيين من Telegram", detail: `أحمد طلب الدور ده:\n${request}\nراجع الفريق والمهام. لو مطلوب تعيين، اكتب الدور والتعليمات والأدوات اللازمة في اقتراح توظيف لموافقة أحمد.`, review: false });
    const started = await deps.office.startTask(task.id);
    await deps.tg.send(`طلب التوظيف راح لـ ${hr.name} في مهمة #${task.id} و${launchLabel(started.launch)}.`);
    return;
  }
  if (cmd === "/approvals") {
    const [board, proposals, actions, employees, caps] = await Promise.all([deps.office.board(), deps.office.proposals("pending"), deps.office.actions("pending"), deps.office.employees(), deps.office.capabilities()]);
    const tasks = board.tasks.filter(k => k.status === "review");
    const lines = actions.slice(0, 10).map(a => `• إجراء #${a.id} — ${a.summary}`);
    await deps.tg.send([`مستني موافقتك: ${tasks.length} مهام، ${proposals.length} اقتراحات فريق، ${actions.length} إجراءات.`, ...lines, ...(actions.length ? ["تلاقي التفاصيل والأزرار في كروت الإجراءات."] : [])].join("\n"));
    for (const k of tasks.slice(0, 5)) {
      if (k.method?.output) await sendOutput(deps, k.id);
      const card = taskDetail(k, employees);
      await deps.tg.send(card.text, card.buttons);
    }
    for (const c of newProposalCards(new Set(), proposals, employees, caps).slice(0, 8)) await sendProposal(deps, c);
    return;
  }
  if (cmd === "/goal") {
    const goal = text.slice("/goal".length).trim(); // the whole text, line breaks included
    if (goal) {
      await deps.office.setGoal(goal);
      await deps.tg.send("🎯 هدف الشركة اتحفظ، والمؤسِّس هيراجع الفريق عليه ويبعتلك اقتراحاته.");
    } else {
      const now = (await deps.office.goal()).text;
      await deps.tg.send(now ? `🎯 هدف الشركة:\n${now}` : "لسه مفيش هدف. اكتبه كده: /goal <الهدف>");
    }
    return;
  }
  if (cmd === "/status") {
    const [board, quota, employees] = await Promise.all([deps.office.board(), deps.office.quota(), deps.office.employees()]);
    await deps.tg.send(statusReport(board, quota, employees));
    return;
  }
  await deps.tg.send(HELP);
}

async function onButton(cq: any, deps: Deps, state: NonNullable<Deps["state"]>) {
  const data = String(cq.data ?? "");
  const clientBack = /^cr:(\d+)$/.exec(data);
  if (clientBack) {
    const pending = (await deps.office.proposals("pending")).find(p => p.id === Number(clientBack[1]) && p.client);
    if (!pending) { await deps.tg.answer(cq.id, ALREADY_CLOSED); return; }
    state.awaitingClientNote = pending.id;
    await deps.tg.answer(cq.id);
    await deps.tg.send("ابعت ملاحظتك للمؤسّس.");
    return;
  }
  const skillDocument = /^os:(\d+)$/.exec(data);
  if (skillDocument) {
    try { await deps.tg.sendDocument(await deps.office.skillDocument(Number(skillDocument[1]))); await deps.tg.answer(cq.id); }
    catch (error) { await deps.tg.answer(cq.id, errorText(error).slice(0, 180)); }
    return;
  }
  const skillExam = /^(eas|ers):(\d+)$/.exec(data);
  if (skillExam) {
    const result = Number(skillExam[2]);
    if (skillExam[1] === "ers") {
      state.awaitingBrief = undefined;
      state.awaitingNote = state.awaitingTeamNote = state.awaitingActionNote = undefined;
      state.awaitingExamNote = result;
      await deps.tg.answer(cq.id);
      await deps.tg.send(examNotePrompt);
    } else {
      try { await deps.office.skillExamDecision(result, true); await deps.tg.answer(cq.id, "تم اعتماد المهارة."); }
      catch (error) { await deps.tg.answer(cq.id, errorText(error).slice(0, 180)); }
    }
    return;
  }
  const brief = /^qa:(\d+)(?::(\d+))?$/.exec(data);
  if (brief) {
    const task = (await deps.office.board()).tasks.find(k => k.id === Number(brief[1]));
    const asking = task?.method?.brief;
    if (task?.status !== "blocked" || task.stage !== "brief" || !asking?.questions?.length || (brief[2] && Number(brief[2]) !== asking.askedAt)) { await deps.tg.answer(cq.id, ALREADY_CLOSED); return; }
    state.awaitingExamNote = undefined;
    state.awaitingNote = state.awaitingTeamNote = state.awaitingActionNote = undefined;
    state.awaitingBrief = { task: task.id, askedAt: asking.askedAt };
    await deps.tg.answer(cq.id);
    await deps.tg.send(briefReplyPrompt);
    return;
  }
  const exam = /^(ea|er):([\w.-]{1,55})$/.exec(data);
  if (exam) {
    if (exam[1] === "er") {
      state.awaitingBrief = undefined;
      state.awaitingNote = state.awaitingTeamNote = state.awaitingActionNote = undefined;
      state.awaitingExamNote = exam[2];
      await deps.tg.answer(cq.id);
      await deps.tg.send(examNotePrompt);
      return;
    }
    try { await deps.office.examDecision(exam[2], true); await deps.tg.answer(cq.id, examDecisionText(true)); }
    catch (err) { await deps.tg.answer(cq.id, errorText(err).slice(0, 180)); }
    return;
  }
  const p = parseCallback(data);
  if (!p) { await deps.tg.answer(cq.id); return; }
  if (p.act === "oa" || p.act === "or") return onProposalButton(cq, p.act, p.id, deps);
  if (p.act === "ga" || p.act === "gr") return onTeamButton(cq, p.act, p.id, deps, state);
  if (p.act === "xa" || p.act === "xr" || p.act === "xs") return onActionButton(cq, p.act, p.id, p.ref, deps, state);
  const k = (await deps.office.board()).tasks.find((x) => x.id === p.id);
  if (p.act === "ts" || p.act === "tx") {
    if (!k || (p.act === "ts" ? !["todo", "blocked"].includes(k.status) : k.status !== "doing")) { await deps.tg.answer(cq.id, "حالة المهمة اتغيرت. افتح تفاصيلها تاني."); return; }
    try {
      if (p.act === "ts") {
        const start = await deps.office.startTask(k.id);
        await deps.tg.answer(cq.id, launchLabel(start.launch));
      } else {
        const stopped = await deps.office.stopTask(k.id);
        await deps.tg.answer(cq.id, stopped.status === "todo" ? "المهمة اتوقفت ورجعت لقائمة الانتظار." : "حالة المهمة اتغيرت قبل الوقف.");
      }
    } catch (err) { await deps.tg.answer(cq.id, errorText(err).slice(0, 180)); }
    return;
  }
  if (!k || k.status !== "review") { await deps.tg.answer(cq.id, ALREADY_CLOSED); return; } // Review Focus 5
  const msgId = Number(cq.message?.message_id);
  if (p.act === "ap") {
    await deps.office.updateTask(k.id, { status: "done", note: "اتوافق عليها من تيليجرام" });
    await deps.tg.answer(cq.id);
    if (msgId) await deps.tg.edit(msgId, `${APPROVED}: #${k.id} «${k.title}»`);
  } else if (p.act === "rj") {
    (state.quiet ??= new Set()).add(k.id); // the watcher must not answer the reject with a "blocked" card
    await deps.office.updateTask(k.id, { status: "blocked", note: "اترفضت من تيليجرام" });
    await deps.tg.answer(cq.id);
    if (msgId) await deps.tg.edit(msgId, `${REJECTED}: #${k.id} «${k.title}»`);
  } else {
    state.awaitingNote = k.id;
    await deps.tg.answer(cq.id);
    await deps.tg.send(`✏️ ابعت التعديل المطلوب على #${k.id} «${k.title}» في رسالة.`);
  }
}

// A request through the approval gate. Approve → the office runs it and the watcher sends the outcome; send back → the next text is the note.
async function onActionButton(cq: any, act: "xa" | "xr" | "xs", id: number, ref: string | undefined, deps: Deps, state: BotState) {
  const a = (await deps.office.actions()).find((x) => x.id === id);
  if (!a || a.status !== "pending" || a.approvalRef !== ref) { await deps.tg.answer(cq.id, ALREADY_CLOSED); return; }
  const msgId = Number(cq.message?.message_id);
  if (act === "xs") {
    state.awaitingActionNote = id;
    state.awaitingActionRef = ref;
    await deps.tg.answer(cq.id);
    await deps.tg.send(`✏️ ابعت التعديل المطلوب على الطلب #${id} في رسالة.`);
    return;
  }
  try { if (act === "xa") await deps.office.approveAction(id, ref); else await deps.office.rejectAction(id, undefined, ref); }
  catch (err) {
    await deps.tg.answer(cq.id, /^409\b/.test((err as Error).message) ? ALREADY_CLOSED : "المكتب مردّش على القرار. جرّب الزر تاني.");
    return;
  }
  await deps.tg.answer(cq.id);
  if (msgId) await deps.tg.edit(msgId, `${act === "xa" ? `${APPROVED}، بيتنفذ` : REJECTED}: الطلب #${id} — ${a.summary}${a.at && act === "xa" ? " (في ميعاده)" : ""}`);
}

// The watcher's part for requests: a new pending one → its images, then its card; an outcome (done / failed) → one line replying to
// the card. On start-up, requests that already ended are only remembered.
export async function syncActions(deps: Deps, actions: Action[], employees: Member[], caps: Capability[]) {
  const state = (deps.state ??= {});
  const seen = (state.actionsSeen ??= new Set()), cards = (state.actionCards ??= new Map());
  const previews = (state.actionPreviews ??= new Map());
  const reference = (a: Action) => a.approvalRef ?? `${a.id}:${a.created}`;
  const key = (a: Action) => `${reference(a)}:${a.status}:${a.tries}`;
  if (!state.actionsPrimed) {
    state.actionsPrimed = true;
    for (const a of actions) {
      if (a.status !== "pending" && !a.error?.includes(UNCONFIRMED_DELIVERY)) { seen.add(`card:${reference(a)}`); seen.add(key(a)); }
    }
    deps.saveActions?.();
  }
  const errors: unknown[] = [];
  for (const a of actions) {
    try {
      const ref = reference(a);
      if (a.status === "pending" && !seen.has(`card:${ref}`)) {
        const name = employees.find((e) => e.id === a.by)?.name ?? a.by;
        const preview = previews.get(ref) ?? { photos: false, parts: 0 };
        previews.set(ref, preview);
        if (a.preview.images.length && !preview.photos) {
          const files = await Promise.all(a.preview.images.map((_, i) => deps.office.actionImage(a.id, i)));
          const sent = await deps.tg.sendPhotos(files, `طلب #${a.id}`);
          if (sent.length !== files.length) throw new Error(`Telegram did not confirm every image for action #${a.id}`);
          preview.photos = true;
          deps.saveActions?.();
        }
        const card = actionCard(a, name, caps);
        while (preview.parts < card.parts.length) {
          const i = preview.parts;
          await deps.tg.send(`📝 طلب #${a.id} (${i + 1}/${card.parts.length})\n${card.parts[i]}`);
          preview.parts++;
          deps.saveActions?.();
        }
        cards.set(ref, (await deps.tg.send(card.text, card.buttons)).message_id);
        previews.delete(ref);
        seen.add(`card:${ref}`);
        deps.saveActions?.();
      }
      const line = actionOutcome(a);
      if (line && !seen.has(key(a))) {
        await deps.tg.send(line, undefined, cards.get(ref));
        seen.add(key(a));
        deps.saveActions?.();
      }
    } catch (err) { errors.push(err); }
  }
  if (errors.length) throw errors[0];
}

const errorText = (err: unknown) => { const raw = err instanceof Error ? err.message : String(err); return /"error"\s*:\s*"([^"]+)"/.exec(raw)?.[1] ?? raw; };

// A whole team: approve all → the office checks each hire again, one refused stops only itself; the card becomes the outcome.
// Reject all → the next text is the note to the founder.
async function onTeamButton(cq: any, act: "ga" | "gr", group: number, deps: Deps, state: BotState) {
  const list = (await deps.office.proposals()).filter((x) => x.group === group);
  if (!list.some((x) => x.status === "pending")) { await deps.tg.answer(cq.id, ALREADY_CLOSED); return; }
  const msgId = Number(cq.message?.message_id);
  if (act === "gr") {
    state.awaitingTeamNote = group;
    await deps.tg.answer(cq.id);
    await deps.tg.send("✏️ ابعت لصاحب الاقتراح في رسالة ليه رفضت الفريق أو إيه اللي عايزه يتغير.");
    return;
  }
  const say = async (text: string) => { if (msgId) await deps.tg.edit(msgId, text); else await deps.tg.send(text); };
  let r: { applied: number[]; refused: Array<{ id: number; error: string }> };
  try { r = await deps.office.approveGroup(group); } catch (err) { await deps.tg.answer(cq.id); await say(`⚠️ الفريق متنفذش: ${errorText(err)}`); return; }
  const label = (id: number) => { const p = list.find((x) => x.id === id); return p?.hire ? `${p.hire.name} (${p.hire.role})` : `#${id}`; };
  const lines = [`👥 الفريق المقترح #${group}:`];
  if (r.applied.length) lines.push(`${APPROVED} واتنفذ: ${r.applied.map(label).join("، ")}`);
  for (const x of r.refused) lines.push(`⚠️ ${label(x.id)} متنفذش: ${x.error}`);
  await deps.tg.answer(cq.id);
  await say(lines.join("\n"));
}

// One founder proposal: the office applies it (or refuses: the cap, an employee who left); the card is edited to what happened.
async function onProposalButton(cq: any, act: "oa" | "or", id: number, deps: Deps) {
  const p = (await deps.office.proposals()).find((x) => x.id === id);
  if (!p || p.status !== "pending") { await deps.tg.answer(cq.id, ALREADY_CLOSED); return; } // Review Focus 3
  const msgId = Number(cq.message?.message_id);
  const what = p.client?.name ?? (p.hire ? `${p.hire.name} (${p.hire.role})` : p.skill?.name ?? p.scouting?.name ?? p.skillSource?.repo ?? p.exam?.skill ?? p.target ?? "");
  try {
    if (act === "oa") {
      const applied = await deps.office.approveProposal(id);
      if (applied.result?.startsWith("failed:")) throw Error(applied.result);
    }
    else await deps.office.rejectProposal(id);
  } catch (err) {
    await deps.tg.answer(cq.id);
    if (msgId) await deps.tg.edit(msgId, `⚠️ اقتراح #${id} (${what}) متنفذش: ${errorText(err)}`);
    return;
  }
  await deps.tg.answer(cq.id);
  if (msgId) await deps.tg.edit(msgId, `${act === "oa" ? APPROVED : REJECTED}: ${p.delegated ? "اقتراح التوظيف" : "اقتراح المؤسِّس"} #${id} — ${what}`);
}

// Cards for founder proposals the bot has not shown yet (`seen` is updated). Pending ones found on start-up are shown too:
// they still wait for a decision. A new team of two or more first gets its team card (approve all / reject all).
async function sendProposal(deps: Deps, card: ProposalCard) {
  for (const part of card.parts ?? []) await deps.tg.send(part);
  await deps.tg.send(card.text, card.buttons);
}

export function newProposalCards(seen: Set<number | string>, pending: Proposal[], employees: Member[], caps: Capability[] = []): ProposalCard[] {
  const out: Array<{ text: string; buttons: Button[] }> = [];
  const open = pending.filter((p) => p.status === "pending");
  for (const p of open) {
    if (seen.has(p.id)) continue;
    if (p.group !== undefined && !seen.has(`g${p.group}`)) {
      seen.add(`g${p.group}`);
      const team = open.filter((x) => x.group === p.group && !seen.has(x.id));
      if (team.length > 1) out.push(teamCard(team, caps));
    }
    seen.add(p.id);
    out.push(proposalCard(p, employees, caps));
  }
  return out;
}

// What the watcher sends for a board that changed since `prev`: an approval card for each task newly in review, a problem card
// for each newly blocked one, nothing for a task the bot changed itself (its quiet mark is used up here).
export function diffBoard(prev: Map<number, string>, board: { tasks: Task[] }, employees: Array<{ id: string; name: string }>, quota: Quota, state: BotState): Array<{ text: string; buttons?: Button[] }> {
  const out: Array<{ text: string; buttons?: Button[] }> = [];
  for (const k of board.tasks) {
    if (prev.get(k.id) === k.status) continue;
    if (state.quiet?.delete(k.id)) continue;
    if (k.status === "review" && !k.skill && !k.method?.output) out.push(reviewCard(k, employees.find(e => e.id === k.owner)?.name ?? k.owner));
    else if (k.status === "blocked" && !k.exam && !(k.stage === "brief" && k.method?.brief?.questions.length)) out.push({ text: problemCard(k, quota) });
  }
  return out;
}

async function sendOutput(deps: Deps, task: number) {
  const file = await deps.office.output(task);
  if (file) await deps.tg.sendDocument(file);
}

export async function syncQuality(deps: Deps, tasks: Task[], members: Member[]) {
  const state = (deps.state ??= {}), sent = (state.qualitySeen ??= new Set());
  const once = async (key: string, send: () => Promise<unknown>) => {
    if (sent.has(key)) return;
    await send();
    sent.add(key);
    deps.saveActions?.();
  };
  for (const task of tasks) if (task.status === "blocked" && task.stage === "brief" && task.method?.brief?.questions.length) {
    const card = briefCard(task, members);
    await once(`brief:${task.id}:${task.method.brief.askedAt}`, () => deps.tg.send(card.text, card.buttons));
  }
  for (const task of tasks) if (task.status === "review" && (task.skill || task.method?.output)) {
    const key = `review:${task.id}:${task.method?.checks.at(-1)?.ts ?? task.updated}`;
    if (task.method?.output) await once(`${key}:file`, () => sendOutput(deps, task.id));
    const card = taskDetail(task, members);
    await once(key, () => deps.tg.send(card.text, card.buttons));
  }
  const { results, regressions, scoped } = await deps.office.exams();
  for (const result of results) {
    const training = scoped?.some(s => s.employee === result.employee && s.skill === result.skill && s.minRun <= result.id);
    const card = examCard(result, members, training);
    for (const c of result.cases) await once(`exam:${result.id}:file:${c.task}`, () => sendOutput(deps, c.task));
    await once(`exam:${result.id}`, () => deps.tg.send(card.text, card.buttons));
  }
  for (const change of regressions) if (change.lower.length) await once(`regression:${change.id}`, () => sendLines(deps.tg, regressionReport(change, members).split("\n")));
  const now = deps.now();
  if (now.getDay() === 6 && hhmmOf(now) >= "10:00") await once(`weekly:${dayOf(now)}`, async () => sendLines(deps.tg, weeklyQuality(await deps.office.quality(7), members).split("\n")));
}

// "9:00" → "09:00"; anything that is not a time → `fallback`.
export function normHHMM(v: string | undefined, fallback = "00:00"): string {
  const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(v ?? "");
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return fallback;
  return `${m[1].padStart(2, "0")}:${m[2]}`;
}

// ---- the running bot ----
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hhmmOf = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
const dayOf = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;

async function main() {
  const token = process.env.TELEGRAM_BOT_TOKEN, chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) { console.error("TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are required (see docs/AGENCY.md)."); process.exit(1); }
  const approverId = process.env.TELEGRAM_APPROVER_ID;
  if (chatId.startsWith("-") && !/^\d+$/.test(approverId ?? "")) { console.error("TELEGRAM_APPROVER_ID is required for Telegram groups."); process.exit(1); }
  const approvalKey = process.env.PO_APPROVAL_KEY;
  if (!/^[a-f0-9]{64}$/i.test(approvalKey ?? "")) { console.error("PO_APPROVAL_KEY is required for approval requests (see docs/AGENCY.md)."); process.exit(1); }
  const base = (process.env.PO_URL ?? `http://127.0.0.1:${officePort()}`).replace(/\/$/, "");
  const officeId = process.env.PO_OFFICE || undefined;
  const office = officeClient(base, officeId, approvalKey);
  const tg = telegramClient(token, chatId);
  const scope = createHash("sha256").update(JSON.stringify([token.split(":")[0], chatId, base, officeId, approvalKey])).digest("hex");
  const file = path.join(process.env.PIXEL_OFFICE_HOME || path.join(os.homedir(), ".pixel-office"), "telegram", `${scope}.json`);
  const previous = readJsonSafe<{ seen: string[]; cards: Array<[string, number]>; previews: Array<[string, { photos: boolean; parts: number }]>; quality?: string[] } | null>(file, () => null, {
    label: "telegram approvals", validate: (d) => !!d && typeof d === "object" && ["seen", "cards", "previews"].every((k) => Array.isArray((d as Record<string, unknown>)[k])),
  });
  const state: BotState = previous ? { actionsPrimed: true, actionsSeen: new Set(previous.seen), actionCards: new Map(previous.cards), actionPreviews: new Map(previous.previews), qualitySeen: new Set(previous.quality ?? []) } : {};
  const saveActions = () => writeJsonAtomicSync(file, { seen: [...state.actionsSeen ?? []], cards: [...state.actionCards ?? []], previews: [...state.actionPreviews ?? []], quality: [...state.qualitySeen ?? []] });
  const deps: Deps = { office, tg, chatId, approverId, now: () => new Date(), state, saveActions };
  const morning = normHHMM(process.env.REPORT_MORNING, "09:00"), evening = normHHMM(process.env.REPORT_EVENING, "21:00");
  // a report whose time already passed today is not sent on start-up (a restart must not repeat it)
  const start = new Date();
  const sent = { morning: hhmmOf(start) >= morning ? dayOf(start) : "", evening: hhmmOf(start) >= evening ? dayOf(start) : "" };
  let lastEvening = Date.now() - 24 * 3600e3;
  let snapshot: Map<number, string> | undefined;
  const seenProposals = new Set<number | string>();

  const watch = async () => {
    for (;;) {
      try {
        const now = new Date(), [board, quota, employees] = await Promise.all([office.board(), office.quota(), office.employees()]);
        const prev = snapshot;
        snapshot = new Map(board.tasks.map((k: Task) => [k.id, k.status]));
        if (prev) for (const c of diffBoard(prev, board, employees, quota, deps.state!)) await tg.send(c.text, c.buttons);
        await syncActions(deps, await office.actions(), employees, await office.capabilities());
        const pending = await office.proposals("pending");
        if (pending.some((p) => !seenProposals.has(p.id))) for (const c of newProposalCards(seenProposals, pending, employees, await office.capabilities())) await sendProposal(deps, c);
        if (hhmmOf(now) >= morning && sent.morning !== dayOf(now)) { sent.morning = dayOf(now); await tg.send(morningReport(board, quota, employees)); }
        if (hhmmOf(now) >= evening && sent.evening !== dayOf(now)) { sent.evening = dayOf(now); await tg.send(eveningReport(board, quota, employees, lastEvening)); lastEvening = now.getTime(); }
        await syncQuality(deps, board.tasks, employees);
        const clients = await office.clients().catch(() => undefined);
        const notices = (state.qualitySeen ??= new Set());
        const missing = new Set(clients?.missing.map(c => "client-missing:" + c.id) ?? []);
        if (clients) for (const key of notices) if (key.startsWith("client-missing:") && !missing.has(key)) notices.delete(key);
        for (const client of clients?.missing ?? []) {
          const key = "client-missing:" + client.id;
          if (!notices.has(key)) { await tg.send(`مجلد العميل ${client.name} مش متاح. مهامه اتوقفت.`); notices.add(key); saveActions(); }
        }
      } catch (err) { console.error("[bot] office check:", err instanceof Error ? err.message : err); }
      await sleep(30e3);
    }
  };
  void watch();

  let offset = 0;
  for (;;) {
    try {
      for (const u of await tg.updates(offset)) {
        offset = Math.max(offset, Number(u.update_id) + 1);
        await handleUpdate(u as Update, deps).catch((err) => console.error("[bot] update:", err instanceof Error ? err.message : err));
      }
    } catch (err) { console.error("[bot] poll:", err instanceof Error ? err.message : err); await sleep(5e3); }
  }
}

// The office's port from its config (global mode: $PIXEL_OFFICE_HOME or ~/.pixel-office/config.json), else the default.
function officePort(): number {
  const home = process.env.PIXEL_OFFICE_HOME || path.join(os.homedir(), ".pixel-office");
  try { const p = Number(JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8")).port); if (p > 0) return p; } catch {}
  return Number(process.env.PORT) || 4747;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
