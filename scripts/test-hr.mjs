// HR: departments and the HR flag on employees, team stats, proposals. Runs against dist/ (npm run build). Nothing real is called.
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

// ---- department and HR flag survive a load / write round trip ----
{
  const dir = path.join(office.employeesDir, "hr1");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "agent.md"), "---\nname: Nour\nrole: HR\ncolor: #fff\ndepartment: المحتوى\nhr: true\n---\nPrompt.\n");
  const cfg = loadEmployee(dir, 0, office);
  assert.equal(cfg.department, "المحتوى");
  assert.equal(cfg.hr, true);
  writeAgentFile(cfg);
  const again = loadEmployee(dir, 0, office);
  assert.equal(again.department, "المحتوى");
  assert.equal(again.hr, true);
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
console.log("hr departments ok");

// ---- team stats ----
const { teamStats, validateProposal } = await import(path.join(dist, "server", "hr.js"));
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
  const hire = { kind: "hire", by: "hr", reason: "too much content work", hire: { name: "Mona", role: "كاتبة محتوى", department: "المحتوى", prompt: "You write Arabic posts." } };
  const ctx = { employeeIds: ["hr", "a", "b"], headcount: 3, max: 12, pending: [], hrId: "hr" };
  const ok = (p, c = ctx) => { const r = validateProposal(p, c); assert.equal(r.ok, true, JSON.stringify(r)); return r.value; };
  const no = (p, why, c = ctx) => assert.equal(validateProposal(p, c).ok, false, why);
  assert.equal(ok(hire).hire.permissionMode, "default");
  assert.equal(ok({ ...hire, hire: { ...hire.hire, permissionMode: "acceptEdits" } }).hire.permissionMode, "acceptEdits");
  ok({ kind: "edit", by: "hr", reason: "keeps getting sent back", target: "a", prompt: "New instructions." });
  ok({ kind: "retire", by: "hr", reason: "idle all week", target: "b" });
  no({ ...hire, reason: "" }, "missing reason");
  for (const f of ["name", "role", "department", "prompt"]) no({ ...hire, hire: { ...hire.hire, [f]: "" } }, `hire without ${f}`);
  // Review Focus 4: any other permission mode is refused, never coerced
  for (const m of ["bypassPermissions", "dontAsk", "x"]) no({ ...hire, hire: { ...hire.hire, permissionMode: m } }, m);
  no(hire, "at the cap", { ...ctx, headcount: 12 });
  no(hire, "cap counts pending hires", { ...ctx, headcount: 11, pending: [{ id: 1, kind: "hire", status: "pending", by: "hr", reason: "r", created: 0, hire: { ...hire.hire, role: "other" } }] });
  no(hire, "same role already pending", { ...ctx, pending: [{ id: 1, kind: "hire", status: "pending", by: "hr", reason: "r", created: 0, hire: hire.hire }] });
  no({ kind: "edit", by: "hr", reason: "r", target: "nobody", prompt: "p" }, "unknown target");
  no({ kind: "retire", by: "hr", reason: "r", target: "hr" }, "HR cannot target itself");
  no({ kind: "edit", by: "hr", reason: "r", target: "a" }, "edit without prompt");
  no({ kind: "promote", by: "hr", reason: "r" }, "unknown kind");
}
console.log("hr proposals ok");

fs.rmSync(home, { recursive: true, force: true });
console.log("hr ok");
