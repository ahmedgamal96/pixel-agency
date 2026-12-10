import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { ClientOffice, clientRootPath, discover, parseClientMap } from "../dist/server/clients.js";
import { checkClientPath, codexClientProfile, readClientBytes, saveClientFile } from "../dist/server/client-guard.js";
import { appendLesson, readLessons } from "../dist/server/lessons.js";
import { startOffice, sleep } from "./office-harness.mjs";
import { officeClient } from "../dist/telegram/api.js";
import { handleUpdate } from "../dist/telegram/bot.js";
import { morningReport, eveningReport, proposalCard } from "../dist/telegram/format.js";

const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pixel-clients-")));
const root = path.join(temp, "Active Clients"), a = path.join(root, "Nefert"), b = path.join(root, "Other");
const read = f => fs.readFileSync(f, "utf8");
let off;
try {
  for (const folder of [a, b, path.join(root, "_agency"), path.join(root, ".hidden")]) fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(a, "brief.txt"), "Nefert brief");
  fs.writeFileSync(path.join(b, "private.txt"), "ONLY-OTHER");
  fs.symlinkSync(b, path.join(a, "elsewhere"));
  fs.writeFileSync(path.join(a, "drive.gshortcut"), "shortcut");
  assert.deepEqual(discover(root, []).added.sort(), ["Nefert", "Other"]);
  assert.throws(() => clientRootPath(a + "/not-there", temp, true));
  assert.throws(() => clientRootPath(path.join(a, "brief.txt"), temp, true));
  assert.equal(clientRootPath(root, "/missing", true), root);
  assert.throws(() => clientRootPath(root, "/missing", false));
  for (const p of ["../Other/private.txt", path.join(b, "private.txt"), "elsewhere/private.txt", "drive.gshortcut"]) assert.throws(() => checkClientPath(a, p));
  assert.equal((await readClientBytes(a, "brief.txt")).toString(), "Nefert brief");
  await assert.rejects(readClientBytes(a, "brief.txt", 1), /ملف مش متاح أوفلاين/);
  assert.deepEqual(parseClientMap("## الخريطة\n- briefs: Briefs/, Prior/\n- deliver.designs: Work/Design/\n- assets: ../Private\n").brief, ["Briefs", "Prior"]);
  if (process.platform === "darwin") {
    const deny = codexClientProfile(root, [], temp);
    assert.notEqual(spawnSync("/usr/bin/sandbox-exec", ["-p", deny, "/bin/cat", path.join(b, "private.txt")], { encoding: "utf8" }).status, 0);
  }
  const runs = await Promise.all(Array.from({ length: 3 }, (_, n) => new Promise((resolve, reject) => {
    const code = 'import { saveClientFile } from "./dist/server/client-guard.js"; console.log(saveClientFile(process.argv[1], "Design", "asset.txt", process.argv[2]));';
    const child = spawn(process.execPath, ["--input-type=module", "-e", code, a, String(n)]);
    let out = "";
    child.stdout.on("data", chunk => out += chunk);
    child.on("close", code => code ? reject(Error("concurrent save failed")) : resolve(out.trim()));
  })));
  assert.equal(new Set(runs).size, 3);
  assert.deepEqual(runs.sort(), ["Design/asset v2.txt", "Design/asset v3.txt", "Design/asset.txt"]);
  assert.equal(saveClientFile(a, "Design", "asset.txt", "fourth"), "Design/asset v4.txt");

  off = await startOffice({ employees: { f: "founder: true\n", worker: "", outsider: "" }, config: { locale: "ar", scoutDaily: false } });
  const auth = off.approvalHeaders;
  const send = async (method, url, body) => fetch(off.O + url, { method, headers: { ...auth, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const get = async url => (await send("GET", url)).json();
  assert.equal((await send("PUT", "/settings/clients-root", { path: root + "/missing", force: true })).status, 400);
  assert.equal((await send("PUT", "/settings/clients-root", { path: path.join(a, "brief.txt"), force: true })).status, 400);
  assert.equal((await send("PUT", "/settings/clients-root", { path: root, force: true })).status, 200);
  assert.equal(JSON.parse(read(path.join(off.home, "config.json"))).clientsRoot, root);
  const board = async () => (await off.get("/board")).tasks;
  const discovered = (await board()).filter(k => k.createdBy === "client-discovery");
  assert.equal(discovered.length, 2);
  const confirm = async (folder, team) => {
    const k = (await board()).find(t => t.title.includes("عميل جديد: " + folder));
    if (k.status !== "doing") await off.post(`/board/tasks/${k.id}/start`);
    const payload = { folder, name: folder, kind: folder === "Nefert" ? "client" : "leads", services: ["تصميم"], kpis: ["مش معروف — اسأل أحمد"], accounts: [], map: { deliver: { designs: "Design" } },
      team, summary: "ملخص العميل", reason: "ابدأ تجهيز العميل" };
    const proposed = await off.call("f", "propose_client", payload);
    assert.equal(proposed.isError, false, proposed.text + "\n" + off.log());
    const p = (await off.get("/org/proposals")).find(p => p.client?.folder === folder);
    assert.match(proposalCard(p, []).text, /KPIs[\s\S]+الفريق/);
    const approved = await send("POST", `/org/proposals/${p.id}/approve`, {});
    assert.equal(approved.status, 200, await approved.clone().text());
    await off.call("f", "update_task", { id: k.id, status: "done" });
    await sleep(150);
  };
  assert.equal((await off.call("f", "scan_client_folder", { folder: "../Elsewhere" })).isError, true);
  await confirm("Nefert", [{ employee: "worker", role: "تصميم" }]);
  await confirm("Other", [{ employee: "outsider", role: "Leads" }]);
  const overview = (await get("/clients")).clients;
  const c1 = overview.find(c => c.name === "Nefert"), c2 = overview.find(c => c.name === "Other");
  assert.equal(c2.kind, "leads");
  for (const p of ["client.json", "client.md", "preferences.md", "lessons.md"]) assert.ok(fs.existsSync(path.join(a, "_agency", p)));
  assert.equal((await off.post("/board/tasks", { owner: "outsider", title: "wrong", client: c1.id })).status, 409);
  const task = await (await off.post("/board/tasks", { owner: "worker", title: "مراجعة التصميم", client: c1.id })).json();
  await off.post(`/board/tasks/${task.id}/start`);
  assert.equal((await off.call("worker", "read_client_file", { path: "brief.txt" })).text, "Nefert brief");
  for (const denied of ["../Other/private.txt", "elsewhere/private.txt", "drive.gshortcut"]) {
    assert.equal((await off.call("worker", "read_client_file", { path: denied })).isError, true);
  }
  assert.equal((await off.call("worker", "remember", { note: "scoped data" })).isError, true);
  assert.equal((await off.call("worker", "task_brief", { task: task.id, understood: "Need report", questions: [] })).isError, false);
  assert.equal((await off.call("worker", "task_plan", { task: task.id, steps: ["Make draft"] })).isError, false);
  const out = await off.call("worker", "save_client_delivery", { name: "asset.txt", kind: "designs", content: "draft design" });
  assert.equal(out.isError, false, out.text);
  assert.equal(JSON.parse(out.text).output, "Design/asset v5.txt");
  assert.equal(read(path.join(a, "Design/asset v5.txt")), "draft design");
  assert.equal((await off.call("worker", "update_task", { id: task.id, status: "done" })).isError, false);
  assert.equal((await board()).find(k => k.id === task.id).status, "review");
  assert.equal((await off.put(`/board/tasks/${task.id}`, { status: "todo", note: "CLIENT-A-LESSON" })).status, 200);
  assert.match((await get(`/clients/${c1.id}`)).lessons, /CLIENT-A-LESSON/);
  assert.doesNotMatch((await get(`/clients/${c2.id}`)).lessons, /CLIENT-A-LESSON/);
  assert.equal(readLessons(path.join(off.home, "employees/worker")).find(l => l.note === "CLIENT-A-LESSON").client, c1.id);
  assert.equal((await off.put(`/board/tasks/${task.id}`, { status: "review" })).status, 200);
  assert.equal((await off.put(`/board/tasks/${task.id}`, { status: "done" })).status, 200);
  assert.match(read(path.join(a, "_agency/deliveries.md")), /اتعتمد/);
  assert.ok((await get(`/clients/${c1.id}`)).deliveries[0].approved);
  const tg = { lines: [], async send(t) { this.lines.push(t); return { message_id: 1 }; } };
  const client = officeClient(new URL(off.api).origin, "main", auth.authorization.split(" ")[1]);
  const deps = { office: client, tg, chatId: "55", now: () => new Date() };
  const message = async (n, text) => handleUpdate({ update_id: n, message: { chat: { id: 55 }, text } }, deps);
  await message(1, "/task @Nefert outsider حملة رمضان");
  assert.match(tg.lines.at(-1), /WORKER/);
  await message(2, "/task @Nefert worker حملة رمضان");
  await message(3, "/client Nefert pref no emojis");
  assert.match(read(path.join(a, "_agency/preferences.md")), /no emojis/);
  assert.ok((await board()).some(k => k.title === "حملة رمضان" && k.client === c1.id));
  const quota = { claude: null, codex: null };
  assert.match(morningReport({ tasks: await board() }, quota, []), /Nefert/);
  assert.match(eveningReport({ tasks: await board() }, quota, [], 0), /Nefert/);
  const moved = path.join(root, "Nefert Renamed");
  fs.renameSync(a, moved);
  assert.deepEqual(discover(root, [c1, c2]).moved.map(x => x.folder), ["Nefert Renamed"]);
  fs.renameSync(moved, path.join(temp, "Nefert Moved Away"));
  fs.mkdirSync(a);
  const missing = discover(root, [c1, c2]);
  assert.deepEqual(missing.missing.map(c => c.name), ["Nefert"]);
  assert.ok(!missing.added.includes("Nefert"), "same-name folder does not impersonate an enrolled client");
} finally {
  await off?.stop();
  fs.rmSync(temp, { recursive: true, force: true });
}
console.log("Phase 7 clients OK · explicit root, broker, no overwrite, marker discovery, scoped lessons, Telegram and deliveries");
