import type { Task } from "../server/board.js";
import type { Quota } from "../server/quota.js";
import type { Button, Member } from "./format.js";
import type { Proposal } from "../server/org.js";

// Thin clients: the office's local REST API and the Telegram Bot HTTP API, both through the built-in fetch.

export interface OfficeClient {
  employees(): Promise<Member[]>;
  board(): Promise<{ tasks: Task[] }>;
  quota(): Promise<Quota>;
  addTask(b: { owner: string; title: string; review: boolean }): Promise<Task>;
  startTask(id: number): Promise<unknown>;
  updateTask(id: number, patch: { status?: string; note?: string }): Promise<unknown>;
  proposals(status?: Proposal["status"]): Promise<Proposal[]>;
  approveProposal(id: number): Promise<Proposal>;
  rejectProposal(id: number, note?: string): Promise<Proposal>;
}

export interface TelegramClient {
  send(text: string, buttons?: Button[]): Promise<{ message_id: number }>;
  edit(messageId: number, text: string): Promise<unknown>;
  answer(callbackId: string, text?: string): Promise<unknown>;
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as T;
}

export function officeClient(base: string, office?: string): OfficeClient {
  let id = office;
  const officeId = async () => (id ??= (await json<Array<{ id: string }>>(await fetch(`${base}/api/offices`)))[0]?.id);
  const url = async (p: string) => `${base}/api/offices/${encodeURIComponent((await officeId()) ?? "")}${p}`;
  const send = async <T>(method: string, p: string, body?: unknown) =>
    json<T>(await fetch(await url(p), { method, headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined }));
  return {
    employees: async () => (await send<Array<{ id: string; name: string; department?: string | null }>>("GET", "/employees")).map((e) => ({ id: e.id, name: e.name, department: e.department ?? null })),
    board: () => send("GET", "/board"),
    quota: () => send("GET", "/quota"),
    addTask: (b) => send("POST", "/board/tasks", b),
    startTask: (tid) => send("POST", `/board/tasks/${tid}/start`),
    updateTask: (tid, patch) => send("PUT", `/board/tasks/${tid}`, patch),
    proposals: (status) => send("GET", `/hr/proposals${status ? `?status=${encodeURIComponent(status)}` : ""}`),
    approveProposal: (pid) => send("POST", `/hr/proposals/${pid}/approve`, {}),
    rejectProposal: (pid, note) => send("POST", `/hr/proposals/${pid}/reject`, note ? { note } : {}),
  };
}

export function telegramClient(token: string, chatId: string) {
  const call = async <T>(method: string, body: Record<string, unknown>): Promise<T> => {
    const r = await json<{ ok: boolean; result: T; description?: string }>(await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }));
    if (!r.ok) throw new Error(r.description ?? method);
    return r.result;
  };
  const keyboard = (buttons?: Button[]) => buttons?.length ? { reply_markup: { inline_keyboard: [buttons.map((b) => ({ text: b.text, callback_data: b.data }))] } } : {};
  const client: TelegramClient & { updates(offset: number): Promise<Array<Record<string, any>>> } = {
    send: (text, buttons) => call("sendMessage", { chat_id: chatId, text, ...keyboard(buttons) }),
    edit: (messageId, text) => call("editMessageText", { chat_id: chatId, message_id: messageId, text }),
    answer: (callbackId, text) => call("answerCallbackQuery", { callback_query_id: callbackId, ...(text ? { text } : {}) }),
    updates: (offset) => call("getUpdates", { offset, timeout: 50, allowed_updates: ["message", "callback_query"] }),
  };
  return client;
}
