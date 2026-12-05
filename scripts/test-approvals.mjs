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
console.log("approvals ok");
