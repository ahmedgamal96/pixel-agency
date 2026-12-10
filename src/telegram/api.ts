import type { Client, Delivery } from "../server/clients.js";
import type { Need, ScoutReport } from "../server/skill-scout.js";
import type { SkillSource } from "../server/skill-sources.js";
import type { Task } from "../server/board.js";
import type { Quota } from "../server/quota.js";
import type { Button, Member } from "./format.js";
import type { Proposal } from "../server/org.js";
import type { Capability } from "../server/capabilities.js";
import type { Action } from "../server/approvals.js";
import type { DirectChatResult } from "../server/employee.js";
import type { ModelUsageRow } from "../server/ledger.js";
import { CHAT_IMAGE_MAX, imageMediaType, type ImageInput } from "../server/chat-images.js";
import type { ExamResult } from "../server/exams.js";
import type { QualityOffice, Regression } from "../server/quality-office.js";

// Thin clients: the office's local REST API and the Telegram Bot HTTP API, both through the built-in fetch.

export interface ModelSelection {
  platform: string | null;
  models: Array<{ id: string; name: string; provider: string }>;
  employees: Array<{ id: string; name: string; manual: string | null; primary: string | null }>;
}

export interface SkillDevelopment {
  sources: SkillSource[]; needs: Need[]; scout: ScoutReport | null; skills: number;
  pending: Proposal[]; training: { employee: string; skill: string; name: string; minRun: number }[];
}
export type ClientOverview = Client & { team: Member[]; open: number; waiting: number; lastDelivery?: Delivery };
export interface OfficeClient {
  employees(): Promise<Member[]>;
  models(): Promise<ModelSelection>;
  usage(): Promise<{ byModel: ModelUsageRow[] }>;
  setModel(model: string | null, employee?: string): Promise<ModelSelection>;
  chat(employee: string, text: string, images?: ImageInput[]): Promise<DirectChatResult>;
  board(): Promise<{ tasks: Task[] }>;
  clients(): Promise<{ configured: boolean; clients: ClientOverview[]; missing: { id: string; name: string }[] }>;
  client(id: string): Promise<ClientOverview & { summary: string; preferences: string; deliveries: Delivery[]; tasks: Task[] }>;
  clientPreference(id: string, preference: string): Promise<Client>;
  clientStatus(id: string, status: "active" | "paused"): Promise<Client>;
  quota(): Promise<Quota>;
  addTask(b: { owner: string; title: string; detail?: string; review: boolean; skill?: string; client?: string }): Promise<Task>;
  briefAnswer(task: number, answer: string, askedAt?: number): Promise<Task>;
  output(task: number): Promise<{ data: Buffer; name: string } | undefined>;
  exams(): Promise<{ results: ExamResult[]; regressions: Regression[]; scoped?: { employee: string; skill: string; minRun: number }[] }>;
  skillDevelopment(): Promise<SkillDevelopment>;
  wantSkill(text: string): Promise<{ added: boolean; task: number }>;
  skillDocument(id: number): Promise<{ data: Buffer; name: string }>;
  skillExamDecision(result: number, approve: boolean, note?: string): Promise<unknown>;
  runExam(employee: string, skill: string): Promise<{ tasks: Task[] }>;
  examDecision(employee: string, approve: boolean, note?: string): Promise<unknown>;
  quality(days: number): Promise<ReturnType<QualityOffice["stats"]>>;
  startTask(id: number): Promise<{ launch: "started" | "queued" | "waiting" }>;
  stopTask(id: number): Promise<{ status: Task["status"] }>;
  updateTask(id: number, patch: { status?: string; note?: string; owner?: string }): Promise<unknown>;
  proposals(status?: Proposal["status"]): Promise<Proposal[]>;
  approveProposal(id: number): Promise<Proposal>;
  rejectProposal(id: number, note?: string): Promise<Proposal>;
  approveGroup(group: number): Promise<{ applied: number[]; refused: Array<{ id: number; error: string }> }>;
  rejectGroup(group: number, note?: string): Promise<{ rejected: number[] }>;
  capabilities(): Promise<Capability[]>;
  goal(): Promise<{ text: string }>;
  setGoal(text: string): Promise<{ text: string; task: number | null }>;
  actions(status?: Action["status"]): Promise<Action[]>;
  actionImage(id: number, n: number): Promise<{ data: Buffer; name: string }>;
  approveAction(id: number, ref?: string): Promise<Action>;
  rejectAction(id: number, note?: string, ref?: string): Promise<Action>;
  sendBackAction(id: number, note: string, ref?: string): Promise<Action>;
  editAction(id: number, text: string): Promise<Action>;
}

export interface TelegramClient {
  send(text: string, buttons?: Button[], replyTo?: number): Promise<{ message_id: number }>;
  sendPhotos(files: Array<{ data: Buffer; name: string }>, caption?: string): Promise<number[]>;
  sendDocument(file: { data: Buffer; name: string }): Promise<unknown>;
  downloadImage(fileId: string): Promise<ImageInput>;
  edit(messageId: number, text: string): Promise<unknown>;
  answer(callbackId: string, text?: string): Promise<unknown>;
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${(await res.text()).slice(0, 200)}`);
  return (await res.json()) as T;
}

export function officeClient(base: string, office?: string, approvalKey?: string): OfficeClient {
  let id = office;
  const officeId = async () => (id ??= (await json<Array<{ id: string }>>(await fetch(`${base}/api/offices`)))[0]?.id);
  const url = async (p: string) => `${base}/api/offices/${encodeURIComponent((await officeId()) ?? "")}${p}`;
  const approvalHeaders = approvalKey ? { authorization: `Bearer ${approvalKey}` } : undefined;
  const send = async <T>(method: string, p: string, body?: unknown) => {
    const directChat = method === "POST" && /^\/employees\/[^/]+\/chat$/.test(p);
    const decision = directChat || p.startsWith("/exams") || p.startsWith("/skill-development") || p.startsWith("/clients") || /^\/board\/tasks\/\d+\/(?:brief-answer|output)$/.test(p) || (method === "POST" && (p.startsWith("/org/") || /^\/board\/tasks\/\d+\/stop$/.test(p)));
    const headers = { ...(body ? { "content-type": "application/json" } : {}), ...(p.startsWith("/actions") || decision ? approvalHeaders : undefined) };
    return json<T>(await fetch(await url(p), { method, headers, redirect: "error", body: body ? JSON.stringify(body) : undefined, ...(directChat ? { signal: AbortSignal.timeout(125_000) } : {}) }));
  };
  return {
    employees: async () => (await send<Array<Member>>("GET", "/employees"))
      .map((e) => ({ id: e.id, name: e.name, department: e.department ?? null, role: e.role, model: e.model ?? null, capabilities: e.capabilities ?? [], clients: e.clients ?? [], founder: e.founder, manager: e.manager, status: e.status, ...(e.skills?.length ? { skills: e.skills } : {}), ...(e.trainee ? { trainee: true } : {}) })),
    models: () => send("GET", "/model-selection"),
    usage: () => send("GET", "/costs?days=7"),
    setModel: (model, employee) => send("PUT", "/model-selection", { model, employee }),
    chat: (employee, text, images) => send("POST", `/employees/${encodeURIComponent(employee)}/chat`, { text, images }),
    board: () => send("GET", "/board"),
    clients: () => send("GET", "/clients"),
    client: id => send("GET", "/clients/" + encodeURIComponent(id)),
    clientPreference: (id, preference) => send("PUT", "/clients/" + encodeURIComponent(id), { preference }),
    clientStatus: (id, status) => send("PUT", "/clients/" + encodeURIComponent(id), { status }),
    quota: () => send("GET", "/quota"),
    addTask: (b) => send("POST", "/board/tasks", b),
    briefAnswer: (id, answer, askedAt) => send("POST", `/board/tasks/${id}/brief-answer`, { answer, askedAt }),
    output: async (id) => {
      const result = await fetch(await url(`/board/tasks/${id}/output`), { headers: approvalHeaders, redirect: "error", signal: AbortSignal.timeout(20_000) });
      if (result.status === 404) return;
      if (!result.ok) throw Error(`Output: HTTP ${result.status}`);
      const meta = result.headers.get("content-disposition") ?? "";
      const encoded = /filename\*=UTF-8''([^;]+)/i.exec(meta)?.[1];
      const name = encoded ? decodeURIComponent(encoded) : /filename="([^"\r\n]+)"/.exec(meta)?.[1] ?? `task-${id}.txt`;
      return { data: Buffer.from(await result.arrayBuffer()), name };
    },
    exams: () => send("GET", "/exams"),
    skillDevelopment: () => send("GET", "/skill-development"),
    wantSkill: text => send("POST", "/skill-development/want", { text }),
    skillExamDecision: (result, approve, note) => send("POST", "/exams/decision", { result, approve, note }),
    skillDocument: async id => {
      const res = await fetch(await url(`/org/proposals/${id}/skill-document`), { headers: approvalHeaders, redirect: "error", signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw Error(`Skill document: HTTP ${res.status}`);
      return { data: Buffer.from(await res.arrayBuffer()), name: `skill-${id}-SKILL.md` };
    },
    runExam: (employee, skill) => send("POST", "/exams/run", { employee, skill }),
    examDecision: (employee, approve, note) => send("POST", "/exams/decision", { employee, approve, note }),
    quality: (days) => send("GET", `/quality?days=${days}`),
    startTask: (tid) => send("POST", `/board/tasks/${tid}/start`),
    stopTask: (tid) => send("POST", `/board/tasks/${tid}/stop`),
    updateTask: (tid, patch) => send("PUT", `/board/tasks/${tid}`, patch),
    proposals: (status) => send("GET", `/org/proposals${status ? `?status=${encodeURIComponent(status)}` : ""}`),
    approveProposal: (pid) => send("POST", `/org/proposals/${pid}/approve`, {}),
    rejectProposal: (pid, note) => send("POST", `/org/proposals/${pid}/reject`, note ? { note } : {}),
    approveGroup: (g) => send("POST", `/org/groups/${g}/approve`, {}),
    rejectGroup: (g, note) => send("POST", `/org/groups/${g}/reject`, note ? { note } : {}),
    capabilities: () => send("GET", "/capabilities"),
    goal: () => send("GET", "/company/goal"),
    setGoal: (text) => send("PUT", "/company/goal", { text }),
    actions: (status) => send("GET", `/actions${status ? `?status=${encodeURIComponent(status)}` : ""}`),
    actionImage: async (aid, n) => {
      const res = await fetch(await url(`/actions/${aid}/image/${n}`), { headers: approvalHeaders, redirect: "error", signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      const type = res.headers.get("content-type") ?? "";
      return { data: Buffer.from(await res.arrayBuffer()), name: `image${n}.${/png/.test(type) ? "png" : /webp/.test(type) ? "webp" : "jpg"}` };
    },
    approveAction: (aid, ref) => send("POST", `/actions/${aid}/approve`, { ref }),
    rejectAction: (aid, note, ref) => send("POST", `/actions/${aid}/reject`, { note, ref }),
    sendBackAction: (aid, note, ref) => send("POST", `/actions/${aid}/sendback`, { note, ref }),
    editAction: (aid, text) => send("PUT", `/actions/${aid}/preview`, { text }),
  };
}

export function telegramClient(token: string, chatId: string) {
  const call = async <T>(method: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> => {
    const r = await json<{ ok: boolean; result: T; description?: string }>(await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal,
    }));
    if (!r.ok) throw new Error(r.description ?? method);
    return r.result;
  };
  const keyboard = (buttons?: Button[]) => buttons?.length ? { reply_markup: { inline_keyboard: [buttons.map((b) => ({ text: b.text, callback_data: b.data }))] } } : {};
  // photos go as multipart: one sendPhoto, or one sendMediaGroup for 2–10 (the caption on the first)
  const upload = async <T>(method: string, form: FormData): Promise<T> => {
    const r = await json<{ ok: boolean; result: T; description?: string }>(await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: "POST", body: form }));
    if (!r.ok) throw new Error(r.description ?? method);
    return r.result;
  };
  const client: TelegramClient & { updates(offset: number): Promise<Array<Record<string, any>>> } = {
    send: (text, buttons, replyTo) => call("sendMessage", { chat_id: chatId, text, ...keyboard(buttons), ...(replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}) }),
    downloadImage: async (fileId) => {
      const signal = AbortSignal.timeout(20_000);
      const file = await call<{ file_path?: string; file_size?: number }>("getFile", { file_id: fileId }, signal);
      const segments = file.file_path?.split("/");
      if (!segments?.length || segments.some((part) => !/^[a-zA-Z0-9_.-]+$/.test(part) || part === "." || part === "..")) throw new Error("No valid Telegram file path");
      if ((file.file_size ?? 0) > CHAT_IMAGE_MAX) throw new Error("Image too large");
      const res = await fetch(`https://api.telegram.org/file/bot${token}/${segments.join("/")}`, { signal, redirect: "error" });
      if (!res.ok || !res.body) throw new Error("Telegram image download failed");
      const reader = res.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > CHAT_IMAGE_MAX) { await reader.cancel(); throw new Error("Image too large"); }
        chunks.push(value);
      }
      const data = Buffer.concat(chunks);
      const type = imageMediaType(data);
      if (!type) throw new Error("Unsupported image format");
      return { media_type: type, data: data.toString("base64") };
    },
    sendPhotos: async (files, caption) => {
      const list = files.slice(0, 10);
      if (!list.length) return [];
      const form = new FormData();
      form.set("chat_id", chatId);
      if (list.length === 1) {
        form.set("photo", new Blob([new Uint8Array(list[0].data)]), list[0].name);
        if (caption) form.set("caption", caption.slice(0, 1024));
        return [(await upload<{ message_id: number }>("sendPhoto", form)).message_id];
      }
      list.forEach((f, i) => form.set(`f${i}`, new Blob([new Uint8Array(f.data)]), f.name));
      form.set("media", JSON.stringify(list.map((_, i) => ({ type: "photo", media: `attach://f${i}`, ...(i === 0 && caption ? { caption: caption.slice(0, 1024) } : {}) }))));
      return (await upload<Array<{ message_id: number }>>("sendMediaGroup", form)).map((m) => m.message_id);
    },
    sendDocument: async (file) => {
      const form = new FormData();
      form.set("chat_id", chatId);
      form.set("document", new Blob([new Uint8Array(file.data)]), file.name);
      return upload("sendDocument", form);
    },
    edit: (messageId, text) => call("editMessageText", { chat_id: chatId, message_id: messageId, text }),
    answer: (callbackId, text) => call("answerCallbackQuery", { callback_query_id: callbackId, ...(text ? { text } : {}) }),
    updates: (offset) => call("getUpdates", { offset, timeout: 50, allowed_updates: ["message", "callback_query"] }),
  };
  return client;
}
