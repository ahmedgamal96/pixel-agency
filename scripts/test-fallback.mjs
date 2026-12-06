// Plan usage limits: which errors are a used-up plan, and whether a task switches to the other model or waits.
// Runs against dist/ (npm run build). Nothing real is called.
import assert from "node:assert/strict";
import path from "node:path";

const dist = path.resolve(import.meta.dirname, "..", "dist", "server");
const { isUsageLimit, decideFallback, defaultFallback } = await import(path.join(dist, "fallback.js"));
const { mainModelUsage, modelUsageDelta, usageSnapshot } = await import(path.join(dist, "model-usage.js"));

{
  const before = usageSnapshot({ "claude-sonnet": { inputTokens: 80, outputTokens: 32, cacheReadInputTokens: 60, cacheCreationInputTokens: 8 } });
  const after = usageSnapshot({ "claude-sonnet": { inputTokens: 110, outputTokens: 40, cacheReadInputTokens: 80, cacheCreationInputTokens: 12 }, "claude-haiku": { inputTokens: 30, outputTokens: 10 } });
  assert.deepEqual(modelUsageDelta(after, before), [
    { model: "claude-sonnet", tokens: { input: 54, output: 8, cached: 20 } },
    { model: "claude-haiku", tokens: { input: 30, output: 10, cached: 0 } },
  ]);
  assert.deepEqual(modelUsageDelta(after, after), []);
  assert.deepEqual(modelUsageDelta(before, after), modelUsageDelta(before), "a reset starts a fresh snapshot");
  assert.deepEqual(mainModelUsage("claude-sonnet", { input_tokens: 8, output_tokens: 3, cache_read_input_tokens: 10 }), [
    { model: "claude-sonnet", tokens: { input: 18, output: 3, cached: 10 } },
  ]);
}

// usage limit vs other errors
for (const s of ["5-hour limit reached ∙ resets 3pm", "Weekly limit reached ∙ resets Mon 5pm", "Opus limit reached ∙ resets 9pm", "You've hit your limit · resets 5pm", "You've hit your usage limit. Try again in 3 hours.", "Claude usage limit reached. Your limit will reset at 5pm"])
  assert.equal(isUsageLimit(s), true, s);
for (const s of ["exceeded retry limit, last status: 429 Too Many Requests", "401 Unauthorized", "prompt is too long", undefined])
  assert.equal(isUsageLimit(s), false, String(s));

const now = Date.parse("2026-12-05T10:00:00Z"), H = 3600e3;
const q = (claudePct, claudeReset, codexPct, codexReset) => ({
  claude: { fiveHour: { pct: claudePct, resetsAt: claudeReset }, week: null, updated: now },
  codex: { primary: { pct: codexPct, resetsAt: codexReset }, secondary: null, updated: now } });

// Claude out, Codex free -> switch to the fallback model
assert.deepEqual(decideFallback({ current: "claude-opus-5-5", primary: "claude-opus-5-5", fallback: "gpt-5.5-codex", quota: q(100, now + 2*H, 40, now + 3*H), now, switches: 0 }),
  { kind: "switch", model: "gpt-5.5-codex" });
// running on the fallback and it runs out while Claude has reset -> back to primary
assert.deepEqual(decideFallback({ current: "gpt-5.5-codex", primary: "claude-opus-5-5", fallback: "gpt-5.5-codex", quota: q(10, now - H, 100, now + 3*H), now, switches: 1 }),
  { kind: "switch", model: "claude-opus-5-5" });
// both out -> wait for the earliest future reset
assert.deepEqual(decideFallback({ current: "claude-opus-5-5", primary: "claude-opus-5-5", fallback: "gpt-5.5-codex", quota: q(100, now + 2*H, 100, now + 1*H), now, switches: 0 }),
  { kind: "wait", until: now + 1*H });
// Review Focus 1: both out, no reset known -> fixed 30 min
assert.deepEqual(decideFallback({ current: "claude-opus-5-5", primary: "claude-opus-5-5", fallback: "gpt-5.5-codex", quota: { claude: null, codex: null }, now, switches: 0 }),
  { kind: "switch", model: "gpt-5.5-codex" }); // unknown quota counts as available
assert.deepEqual(decideFallback({ current: "gpt-5.5-codex", primary: "claude-opus-5-5", fallback: "gpt-5.5-codex", quota: { claude: null, codex: null }, now, switches: 1 }).kind, "switch");
assert.deepEqual(decideFallback({ current: "claude-opus-5-5", primary: "claude-opus-5-5", fallback: undefined, quota: { claude: null, codex: null }, now, switches: 0 }),
  { kind: "wait", until: now + 30*60e3 });
// Review Focus 2: switch cap -> wait, never a third switch
assert.equal(decideFallback({ current: "claude-opus-5-5", primary: "claude-opus-5-5", fallback: "gpt-5.5-codex", quota: q(100, now + 2*H, 0, now), now, switches: 2 }).kind, "wait");
// an employee that names no fallback gets the first active model of the other engine (Claude ↔ Codex)
const active = [{ id: "claude-sonnet-5-5", provider: "claude" }, { id: "gpt-5.6", provider: "codex" }, { id: "gpt-5.6-mini", provider: "codex" }];
assert.equal(defaultFallback("claude-opus-5-5", active), "gpt-5.6");
assert.equal(defaultFallback("gpt-5.6", active), "claude-sonnet-5-5");
assert.equal(defaultFallback("claude-opus-5-5", []), undefined);
assert.equal(defaultFallback("gemini-2.5-flash", active), undefined);
// wait for an engine that is really usable: Codex's 5-hour window resets in 1 h but its week only in 50 h, Claude in 3 h → 3 h
{
  const qq = { claude: { fiveHour: { pct: 100, resetsAt: now + 3*H }, week: null, updated: now },
    codex: { primary: { pct: 100, resetsAt: now + 1*H }, secondary: { pct: 100, resetsAt: now + 50*H }, updated: now } };
  assert.deepEqual(decideFallback({ current: "claude-opus-5-5", primary: "claude-opus-5-5", fallback: "gpt-5.5-codex", quota: qq, now, switches: 0 }), { kind: "wait", until: now + 3*H });
}
console.log("fallback decision ok");

// ---- a board task on a used-up plan: it moves to the fallback model, or waits ----
// fake `codex` / `gemini` programs on PATH in a scratch home (the helper of test-retry.mjs); nothing real is called
const fsm = await import("node:fs"), osm = await import("node:os");
const fs = fsm.default, os = osm.default;
const home = fs.mkdtempSync(path.join(os.tmpdir(), "po-fallback-"));
process.env.PIXEL_OFFICE_HOME = home;
process.env.GEMINI_API_KEY = "test-key";
const bin = path.join(home, "bin");
fs.mkdirSync(bin);
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
const LIMIT = "You've hit your usage limit. Try again in 3 hours.";
const fake = (name, fail, ok) => fs.writeFileSync(path.join(bin, name), `#!/usr/bin/env node
if (process.argv[2] === "debug") process.exit(0);
const fs = require("fs"); const f = ${JSON.stringify(path.join(home, name + ".count"))};
const n = (Number(fs.existsSync(f) ? fs.readFileSync(f, "utf8") : 0)) + 1; fs.writeFileSync(f, String(n));
process.stdin.resume(); process.stdin.on("end", () => {
  const lines = process.env[${JSON.stringify(name.toUpperCase() + "_FAILS")}] ? ${JSON.stringify(fail)} : ${JSON.stringify(ok)};
  for (const l of lines) console.log(JSON.stringify(l));
});
`, { mode: 0o755 });
fake("codex",
  [{ type: "thread.started", thread_id: "th-1" }, { type: "turn.failed", error: { message: LIMIT } }],
  [{ type: "thread.started", thread_id: "th-1" }, { type: "item.completed", item: { type: "agent_message", text: "ok" } }, { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }]);
fake("gemini",
  [{ type: "init", session_id: "gs-1" }, { type: "result", status: "error", error: { message: LIMIT } }],
  [{ type: "init", session_id: "gs-1" }, { type: "message", role: "assistant", content: "ok" }, { type: "result", status: "success", stats: { input_tokens: 1, output_tokens: 1 } }]);

const { Employee } = await import(path.join(dist, "employee.js"));
const { Store } = await import(path.join(dist, "store.js"));
const { Board } = await import(path.join(dist, "board.js"));
const { Ledger } = await import(path.join(dist, "ledger.js"));
const { initRuntime } = await import(path.join(dist, "runtime.js"));
const { Translator, loadLocale } = await import(path.join(dist, "i18n.js"));
initRuntime({ offices: [], taskSessions: true }, new Translator(loadLocale("en").data));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const calls = (name) => { const f = path.join(home, name + ".count"); return fs.existsSync(f) ? Number(fs.readFileSync(f, "utf8")) : 0; };

{
  const dir = fs.mkdtempSync(path.join(home, "model-ledger-"));
  const ledger = new Ledger(dir);
  const now = new Date();
  now.setHours(15, 0, 0, 0);
  const old = new Date(now);
  old.setDate(old.getDate() - 1);
  const base = { emp: "e1", empName: "Test", kind: "chat", cost: 0.1 };
  ledger.add({ ...base, ts: +old, engine: "claude", model: "sonnet" });
  ledger.add({ ...base, ts: +now - 2, engine: "claude", model: "sonnet", models: [
    { model: "sonnet", tokens: { input: 100, output: 20, cached: 30 } },
    { model: "haiku", tokens: { input: 35, output: 5 } },
  ] });
  ledger.add({ ...base, ts: +now - 1, engine: "codex", model: "gpt-5", tokens: { input: 90, output: 4, cached: 10 } });
  const report = new Ledger(dir).summary(7, () => undefined, +now);
  assert.deepEqual(report.byModel.map(m => [m.model, m.today, m.input, m.output, m.total, m.incomplete]), [
    ["sonnet", 120, 100, 20, 120, true], ["gpt-5", 94, 90, 4, 94, false], ["haiku", 40, 35, 5, 40, false],
  ]);
  assert.equal(report.today, 0.2, "a multi-model turn is charged once in the cost ledger");
  assert.equal(report.todayTokens.codex, 94);
  assert.equal(ledger.summary(1, () => undefined, +now).byModel[0].incomplete, false);
}

async function runTask(env, until, settleMs) {
  for (const n of ["codex", "gemini"]) { fs.rmSync(path.join(home, n + ".count"), { force: true }); delete process.env[n.toUpperCase() + "_FAILS"]; }
  Object.assign(process.env, env);
  const dir = fs.mkdtempSync(path.join(home, "office-"));
  const store = new Store(dir), board = new Board(dir);
  const e = new Employee({ id: "e1", officeId: "o1", name: "Test", role: "dev", color: "#fff", look: {}, systemPrompt: "-", cwd: dir, model: "gpt-5", fallbackModel: "gemini-2.5-flash" }, store);
  e.setColleagues({ list: () => [e], board: () => board, launch: () => "started", discoveryBlock: () => undefined, autoMoveBlock: () => undefined, countDiscovery() {}, capBlock: () => undefined, mcpUrl: () => "http://127.0.0.1:1/mcp" });
  const k = board.addTask("e1", "t", "d", "user");
  e.startTask(k.id);
  for (let i = 0; i < 50 && !until(board.tasks[0], e); i++) await sleep(100);
  await sleep(settleMs);
  const out = { task: board.tasks[0], history: e.history, codex: calls("codex"), gemini: calls("gemini") };
  await e.dispose();
  return out;
}

// Codex out, Gemini answers: the task moves to the fallback model once and goes on there
{
  const r = await runTask({ CODEX_FAILS: "1" }, (_, e) => e.history.some((m) => m.role === "assistant" && m.text === "ok"), 200);
  assert.notEqual(r.task.status, "blocked");
  assert.equal(r.task.model, "gemini-2.5-flash");
  assert.equal(r.task.switches, 1);
  assert.equal(r.codex, 1);
  assert.equal(r.gemini, 1);
  assert.equal(r.history.filter((m) => m.role === "system" && /gemini-2\.5-flash/.test(m.text)).length, 1, "one system line about the switch");
}
// both out: at most MAX_SWITCHES switches, then the task is parked until a reset, with no further engine call
{
  const r = await runTask({ CODEX_FAILS: "1", GEMINI_FAILS: "1" }, (k) => k.status === "blocked", 2000);
  assert.equal(r.task.status, "blocked");
  assert.equal(typeof r.task.limitWaitUntil, "number");
  assert.ok(r.task.limitWaitUntil > Date.now());
  assert.match(r.task.notes.at(-1).text, /\d{2}:\d{2}/);
  assert.equal(r.codex + r.gemini, 3, "the first try and two switches, never a third switch");
}
// a plan limit that arrives as a thrown error (the Claude SDK's stream throws) instead of an error result: still switch or park.
// The Claude engine cannot be faked, so the turn's stream is replaced by one that throws, on an employee that holds a task.
async function thrownLimit(fallbackModel) {
  for (const n of ["codex", "gemini"]) { fs.rmSync(path.join(home, n + ".count"), { force: true }); delete process.env[n.toUpperCase() + "_FAILS"]; }
  const dir = fs.mkdtempSync(path.join(home, "office-"));
  const store = new Store(dir), board = new Board(dir);
  const e = new Employee({ id: "e1", officeId: "o1", name: "Test", role: "dev", color: "#fff", look: {}, systemPrompt: "-", cwd: dir, model: "gpt-5", ...(fallbackModel ? { fallbackModel } : {}) }, store);
  e.setColleagues({ list: () => [e], board: () => board, launch: () => "started", discoveryBlock: () => undefined, autoMoveBlock: () => undefined, countDiscovery() {}, capBlock: () => undefined, mcpUrl: () => "http://127.0.0.1:1/mcp" });
  const k = board.addTask("e1", "t", "d", "user");
  e.startTask(k.id);
  for (let i = 0; i < 50 && !e.history.some((m) => m.role === "assistant" && m.text === "ok"); i++) await sleep(100);
  await sleep(200);
  const key = `task:${k.id}`;
  e.runningFor = key;
  e.q = { close() {}, async *[Symbol.asyncIterator]() { throw new Error("Claude usage limit reached. Your limit will reset at 5pm"); } };
  e.setStatus("working");
  await e.consume(e.generation, key);
  for (let i = 0; i < 30 && !(board.tasks[0].status === "blocked" || calls("gemini") > 0); i++) await sleep(100);
  await sleep(300);
  const out = { task: board.tasks[0], gemini: calls("gemini"), history: e.history };
  await e.dispose();
  return out;
}
{
  const r = await thrownLimit("gemini-2.5-flash");
  assert.equal(r.task.switches, 1, "thrown limit: switched");
  assert.equal(r.task.model, "gemini-2.5-flash");
  assert.equal(r.gemini, 1);
}
{
  const r = await thrownLimit(undefined);
  assert.equal(r.task.status, "blocked", "thrown limit, no fallback: parked");
  assert.equal(typeof r.task.limitWaitUntil, "number");
}
// The SDK's structured Claude subscription rejection makes an otherwise generic 429 switch to Codex.
{
  const dir = fs.mkdtempSync(path.join(home, "claude-limit-"));
  const board = new Board(dir);
  let platformModel = "claude-opus-5-5";
  const e = new Employee({ id: "e1", officeId: "o1", name: "Test", role: "dev", color: "#fff", look: {}, systemPrompt: "-", cwd: dir, model: "gpt-5-mini", fallbackModel: "gpt-5" }, new Store(dir), () => platformModel);
  e.setColleagues({ list: () => [e], board: () => board, launch: () => "started", discoveryBlock: () => undefined, autoMoveBlock: () => undefined, countDiscovery() {}, capBlock: () => undefined, mcpUrl: () => "http://127.0.0.1:1/mcp" });
  const start = e.start.bind(e);
  e.start = (key) => {
    if (e.engine !== "claude") return start(key);
    e.runningFor = key;
    platformModel = "gpt-5-mini"; // a manual change during the Claude turn must leave its fallback policy intact
    e.handle({ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: Math.floor(Date.now() / 1000) + 3600 } }, key);
    e.handle({ type: "result", subtype: "error_during_execution", is_error: true, duration_ms: 1, errors: ["429 Too Many Requests"] }, key);
  };
  const k = board.addTask("e1", "Quota test", "Reply", "user");
  e.startTask(k.id);
  try {
    for (let i = 0; i < 30 && !e.history.some((m) => m.role === "assistant" && m.text === "ok"); i++) await sleep(100);
    assert.equal(board.tasks[0].primaryModel, "claude-opus-5-5");
    assert.equal(board.tasks[0].model, "gpt-5");
    assert.equal(board.tasks[0].switches, 1);
    assert.ok(e.history.some((m) => m.role === "assistant" && m.text === "ok"));
  } finally { await e.dispose(); }
}
// A new chat switches engine at the turn boundary. A private selection survives reloading and wins over the platform.
{
  const dir = fs.mkdtempSync(path.join(home, "manual-chat-"));
  const cfg = { id: "e1", officeId: "o1", name: "Test", role: "dev", color: "#fff", look: {}, systemPrompt: "-", cwd: dir, model: "gpt-5" };
  const store = new Store(dir);
  const platform = () => "gemini-2.5-flash";
  const e = new Employee(cfg, store, platform);
  try {
    assert.equal((await e.directMessage("First", AbortSignal.timeout(5000))).model, "gemini-2.5-flash");
    e.setManualModel("gpt-5-mini");
    assert.equal((await e.directMessage("Second", AbortSignal.timeout(5000))).model, "gpt-5-mini");
    const reloaded = new Employee(cfg, new Store(dir), platform);
    assert.equal(reloaded.primaryModel, "gpt-5-mini");
    reloaded.setManualModel(undefined);
    assert.equal(reloaded.primaryModel, "gemini-2.5-flash");
  } finally { await e.dispose(); }
}
// Codex that dies with the limit only on stderr (no JSON event): the runner passes the stderr line on as the turn's error
{
  const real = fs.readFileSync(path.join(bin, "codex"), "utf8");
  fs.writeFileSync(path.join(bin, "codex"), `#!/usr/bin/env node
if (process.argv[2] === "debug") process.exit(0);
process.stdin.resume(); process.stdin.on("end", () => { process.stderr.write(${JSON.stringify(LIMIT)} + "\\n"); process.exit(1); });
`, { mode: 0o755 });
  const r = await runTask({}, (_, e) => e.history.some((m) => m.role === "assistant" && m.text === "ok"), 200);
  assert.equal(r.task.switches, 1, "stderr-only limit: switched");
  fs.writeFileSync(path.join(bin, "codex"), real, { mode: 0o755 });
}
// a park time does not outlive the park: any status change clears it (a stale one would restart a task the boss stopped)
{
  const b = new Board(fs.mkdtempSync(path.join(home, "board-")));
  const k = b.addTask("e1", "t", "d", "user");
  b.updateTask(k.id, { status: "blocked" }, "system");
  b.markTask(k.id, { limitWaitUntil: Date.now() + 3600e3 });
  b.updateTask(k.id, { status: "doing" }, "user");
  assert.equal(b.tasks[0].limitWaitUntil, undefined);
}
fs.rmSync(home, { recursive: true, force: true });
console.log("fallback ok");
