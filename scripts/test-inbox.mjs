// The inbox: Messenger / Instagram DMs and comments. The pure merge (inbox.ts), the Graph calls (fake fetch), then a real office
// against a fake Graph server (harness). Runs against dist/ (npm run build).
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const dist = path.resolve(import.meta.dirname, "..", "dist", "server");
const { mergeFetched, windowOpen, lastCustomerId } = await import(path.join(dist, "inbox.js"));
const H = 3600e3, now = 1_800_000_000_000;

// ---- merge ----
const fetchedDM = (msgs) => ({ channel: "messenger", externalId: "conv1", customer: { id: "c1", name: "Mona" }, messages: msgs });
const m = (id, from, text, at) => ({ id, from, text, at });
{
  let r = mergeFetched([], [fetchedDM([m("m1", "customer", "Hi, price?", now - 2 * H)])], now);
  assert.equal(r.newCustomerMessages, 1);
  assert.equal(r.threads.length, 1);
  const th = r.threads[0];
  assert.equal(th.status, "open");
  assert.equal(th.lastCustomerAt, now - 2 * H);
  assert.equal(lastCustomerId(th), "m1");
  // the same fetch again → nothing new (dedupe by message id)
  r = mergeFetched(r.threads, [fetchedDM([m("m1", "customer", "Hi, price?", now - 2 * H)])], now);
  assert.equal(r.newCustomerMessages, 0);
  assert.equal(r.threads[0].messages.length, 1);
  // a page message we did not send (someone answered from the Meta inbox) → answered
  r = mergeFetched(r.threads, [fetchedDM([m("m1", "customer", "Hi, price?", now - 2 * H), m("p1", "page", "200 EGP", now - H)])], now);
  assert.equal(r.threads[0].status, "answered");
  assert.equal(r.newCustomerMessages, 0);
  // the customer writes again → open, counted
  r = mergeFetched(r.threads, [fetchedDM([m("m2", "customer", "Thanks! Delivery?", now - 10 * 60e3)])], now);
  assert.equal(r.threads[0].status, "open");
  assert.equal(r.newCustomerMessages, 1);
  assert.equal(lastCustomerId(r.threads[0]), "m2");
  assert.deepEqual(r.threads[0].messages.map((x) => x.id), ["m1", "p1", "m2"], "kept in time order");
}
// the 24-hour window: DMs only; comments always
{
  const dm = (ago) => ({ id: "x", channel: "instagram_dm", externalId: "e", customer: { id: "c", name: "n" }, messages: [], lastCustomerAt: now - ago, status: "open", updated: now });
  assert.equal(windowOpen(dm(23 * H), now), true);
  assert.equal(windowOpen(dm(25 * H), now), false);
  assert.equal(windowOpen({ ...dm(30 * 24 * H), channel: "facebook_comment" }, now), true);
}
console.log("inbox merge ok");

// ---- the Graph calls (fake fetch) ----
const meta = await import(path.join(dist, "meta.js"));
const TOKEN = "EAA-inbox-SECRET";
const cfg = { pageId: "111", igUserId: "222", pageToken: TOKEN, graphVersion: "v21.0" };
const iso = (ms) => new Date(ms).toISOString().replace(".000Z", "+0000");
// a fake Graph: the conversations and comments below, and a record of what was sent
function graphState() {
  return {
    dms: { messenger: [], instagram: [] }, // [{ id, customer: {id,name}, messages: [{id, fromId, text, at}] }]
    comments: {},                          // postId → [{ id, from: {id,name}, text, at, replies: [...] }]
    sent: [], failConversations: 0, calls: 0,
  };
}
function graphHandler(st) {
  return (method, p, q, body) => {
    st.calls++;
    let mm;
    if (method === "GET" && (mm = /^\/111\/conversations$/.exec(p))) {
      st.convCalls = (st.convCalls ?? 0) + 1;
      if (st.failConversations) return [400, { error: { message: `(#200) Requires pages_messaging permission ${TOKEN}`, code: 200 } }];
      const list = st.dms[q.platform === "instagram" ? "instagram" : "messenger"];
      return [200, { data: list.map((c) => ({ id: c.id, participants: { data: [{ id: c.customer.id, name: c.customer.name, username: c.customer.name }, { id: q.platform === "instagram" ? "222" : "111", name: "Page" }] },
        messages: { data: c.messages.map((x) => ({ id: x.id, from: { id: x.fromId, name: x.fromId === "111" || x.fromId === "222" ? "Page" : c.customer.name, username: c.customer.name }, message: x.text, created_time: iso(x.at) })) } })) }];
    }
    if (method === "GET" && (mm = /^\/([\w]+)\/comments$/.exec(p))) {
      const list = st.comments[mm[1]] ?? [];
      return [200, { data: list.map((c) => ({ id: c.id, from: c.from, username: c.from.name, message: c.text, text: c.text, created_time: iso(c.at), timestamp: iso(c.at),
        comments: { data: (c.replies ?? []).map((r) => ({ id: r.id, from: r.from, message: r.text, created_time: iso(r.at) })) },
        replies: { data: (c.replies ?? []).map((r) => ({ id: r.id, from: r.from, username: r.from.name, text: r.text, timestamp: iso(r.at) })) } })) }];
    }
    if (method === "GET" && p === "/111") return [200, { followers_count: 1200 }];
    if (method === "GET" && p === "/222") return [200, { followers_count: 3400 }];
    if (method === "POST" && p === "/111/messages") { st.sent.push({ kind: "dm", body }); return [200, { recipient_id: JSON.parse(body.recipient).id, message_id: `mid.${st.sent.length}` }]; }
    if (method === "POST" && (mm = /^\/([\w]+)\/(comments|replies)$/.exec(p))) { st.sent.push({ kind: mm[2], to: mm[1], body }); return [200, { id: `r${st.sent.length}` }]; }
    return [404, { error: { message: `no route ${method} ${p}` } }];
  };
}
const asFetch = (handle) => async (url, init = {}) => {
  const u = new URL(String(url));
  const body = init.body ? Object.fromEntries(new URLSearchParams(init.body)) : {};
  const [status, json] = handle(init.method ?? "GET", u.pathname.replace(/^\/v[\d.]+/, ""), Object.fromEntries(u.searchParams), body);
  return new Response(JSON.stringify(json), { status });
};
{
  const st = graphState();
  st.dms.messenger.push({ id: "t_1", customer: { id: "c1", name: "Mona" }, messages: [{ id: "m1", fromId: "c1", text: "Price?", at: now - H }, { id: "m0", fromId: "111", text: "Welcome", at: now - 2 * H }] });
  st.dms.instagram.push({ id: "t_2", customer: { id: "c2", name: "omar.ig" }, messages: [{ id: "i1", fromId: "c2", text: "Size?", at: now - H }] });
  st.comments["111_9"] = [{ id: "fc1", from: { id: "c3", name: "Sara" }, text: "Nice!", at: now - H, replies: [{ id: "fr1", from: { id: "111", name: "Page" }, text: "Thanks", at: now - 30 * 60e3 }] }];
  st.comments["ig9"] = [{ id: "ic1", from: { id: "c4", name: "lina" }, text: "Where?", at: now - H }];
  const c = meta.metaClient(cfg, asFetch(graphHandler(st)), async () => {});
  const dms = await c.fetchDMs(now - 48 * H);
  assert.deepEqual(dms.map((d) => [d.channel, d.externalId, d.customer.name]).sort(), [["instagram_dm", "t_2", "omar.ig"], ["messenger", "t_1", "Mona"]]);
  const mona = dms.find((d) => d.externalId === "t_1");
  assert.deepEqual(mona.messages.map((x) => [x.id, x.from]), [["m0", "page"], ["m1", "customer"]], "in time order, the page told apart");
  const com = await c.fetchComments([{ platform: "facebook", id: "111_9" }, { platform: "instagram", id: "ig9" }], now - 48 * H);
  const fc = com.find((x) => x.channel === "facebook_comment");
  assert.deepEqual(fc.messages.map((x) => [x.id, x.from]), [["fc1", "customer"], ["fr1", "page"]]);
  assert.equal(com.find((x) => x.channel === "instagram_comment").customer.name, "lina");
  // sending: a DM is a RESPONSE to the customer; a comment reply goes under the comment
  const th = (channel, externalId, customer) => ({ id: "x", channel, externalId, customer, messages: [], lastCustomerAt: now, status: "open", updated: now });
  const r1 = await c.sendDM(th("messenger", "t_1", { id: "c1", name: "Mona" }), "200 EGP");
  assert.equal(st.sent[0].body.messaging_type, "RESPONSE");
  assert.equal(JSON.parse(st.sent[0].body.recipient).id, "c1");
  assert.equal(JSON.parse(st.sent[0].body.message).text, "200 EGP");
  assert.ok(r1.id);
  await c.replyComment(th("facebook_comment", "fc1", { id: "c3", name: "Sara" }), "You're welcome");
  await c.replyComment(th("instagram_comment", "ic1", { id: "c4", name: "lina" }), "Cairo");
  assert.deepEqual(st.sent.slice(1).map((x) => [x.kind, x.to]), [["comments", "fc1"], ["replies", "ic1"]]);
}
console.log("inbox graph ok");

// ---- a real office against a fake Graph server ----
{
  const { startOffice } = await import("./office-harness.mjs");
  const st = graphState();
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      const u = new URL(req.url, "http://x");
      const body = Object.fromEntries(new URLSearchParams(raw));
      const [status, json] = graphHandler(st)(req.method, u.pathname.replace(/^\/v[\d.]+/, ""), Object.fromEntries(u.searchParams), body);
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(json));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  st.dms.messenger.push({ id: "t_1", customer: { id: "c1", name: "Mona" }, messages: [{ id: "m1", fromId: "c1", text: "Price of the course?", at: Date.now() - 60e3 }] });
  // a conversation whose last customer message is 25 hours old (picked up by the first fetch, which looks back 7 days)
  st.dms.instagram.push({ id: "t_2", customer: { id: "c2", name: "omar.ig" }, messages: [{ id: "i1", fromId: "c2", text: "OLD-QUESTION", at: Date.now() - 25 * 3600e3 }] });
  const off = await startOffice({
    employees: { h: "capabilities: meta.inbox, meta.insights\n", z: "capabilities: meta.inbox\n", x: "" },
    files: { "meta.json": JSON.stringify({ pageId: "111", igUserId: "222", pageToken: TOKEN }) },
    env: { PIXEL_OFFICE_GRAPH_BASE: base, PIXEL_OFFICE_INBOX_MS: "300", PIXEL_OFFICE_TICK_MS: "300" },
  });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (what, fn) => { for (let i = 0; i < 75; i++) { const v = await fn(); if (v) return v; await sleep(200); } throw new Error(`timed out: ${what}`); };
  try {
    const { get, post, call } = off;
    const inboxTasks = async () => (await get("/board")).tasks.filter((k) => /^New messages/.test(k.title));
    // a new DM → one task for the first holder; not another on the next ticks
    const tasks = await until("inbox task", async () => { const l = await inboxTasks(); return l.length ? l : null; });
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].owner, "h", "the first holder (lowest id)");
    assert.match(tasks[0].title, /\(2\)/, "both new customer messages counted");
    await sleep(1200);
    assert.equal((await inboxTasks()).length, 1, "one task, not one per tick");
    // meta_insights (read only, no request): the followers; nothing published yet
    const ins = await call("h", "meta_insights", {});
    assert.equal(ins.isError, false, ins.text);
    assert.match(ins.text, /1200/);
    assert.match(ins.text, /3400/);
    assert.equal((await get("/actions")).length, 0, "no request for reading numbers");
    // the holder reads the thread and asks to reply
    const threads = (await call("h", "meta_threads", {})).text;
    assert.match(threads, /Price of the course\?/);
    assert.match(threads, /m-t_1/);
    const nope = await call("x", "meta_threads", {}).catch((e) => ({ isError: true, text: e.message }));
    assert.equal(nope.isError, true, "not for an employee without meta.inbox");
    for (const k of (await get("/board")).tasks) await off.put(`/board/tasks/${k.id}`, { status: "done" }); // free the employees
    assert.equal((await call("h", "meta_reply", { thread: "m-t_1", text: "It is 200 EGP" })).isError, false);
    const req1 = (await get("/actions?status=pending")).find((a) => a.kind === "meta.reply");
    assert.equal((await call("h", "meta_reply", { thread: "m-t_1", text: "Another answer" })).isError, false);
    const duplicate = (await get("/actions?status=pending")).find((a) => a.id !== req1.id);
    assert.match(req1.preview.text, /Price of the course\?/);
    assert.match(req1.preview.text, /It is 200 EGP/);
    assert.equal((await post(`/actions/${req1.id}/approve`, {})).status, 200);
    assert.equal((await post(`/actions/${duplicate.id}/approve`, {})).status, 200);
    await until("reply sent", async () => (await get("/actions")).find((a) => a.id === req1.id).status === "done");
    assert.equal((await get("/actions")).find((a) => a.id === duplicate.id).status, "failed", "distinct approvals for the same customer message still send one reply");
    assert.equal(st.sent.length, 1, "sent once");
    assert.equal(st.sent[0].body.messaging_type, "RESPONSE");
    assert.match((await call("h", "meta_threads", {})).text, /answered/);
    // Review Focus 4 (stale): the customer writes again before the approval → not sent, the employee is told why
    st.dms.messenger[0].messages.push({ id: "m2", fromId: "c1", text: "Hello? Delivery to Giza?", at: Date.now() });
    await until("m2 merged", async () => /Delivery to Giza/.test((await call("h", "meta_threads", {})).text));
    assert.equal((await call("h", "meta_reply", { thread: "m-t_1", text: "Yes" })).isError, false);
    st.dms.messenger[0].messages.push({ id: "m3", fromId: "c1", text: "And Alex?", at: Date.now() });
    await until("m3 merged", async () => /And Alex\?/.test((await call("h", "meta_threads", {})).text));
    const req2 = (await get("/actions?status=pending")).find((a) => a.kind === "meta.reply");
    await post(`/actions/${req2.id}/approve`, {});
    const stale = await until("stale", async () => { const a = (await get("/actions")).find((x) => x.id === req2.id); return a.status === "failed" ? a : null; });
    assert.match(stale.error, /stale/);
    assert.equal(st.sent.length, 1, "nothing sent");
    await sleep(800);
    assert.equal((await get("/actions")).find((x) => x.id === req2.id).status, "failed", "not retried");
    // (expired): the last customer message is 25 hours old
    await until("old thread merged", async () => /OLD-QUESTION/.test((await call("h", "meta_threads", {})).text));
    assert.equal((await call("h", "meta_reply", { thread: "i-t_2", text: "Sorry for the delay" })).isError, false);
    const req3 = (await get("/actions?status=pending")).find((a) => a.kind === "meta.reply");
    await post(`/actions/${req3.id}/approve`, {});
    const expired = await until("expired", async () => { const a = (await get("/actions")).find((x) => x.id === req3.id); return a.status === "failed" ? a : null; });
    assert.match(expired.error, /expired/);
    assert.equal(st.sent.length, 1);
    // a Graph permission error → back off (no call every tick) and one inbox_error event, without the token
    st.failConversations = 1;
    const errors = async () => (await get("/activity")).events.filter((e) => e.kind === "inbox_error");
    await until("inbox_error", async () => (await errors()).length > 0);
    const callsAfter = st.convCalls;
    await sleep(1500);
    assert.ok(st.convCalls - callsAfter <= 1, "backed off");
    assert.equal((await errors()).length, 1, "one event");
    assert.ok(!JSON.stringify(await errors()).includes(TOKEN), "no token in the event");
    assert.ok(!off.log().includes(TOKEN), "no token in the log");
  } catch (e) { console.error(off.log().slice(-3000)); throw e; }
  finally { await off.stop(); server.close(); }
}
console.log("inbox office ok");
console.log("inbox ok");
