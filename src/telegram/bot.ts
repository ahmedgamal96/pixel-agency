import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";
import type { Task } from "../server/board.js";
import type { Quota } from "../server/quota.js";
import { officeClient, telegramClient, type OfficeClient, type TelegramClient } from "./api.js";
import { type Button, ALREADY_CLOSED, APPROVED, REJECTED, eveningReport, morningReport, parseCallback, problemCard, reviewCard } from "./format.js";

// The Telegram bot: Ahmed follows the office and approves work from his phone. A separate process that talks to the office
// only through its local REST API. It answers one chat (TELEGRAM_CHAT_ID); everything else is ignored without a word.

export interface Deps {
  office: OfficeClient;
  tg: TelegramClient;
  chatId: string;
  now(): Date;
  state?: BotState;
}

export interface BotState {
  awaitingNote?: number; // after "send back": the next text is the note for this task
  quiet?: Set<number>;   // tasks the bot itself just changed: the next board diff sends no card for them
}

// deliberately loose: Telegram's update objects
type Update = { update_id: number; message?: any; callback_query?: any };

const HELP = [
  "الأوامر:",
  "/task <id الموظف> <العنوان> — مهمة جديدة تبدأ على طول وتستنى موافقتك",
  "/status — تقرير دلوقتي",
  "/help — الرسالة دي",
].join("\n");

export async function handleUpdate(update: Update, deps: Deps): Promise<void> {
  const cq = update.callback_query;
  const chat = String(cq ? cq.message?.chat?.id ?? cq.from?.id : update.message?.chat?.id ?? "");
  if (!chat || chat !== String(deps.chatId)) return; // Review Focus 4: not Ahmed's chat → silence, no office call
  const state = (deps.state ??= {});
  if (cq) return onButton(cq, deps, state);
  const text = String(update.message?.text ?? "").trim();
  if (!text) return;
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
  if (text.startsWith("/")) state.awaitingNote = undefined; // a command ends a pending "send back"
  const [cmd, ...rest] = text.split(/\s+/);
  if (cmd === "/task") {
    const [owner, ...words] = rest;
    const title = words.join(" ").trim();
    const employees = await deps.office.employees();
    if (!owner || !title || !employees.some((e) => e.id === owner)) {
      await deps.tg.send(`اكتبها كده: /task <id الموظف> <العنوان>\nالموظفين: ${employees.map((e) => `${e.id} (${e.name})`).join("، ")}`);
      return;
    }
    const k = await deps.office.addTask({ owner, title, review: true });
    await deps.office.startTask(k.id);
    await deps.tg.send(`🆕 #${k.id} «${title}» راحت لـ ${employees.find((e) => e.id === owner)!.name} وبدأت.`);
    return;
  }
  if (cmd === "/status") {
    const [board, quota, employees] = await Promise.all([deps.office.board(), deps.office.quota(), deps.office.employees()]);
    await deps.tg.send(morningReport(board, quota, employees));
    return;
  }
  await deps.tg.send(HELP);
}

async function onButton(cq: any, deps: Deps, state: NonNullable<Deps["state"]>) {
  const p = parseCallback(String(cq.data ?? ""));
  if (!p) { await deps.tg.answer(cq.id); return; }
  const k = (await deps.office.board()).tasks.find((x) => x.id === p.id);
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

// What the watcher sends for a board that changed since `prev`: an approval card for each task newly in review, a problem card
// for each newly blocked one, nothing for a task the bot changed itself (its quiet mark is used up here).
export function diffBoard(prev: Map<number, string>, board: { tasks: Task[] }, employees: Array<{ id: string; name: string }>, quota: Quota, state: BotState): Array<{ text: string; buttons?: Button[] }> {
  const out: Array<{ text: string; buttons?: Button[] }> = [];
  for (const k of board.tasks) {
    if (prev.get(k.id) === k.status) continue;
    if (state.quiet?.delete(k.id)) continue;
    if (k.status === "review") { const c = reviewCard(k, employees.find((e) => e.id === k.owner)?.name ?? k.owner); out.push({ text: c.text, buttons: c.buttons }); }
    else if (k.status === "blocked") out.push({ text: problemCard(k, quota) });
  }
  return out;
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
  const base = (process.env.PO_URL ?? `http://127.0.0.1:${officePort()}`).replace(/\/$/, "");
  const office = officeClient(base, process.env.PO_OFFICE || undefined);
  const tg = telegramClient(token, chatId);
  const deps: Deps = { office, tg, chatId, now: () => new Date(), state: {} };
  const morning = normHHMM(process.env.REPORT_MORNING, "09:00"), evening = normHHMM(process.env.REPORT_EVENING, "21:00");
  // a report whose time already passed today is not sent on start-up (a restart must not repeat it)
  const start = new Date();
  const sent = { morning: hhmmOf(start) >= morning ? dayOf(start) : "", evening: hhmmOf(start) >= evening ? dayOf(start) : "" };
  let lastEvening = Date.now() - 24 * 3600e3;
  let snapshot: Map<number, string> | undefined;

  const watch = async () => {
    for (;;) {
      try {
        const now = new Date(), [board, quota, employees] = await Promise.all([office.board(), office.quota(), office.employees()]);
        const prev = snapshot;
        snapshot = new Map(board.tasks.map((k: Task) => [k.id, k.status]));
        if (prev) for (const c of diffBoard(prev, board, employees, quota, deps.state!)) await tg.send(c.text, c.buttons);
        if (hhmmOf(now) >= morning && sent.morning !== dayOf(now)) { sent.morning = dayOf(now); await tg.send(morningReport(board, quota, employees)); }
        if (hhmmOf(now) >= evening && sent.evening !== dayOf(now)) { sent.evening = dayOf(now); await tg.send(eveningReport(board, quota, employees, lastEvening)); lastEvening = now.getTime(); }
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
