// What customers write to the page: Messenger and Instagram DMs, and comments on the posts the office published. Pure: the office
// (index.ts) fetches through meta.ts, keeps the threads in inbox.json and brings the clock.

export type Channel = "messenger" | "instagram_dm" | "facebook_comment" | "instagram_comment";
export interface InboxMessage { id: string; from: "customer" | "page"; text: string; at: number }
export interface Thread {
  id: string; channel: Channel; externalId: string; customer: { id: string; name: string };
  messages: InboxMessage[]; lastCustomerAt: number; status: "open" | "answered" | "closed"; updated: number;
}
export interface Fetched { channel: Channel; externalId: string; customer: { id: string; name: string }; messages: InboxMessage[] }

const PREFIX: Record<Channel, string> = { messenger: "m", instagram_dm: "i", facebook_comment: "fc", instagram_comment: "ic" };
export const threadId = (channel: Channel, externalId: string) => `${PREFIX[channel]}-${externalId}`.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 80);
const KEEP = 50; // messages kept per thread

// New messages into the threads (a message is known by its Graph id). A customer message opens the thread; a page message nobody
// here sent (an answer from the Meta inbox) marks it answered.
export function mergeFetched(threads: Thread[], fetched: Fetched[], now: number): { threads: Thread[]; newCustomerMessages: number } {
  const out = threads.map((t) => ({ ...t, messages: [...t.messages] }));
  let fresh = 0;
  for (const f of fetched) {
    const id = threadId(f.channel, f.externalId);
    let t = out.find((x) => x.id === id);
    if (!t) { t = { id, channel: f.channel, externalId: f.externalId, customer: f.customer, messages: [], lastCustomerAt: 0, status: "open", updated: now }; out.push(t); }
    const known = new Set(t.messages.map((x) => x.id));
    const added = f.messages.filter((x) => x.id && !known.has(x.id));
    if (!added.length) continue;
    t.messages = [...t.messages, ...added].sort((a, b) => a.at - b.at).slice(-KEEP);
    if (f.customer.name && t.customer.name !== f.customer.name) t.customer = f.customer;
    const customer = added.filter((x) => x.from === "customer");
    fresh += customer.length;
    t.lastCustomerAt = Math.max(t.lastCustomerAt, ...t.messages.filter((x) => x.from === "customer").map((x) => x.at));
    const last = t.messages[t.messages.length - 1];
    t.status = last.from === "customer" ? "open" : "answered";
    t.updated = now;
  }
  return { threads: out, newCustomerMessages: fresh };
}

// A DM may be answered only within 24 hours of the customer's last message (Meta's standard messaging window); comments always.
export const WINDOW = 24 * 3600e3;
export function windowOpen(t: Thread, now: number): boolean {
  if (t.channel === "facebook_comment" || t.channel === "instagram_comment") return true;
  return now - t.lastCustomerAt < WINDOW;
}

export function lastCustomerId(t: Thread): string {
  for (let i = t.messages.length - 1; i >= 0; i--) if (t.messages[i].from === "customer") return t.messages[i].id;
  return "";
}
