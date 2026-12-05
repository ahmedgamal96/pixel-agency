// Recurring tasks: schedule specs, the next run, and what is due (local time). Runs against dist/ (npm run build).
import assert from "node:assert/strict";
import path from "node:path";

const dist = path.resolve(import.meta.dirname, "..", "dist", "server");
const { parseWhen, nextRun, dueSchedules } = await import(path.join(dist, "schedules.js"));

assert.deepEqual(parseWhen("daily 23:00"), { days: [0,1,2,3,4,5,6], hour: 23, minute: 0 });
assert.deepEqual(parseWhen("weekdays 09:30").days, [0,1,2,3,4]);
assert.deepEqual(parseWhen("weekly sat 10:00").days, [6]);
for (const bad of ["", "daily 25:00", "monthly 10:00", "weekly xyz 10:00"]) assert.equal(parseWhen(bad), null, bad);
const d = (s) => new Date(s); // local time
assert.equal(nextRun("daily 23:00", d("2026-12-05T22:59")).getTime(), d("2026-12-05T23:00").getTime());
assert.equal(nextRun("daily 23:00", d("2026-12-05T23:00")).getTime(), d("2026-12-06T23:00").getTime());
assert.equal(nextRun("weekdays 09:00", d("2026-12-04T10:00")).getTime(), d("2026-12-06T09:00").getTime()); // Fri -> Sun
// Review Focus 3: asleep for three days -> due once, not three times
const s = { id: "a", owner: "e1", title: "t", detail: "", when: "daily 23:00", review: true, enabled: true, lastRun: d("2026-12-01T23:00").getTime() };
assert.equal(dueSchedules([s], d("2026-12-05T08:00")).length, 1);
assert.equal(dueSchedules([{ ...s, enabled: false }], d("2026-12-05T08:00")).length, 0);
console.log("schedules spec ok");

// ---- the office tick: a due schedule becomes a task, a parked task starts again at its time ----
// A real server on a free port in a scratch home, with one employee on a fake `codex` (nothing real is called).
const { spawn } = await import("node:child_process");
const fs = (await import("node:fs")).default, os = (await import("node:os")).default;
const home = fs.mkdtempSync(path.join(os.tmpdir(), "po-tick-"));
const bin = path.join(home, "bin"), work = path.join(home, "work");
fs.mkdirSync(bin); fs.mkdirSync(work);
fs.writeFileSync(path.join(bin, "codex"), `#!/usr/bin/env node
if (process.argv[2] === "debug") process.exit(0);
process.stdin.resume(); process.stdin.on("end", () => {
  for (const l of [{ type: "thread.started", thread_id: "th-1" }, { type: "item.completed", item: { type: "agent_message", text: "ok" } }, { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }]) console.log(JSON.stringify(l));
});
`, { mode: 0o755 });
fs.mkdirSync(path.join(home, "employees", "e1"), { recursive: true });
fs.writeFileSync(path.join(home, "employees", "e1", "agent.md"), `---\nname: E1\nrole: tester\ncolor: #fff\nmodel: gpt-5\ncwd: ${work}\n---\nTest.\n`);
const H = 3600e3, past = Date.now() - 60e3;
fs.mkdirSync(path.join(home, "data"), { recursive: true });
const task = (id, limitWaitUntil) => ({ id, title: `parked ${id}`, detail: "", owner: "e1", status: "blocked", createdBy: "user", created: past, updated: past, notes: [], limitWaitUntil });
fs.writeFileSync(path.join(home, "data", "board.json"), JSON.stringify({ nextTask: 3, nextNote: 1, nextIdea: 1, tasks: [{ ...task(1, past), switches: 2, model: "gemini-2.5-flash" }, task(2, Date.now() + H)], notes: [], ideas: [] }));

const port = 4900 + Math.floor(Math.random() * 90);
const child = spawn(process.execPath, [path.resolve(import.meta.dirname, "..", "bin", "pixel-office.js"), "--global", "--no-open", "--port", String(port)], {
  env: { ...process.env, PIXEL_OFFICE_HOME: home, PIXEL_OFFICE_SAMPLES: "0", PIXEL_OFFICE_TICK_MS: "200", CODEX_HOME: path.join(home, ".codex"), PATH: `${bin}${path.delimiter}${process.env.PATH}` },
  stdio: ["ignore", "pipe", "pipe"] });
let log = "";
child.stdout.on("data", (x) => { log += x; }); child.stderr.on("data", (x) => { log += x; });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = `http://127.0.0.1:${port}/api`;
try {
  let ok = false;
  for (let i = 0; i < 40 && !ok; i++) { await sleep(300); try { ok = (await fetch(`${api}/options`)).ok; } catch {} }
  if (!ok) throw new Error("server did not answer\n" + log);
  const office = (await (await fetch(`${api}/options`)).json()).offices[0].id;
  const board = async () => (await (await fetch(`${api}/offices/${office}/board`)).json()).tasks;
  const put = (list) => fetch(`${api}/offices/${office}/schedules`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(list) });

  // parked tasks: the one whose time has come is started and loses its wait; the other stays blocked
  await sleep(1000);
  let ts = await board();
  assert.notEqual(ts.find((k) => k.id === 1).status, "blocked", "the parked task whose time came was started");
  assert.equal(ts.find((k) => k.id === 1).limitWaitUntil, undefined);
  assert.ok(!ts.find((k) => k.id === 1).switches, "a resumed task gets its switches back");
  assert.equal(ts.find((k) => k.id === 1).model, undefined, "a resumed task starts on the primary again");
  assert.equal(ts.find((k) => k.id === 2).status, "blocked");
  assert.equal(typeof ts.find((k) => k.id === 2).limitWaitUntil, "number");

  // a schedule one minute in the past that last ran yesterday: one task, then nothing on the next ticks
  const t = new Date(Date.now() - 60e3), hhmm = `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`;
  const sched = { id: "s1", owner: "e1", title: "Nightly report", detail: "write it", when: `daily ${hhmm}`, review: true, enabled: true, lastRun: Date.now() - 24 * H + 30e3 };
  assert.equal((await put([sched])).status, 200);
  await sleep(1000);
  ts = await board();
  const made = ts.filter((k) => k.title === "Nightly report");
  assert.equal(made.length, 1, "one task from the schedule");
  assert.equal(made[0].review, true);
  assert.equal(made[0].createdBy, "schedule");
  const saved = await (await fetch(`${api}/offices/${office}/schedules`)).json();
  assert.ok(saved[0].lastRun > Date.now() - 5e3, "lastRun was saved");
  await sleep(800);
  assert.equal((await board()).filter((k) => k.title === "Nightly report").length, 1, "a second tick creates nothing");

  assert.equal((await put([{ ...sched, when: "monthly 10:00" }])).status, 400);
  assert.equal((await put([{ ...sched, owner: "nobody" }])).status, 400);
  await fetch(`${api}/shutdown`, { method: "POST" });
  await sleep(1500);
} catch (e) {
  child.kill();
  console.error(log.slice(-2000));
  throw e;
}
fs.rmSync(home, { recursive: true, force: true });
console.log("schedules ok");
