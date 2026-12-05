// Requests for Ahmed's approval: anything an employee wants done outside the office. Pure: the office (index.ts) keeps the list in
// actions.json, brings the clock, and runs what is due through its handlers.

export type ActionStatus = "pending" | "approved" | "rejected" | "sent_back" | "running" | "done" | "failed";

export interface Action {
  id: number; by: string; capability: string; kind: string; summary: string;
  preview: { text: string; images: string[] };
  payload: unknown;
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

// Ahmed's answer: only a pending request can be decided, and only once.
export function decide(a: Action, to: "approved" | "rejected" | "sent_back", now: number, note?: string): Action | { error: "already decided" } {
  if (a.status !== "pending") return { error: "already decided" };
  return { ...a, status: to, decided: now, ...(note ? { note } : {}) };
}

// What should run now: approved ones whose time has come, and failed ones of a kind that retries (3 tries, 10 minutes apart).
export function due(actions: Action[], now: number, retryKinds: Set<string>): Action[] {
  return actions.filter((a) =>
    (a.status === "approved" && (a.at === undefined || a.at <= now)) ||
    (a.status === "failed" && retryKinds.has(a.kind) && a.tries < MAX_TRIES && now - (a.triedAt ?? 0) >= RETRY_AFTER));
}

// Marked before the handler runs: a second tick, or a second approval, finds it running.
export function start(a: Action, now: number): Action {
  return { ...a, status: "running", tries: a.tries + 1, triedAt: now };
}

export function finish(a: Action, r: { ok: true; text: string; links: string[] } | { ok: false; error: string }, now: number): Action {
  if (r.ok) { const { error: _e, ...rest } = a; return { ...rest, status: "done", result: { text: r.text, links: r.links }, triedAt: now }; }
  return { ...a, status: "failed", error: r.error, triedAt: now };
}

// After a restart: a request left running goes back to approved, that try not counted; its progress stays, so the handler skips
// the steps already done.
export function recover(actions: Action[]): Action[] {
  return actions.map((a) => (a.status === "running" ? { ...a, status: "approved" as const, tries: Math.max(0, a.tries - 1) } : a));
}
