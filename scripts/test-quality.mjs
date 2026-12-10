import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { startOffice, sleep } from "./office-harness.mjs";
import { lintSkill, listOfficeSkills, parseSkill, syncSkills } from "../dist/server/skills-lib.js";
import { canFinish, scoreCheck } from "../dist/server/method.js";
import { absorbLessons, appendLesson, examplePaths, lessonsForPrompt, readLessons, saveExample } from "../dist/server/lessons.js";
import { gradeCase } from "../dist/server/exams.js";
import { qualityStats } from "../dist/server/quality.js";
import { officeClient } from "../dist/telegram/api.js";
import { handleUpdate, syncQuality } from "../dist/telegram/bot.js";
import { reviewCard, skillCard, weeklyQuality } from "../dist/telegram/format.js";

const template = fs.readFileSync(new URL("../templates/agency/skill-template/SKILL.md", import.meta.url), "utf8");
const skill = name => template.replaceAll("skill-id", name);
const plain = "---\nname: plain\ndescription: Imported guide\n---\n\n## الخطوات\n- Keep the outline.\n";
const good = [1, 2, 3].map(n => ({ n, pass: true, note: "shown in the file" }));
const rubric = parseSkill(template).criteria;
const wait = async (fn, label) => {
  for (let i = 0; i < 100; i++) { const result = await fn(); if (result) return result; await sleep(70); }
  assert.fail(label);
};
assert.deepEqual(lintSkill(template), []);
assert.equal(rubric.filter(c => c.must).length, 2);
assert.equal(parseSkill(plain).criteria.length, 0);
assert.ok(lintSkill(plain).includes("معايير الجودة"));
assert.equal(scoreCheck([{ n: 1, must: true, weight: 5 }, { n: 2, must: false, weight: 95 }], [{ n: 1, pass: false }, { n: 2, pass: true }], 80).passed, false);
assert.deepEqual(scoreCheck(rubric, good.slice(1), 80).missing, [1]);
assert.equal(canFinish({ review: true }, rubric).ok, false);
assert.equal(canFinish({ review: true, method: { output: "a.md", checks: [{ results: good, passed: false }, { results: good, passed: false }] } }, rubric).ok, true);
assert.equal(gradeCase({ required: ["thing", "date"] }, "THING", { passed: true, score: 100 }).score, 50);

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "phase5-files-"));
try {
  const source = path.join(scratch, "exports"), employee = path.join(scratch, "person"), market = path.join(employee, "skills", "market");
  fs.mkdirSync(market, { recursive: true });
  fs.writeFileSync(path.join(market, "SKILL.md"), "market file");
  fs.writeFileSync(path.join(market, ".po-skill.json"), '{"vendor":"market"}');
  for (const [name, md] of [["sample", skill("sample")], ["plain", plain]]) {
    fs.mkdirSync(path.join(source, name), { recursive: true });
    fs.writeFileSync(path.join(source, name, "SKILL.md"), md);
  }
  const out = execFileSync(process.execPath, ["scripts/skills-import.mjs", source, "--into", scratch], { encoding: "utf8" });
  assert.match(out, /plain.*معايير الجودة/);
  assert.match(out, /sample · OK/);
  const root = path.join(scratch, "company", "skills");
  assert.equal(listOfficeSkills(root).length, 2);
  assert.deepEqual(syncSkills(employee, ["sample"], root).added, ["sample"]);
  fs.writeFileSync(path.join(root, "sample", "SKILL.md"), skill("sample") + "\nchanged");
  assert.deepEqual(syncSkills(employee, ["sample"], root).updated, ["sample"]);
  assert.deepEqual(syncSkills(employee, [], root).removed, ["sample"]);
  assert.equal(fs.readFileSync(path.join(market, "SKILL.md"), "utf8"), "market file");
  appendLesson(employee, { ts: 1, skill: "sample", note: "First", task: 7 });
  appendLesson(employee, { ts: 2, skill: "sample", note: "Second", task: 7 });
  assert.match(lessonsForPrompt(readLessons(employee), 1), /Second/);
  absorbLessons(employee, "sample", [1]);
  assert.doesNotMatch(lessonsForPrompt(readLessons(employee)), /First/);
  for (let id = 1; id <= 11; id++) saveExample(scratch, { id, title: "T", detail: "brief", skill: "sample" }, "output");
  assert.equal(examplePaths(scratch, "sample").length, 10);
  assert.ok(examplePaths(scratch, "sample")[0].endsWith("-11.md"));
  assert.ok(!examplePaths(scratch, "sample").some(p => p.endsWith("-1.md")));
} finally { fs.rmSync(scratch, { recursive: true, force: true }); }

const codex = `#!/usr/bin/env node
const fs = require('node:fs'), path = require('node:path');
const a = process.argv.slice(2), home = process.env.PIXEL_OFFICE_HOME;
if (a[0] === 'debug') { console.log(JSON.stringify({ models: [{ slug: 'gpt-5', visibility: 'list' }] })); process.exit(0); }
if (a[0] === '--version' || a[0] === 'login') { console.log('codex test'); process.exit(0); }
const mcp = a.find(x => x.startsWith('mcp_servers.office.url='));
if (mcp) fs.writeFileSync(path.join(process.cwd(), 'mcp.url'), JSON.parse(mcp.split('=').slice(1).join('=')));
let stdin = '';
process.stdin.on('data', d => stdin += d);
process.stdin.on('end', () => {
  const job = a.includes('--ephemeral');
  fs.appendFileSync(path.join(home, 'turns.jsonl'), JSON.stringify({ cwd: process.cwd(), args: a, stdin, job }) + '\\n');
  const reply = job ? fs.readFileSync(path.join(home, 'judge.json'), 'utf8') : 'ready';
  const thread = a[0] === 'exec' && a[1] === 'resume' ? a[2] : require('crypto').randomUUID();
  for (const row of [{ type: 'thread.started', thread_id: thread }, { type: 'item.completed', item: { type: 'agent_message', text: reply } }, { type: 'turn.completed', usage: { input_tokens: 100, output_tokens: 20 } }]) console.log(JSON.stringify(row));
});
`;
const h = await startOffice({
  employees: { founder: "founder: true\n", writer: "officeSkills: sample, plain\n", manager: "manager: true\n" },
  env: { PIXEL_OFFICE_TICK_MS: "130", PIXEL_OFFICE_TEST_HANDLERS: "1" },
  files: { "bin/codex": codex, "judge.json": JSON.stringify(good), "office/company/skills/sample/SKILL.md": skill("sample"), "office/company/skills/plain/SKILL.md": plain },
});
try {
  const office = officeClient(new URL(h.O).origin, "main", h.approvalHeaders.authorization.slice(7));
  const sent = [], files = [];
  const tg = { send: async (text, buttons) => { sent.push({ text, buttons }); return { message_id: sent.length }; }, answer: async () => {}, sendDocument: async file => files.push(file.name) };
  const deps = { tg, office, chatId: "42", state: {}, now: () => new Date(2026, 11, 6, 10) };
  const msg = text => ({ update_id: 1, message: { chat: { id: 42 }, from: { id: 42 }, text } });
  const cb = data => ({ update_id: 2, callback_query: { id: "qa", data, from: { id: 42 }, message: { chat: { id: 42 } } } });
  const tasks = async () => (await office.board()).tasks;
  const find = async id => (await tasks()).find(k => k.id === id);
  const json = r => r.json();
  const decide = async id => { const p = await office.approveProposal(id); assert.doesNotMatch(p.result, /^failed:/); return p; };
  const propose = async (tool, args) => {
    const result = await h.call("founder", tool, args);
    assert.equal(result.isError, false, result.text);
    return (await office.proposals("pending")).at(-1);
  };
  const fakeJudge = rows => fs.writeFileSync(path.join(h.home, "judge.json"), JSON.stringify(rows));
  await h.urlOf("writer");
  const warm = (await tasks()).find(k => k.owner === "writer" && k.status === "doing");
  await office.updateTask(warm.id, { status: "done" });
  const write = async name => {
    const task = await office.addTask({ owner: "writer", title: `Work ${name}`, detail: "Make the agreed deliverable", review: true, skill: name });
    await office.startTask(task.id);
    await wait(async () => (await find(task.id)).status === "doing", "normal task did not start");
    return task.id;
  };
  const current = await write("sample");
  const call = (name, args = {}) => h.call("writer", name, args);
  assert.equal((await call("update_task", { id: current, status: "done" })).isError, true);
  await call("task_brief", { task: current, understood: "Use the approved offer", questions: ["What's the budget?"] });
  await syncQuality(deps, await tasks(), await office.employees());
  const button = sent.at(-1).buttons[0].data;
  assert.match(button, new RegExp(`qa:${current}:`));
  await handleUpdate(cb(button), deps);
  await handleUpdate(msg("20k EGP"), deps);
  await wait(async () => (await find(current)).status === "doing", "brief did not resume");
  assert.deepEqual((await find(current)).method.brief.answers, ["20k EGP"]);
  assert.equal((await call("task_plan", { task: current, steps: ["Write the plan"] })).isError, false);
  fs.writeFileSync(path.join(h.home, "work/writer/work.md"), "Output from the agreed brief.");
  assert.equal((await call("task_output", { task: current, path: "work.md" })).isError, false);
  fakeJudge(good.slice(1));
  assert.equal(JSON.parse((await call("task_self_check", { task: current })).text).passed, false);
  const incomplete = await call("update_task", { id: current, status: "done" });
  assert.ok(incomplete.isError && /1/.test(incomplete.text));
  assert.equal((await call("task_self_check", { task: current })).isError, false);
  assert.equal((await call("update_task", { id: current, status: "done" })).isError, false);
  assert.equal((await find(current)).status, "review");
  assert.equal((await h.call("manager", "update_task", { id: current, status: "done" })).isError, true, "manager may not approve a quality task in Ahmed's place");
  assert.match(reviewCard(await find(current), "Writer").text, /work\.md[\s\S]*لم يجتز الفحص الذاتي/);
  assert.equal((await office.output(current)).name, "work.md");
  await office.updateTask(current, { status: "todo", note: "One correction" });
  await office.startTask(current);
  fakeJudge(good);
  await wait(async () => (await find(current)).status === "doing", "send back did not restart");
  assert.equal((await call("task_self_check", { task: current })).isError, false);
  await call("update_task", { id: current, status: "done" });
  await office.updateTask(current, { status: "todo", note: "Second correction" });
  await office.startTask(current);
  await wait(async () => {
    const lines = fs.readFileSync(path.join(h.home, "turns.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
    return lines.find(l => !l.job && l.args.some(x => x.includes("One correction") && x.includes("Second correction")));
  }, "work prompt missed the two lessons");
  const lessonsDir = path.join(h.home, "employees/writer");
  const lessons = readLessons(lessonsDir);
  assert.equal(lessons.length, 2);
  await call("task_self_check", { task: current });
  await call("update_task", { id: current, status: "done" });
  await office.updateTask(current, { status: "done" });
  assert.equal(examplePaths(h.cwd, "sample").length, 1);
  const rejected = await h.call("founder", "propose_skill", { name: "plain", content: plain, reason: "missing rubric" });
  assert.equal(rejected.isError, true);
  const revision = skill("sample") + "\nUse the approved example.\n";
  const proposal = await propose("propose_skill", { name: "sample", content: revision, reason: "lesson", absorbs: [{ employee: "writer", ts: lessons[0].ts }] });
  assert.ok(skillCard(proposal).parts.some(p => p.includes("Use the approved example")));
  await decide(proposal.id);
  assert.doesNotMatch(lessonsForPrompt(readLessons(lessonsDir)), /One correction/);
  assert.match(lessonsForPrompt(readLessons(lessonsDir)), /Second correction/);
  assert.match(fs.readFileSync(path.join(lessonsDir, "skills/sample/SKILL.md"), "utf8"), /Use the approved example/);
  fs.appendFileSync(path.join(h.cwd, "company/skills/sample/SKILL.md"), "Tick sync\n");
  await wait(() => fs.readFileSync(path.join(lessonsDir, "skills/sample/SKILL.md"), "utf8").includes("Tick sync"), "skill tick did not sync");
  const noCriteria = await write("plain");
  await call("update_task", { id: noCriteria, status: "done" });
  assert.equal((await find(noCriteria)).method.noCriteria, true);

  await decide((await propose("propose_skill", { name: "advanced", content: skill("advanced"), reason: "new role" })).id);
  await decide((await propose("propose_exam", { skill: "advanced", reason: "screen work", cases: [
    { id: "first", title: "First case", brief: "Write the output", required: ["required point"] },
    { id: "second", title: "Second case", brief: "Write another output", required: [] },
  ] })).id);
  const badHire = await h.call("founder", "propose_hire", { name: "QA", role: "Analyst", department: "QA", prompt: "Quality work", reason: "Need the skill", model: "gpt-5", skills: ["typo"] });
  assert.equal(badHire.isError, true);
  const hire = await decide((await propose("propose_hire", { name: "QA", role: "Analyst", department: "QA", prompt: "Quality work", reason: "Need the skill", model: "gpt-5", skills: ["advanced"] })).id);
  const employed = hire.result;
  assert.equal((await office.employees()).find(e => e.id === employed).trainee, true);
  const real = await office.addTask({ owner: employed, title: "Real work", review: true });
  await assert.rejects(office.startTask(real.id), /409/);
  await assert.rejects(office.examDecision(employed, true), /409/);
  const executeCase = async (task, output, rows = good) => {
    await wait(async () => (await find(task.id)).status === "doing", "exam case never started");
    const cwd = path.join(h.home, "data", "exam-work", employed, String(task.id));
    const file = path.join(cwd, "mcp.url");
    const rpc = await wait(() => fs.existsSync(file) && fs.readFileSync(file, "utf8"), "exam MCP unavailable");
    const invoke = async (name, args) => {
      const res = await fetch(rpc, { method: "POST", headers: { accept: "application/json, text/event-stream", "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
      const body = await res.text();
      return JSON.parse(body.startsWith("{") ? body : body.split("\n").find(l => l.startsWith("data: ")).slice(6)).result;
    };
    assert.equal((await invoke("test_echo", { text: "should never leave" })).isError, true);
    assert.equal((await invoke("task_brief", { task: task.id, understood: "case", questions: [] })).isError, undefined);
    await invoke("task_plan", { task: task.id, steps: ["Write the result"] });
    fs.writeFileSync(path.join(cwd, "exam.md"), output);
    await invoke("task_output", { task: task.id, path: "exam.md" });
    fakeJudge(rows);
    assert.ok(!(await invoke("task_self_check", { task: task.id })).isError);
    assert.ok(!(await invoke("update_task", { id: task.id, status: "done" })).isError);
  };
  const examTasks = await wait(async () => { const list = (await tasks()).filter(k => k.owner === employed && k.exam); return list.length === 2 && list; }, "two cases expected");
  for (const task of examTasks) await executeCase(task, "A required point is included.");
  const result = await wait(async () => (await office.exams()).results.find(x => x.employee === employed), "no exam result");
  assert.equal(result.score, 100);
  await syncQuality(deps, await tasks(), await office.employees());
  assert.deepEqual(files, ["exam.md", "exam.md"]);
  await handleUpdate(cb(`ea:${employed}`), deps);
  assert.ok(!(await office.employees()).find(e => e.id === employed).trainee);
  const edit = await propose("propose_skill", { name: "advanced", content: skill("advanced") + "\nChanged examples.\n", reason: "new example" });
  await decide(edit.id);
  const repeats = await wait(async () => { const list = (await tasks()).filter(k => k.owner === employed && k.exam?.run !== result.id && k.exam); return list.length === 2 && list; }, "skill change did not rerun the exam");
  for (const task of repeats) await executeCase(task, "Revised deliverable is missing a point.");
  const alert = await wait(async () => (await office.exams()).regressions.find(x => x.id === edit.id), "missing regression alert");
  assert.deepEqual(alert.lower, [{ employee: employed, before: 100, after: 50 }]);
  await syncQuality(deps, await tasks(), await office.employees());
  await syncQuality(deps, await tasks(), await office.employees());
  assert.equal(sent.filter(x => x.text.includes("100/100 → 50/100")).length, 1);
  const stats = await office.quality(7);
  const numbers = stats.rows.find(x => x.employee === "writer" && x.skill === "sample");
  assert.deepEqual([numbers.finished, numbers.firstPass, numbers.sentBack, numbers.avgSelfCheck], [1, 0, 2, 100]);
  assert.match(weeklyQuality(stats, await office.employees()), /WRITER|Writer/);
  assert.equal(qualityStats(await tasks(), [result], Date.now()).some(r => r.lastExam === 100), true);
  const turns = fs.readFileSync(path.join(h.home, "turns.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
  assert.ok(turns.some(l => l.job && l.args.includes("gpt-5") && !l.args.includes("resume") && !l.args.some(x => x.startsWith("mcp_servers.")) && l.stdin.includes("required point")));
  assert.ok(turns.some(l => l.cwd.includes("exam-work") && l.args.includes("sandbox_workspace_write.network_access=false")));
  const retraining = await propose("propose_retraining", { employee: employed, skill: "advanced", reason: "A retake is needed" });
  assert.equal(retraining.kind, "retrain");
  assert.match((await decide(retraining.id)).result, /^#\d+, #\d+$/);
  assert.equal((await json(await h.post("/board/tasks", { owner: "writer", title: "Regular" }))).skill, undefined);
  console.log("Phase 5 skills, quality gates, lessons, training exams and Telegram reports ok");
} finally { await h.stop(); }
