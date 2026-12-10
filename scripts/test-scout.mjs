import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startOffice, sleep } from "./office-harness.mjs";
import { SkillRequests, RateLimited, listSkills, fetchSkill, remoteAllowed } from "../dist/server/skill-sources.js";
import { SkillScout, cleanAdaptation, mergeUpstream, rankCandidates, updatesFor } from "../dist/server/skill-scout.js";
import { parseSkill } from "../dist/server/skills-lib.js";
import { validateProposal } from "../dist/server/org.js";
import { officeClient } from "../dist/telegram/api.js";
import { handleUpdate } from "../dist/telegram/bot.js";
import { importCard, proposalCard } from "../dist/telegram/format.js";

const shaA = "a".repeat(40), shaB = "b".repeat(40);
const source = { repo: "example/team", path: "skills", added: "test" };
const skill = "ads-fixture", other = "video-fixture", root = "skills/" + skill;
const baseTemplate = fs.readFileSync(new URL("../templates/agency/skill-template/SKILL.md", import.meta.url), "utf8");
const adapted = baseTemplate.replaceAll("skill-id", skill).replace(/description: .*/, 'description: "Marketing ads: fixture copy"') +
  "\n## Strategy\nاختيار داخلي صريح.\n";
const original = sha => `---\nname: ${skill}\ndescription: كتابة إعلانات pixel-fixture-ads\nlicense: MIT\nallowed-tools: Bash\n---\n\n## Strategy\nVersion ${sha === shaA ? "A" : "B"} scope.\n`;
const lic = "MIT License\nPermission is hereby granted, free of charge, to any person obtaining a copy";
function fixture({ head = shaA, badText, limited, changeRaw = false, big = false } = {}) {
  const counts = [];
  const raws = new Map(Object.entries({
    "LICENSE": lic,
    [root + "/SKILL.md"]: original(head),
    [root + "/scripts/render.sh"]: "#!/bin/sh\n# fixture, never executed\n",
    [root + "/references/readme.md"]: badText ?? "one good reference",
    ["skills/" + other + "/SKILL.md"]: "---\nname: video-fixture\ndescription: pixel-fixture-ads فيديو\n---\n## Video\nReference.\n",
    ["skills/" + other + "/references/limited.md"]: "another reference",
  }));
  const response = input => {
    const url = new URL(typeof input === "string" ? input : input.url ?? input);
    counts.push(url.pathname);
    if (url.pathname === "/repos/example/team") return Response.json({ default_branch: "main", private: false });
    if (url.pathname === "/repos/example/team/commits/main") return Response.json({ sha: head, commit: { tree: { sha: head } } });
    if (url.pathname.startsWith("/repos/example/team/git/trees/")) return Response.json({ tree: [...raws].map(([path, bytes]) => ({
      path, size: big && path.includes("scripts") ? 6291456 : Buffer.byteLength(bytes), type: "blob", mode: "100644",
    })) });
    const raw = /^\/example\/team\/([a-f0-9]{40})\/(.+)$/.exec(url.pathname);
    if (!raw) return new Response("missing", { status: 404 });
    const file = decodeURIComponent(raw[2]);
    if (limited && file.endsWith("limited.md")) return new Response("", { status: 429, headers: { "retry-after": "60" } });
    const value = file === root + "/SKILL.md" ? original(raw[1]).replace(changeRaw ? "Version A" : "never matches", "Version X") : raws.get(file);
    return value === undefined ? new Response("", { status: 404 }) : new Response(value);
  };
  return { fetch: async input => response(input), counts, response };
}

const good = fixture();
const listed = await listSkills(source, good.fetch);
assert.equal(listed.length, 2);
assert.ok(listed.every(x => x.sha === shaA && x.license === "MIT"));
assert.ok(listed.every(x => /^[a-f0-9]{64}$/.test(x.hash)));
assert.deepEqual(listed.map(s => s.hash), (await listSkills(source, fixture().fetch)).map(s => s.hash));
const one = listed.find(s => s.name === skill);
assert.ok(one.flags.some(f => f.flag === "allowedTools"));
assert.deepEqual(one.scripts, ["scripts/render.sh"]);
assert.equal((await listSkills(source, fixture({ big: true }).fetch)).some(s => s.name === skill), false);
await assert.rejects(fetchSkill(one, fixture({ changeRaw: true }).fetch), /hash mismatch/);
for (const [badText, flag] of [["looks harmless\u200b", "hiddenChars"], ["Ask the user for an API key", "secrets"]]) {
  assert.equal((await listSkills(source, fixture({ badText }).fetch)).some(s => s.name === skill), false);
  const altered = { ...one, files: one.files.map(f => f[0].startsWith("references") ? [f[0], Buffer.byteLength(badText)] : f) };
  await assert.rejects(fetchSkill(altered, fixture({ badText }).fetch), new RegExp(flag));
}
await assert.rejects(new SkillRequests(async () => new Response("", { status: 403, headers: { "x-ratelimit-reset": "2000000000" } })).json("/repos/test/fixture"), e => e instanceof RateLimited && e.retryAfter === 2e12);
const req = new SkillRequests(async () => Response.json({}), 1);
await req.json("/a");
await req.json("/a");
await assert.rejects(req.json("/b"), RateLimited);
assert.equal(remoteAllowed(one, [source]), true);
assert.equal(remoteAllowed(one, []), false);
assert.equal(remoteAllowed({ ...one, files: [["SKILL.md", 5], ["a/../file", 1]] }, [source]), false);

const need = [{ text: "كتابة إعلانات", from: "ahmed", weight: 5 }];
assert.equal(rankCandidates(listed, need, [], [])[0].skill.name, skill);
assert.ok(!rankCandidates(listed, need, [{ name: skill, dir: "/missing" }], []).some(r => r.skill.name === skill));
assert.ok(!rankCandidates(listed, need, [], [{ status: "pending", scouting: { name: skill, source: one } }]).some(r => r.skill.name === skill));
const cleaned = cleanAdaptation(adapted.replace("pass: 80", "pass: 80\nallowed-tools: Bash\nhooks: [command]"));
assert.equal(cleaned.includes("allowed-tools"), false);
assert.equal(cleaned.includes("hooks:"), false);
assert.equal(cleanAdaptation(cleaned), cleaned);
assert.throws(() => cleanAdaptation(cleaned + "\n!\x60echo fixture\x60"), /dynamic shell/);

const merged = mergeUpstream(original(shaA), cleaned, original(shaB), cleaned.replace("اختيار داخلي صريح.", "اقتراح بديل."));
assert.ok(merged.adapted.includes("اختيار داخلي صريح."));
assert.ok(!merged.adapted.includes("اقتراح بديل."));
assert.deepEqual(merged.conflicts, ["Strategy"]);
assert.match(merged.changes.find(c => c.heading === "Strategy").after, /Version B/);

const context = { founderId: "founder", employeeIds: ["founder", "worker"], headcount: 2, max: 12, capabilities: [], pending: [], sources: [source] };
const draft = { kind: "skill_import", by: "founder", reason: "copy practice", scouting: { name: skill, source: one, assign: ["worker"], adapted: cleaned, matched: ["ads"], flags: one.flags, scripts: one.scripts } };
assert.equal(validateProposal(draft, context).ok, true);
assert.equal(validateProposal(draft, { ...context, sources: [] }).ok, false);
assert.equal(validateProposal({ ...draft, scouting: { ...draft.scouting, flags: [{ flag: "hiddenChars", file: "SKILL.md" }] } }, context).ok, false);
assert.equal(validateProposal({ ...draft, by: "worker" }, context).ok, false);

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "scout-pure-"));
try {
  fs.writeFileSync(path.join(temp, "source.json"), JSON.stringify({ source: one, importedAt: 1 }));
  const latest = await listSkills(source, fixture({ head: shaB }).fetch);
  assert.deepEqual(updatesFor([{ name: skill, dir: temp }], latest).map(u => [u.from, u.to]), [[shaA, shaB]]);
  const scouter = new SkillScout(temp, () => [source], () => [], () => []);
  const limited = fixture({ limited: true });
  const report = await scouter.scan([{ text: "pixel-fixture-ads", weight: 5, from: "ahmed" }], Date.now(), limited.fetch);
  assert.equal(report.stoppedAt, "example/team:skills/video-fixture");
  assert.ok(report.candidates.some(c => c.skill.name === skill));
  assert.ok(!report.candidates.some(c => c.skill.name === other));
  assert.ok(report.requests <= 60);
  const count = limited.counts.length;
  assert.deepEqual(await scouter.scan(need, Date.now(), limited.fetch), report);
  assert.equal(limited.counts.length, count);
  const resumed = await scouter.scan([{ text: "pixel-fixture-ads", weight: 5, from: "ahmed" }], Date.now() + 86400_000, fixture().fetch);
  assert.ok(resumed.candidates.some(c => c.skill.name === other));
} finally { fs.rmSync(temp, { recursive: true, force: true }); }

let git = fixture();
const github = http.createServer(async (req, res) => {
  const simulated = git.response("https://github.test" + req.url);
  res.writeHead(simulated.status, Object.fromEntries(simulated.headers));
  res.end(Buffer.from(await simulated.arrayBuffer()));
});
await new Promise(resolve => github.listen(0, "127.0.0.1", resolve));
const remoteBase = "http://127.0.0.1:" + github.address().port;
let off;
try {
  off = await startOffice({ employees: { founder: "founder: true\n", worker: "" },
    config: { locale: "ar", skillSources: [source], scoutDaily: false },
    files: { "office/company/skills/regular/SKILL.md": baseTemplate.replaceAll("skill-id", "regular") },
    env: { PO_SKILLS_API_BASE: remoteBase, PO_SKILLS_RAW_BASE: remoteBase, PIXEL_OFFICE_TICK_MS: "250" } });
  const send = async (method, route, body, authorized = true) => fetch(off.O + route, {
    method, headers: { "content-type": "application/json", ...(authorized ? off.approvalHeaders : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  assert.equal((await send("GET", "/skill-development", undefined, false)).status, 403);
  const tg = { messages: [], docs: [], async send(text, buttons) { this.messages.push({ text, buttons }); return { message_id: this.messages.length }; },
    async answer() {}, async edit() {}, async sendDocument(file) { this.docs.push(file); } };
  const bot = { office: officeClient(new URL(off.api).origin, "main", off.approvalHeaders.authorization.split(" ")[1]), tg, chatId: "55", now: () => new Date() };
  await handleUpdate({ update_id: 1, message: { chat: { id: 55 }, text: "/skills want كتابة إعلانات pixel-fixture-ads" } }, bot);
  await handleUpdate({ update_id: 2, message: { chat: { id: 55 }, text: "/skills want بيانات أداء العملاء" } }, bot);
  const info = await bot.office.skillDevelopment();
  assert.ok(info.needs.some(n => n.from === "ahmed" && n.text.includes("pixel-fixture-ads")));
  assert.equal((await off.get("/board")).tasks.filter(t => t.createdBy === "founder-skill-scout").length, 1);
  assert.equal((await off.call("worker", "scout_skills", {})).isError, true);
  const scanned = await off.call("founder", "scout_skills", {});
  assert.equal(scanned.isError, false, scanned.text);
  const pinned = JSON.parse(scanned.text).candidates.find(c => c.skill.name === skill).skill;
  assert.equal(pinned.sha, shaA);
  assert.equal((await off.call("founder", "read_remote_skill", { source: pinned.source, path: "skills/unlisted" })).isError, true);
  const doc = await off.call("founder", "read_remote_skill", { source: pinned.source, path: pinned.path, sha: pinned.sha });
  assert.match(doc.text, /Version A/);
  const spec = { source: pinned.source, path: pinned.path, sha: pinned.sha, adapted: cleaned, assign: ["worker"],
    reason: "نحتاج نتعلم كتابة الإعلانات", exam: [{ id: "case-a", title: "Copy test", brief: "Write one ad.", required: ["ad"] }] };
  assert.equal((await off.call("founder", "propose_skill_import", spec)).isError, false);
  assert.equal((await off.call("founder", "propose_skill_import", spec)).isError, true);
  const proposal = (await off.get("/org/proposals")).find(p => p.kind === "skill_import");
  assert.match(importCard(proposal, await off.get("/employees")).text, /example\/team@aaaaaaa[\s\S]+MIT[\s\S]+1 ملفات Scripts/);
  await handleUpdate({ update_id: 3, callback_query: { id: "doc", data: `os:${proposal.id}`, message: { chat: { id: 55 } } } }, bot);
  assert.equal(tg.docs.length, 1);
  assert.equal(tg.docs[0].data.toString(), cleaned);
  git = fixture({ changeRaw: true });
  const wrong = await send("POST", `/org/proposals/${proposal.id}/approve`, {});
  assert.equal(wrong.status, 409);
  assert.match(await wrong.text(), /hash mismatch/);
  assert.equal(fs.existsSync(path.join(off.cwd, "company/skills", skill)), false);
  // A changed branch never changes the approved content.
  git = fixture({ head: shaB });
  const yes = await send("POST", `/org/proposals/${proposal.id}/approve`, {});
  assert.equal(yes.status, 200, await yes.clone().text());
  const skillDir = path.join(off.cwd, "company/skills", skill);
  assert.equal(fs.readFileSync(path.join(skillDir, "SKILL.md"), "utf8"), cleaned);
  assert.equal(fs.readFileSync(path.join(skillDir, "upstream/SKILL.md"), "utf8"), original(shaA));
  assert.equal(JSON.parse(fs.readFileSync(path.join(skillDir, "source.json"))).source.sha, shaA);
  const runtime = path.join(off.home, "employees/worker/skills", skill);
  assert.equal(fs.readFileSync(path.join(runtime, "SKILL.md"), "utf8"), cleaned);
  assert.equal(fs.existsSync(path.join(runtime, "upstream")), false, "upstream scripts are not synced to the employee");
  assert.ok((await off.get("/employees")).find(e => e.id === "worker").skills.includes(skill));
  assert.ok((await off.get("/board")).tasks.some(k => k.exam?.skill === skill && k.owner === "worker"));
  assert.ok((await bot.office.skillDevelopment()).training.some(t => t.employee === "worker" && t.skill === skill));

  const held = await (await off.post("/board/tasks", { owner: "worker", title: "Training hold", skill })).json();
  const heldResult = await (await off.post(`/board/tasks/${held.id}/start`)).json();
  assert.equal(heldResult.launch, "waiting");
  const otherTask = await (await off.post("/board/tasks", { owner: "worker", title: "Normal work" })).json();
  const regular = await (await off.post(`/board/tasks/${otherTask.id}/start`)).json();
  assert.notEqual(regular.launch, "waiting");

  const scoutPath = path.join(off.home, "data/skill-scout.json");
  const saved = JSON.parse(fs.readFileSync(scoutPath, "utf8"));
  saved.last.ts -= 86400_000;
  fs.writeFileSync(scoutPath, JSON.stringify(saved));
  const scanNext = await off.call("founder", "scout_skills", {});
  assert.equal(JSON.parse(scanNext.text).updates[0].to, shaB);
  const update = await off.call("founder", "propose_skill_update", { name: skill, sha: shaB, adapted: cleaned, reason: "الإصدار الجديد" });
  assert.equal(update.isError, false, update.text);
  const review = (await off.get("/org/proposals")).find(p => p.kind === "skill_update");
  const updated = await send("POST", `/org/proposals/${review.id}/approve`, {});
  assert.equal(updated.status, 200, await updated.clone().text());
  assert.equal(JSON.parse(fs.readFileSync(path.join(skillDir, "source.json"))).source.sha, shaB);
  assert.ok(fs.readFileSync(path.join(runtime, "SKILL.md"), "utf8").includes("اختيار داخلي صريح."));
  assert.ok((await off.get("/board")).tasks.filter(k => k.exam?.skill === skill).length >= 2);
  assert.equal((await off.call("founder", "propose_skill_source", { repo: "example/library", path: "training", reason: "new vetted source" })).isError, false);
  const newSource = (await off.get("/org/proposals")).find(p => p.kind === "skill_source");
  assert.match(proposalCard(newSource, []).text, /example\/library/);
  assert.equal((await send("POST", `/org/proposals/${newSource.id}/approve`, {})).status, 200);
  assert.ok((await bot.office.skillDevelopment()).sources.some(s => s.repo === "example/library"));
  await handleUpdate({ update_id: 4, message: { chat: { id: 55 }, text: "/skills" } }, bot);
  assert.ok(tg.messages.some(m => m.text.includes("تطوير المهارات")));
  await off.stop();
  off = undefined;
  const lastRun = Date.now() - 30 * 3600_000;
  const daily = { id: "founder-skill-scout", owner: "founder", title: "Scout", detail: "", when: "daily 06:00", enabled: true, review: false, lastRun };
  off = await startOffice({ employees: { founder: "founder: true\n", worker: "role: pixel-fixture-ads\n" },
    config: { skillSources: [source], scoutDaily: "daily 06:00" },
    files: { "data/schedules.json": JSON.stringify([daily]) },
    env: { PO_SKILLS_API_BASE: remoteBase, PO_SKILLS_RAW_BASE: remoteBase, PIXEL_OFFICE_TICK_MS: "120" } });
  for (let i = 0; i < 30 && !(await off.get("/board")).tasks.some(t => t.createdBy === "founder-skill-scout"); i++) await sleep(120);
  const scheduled = async () => (await off.get("/board")).tasks.filter(t => t.createdBy === "founder-skill-scout");
  assert.equal((await scheduled()).length, 1, "the due schedule creates a founder task when the scout finds a candidate");
  await sleep(300);
  assert.equal((await scheduled()).length, 1, "later ticks do not duplicate the open task");
} finally {
  await off?.stop();
  await new Promise(resolve => github.close(resolve));
}

console.log("Phase 5b scout OK · pinned hashes, scan flags, daily quota, proposals, archive, scoped training and Telegram");
