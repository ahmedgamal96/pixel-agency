// Requests for Ahmed's approval: anything an employee wants done outside the office. Pure: the office (index.ts) keeps the list in
// actions.json, brings the clock, and runs what is due through its handlers.

export type ActionStatus = "pending" | "approved" | "rejected" | "sent_back" | "running" | "done" | "failed";

export interface Action {
  id: number; by: string; capability: string; kind: string; summary: string;
  task?: number;
  client?: string; clientName?: string;
  preview: { text: string; images: string[] };
  payload: unknown;
  account?: string;     // Page and Instagram account selected when the Meta request was created
  approvalRef?: string; // distinguishes approval buttons across offices and reused request numbers
  at?: number;           // run no earlier than this (a scheduled publish)
  status: ActionStatus;
  created: number; decided?: number;
  note?: string;         // Ahmed's note on a reject or send back
  result?: { text: string; links: string[] };
  error?: string;
  tries: number; triedAt?: number;
  retry?: boolean; // a failure is tried again on its own (its handler says so); set when asked
  progress?: Record<string, unknown>; // per-step results a handler stores as it goes (a restart does not repeat them)
}

export const MAX_TRIES = 3;
export const RETRY_AFTER = 10 * 60e3;
export const UNCONFIRMED_DELIVERY = "نتيجة التنفيذ مش مؤكدة. راجع الحساب على Meta قبل ما تطلب الإجراء تاني.";

export function unconfirmedDelivery(a: Action): boolean {
  return Object.values(a.progress ?? {}).includes("sending") || (isMetaAction(a) && !a.account && a.status === "running");
}

export function isMetaAction(a: Pick<Action, "kind">): boolean {
  return a.kind === "meta.publish" || a.kind === "meta.reply";
}

// Ahmed's answer: only a pending request can be decided, and only once.
export function decide(a: Action, to: "approved" | "rejected" | "sent_back", now: number, note?: string): Action | { error: "already decided" } {
  if (a.status !== "pending") return { error: "already decided" };
  return { ...a, status: to, decided: now, ...(note ? { note } : {}) };
}

// What should run now: approved ones whose time has come, and failed ones of a kind that retries (3 tries, 10 minutes apart).
export function due(actions: Action[], now: number, retryKinds: Set<string>): Action[] {
  return actions.filter((a) =>
    (a.status === "approved" && (a.at === undefined || a.at <= now)) ||
    (a.status === "failed" && a.retry !== false && retryKinds.has(a.kind) && !unconfirmedDelivery(a) && a.tries < MAX_TRIES && now - (a.triedAt ?? 0) >= RETRY_AFTER));
}

// Marked before the handler runs: a second tick, or a second approval, finds it running.
export function start(a: Action, now: number): Action {
  return { ...a, status: "running", tries: a.tries + 1, triedAt: now };
}

export function finish(a: Action, r: { ok: true; text: string; links: string[] } | { ok: false; error: string }, now: number): Action {
  if (r.ok) { const { error: _e, ...rest } = a; return { ...rest, status: "done", result: { text: r.text, links: r.links }, triedAt: now }; }
  return { ...a, status: "failed", error: r.error, triedAt: now };
}

// Resume only work whose public writes are known. A transport failure and a crash can both hide an accepted write.
export function recover(actions: Action[]): Action[] {
  return actions.map((a) => {
    if (a.status !== "running") return a;
    if (unconfirmedDelivery(a)) return { ...a, status: "failed", retry: false, error: UNCONFIRMED_DELIVERY };
    const reply = a.kind === "meta.reply" ? a.progress?.reply as { id?: string; text?: string } | undefined : undefined;
    if (reply?.id && reply.text) return finish(a, { ok: true, text: reply.text, links: [] }, a.triedAt ?? a.created);
    if (a.retry === false) return { ...a, status: "failed", error: "السيرفر وقف قبل ما الطلب يخلص. اعمل طلب جديد لو الإجراء لسه مطلوب." };
    return { ...a, status: "approved", tries: Math.max(0, a.tries - 1) };
  });
}
