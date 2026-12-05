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

fs.rmSync(home, { recursive: true, force: true });
console.log("hr ok");
