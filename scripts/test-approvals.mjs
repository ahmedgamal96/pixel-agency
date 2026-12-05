// The approval gate: the pure request model (approvals.ts), then the gate in a real office (harness).
// Runs against dist/ (npm run build).
import assert from "node:assert/strict";
import path from "node:path";

const dist = path.resolve(import.meta.dirname, "..", "dist", "server");
const { decide, due, finish, start } = await import(path.join(dist, "approvals.js"));

const now = 1_000_000_000_000, MIN = 60e3;
const act = (id, extra = {}) => ({ id, by: "sara", capability: "test", kind: "test.echo", summary: `s${id}`, preview: { text: "p", images: [] }, payload: {}, status: "pending", created: now - MIN, tries: 0, ...extra });

// decide: once only
{
  const a = decide(act(1), "approved", now);
  assert.equal(a.status, "approved");
  assert.equal(a.decided, now);
  assert.deepEqual(decide(a, "rejected", now + 1), { error: "already decided" });
  assert.equal(decide(act(2), "sent_back", now).status, "sent_back");
  assert.equal(decide(act(3), "rejected", now).status, "rejected");
  assert.deepEqual(decide({ ...act(4), status: "running" }, "approved", now), { error: "already decided" });
}
// due: approved and its time has come; not twice once running
{
  const retry = new Set(["test.echo"]);
  const list = [
    act(1, { status: "approved" }),                          // no time → now
    act(2, { status: "approved", at: now - MIN }),           // time passed (approved late) → now
    act(3, { status: "approved", at: now + MIN }),           // later
    act(4, { status: "pending" }),
    act(5, { status: "running", tries: 1, triedAt: now }),
  ];
  assert.deepEqual(due(list, now, retry).map((a) => a.id), [1, 2]);
  const started = start(list[1], now);
  assert.equal(started.status, "running");
  assert.equal(started.tries, 1);
  assert.deepEqual(due([started], now + 1, retry), [], "a running one is not due again");
  assert.deepEqual(due([list[2]], now + MIN, retry).map((a) => a.id), [3], "due at its time");
}
// retry: failed, kind declares retry, fewer than 3 tries, 10 minutes since the last
{
  const retry = new Set(["test.echo"]);
  const failed = (tries, ago, kind = "test.echo") => act(9, { status: "failed", tries, triedAt: now - ago * MIN, kind, error: "x" });
  assert.deepEqual(due([failed(1, 9)], now, retry), [], "not before 10 minutes");
  assert.deepEqual(due([failed(1, 10)], now, retry).map((a) => a.id), [9]);
  assert.deepEqual(due([failed(2, 30)], now, retry).map((a) => a.id), [9]);
  assert.deepEqual(due([failed(3, 30)], now, retry), [], "3 tries at most");
  assert.deepEqual(due([failed(1, 30, "meta.reply")], now, retry), [], "a kind without retry is not retried");
}
// finish: both ways
{
  const r = start(act(1, { status: "approved" }), now);
  const ok = finish(r, { ok: true, text: "posted", links: ["https://x/1"] }, now + 5);
  assert.equal(ok.status, "done");
  assert.deepEqual(ok.result, { text: "posted", links: ["https://x/1"] });
  assert.equal(ok.error, undefined);
  const bad = finish(r, { ok: false, error: "boom" }, now + 5);
  assert.equal(bad.status, "failed");
  assert.equal(bad.error, "boom");
  assert.equal(bad.tries, 1);
}
console.log("approvals model ok");

// ---- the gate in a real office (fake codex; a test handler `test.echo` on capability `test`) ----
{
  const fs = (await import("node:fs")).default;
  const { startOffice } = await import("./office-harness.mjs");
  const off = await startOffice({
    employees: { s: "capabilities: test, meta.publish\n", n: "" },
    files: { "meta/main.json": JSON.stringify({ pageId: "111", igUserId: "222", pageToken: "fake" }) },
    env: { PIXEL_OFFICE_TEST_HANDLERS: "1", PIXEL_OFFICE_TICK_MS: "300" },
  });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (what, fn) => { for (let i = 0; i < 60; i++) { const v = await fn(); if (v) return v; await sleep(200); } throw new Error(`timed out: ${what}`); };
  try {
    const { home, get, post, call } = off;
    const said = async (id, re) => (await get(`/employees/${id}/detail`)).recent.some((m) => m.role !== "user" && re.test(m.text));
    // a holder asks → pending
    const r1 = await call("s", "test_echo", { text: "hi" });
    // the harness starts a "warm up" task to reach the tools; close them so the employees are free for office messages
    await call("n", "list_my_requests", {});
    for (const k of (await get("/board")).tasks) await off.put(`/board/tasks/${k.id}`, { status: "done" });
    assert.equal(r1.isError, false, r1.text);
    let pending = await get("/actions?status=pending");
    assert.equal(pending.length, 1);
    assert.deepEqual([pending[0].by, pending[0].kind, pending[0].capability], ["s", "test.echo", "test"]);
    const id = pending[0].id;
    assert.equal((await fetch(`${off.O}/actions`)).status, 403, "requests are visible only to the office approver");
    assert.equal((await fetch(`${off.O}/actions/${id}/approve`, { method: "POST" })).status, 403, "no unauthenticated approval");
    // approve → runs once, the employee is told the result
    assert.equal((await post(`/actions/${id}/approve`, {})).status, 200);
    const done = await until("done", async () => (await get("/actions")).find((a) => a.id === id && a.status === "done"));
    assert.equal(done.result.text, "echo hi (run 1)");
    // Review Focus 1: approved again → already decided, not run again
    assert.equal((await post(`/actions/${id}/approve`, {})).status, 409);
    await sleep(700);
    assert.equal((await get("/actions")).find((a) => a.id === id).result.text, "echo hi (run 1)");
    await until("result told", () => said("s", /echo hi \(run 1\)/));
    // Review Focus 5: no capability → refused, nothing stored
    const before = (await get("/actions")).length;
    const r2 = await call("n", "test_echo", { text: "nope" });
    assert.equal(r2.isError, true);
    assert.match(r2.text, /test/);
    assert.equal((await get("/actions")).length, before);
    // request_approval (anyone): approve → "go ahead"
    const r3 = await call("n", "request_approval", { summary: "Post in the Facebook group", details: "the text..." });
    assert.equal(r3.isError, false, r3.text);
    const manual = (await get("/actions?status=pending")).find((a) => a.kind === "manual");
    assert.equal(manual.by, "n");
    assert.equal((await post(`/actions/${manual.id}/approve`, {})).status, 200);
    await until("manual done", async () => (await get("/actions")).find((a) => a.id === manual.id).status === "done");
    await until("go ahead told", () => said("n", /Post in the Facebook group/));
    assert.match((await call("n", "list_my_requests", {})).text, /Post in the Facebook group/);
    // send back → the note reaches the employee; reject → the note too
    await call("n", "request_approval", { summary: "Second try", details: "x" });
    const sb = (await get("/actions?status=pending")).find((a) => a.summary === "Second try");
    assert.equal((await post(`/actions/${sb.id}/sendback`, { note: "SHORTER-PLEASE" })).status, 200);
    assert.equal((await get("/actions")).find((a) => a.id === sb.id).status, "sent_back");
    await until("send back note told", () => said("n", /SHORTER-PLEASE/));
    assert.equal((await post(`/actions/${sb.id}/reject`, {})).status, 409, "decided once");
    await call("n", "request_approval", { summary: "Third", details: "x" });
    const rj = (await get("/actions?status=pending")).find((a) => a.summary === "Third");
    assert.equal((await post(`/actions/${rj.id}/reject`, { note: "NOT-NOW" })).status, 200);
    await until("reject note told", () => said("n", /NOT-NOW/));
    // images: inside the employee's folder only; served by the office
    fs.writeFileSync(path.join(home, "work", "s", "pic.png"), Buffer.from([137, 80, 78, 71, 1, 2, 3]));
    assert.equal((await call("s", "request_approval", { summary: "With a picture", details: "x", images: ["pic.png"] })).isError, false);
    const pic = (await get("/actions?status=pending")).find((a) => a.summary === "With a picture");
    assert.equal((await fetch(`${off.O}/actions/${pic.id}/image/0`)).status, 403, "preview images need the approval key");
    const img = await fetch(`${off.O}/actions/${pic.id}/image/0`, { headers: off.approvalHeaders });
    assert.equal(img.status, 200);
    assert.equal(Buffer.from(await img.arrayBuffer()).length, 7);
    assert.equal((await fetch(`${off.O}/actions/${pic.id}/image/5`, { headers: off.approvalHeaders })).status, 404);
    // Final review: what Ahmed saw is what runs: the image is kept as it was when asked, even if the file changes after
    assert.ok(!pic.preview.images[0].startsWith(path.join(fs.realpathSync(home), "work")), "a copy, not the employee's file");
    fs.writeFileSync(path.join(home, "work", "s", "pic.png"), Buffer.from([137, 80, 78, 71, 9, 9, 9, 9, 9, 9]));
    assert.equal(Buffer.from(await (await fetch(`${off.O}/actions/${pic.id}/image/0`, { headers: off.approvalHeaders })).arrayBuffer()).length, 7, "still the approved bytes");
    // Final review: only real images, so no file with the token (or any other file) can be served or sent to Telegram
    fs.writeFileSync(path.join(home, "work", "s", "meta.json"), JSON.stringify({ pageId: "1", pageToken: "SECRET-TOKEN" }));
    fs.writeFileSync(path.join(home, "work", "s", "token.png"), JSON.stringify({ pageToken: "SECRET-TOKEN" }));
    for (const f of ["meta.json", "token.png"]) {
      const bad = await call("s", "request_approval", { summary: `Leak ${f}`, details: "x", images: [f] });
      assert.equal(bad.isError, true, `${f} is refused`);
    }
    assert.ok(!(await get("/actions")).some((a) => a.summary.startsWith("Leak")));
    const outside = await call("s", "request_approval", { summary: "Sneaky", details: "x", images: ["../../config.json"] });
    assert.equal(outside.isError, true, "a file outside the employee's folder is refused");
    // meta_publish: only for holders; checked before it becomes a request; scheduled with a local time
    assert.equal((await call("s", "meta_publish", { platforms: ["instagram"], caption: "no picture" })).isError, true, "Instagram needs an image");
    assert.equal((await call("s", "meta_publish", { platforms: ["facebook"], caption: "x", images: Array(11).fill("pic.png") })).isError, true, "10 images at most");
    assert.equal((await call("s", "meta_publish", { platforms: ["instagram"], caption: "y".repeat(2201), images: ["pic.png"] })).isError, true, "Instagram caption limit");
    assert.equal((await call("s", "meta_publish", { platforms: ["facebook"], caption: "x", at: "tomorrow" })).isError, true, "time format");
    const pub = await call("s", "meta_publish", { platforms: ["facebook", "instagram"], caption: "Weekend offer", captions: { instagram: "Weekend offer #ig" }, images: ["pic.png"], at: "2030-01-02 10:30" });
    assert.equal(pub.isError, false, pub.text);
    const pa = (await get("/actions?status=pending")).find((a) => a.kind === "meta.publish");
    assert.equal(pa.capability, "meta.publish");
    assert.equal(pa.account, "111:222");
    assert.equal(pa.at, new Date(2030, 0, 2, 10, 30).getTime());
    assert.match(pa.preview.text, /Weekend offer #ig/);
    assert.equal(pa.preview.images.length, 1);
    assert.deepEqual(pa.payload.platforms, ["facebook", "instagram"]);
    assert.equal(pa.retry, true, "the request says whether a failure is tried again");
    assert.equal((await get("/actions")).find((a) => a.kind === "manual").retry, false);
    const np = await call("n", "meta_publish", { platforms: ["facebook"], caption: "x" }).catch((e) => ({ isError: true, text: e.message }));
    assert.equal(np.isError, true);
    assert.match(np.text, /not found/, "not listed for an employee without it");
  } catch (e) { console.error(off.log().slice(-3000)); throw e; }
  finally { await off.stop(); }
}
console.log("approvals office ok");

// Real office routes with a local Graph double and the Telegram bot's approval handler.
{
  const fs = (await import("node:fs")).default;
  const http = await import("node:http");
  const { startOffice, sleep } = await import("./office-harness.mjs");
  const { officeClient } = await import("../dist/telegram/api.js");
  const { syncActions, handleUpdate } = await import("../dist/telegram/bot.js");
  const calls = [];
  const graph = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    calls.push({ url: req.url, body: new URLSearchParams(body) });
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ id: "111_01" }));
  });
  await new Promise((resolve) => graph.listen(0, "127.0.0.1", resolve));
  let off;
  try {
    const key = "a".repeat(64), keyB = "b".repeat(64);
    const config = (pageId) => JSON.stringify({ pageId, pageToken: `fake-${pageId}` });
    off = await startOffice({
      employees: { publisher: "capabilities: meta.publish\n" },
      config: { offices: [{ id: "a", employeesDir: "employees" }, { id: "b" }] },
      files: { "meta.json": config("999"), "meta/a.json": config("111"), "approvals/a.key": key, "approvals/b.key": keyB },
      env: { PIXEL_OFFICE_GRAPH_BASE: `http://127.0.0.1:${graph.address().port}` },
    });
    const base = new URL(off.api).origin;
    const clientA = officeClient(base, "a", key), clientB = officeClient(base, "b", keyB);
    const canPublish = async (client) => (await client.capabilities()).find((c) => c.id === "meta.publish").available;
    assert.equal(await canPublish(clientA), true);
    assert.equal(await canPublish(clientB), false, "the other office never inherits the old shared configuration");
    await assert.rejects(officeClient(base, "b", key).actions(), /403/);
    fs.writeFileSync(path.join(off.home, "meta/b.json"), config("222"), { mode: 0o600 });
    assert.equal(await canPublish(clientB), true);

    const propose = (caption) => off.call("publisher", "meta_publish", { platforms: ["facebook"], caption });
    assert.equal((await propose("approved on A")).isError, false);
    const [first] = await clientA.actions("pending");
    assert.deepEqual(await clientB.actions("pending"), []);
    const messages = [];
    const deps = { office: clientA, chatId: "42", now: () => new Date(), tg: {
      send: async (text, buttons) => { messages.push({ text, buttons }); return { message_id: messages.length }; },
      answer: async () => {}, edit: async () => {},
    } };
    await syncActions(deps, [first], await clientA.employees(), await clientA.capabilities());
    assert.match(messages[0].text, /Facebook: 111/);
    const callback = { update_id: 1, callback_query: { id: "approve", message: { message_id: 1, chat: { id: 42 } }, data: messages[0].buttons[0].data } };
    await handleUpdate(callback, deps);
    for (let i = 0; i < 40 && !(await clientA.actions("done")).length; i++) await sleep(100);
    assert.equal((await clientA.actions("done"))[0]?.result.links[0], "https://www.facebook.com/111_01");
    await handleUpdate(callback, deps);
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/111\/feed$/);
    assert.equal(calls[0].body.get("access_token"), "fake-111");
    assert.equal(calls[0].body.get("message"), "approved on A");

    assert.equal((await propose("must never go to a different client")).isError, false);
    const [old] = await clientA.actions("pending");
    fs.writeFileSync(path.join(off.home, "meta/a.json"), config("333"));
    await clientA.approveAction(old.id);
    assert.equal((await clientA.actions("failed"))[0]?.id, old.id);
    assert.equal(calls.length, 1, "a changed account cannot inherit the old approval");
    fs.writeFileSync(path.join(off.home, "meta/b.json"), config("333"));
    assert.equal(await canPublish(clientA), false, "duplicate account ownership is refused");
    assert.equal(await canPublish(clientB), false);
  } finally {
    if (off) await off.stop();
    await new Promise((resolve) => graph.close(resolve));
  }
}
console.log("approvals multi-office delivery ok");

// Final review: the founder can give a Meta capability (proposal → approval), and switching Chrome keeps it
{
  const fs = (await import("node:fs")).default;
  const { startOffice } = await import("./office-harness.mjs");
  const { applyCapabilities } = await import(path.join(path.resolve(import.meta.dirname, "..", "dist", "server"), "capabilities.js"));
  const cfg = applyCapabilities({ id: "x", name: "X" }, ["meta.publish", "integration:canva"]);
  assert.deepEqual(cfg.capabilities, ["meta.publish", "integration:canva"]);
  assert.deepEqual(cfg.integrations, ["canva"]);
  assert.throws(() => applyCapabilities({ id: "x", name: "X" }, ["meta.nonsense"]));
  const off = await startOffice({ employees: { f: "founder: true\n" }, files: { "meta.json": JSON.stringify({ pageId: "1", igUserId: "2", pageToken: "T" }) } });
  try {
    const { home, get, post, put, call } = off;
    const made = await call("f", "propose_hire", { name: "Mona", role: "social", department: "التسويق", prompt: "You are Mona.", reason: "posts", capabilities: ["meta.publish"] });
    assert.equal(made.isError, false, made.text);
    const p = (await get("/org/proposals?status=pending")).find((x) => x.hire?.name === "Mona");
    assert.equal((await post(`/org/proposals/${p.id}/approve`, {})).status, 200);
    const done = (await get("/org/proposals")).find((x) => x.id === p.id);
    assert.equal(done.status, "approved", JSON.stringify(done));
    assert.ok(!String(done.result ?? "").startsWith("failed"), String(done.result));
    const mona = (await get("/employees")).find((e) => e.name === "Mona");
    const md = () => fs.readFileSync(path.join(home, "employees", mona.id, "agent.md"), "utf8");
    assert.match(md(), /^capabilities: meta\.publish$/m);
    assert.equal((await put(`/employees/${mona.id}/chrome`, { on: true })).status ?? 200, 200);
    assert.match(md(), /^capabilities: .*meta\.publish/m, "Chrome on keeps meta.publish");
    assert.match(md(), /^capabilities: .*chrome/m);
    assert.ok((await get("/employees")).find((e) => e.id === mona.id).capabilities.includes("meta.publish"));
  } catch (e) { console.error(off.log().slice(-3000)); throw e; }
  finally { await off.stop(); }
}
console.log("approvals founder ok");
console.log("approvals ok");
