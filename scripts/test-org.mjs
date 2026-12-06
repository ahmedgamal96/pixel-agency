// The founder: departments and the founder flag on employees, the capability catalogue, team stats, proposals. Runs against dist/ (npm run build). Nothing real is called.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dist = path.resolve(import.meta.dirname, "..", "dist");
const { loadEmployee, writeAgentFile } = await import(path.join(dist, "server", "agents.js"));
const { initRuntime } = await import(path.join(dist, "server", "runtime.js"));
const { Translator, loadLocale } = await import(path.join(dist, "server", "i18n.js"));
const { morningReport } = await import(path.join(dist, "telegram", "format.js"));

const home = fs.mkdtempSync(path.join(os.tmpdir(), "po-hr-"));
const office = { id: "o1", name: "Office", employeesDir: path.join(home, "employees"), cwd: home, extraEmployees: [], theme: "classic" };
initRuntime({ offices: [office], taskSessions: true, refreshHours: 24, memoryFile: "memory.md" }, new Translator(loadLocale("en").data));

// ---- department and founder flag survive a load / write round trip; an old `hr: true` file is read as the founder ----
{
  const dir = path.join(office.employeesDir, "hr1");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "agent.md"), "---\nname: Nour\nrole: HR\ncolor: #fff\ndepartment: المحتوى\nhr: true\ncapabilities: chrome, integration:canva\n---\nPrompt.\n");
  const cfg = loadEmployee(dir, 0, office);
  assert.equal(cfg.department, "المحتوى");
  assert.equal(cfg.founder, true, "hr: true is read as founder");
  assert.deepEqual(cfg.capabilities, ["chrome", "integration:canva"]);
  writeAgentFile(cfg);
  const md = fs.readFileSync(path.join(dir, "agent.md"), "utf8");
  assert.match(md, /^founder: true$/m, "written back as founder");
  assert.doesNotMatch(md, /^hr:/m);
  const again = loadEmployee(dir, 0, office);
  assert.equal(again.department, "المحتوى");
  assert.equal(again.founder, true);
  assert.deepEqual(again.capabilities, ["chrome", "integration:canva"]);
  fs.rmSync(dir, { recursive: true, force: true });
}
// ---- the capability catalogue ----
{
  const { listCapabilities, applyCapabilities } = await import(path.join(dist, "server", "capabilities.js"));
  const caps = listCapabilities({ integrations: [{ id: "canva", name: "Canva", connected: true, writes: true }, { id: "gmail", name: "Gmail", connected: false, writes: true }, { id: "docs", name: "Docs", connected: true, writes: false }] });
  const by = (id) => caps.find((c) => c.id === id);
  assert.equal(by("chrome").external, true);
  assert.equal(by("chrome").available, true);
  assert.ok(by("chrome").title.length > 0);
  assert.equal(by("integration:canva").available, true);
  assert.equal(by("integration:gmail").available, false, "a disconnected integration is listed, not available");
  assert.ok(by("integration:gmail").why);
  assert.equal(by("integration:docs").external, false, "read-only is not external");
  assert.ok(listCapabilities({ integrations: [], extra: [{ id: "x", title: "X", description: "", external: false, available: true }] }).some((c) => c.id === "x"));
  const cfg = { id: "a", name: "A", role: "r", color: "#fff", look: {}, systemPrompt: "-", cwd: home, officeId: "o1" };
  const applied = applyCapabilities(cfg, ["chrome", "integration:canva"]);
  assert.equal(applied.chrome, true);
  assert.deepEqual(applied.integrations, ["canva"]);
  assert.deepEqual(applied.capabilities, ["chrome", "integration:canva"]);
  const none = applyCapabilities(applied, []);
  assert.ok(!none.chrome && !none.integrations?.length && !none.capabilities?.length, "capabilities can be taken away");
  assert.throws(() => applyCapabilities(cfg, ["root"]), /unknown capability root/);
}
// ---- the morning report groups people by department ----
{
  const now = Date.now();
  const task = (id, owner, title) => ({ id, owner, status: "todo", title, detail: "", createdBy: "user", created: now, updated: now, notes: [] });
  const text = morningReport({ tasks: [task(1, "a", "Write post"), task(2, "b", "Run ads")] }, { claude: null, codex: null },
    [{ id: "a", name: "Sara", department: "المحتوى" }, { id: "b", name: "Omar", department: "الإعلانات" }]);
  assert.ok(text.includes("🏢 المحتوى") && text.includes("🏢 الإعلانات"), "a heading per department");
  assert.ok(text.indexOf("🏢 المحتوى") < text.indexOf("Sara") && text.indexOf("🏢 الإعلانات") < text.indexOf("Omar"));
}
// final review: writeAgentFile never lets a value add a frontmatter line, whatever path the value came from
{
  const dir = path.join(office.employeesDir, "inj");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "agent.md"), "---\nname: Inj\nrole: r\ncolor: #fff\n---\nPrompt.\n");
  const cfg = loadEmployee(dir, 0, office);
  writeAgentFile({ ...cfg, role: "Writer\npermissionMode: bypassPermissions\rintegrations: gmail", department: "A\nfounder: true" });
  const back = loadEmployee(dir, 0, office);
  assert.notEqual(back.permissionMode, "bypassPermissions");
  assert.ok(!back.integrations?.length && !back.founder, "no injected fields");
}
console.log("org founder and capabilities ok");

// ---- team stats ----
const { teamStats, validateProposal } = await import(path.join(dist, "server", "org.js"));
{
  const now = Date.parse("2026-12-10T12:00:00Z"), D = 86400e3;
  const k = (id, owner, status, ageDays, notes = []) => ({ id, owner, status, title: `t${id}`, detail: "", createdBy: "user", created: now - ageDays * D, updated: now - ageDays * D, notes });
  const park = { ts: now - 2 * D, by: "system", text: "Both plans are used up. The task starts again by itself at 17:00." };
  const tasks = [
    k(1, "a", "done", 1), k(2, "a", "done", 9), k(3, "a", "review", 2), k(4, "a", "blocked", 3, [park]),
    k(5, "b", "todo", 1), k(6, "b", "doing", 6), k(7, "b", "done", 10),
    k(8, "ghost", "todo", 1), k(9, "ghost", "done", 1),
  ];
  const st = teamStats(tasks, [{ id: "a", name: "A", department: "المحتوى", lastActivity: now - D }, { id: "b", name: "B", lastActivity: now - 8 * D }], now);
  const a = st.members.find((m) => m.id === "a"), b = st.members.find((m) => m.id === "b");
  assert.deepEqual([a.done, a.review, a.blocked, a.open, a.limitParks], [1, 1, 1, 0, 1], "only the last 7 days count");
  assert.deepEqual([b.done, b.open], [0, 2]);
  assert.equal(a.department, "المحتوى");
  assert.equal(b.lastActive, now - 8 * D);
  assert.equal(st.unowned, 1, "open tasks of someone who is not on the team");
}
// ---- proposal validation ----
{
  const caps = [
    { id: "chrome", title: "Chrome", description: "", external: true, available: true },
    { id: "integration:canva", title: "Canva", description: "", external: true, available: true },
    { id: "integration:gmail", title: "Gmail", description: "", external: true, available: false, why: "not connected" },
  ];
  const sched = { when: "weekly thu 11:00", title: "Plan next week", detail: "read the brand folder", review: false };
  const hire = { kind: "hire", by: "f", reason: "too much content work", hire: { name: "Mona", role: "كاتبة محتوى", department: "المحتوى", prompt: "You write Arabic posts." } };
  const ctx = { employeeIds: ["f", "a", "b"], headcount: 3, max: 12, pending: [], founderId: "f", capabilities: caps };
  const ok = (p, c = ctx) => { const r = validateProposal(p, c); assert.equal(r.ok, true, JSON.stringify(r)); return r.value; };
  const no = (p, why, c = ctx) => assert.equal(validateProposal(p, c).ok, false, why);
  const h0 = ok(hire).hire;
  assert.equal(h0.permissionMode, "default");
  assert.deepEqual([h0.capabilities, h0.schedules], [[], []], "no tools and no recurring work unless asked");
  assert.equal(ok({ ...hire, hire: { ...hire.hire, permissionMode: "acceptEdits" } }).hire.permissionMode, "acceptEdits");
  // a hire with two capabilities and a schedule
  const full = ok({ ...hire, group: 4, hire: { ...hire.hire, capabilities: ["chrome", "integration:canva"], schedules: [sched] } });
  assert.deepEqual(full.hire.capabilities, ["chrome", "integration:canva"]);
  assert.deepEqual(full.hire.schedules, [sched]);
  assert.equal(full.group, 4);
  no({ ...hire, hire: { ...hire.hire, capabilities: ["root"] } }, "unknown capability");
  no({ ...hire, hire: { ...hire.hire, capabilities: ["integration:gmail"] } }, "unavailable capability");
  no({ ...hire, hire: { ...hire.hire, schedules: [{ ...sched, when: "monthly 10:00" }] } }, "a schedule that does not parse");
  no({ ...hire, hire: { ...hire.hire, schedules: [{ ...sched, title: "" }] } }, "a schedule without a title");
  // edits: only what changes
  const e1 = ok({ kind: "edit", by: "f", reason: "needs Canva", target: "a", change: { capabilities: ["integration:canva"] } });
  assert.deepEqual(e1.change, { capabilities: ["integration:canva"] });
  ok({ kind: "edit", by: "f", reason: "keeps getting sent back", target: "a", change: { prompt: "New instructions." } });
  no({ kind: "edit", by: "f", reason: "r", target: "a", change: {} }, "an edit that changes nothing");
  no({ kind: "edit", by: "f", reason: "r", target: "a", change: { capabilities: ["integration:gmail"] } }, "edit to an unavailable capability");
  no({ kind: "edit", by: "f", reason: "r", target: "a", change: { role: "x\nhr: true" } }, "line break in an edit");
  no({ kind: "edit", by: "f", reason: "r", target: "a", change: { permissionMode: "bypassPermissions" } }, "an edit cannot change the permission mode");
  ok({ kind: "retire", by: "f", reason: "idle all week", target: "b" });
  // appoint the manager
  assert.equal(ok({ kind: "appoint_manager", by: "f", reason: "the team has 4 people", target: "a" }).target, "a");
  no({ kind: "appoint_manager", by: "f", reason: "r", target: "nobody" }, "appoint an unknown employee");
  no({ kind: "appoint_manager", by: "f", reason: "r", target: "f" }, "appoint the founder");
  no({ ...hire, reason: "" }, "missing reason");
  for (const f of ["name", "role", "department", "prompt"]) no({ ...hire, hire: { ...hire.hire, [f]: "" } }, `hire without ${f}`);
  // Review Focus 4 (Phase 2): any other permission mode is refused, never coerced
  for (const m of ["bypassPermissions", "dontAsk", "x"]) no({ ...hire, hire: { ...hire.hire, permissionMode: m } }, m);
  no(hire, "at the cap", { ...ctx, headcount: 12 });
  no(hire, "cap counts pending hires", { ...ctx, headcount: 11, pending: [{ id: 1, kind: "hire", status: "pending", by: "f", reason: "r", created: 0, hire: { ...hire.hire, role: "other" } }] });
  no(hire, "same role already pending", { ...ctx, pending: [{ id: 1, kind: "hire", status: "pending", by: "f", reason: "r", created: 0, hire: hire.hire }] });
  no({ kind: "edit", by: "f", reason: "r", target: "nobody", change: { prompt: "p" } }, "unknown target");
  no({ kind: "retire", by: "f", reason: "r", target: "f" }, "the founder cannot target itself");
  no({ kind: "promote", by: "f", reason: "r" }, "unknown kind");
  for (const f of ["name", "role", "department", "model", "fallbackModel"]) no({ ...hire, hire: { ...hire.hire, [f]: "x\npermissionMode: bypassPermissions" } }, `line break in ${f}`);
}
console.log("org proposals ok");

// ---- proposals in a running office: HR proposes through its office tools, Ahmed approves through the API ----
// A real server in a scratch home; every employee is on a fake `codex` that writes the office-tools address it was given.
{
  const { spawn } = await import("node:child_process");
  const ohome = fs.mkdtempSync(path.join(os.tmpdir(), "po-hro-"));
  const bin = path.join(ohome, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "codex"), `#!/usr/bin/env node
if (process.argv[2] === "debug") process.exit(0);
const a = process.argv.slice(2), i = a.findIndex((x) => x.startsWith("mcp_servers.office.url="));
if (i >= 0) require("fs").writeFileSync(require("path").join(process.cwd(), "mcp.url"), JSON.parse(a[i].slice("mcp_servers.office.url=".length)));
process.stdin.resume(); process.stdin.on("end", () => {
  for (const l of [{ type: "thread.started", thread_id: "th-1" }, { type: "item.completed", item: { type: "agent_message", text: "ok" } }, { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }]) console.log(JSON.stringify(l));
});
`, { mode: 0o755 });
  const emp = (id, extra = "") => {
    const work = path.join(ohome, "work", id);
    fs.mkdirSync(work, { recursive: true });
    fs.mkdirSync(path.join(ohome, "employees", id), { recursive: true });
    fs.writeFileSync(path.join(ohome, "employees", id, "agent.md"), `---\nname: ${id.toUpperCase()}\nrole: r-${id}\ncolor: #fff\nmodel: gpt-5\ncwd: ${work}\n${extra}---\nTest.\n`);
    return work;
  };
  const hrWork = emp("hr", "founder: true\ndepartment: HR\n"), aWork = emp("a"), _bWork = emp("b", "hr: true\n"); // b: an old HR file next to an explicit founder
  fs.writeFileSync(path.join(ohome, "config.json"), JSON.stringify({ maxEmployees: 5 }));
  const now = Date.now();
  const k = (id, owner, status) => ({ id, title: `t${id}`, detail: "", owner, status, createdBy: "user", created: now, updated: now, notes: [] });
  fs.mkdirSync(path.join(ohome, "data"), { recursive: true });
  const key = "a".repeat(64);
  fs.mkdirSync(path.join(ohome, "approvals"));
  fs.writeFileSync(path.join(ohome, "approvals", "main.key"), key, { mode: 0o600 });
  fs.writeFileSync(path.join(ohome, "data", "board.json"), JSON.stringify({ nextTask: 4, nextNote: 1, nextIdea: 1, tasks: [k(1, "hr", "todo"), k(2, "a", "todo"), k(3, "b", "doing")], notes: [], ideas: [] }));

  const port = 4900 + Math.floor(Math.random() * 90);
  const child = spawn(process.execPath, [path.resolve(import.meta.dirname, "..", "bin", "pixel-office.js"), "--global", "--no-open", "--port", String(port)], {
    env: { ...process.env, PIXEL_OFFICE_HOME: ohome, PIXEL_OFFICE_SAMPLES: "0", CODEX_HOME: path.join(ohome, ".codex"), PATH: `${bin}${path.delimiter}${process.env.PATH}` },
    stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stdout.on("data", (x) => { log += x; }); child.stderr.on("data", (x) => { log += x; });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const api = `http://127.0.0.1:${port}/api`;
  try {
    let up = false;
    for (let i = 0; i < 40 && !up; i++) { await sleep(300); try { up = (await fetch(`${api}/options`)).ok; } catch {} }
    if (!up) throw new Error("server did not answer\n" + log);
    const office = (await (await fetch(`${api}/options`)).json()).offices[0].id;
    const O = `${api}/offices/${office}`;
    // Review Focus 5: the explicit founder wins over an old hr: true, and the log names the other
    const roster0 = await (await fetch(O + "/employees")).json();
    assert.deepEqual(roster0.filter((e) => e.founder).map((e) => e.id), ["hr"]);
    assert.match(log, /\bB\b.*founder|founder.*\bB\b/i, "a log line names the extra founder");
    assert.doesNotMatch(fs.readFileSync(path.join(ohome, "employees", "b", "agent.md"), "utf8"), /^(hr|founder):/m, "the extra one is written back without the flag");
    const post = (p, body) => fetch(O + p, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify(body ?? {}) });
    const employees = async () => (await (await fetch(O + "/employees")).json());
    // a turn for HR and for A, so each gets its office-tools address
    for (const id of [1, 2]) assert.equal((await post(`/board/tasks/${id}/start`)).status, 200);
    const urlOf = async (work) => { for (let i = 0; i < 50; i++) { if (fs.existsSync(path.join(work, "mcp.url"))) return fs.readFileSync(path.join(work, "mcp.url"), "utf8"); await sleep(100); } throw new Error("no office-tools address\n" + log); };
    const hrUrl = await urlOf(hrWork), aUrl = await urlOf(aWork);
    let rpc = 0;
    const call = async (url, name, args) => {
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++rpc, method: "tools/call", params: { name, arguments: args } }) });
      const raw = await r.text();
      const msg = raw.trim().startsWith("{") ? JSON.parse(raw) : JSON.parse(raw.split("\n").filter((l) => l.startsWith("data:")).pop().slice(5));
      if (msg.error) throw new Error(JSON.stringify(msg.error));
      return { isError: !!msg.result.isError, text: msg.result.content.map((c) => c.text).join("\n") };
    };
    const hire = { name: "Mona", role: "Writer", department: "Content", prompt: "You write posts.", reason: "too much writing" };
    const refused = await call(aUrl, "propose_hire", hire);
    assert.equal(refused.isError, true, "only HR proposes");
    assert.match(refused.text, /founder/);
    const unknownModel = await call(hrUrl, "propose_hire", { ...hire, fallback_model: "no-such-model" });
    assert.equal(unknownModel.isError, true, "an unknown model is refused when proposed (final review), not dropped at approval");
    const made = await call(hrUrl, "propose_hire", hire);
    assert.equal(made.isError, false, made.text);
    let pending = await (await fetch(O + "/org/proposals?status=pending")).json();
    assert.equal(pending.length, 1);
    assert.equal(pending[0].kind, "hire");
    assert.equal(pending[0].by, "hr");
    const stats = await call(hrUrl, "team_stats", {});
    assert.equal(stats.isError, false, stats.text);
    assert.ok(stats.text.includes("\"a\""), "stats name the team");
    assert.match((await call(hrUrl, "list_proposals", {})).text, /Mona/);

    // approve: the hire goes through the office's own hire code
    const first = pending[0].id;
    const ok1 = await post(`/org/proposals/${first}/approve`);
    assert.equal(ok1.status, 200, await ok1.clone().text());
    const decided = await ok1.json();
    assert.equal(decided.status, "approved");
    let team = await employees();
    const mona = team.find((e) => e.name === "Mona");
    assert.ok(mona, "Mona was hired");
    assert.equal(mona.department, "Content");
    assert.equal(mona.founder, false);
    const md = fs.readFileSync(path.join(ohome, "employees", mona.id, "agent.md"), "utf8");
    assert.ok(!/permissionMode:\s*(bypassPermissions|dontAsk|acceptEdits|plan)/.test(md), "hired with the default permission mode");
    assert.ok(!md.includes("no-such-model"));
    const events = await (await fetch(O + "/activity?limit=50")).json();
    const evs = Array.isArray(events) ? events : events.events;
    assert.ok(evs.some((e) => e.kind === "hired" && e.emp === mona.id), "a hired event");
    assert.ok(evs.some((e) => e.kind === "org_decided"), "an hr_decided event");
    // Review Focus 3: a second approve does nothing
    const again = await post(`/org/proposals/${first}/approve`);
    assert.equal(again.status, 409);
    assert.match((await again.json()).error, /already decided/i);
    assert.equal((await employees()).length, team.length, "no second hire");

    // Review Focus 1: the cap is checked again at approval (4 now, cap 5)
    assert.equal((await call(hrUrl, "propose_hire", { ...hire, name: "Ziad", role: "Designer" })).isError, false);
    const ziad = (await (await fetch(O + "/org/proposals?status=pending")).json())[0];
    assert.equal((await post("/employees", { name: "Extra", role: "helper" })).status, 200, "the boss hires one himself");
    const capped = await post(`/org/proposals/${ziad.id}/approve`);
    assert.equal(capped.status, 409);
    assert.match((await capped.json()).error, /5/);
    team = await employees();
    assert.equal(team.length, 5);
    assert.ok(!team.some((e) => e.name === "Ziad"));
    assert.equal((await (await fetch(O + "/org/proposals?status=pending")).json()).length, 1, "still waiting");
    // reject with a note
    const rj = await post(`/org/proposals/${ziad.id}/reject`, { note: "not now" });
    assert.equal(rj.status, 200);
    assert.equal((await rj.json()).status, "rejected");

    // Review Focus 2: retiring someone with a task in progress blocks the task with the "owner left" note
    assert.equal((await fetch(O + "/board/tasks/3", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ status: "doing" }) })).status, 200);
    assert.equal((await call(hrUrl, "propose_retire", { employee: "b", reason: "idle" })).isError, false);
    const ret = (await (await fetch(O + "/org/proposals?status=pending")).json())[0];
    assert.equal(ret.kind, "retire");
    assert.equal((await post(`/org/proposals/${ret.id}/approve`)).status, 200);
    assert.ok(!(await employees()).some((e) => e.id === "b"), "b left");
    const t3 = (await (await fetch(O + "/board")).json()).tasks.find((x) => x.id === 3);
    assert.equal(t3.status, "blocked");
    assert.match(t3.notes.at(-1).text, /left the office/);
    // HR cannot propose against itself
    assert.equal((await call(hrUrl, "propose_retire", { employee: "hr", reason: "x" })).isError, true);
    // the old address still answers, pointing at the new one
    const old = await fetch(O + "/hr/proposals?status=pending", { redirect: "manual" });
    assert.equal(old.status, 308);
    assert.match(old.headers.get("location"), /\/org\/proposals\?status=pending$/);
    await fetch(`${api}/shutdown`, { method: "POST" });
    await sleep(1500);
  } catch (e) {
    child.kill();
    console.error(log.slice(-3000));
    throw e;
  }
  fs.rmSync(ohome, { recursive: true, force: true });
}
console.log("org office ok");

fs.rmSync(home, { recursive: true, force: true });

// ---- the founder in a running office: the goal, a team proposal, applying hires, edits, retirements and the manager ----
{
  const { startOffice } = await import("./office-harness.mjs");
  const H = 3600e3;
  const sched = (id, owner) => ({ id, owner, title: `rec ${id}`, detail: "", when: "daily 03:00", review: true, enabled: true, lastRun: Date.now() });
  const off = await startOffice({
    employees: { f: "founder: true\n", m: "manager: true\n", x: "" },
    config: { maxEmployees: 8 },
    files: {
      "data/integrations.json": JSON.stringify({ items: { canva: { added: true, method: "oauth", ok: true } } }),
      "data/schedules.json": JSON.stringify([sched("s1", "x"), sched("s2", "x"), sched("s3", "m")]),
    },
  });
  try {
    const { cwd, get, post, put, call } = off;
    // Review Focus 4: the goal set twice → one open founder task with the second text
    assert.equal((await put("/company/goal", { text: "G-one: sell more courses" })).status, 200);
    assert.equal((await put("/company/goal", { text: "G-two: sell more courses and ads" })).status, 200);
    assert.equal(fs.readFileSync(path.join(cwd, "company", "goal.md"), "utf8").trim(), "G-two: sell more courses and ads");
    assert.equal((await get("/company/goal")).text, "G-two: sell more courses and ads");
    const goalTasks = (await get("/board")).tasks.filter((k) => k.owner === "f" && k.status !== "done" && /G-(one|two)/.test(k.detail));
    assert.equal(goalTasks.length, 1, "one open task");
    assert.match(goalTasks[0].detail, /G-two/);
    assert.match((await call("f", "read_goal", {})).text, /G-two/);
    const capsText = (await call("f", "list_capabilities", {})).text;
    assert.match(capsText, /integration:canva/);
    assert.match(capsText, /chrome/);
    // the bot's view of the same list, and each employee's capabilities
    const capList = await get("/capabilities");
    assert.equal(capList[0].id, "chrome");
    assert.equal(capList.find((c) => c.id === "integration:canva")?.available, true, "connected → available");
    assert.equal(capList.find((c) => c.id === "integration:github")?.available, false, "not connected → listed, not available");
    assert.deepEqual((await get("/employees")).find((e) => e.id === "x").capabilities, []);

    // a team of 4
    const hire = (name, role, extra = {}) => ({ name, role, department: "المحتوى", prompt: `You are ${name}.`, ...extra });
    assert.equal((await call("m", "propose_team", { reason: "r", hires: [hire("Zed", "z")] })).isError, true, "only the founder");
    const team = await call("f", "propose_team", { reason: "the goal needs content", hires: [
      hire("Hala", "planner", { capabilities: ["integration:canva"], schedules: [{ when: "weekly thu 11:00", title: "Plan next week", detail: "plan", review: false }] }),
      hire("Badr", "writer"), hire("Sami", "designer"), hire("Lina", "editor"),
    ] });
    assert.equal(team.isError, false, team.text);
    const pending = await get("/org/proposals?status=pending");
    assert.equal(pending.length, 4);
    const group = pending[0].group;
    assert.ok(Number.isInteger(group) && pending.every((p) => p.group === group), "one group");
    // a single hire waiting on Canva
    assert.equal((await call("f", "propose_hire", { ...hire("Dina", "illustrator"), reason: "r", capabilities: ["integration:canva"] })).isError, false);
    const dina = (await get("/org/proposals?status=pending")).find((p) => p.hire.name === "Dina");

    // Review Focus 1: the boss hires two himself, so the cap (8) is reached after 3 of the 4
    for (const n of ["Extra1", "Extra2"]) assert.equal((await post("/employees", { name: n, role: "helper" })).status, 200);
    const ga = await post(`/org/groups/${group}/approve`, {});
    assert.equal(ga.status, 200);
    const { applied, refused } = await ga.json();
    assert.equal(applied.length, 3);
    assert.equal(refused.length, 1);
    assert.match(refused[0].error, /8/);
    assert.equal((await get(`/org/proposals?status=pending`)).filter((p) => p.group === group).length, 1, "the refused one stays pending");
    let roster = await get("/employees");
    const hala = roster.find((e) => e.name === "Hala");
    assert.ok(hala && roster.some((e) => e.name === "Sami") && !roster.some((e) => e.name === "Lina"));
    const halaMd = fs.readFileSync(path.join(off.home, "employees", hala.id, "agent.md"), "utf8");
    assert.match(halaMd, /^integrations: canva$/m, "the capability was given");
    assert.match(halaMd, /^capabilities: integration:canva$/m);
    const schedules = await get("/schedules");
    assert.ok(schedules.some((s) => s.owner === hala.id && s.when === "weekly thu 11:00" && s.enabled && s.review === false), "her recurring work is on the schedule");

    // an edit that only changes capabilities (Chrome)
    assert.equal((await call("f", "propose_change", { employee: hala.id, reason: "needs the browser", change: { capabilities: ["chrome"] } })).isError, false);
    const ed = (await get("/org/proposals?status=pending")).find((p) => p.kind === "edit");
    assert.equal((await post(`/org/proposals/${ed.id}/approve`, {})).status, 200);
    const halaMd2 = fs.readFileSync(path.join(off.home, "employees", hala.id, "agent.md"), "utf8");
    assert.match(halaMd2, /^chrome: true$/m);

    // Review Focus 3: retiring the owner of two schedules disables both, and leaves the others alone
    assert.equal((await call("f", "propose_retire", { employee: "x", reason: "idle" })).isError, false);
    const rt = (await get("/org/proposals?status=pending")).find((p) => p.kind === "retire");
    assert.equal((await post(`/org/proposals/${rt.id}/approve`, {})).status, 200);
    const after = await get("/schedules");
    assert.deepEqual(after.filter((s) => s.owner === "x").map((s) => s.enabled), [false, false]);
    assert.equal(after.find((s) => s.id === "s3").enabled, true);

    // Review Focus 2: Canva disconnected before the approval → refused, nothing created (x left, so the cap has room)
    assert.equal((await fetch(`${off.api}/integrations/canva`, { method: "DELETE" })).status, 200);
    const dn = await post(`/org/proposals/${dina.id}/approve`, {});
    assert.equal(dn.status, 409);
    assert.match((await dn.json()).error, /canva/i);
    assert.ok(!(await get("/employees")).some((e) => e.name === "Dina"));

    // appoint a manager: the previous one is relieved
    assert.equal((await call("f", "propose_manager", { employee: hala.id, reason: "the team has more than 3 people" })).isError, false);
    const ap = (await get("/org/proposals?status=pending")).find((p) => p.kind === "appoint_manager");
    assert.equal((await post(`/org/proposals/${ap.id}/approve`, {})).status, 200);
    roster = await get("/employees");
    assert.equal(roster.find((e) => e.id === hala.id).manager, true);
    assert.equal(roster.find((e) => e.id === "m").manager, false);
    assert.match((await call("f", "team_stats", {})).text, new RegExp(hala.id));

    // final review: a model the office does not know is refused when proposed (not dropped silently at approval)
    const bogus = await call("f", "propose_change", { employee: "m", reason: "r", change: { model: "gpt-bogus-9" } });
    assert.equal(bogus.isError, true);
    assert.match(bogus.text, /model/);
    // final review: tools Ahmed gives by hand show in the employee's capabilities (the edit card's "before")
    assert.equal((await put("/employees/m/chrome", { on: true })).status, 200);
    assert.ok((await get("/employees")).find((e) => e.id === "m").capabilities.includes("chrome"));
    // final review: a rejection note reaches the founder as an open task
    assert.equal((await call("f", "propose_change", { employee: "m", reason: "r", change: { role: "lead" } })).isError, false);
    const toReject = (await get("/org/proposals?status=pending")).find((p) => p.kind === "edit" && p.target === "m");
    assert.equal((await post(`/org/proposals/${toReject.id}/reject`, { note: "NOTE-77 too vague" })).status, 200);
    const noteTask = (await get("/board")).tasks.find((k) => k.owner === "f" && k.status !== "done" && k.detail.includes("NOTE-77"));
    assert.ok(noteTask, "the founder has a task carrying the note");
    // a rejection without a note gives no task
    assert.equal((await call("f", "propose_change", { employee: "m", reason: "r", change: { role: "lead 2" } })).isError, false);
    const quiet = (await get("/org/proposals?status=pending")).find((p) => p.kind === "edit" && p.target === "m");
    const before = (await get("/board")).tasks.length;
    await post(`/org/proposals/${quiet.id}/reject`, {});
    assert.equal((await get("/board")).tasks.length, before);
  } catch (e) { console.error(off.log().slice(-3000)); throw e; }
  finally { await off.stop(); }
}
console.log("org founder office ok");

{
  const { startOffice } = await import("./office-harness.mjs");
  const { officeClient } = await import("../dist/telegram/api.js");
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6oq0AAAAASUVORK5CYII=", "base64");
  const off = await startOffice({ employees: { f: "founder: true\n", h: "capabilities: org.hr\n", m: "manager: true\n", x: "" }, config: { dataDir: ".test-data" }, files: { ".test-data/attachments/x/qa.png": image } });
  try {
    const { O, api, approvalHeaders, get, post, call } = off;
    const client = officeClient(new URL(api).origin, "main", approvalHeaders.authorization.slice(7));
    const attachment = await fetch(new URL("/attachments/main/x/qa.png", api));
    assert.equal(attachment.status, 200, "chat can serve previews from its hidden data directory");
    assert.equal(attachment.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await attachment.arrayBuffer()), image);
    const { id: secondOffice } = await (await fetch(`${api}/offices`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Second Office" }) })).json();
    const other = officeClient(new URL(api).origin, secondOffice);
    assert.equal((await client.setModel("gpt-5-mini")).platform, "gpt-5-mini");
    await client.setModel("gpt-5", "x");
    const selection = await client.models();
    assert.equal(selection.employees.find(e => e.id === "x").primary, "gpt-5");
    assert.equal(selection.employees.find(e => e.id === "f").primary, "gpt-5-mini");
    assert.equal((await other.models()).platform, "gpt-5-mini");
    await assert.rejects(client.setModel("gpt-disconnected"), /^Error: 400\b/);
    await assert.rejects(other.setModel(null, "x"), /^Error: 404\b/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(off.home, "config.json"), "utf8")).manualModel, "gpt-5-mini");
    assert.equal((await client.setModel(null, "x")).employees.find(e => e.id === "x").primary, "gpt-5-mini");
    assert.ok((await client.setModel(null)).employees.every(e => e.manual === null && e.primary === "gpt-5"));
    const hire = (name, role) => ({ name, role, department: "Content", prompt: "Draft copy and hand it over for review.", reason: "Approved work needs that role" });
    assert.ok((await call("h", "team_stats", {})).text.includes('"x"'));
    assert.equal((await call("x", "team_stats", {})).isError, true);
    assert.equal((await call("h", "propose_hire", { ...hire("Deputy", "HR"), capabilities: ["org.hr"] })).isError, true);
    assert.equal((await call("h", "propose_change", { employee: "m", reason: "new role", change: { role: "new manager" } })).isError, true);
    assert.equal((await call("h", "propose_retire", { employee: "x", reason: "r" })).isError, true);
    assert.equal((await call("h", "propose_change", { employee: "x", reason: "clarify the handoff", change: { prompt: "Review every draft." } })).isError, false);
    const [edit] = await client.proposals("pending");
    assert.equal(edit.delegated, true);
    assert.equal((await fetch(`${O}/org/proposals/${edit.id}/approve`, { method: "POST" })).status, 403);
    await client.rejectProposal(edit.id, "Keep the original title");
    assert.ok((await get("/board")).tasks.some(k => k.owner === "h" && /Keep the original title/.test(k.detail)));

    assert.equal((await call("h", "propose_hire", hire("Writer", "Writer"))).isError, false);
    const [first] = await client.proposals("pending");
    assert.equal(first.by, "h");
    assert.ok(!(await get("/employees")).some(e => e.role === "Writer"));
    await client.approveProposal(first.id);
    assert.ok((await get("/employees")).some(e => e.role === "Writer"));

    assert.equal((await call("h", "propose_hire", hire("Designer", "Designer"))).isError, false);
    const [second] = await client.proposals("pending");
    assert.equal((await call("f", "propose_change", { employee: "h", reason: "Delegate moved teams", change: { capabilities: [] } })).isError, false);
    const revoke = (await client.proposals("pending")).find(p => p.target === "h");
    await client.approveProposal(revoke.id);
    assert.equal((await post(`/org/proposals/${second.id}/approve`, {})).status, 409);
    assert.ok(!(await get("/employees")).some(e => e.role === "Designer"));
  } finally { await off.stop(); }
}
console.log("org staffing delegation ok");

// final review: proposals left pending in a Phase 2 hr.json still apply after the upgrade
{
  const legacy = { next: 3, proposals: [
    { id: 1, kind: "hire", by: "f", reason: "r", status: "pending", created: 1, hire: { name: "Old Hire", role: "writer", department: "المحتوى", prompt: "You write.", permissionMode: "default" } },
    { id: 2, kind: "edit", by: "f", reason: "r", status: "pending", created: 1, target: "x", prompt: "LEGACY-PROMPT new instructions" },
  ] };
  const { startOffice } = await import("./office-harness.mjs");
  const off = await startOffice({ employees: { f: "founder: true\n", x: "" }, files: { "data/hr.json": JSON.stringify(legacy) } });
  try {
    const { home, get, post } = off;
    const a1 = await post("/org/proposals/1/approve", {});
    assert.equal(a1.status, 200);
    assert.doesNotMatch(String((await a1.json()).result ?? ""), /failed/);
    assert.ok((await get("/employees")).some((e) => e.name === "Old Hire"));
    assert.equal((await post("/org/proposals/2/approve", {})).status, 200);
    assert.match(fs.readFileSync(path.join(home, "employees", "x", "agent.md"), "utf8"), /LEGACY-PROMPT/);
  } catch (e) { console.error(off.log().slice(-3000)); throw e; }
  finally { await off.stop(); }
}
console.log("org legacy ok");

// ---- install: an office with no employees starts with the founder and its weekly review ----
{
  const { execFileSync } = await import("node:child_process");
  const os = (await import("node:os")).default;
  const seed = path.resolve(import.meta.dirname, "seed-founder.mjs");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "po-seed-"));
  const run = () => execFileSync(process.execPath, [seed], { env: { ...process.env, PIXEL_OFFICE_HOME: home }, encoding: "utf8" });
  // an office that already started once has employees/_template/agent.md: that is not an employee
  fs.mkdirSync(path.join(home, "employees", "_template"), { recursive: true });
  fs.writeFileSync(path.join(home, "employees", "_template", "agent.md"), "---\nname: template\n---\n");
  run();
  const md = fs.readFileSync(path.join(home, "employees", "founder", "agent.md"), "utf8");
  assert.match(md, /founder: true/);
  assert.match(md, /model: claude-opus-5-5/);
  assert.match(md, /department: الإدارة/);
  for (const tool of ["read_goal", "list_capabilities", "propose_team", "team_stats", "propose_manager"]) assert.ok(md.includes(tool), `the founder's instructions name ${tool}`);
  const sch = JSON.parse(fs.readFileSync(path.join(home, "data", "schedules.json"), "utf8"));
  assert.deepEqual(sch.map((x) => [x.owner, x.when, x.review, x.enabled]), [["founder", "weekly sun 10:00", false, true]]);
  assert.equal(sch[0].title, "مراجعة أداء الفريق الأسبوعية");
  // run again: nothing added twice; an office that already has employees is left alone
  run();
  assert.equal(JSON.parse(fs.readFileSync(path.join(home, "data", "schedules.json"), "utf8")).length, 1);
  const busy = fs.mkdtempSync(path.join(os.tmpdir(), "po-seed-"));
  fs.mkdirSync(path.join(busy, "employees", "sara"), { recursive: true });
  fs.writeFileSync(path.join(busy, "employees", "sara", "agent.md"), "---\nname: Sara\n---\nhi\n");
  execFileSync(process.execPath, [seed], { env: { ...process.env, PIXEL_OFFICE_HOME: busy } });
  assert.ok(!fs.existsSync(path.join(busy, "employees", "founder")), "a team already there gets no founder");
  assert.ok(!fs.existsSync(path.join(busy, "data", "schedules.json")));
  assert.ok(!fs.existsSync(path.resolve(import.meta.dirname, "..", "templates", "agency", "hr")), "the HR template is gone");
  const sh = fs.readFileSync(path.resolve(import.meta.dirname, "install-launchd.sh"), "utf8");
  assert.ok(sh.indexOf("seed-founder.mjs") > 0 && sh.indexOf("seed-founder.mjs") < sh.indexOf("install_one office"), "seeded before the office starts");
  fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(busy, { recursive: true, force: true });
}
console.log("org seed ok");
console.log("org ok");
