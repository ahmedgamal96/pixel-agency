// The Telegram bot: report texts, approval buttons, the chat-id guard. Fake office and Telegram clients record every call;
// nothing real is called. Runs against dist/ (npm run build).
import assert from "node:assert/strict";
import path from "node:path";

const dist = path.resolve(import.meta.dirname, "..", "dist", "telegram");
const { morningReport, eveningReport, reviewCard, problemCard, ALREADY_CLOSED } = await import(path.join(dist, "format.js"));
const { handleUpdate, diffBoard, normHHMM } = await import(path.join(dist, "bot.js"));

const now = new Date(2026, 11, 5, 9, 0).getTime(), H = 3600e3;
const hhmm = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
const employees = [{ id: "sara", name: "Sara" }, { id: "omar", name: "Omar" }];
const task = (id, owner, status, title, updated = now) => ({ id, owner, status, title, detail: "", createdBy: "user", created: now - 5 * H, updated, notes: [{ ts: updated, by: owner, text: `note ${id}` }] });
const board = { tasks: [task(1, "sara", "todo", "Write ad copy"), task(2, "sara", "doing", "Design banner"), task(3, "omar", "done", "Old work", now - 30 * H), task(4, "omar", "review", "Reply to client", now - H), task(5, "omar", "blocked", "Fix pixel", now - 2 * H)] };
const quota = { claude: { fiveHour: { pct: 42, resetsAt: now + 2 * H }, week: null, updated: now }, codex: { primary: { pct: 10, resetsAt: now + 3 * H }, secondary: null, updated: now } };

// morning: each employee's open work, and both plans' usage with reset time
const m = morningReport(board, quota, employees);
for (const s of ["Sara", "Write ad copy", "Design banner", "42%", hhmm(now + 2 * H), "10%", hhmm(now + 3 * H)]) assert.ok(m.includes(s), `morning has ${s}`);
assert.ok(!m.includes("Old work"));
// evening: what moved to done / review / blocked since `since`
const ev = eveningReport(board, quota, employees, now - 3 * H);
for (const s of ["Reply to client", "Fix pixel"]) assert.ok(ev.includes(s), `evening has ${s}`);
for (const s of ["Old work", "Write ad copy"]) assert.ok(!ev.includes(s), `evening lacks ${s}`);
// review card: exactly three buttons
const card = reviewCard(task(7, "omar", "review", "Post the reel"), "Omar");
assert.ok(card.text.includes("Post the reel") && card.text.includes("Omar"));
assert.deepEqual(card.buttons.map((b) => b.data), ["ap:7", "rj:7", "sb:7"]);
assert.ok(problemCard(task(5, "omar", "blocked", "Fix pixel"), quota).includes("Fix pixel"));
assert.ok(problemCard(null, quota).length > 0);
console.log("telegram format ok");

// ---- handleUpdate with recording fakes ----
function fakes(tasks, props = []) {
  const calls = { office: [], tg: [] };
  const rec = (who, name, ret) => (...a) => { calls[who].push([name, ...a]); return Promise.resolve(typeof ret === "function" ? ret(...a) : ret); };
  const office = {
    employees: rec("office", "employees", employees),
    board: rec("office", "board", () => ({ tasks })),
    quota: rec("office", "quota", quota),
    addTask: rec("office", "addTask", (b) => ({ id: 9, ...b, status: "todo" })),
    startTask: rec("office", "startTask", {}),
    updateTask: rec("office", "updateTask", (id, p) => { const k = tasks.find((x) => x.id === id); if (k && p.status) k.status = p.status; return k; }),
    proposals: rec("office", "proposals", (st) => props.filter((x) => !st || x.status === st)),
    approveProposal: rec("office", "approveProposal", (id) => { const x = props.find((q) => q.id === id); x.status = "approved"; x.result = "mona"; return x; }),
    rejectProposal: rec("office", "rejectProposal", (id) => { const x = props.find((q) => q.id === id); x.status = "rejected"; return x; }),
  };
  const tg = { send: rec("tg", "send", { message_id: 1 }), edit: rec("tg", "edit", {}), answer: rec("tg", "answer", {}) };
  return { calls, deps: { office, tg, chatId: "42", now: () => new Date(now) } };
}
const cb = (data, chat = 42) => ({ update_id: 1, callback_query: { id: "cq1", data, from: { id: chat }, message: { message_id: 55, chat: { id: chat } } } });
const msg = (text, chat = 42) => ({ update_id: 2, message: { message_id: 3, text, chat: { id: chat }, from: { id: chat } } });
const named = (list, name) => list.filter((c) => c[0] === name);

// Review Focus 4: another chat -> nothing at all
{
  const { calls, deps } = fakes([task(7, "omar", "review", "Post")]);
  await handleUpdate(cb("ap:7", 999), deps);
  await handleUpdate(msg("/task sara Hello", 999), deps);
  assert.equal(calls.office.length, 0);
  assert.equal(calls.tg.length, 0);
}
// approve a task in review -> done, card edited
{
  const tasks = [task(7, "omar", "review", "Post")];
  const { calls, deps } = fakes(tasks);
  await handleUpdate(cb("ap:7"), deps);
  assert.deepEqual(named(calls.office, "updateTask").map((c) => [c[1], c[2].status]), [[7, "done"]]);
  assert.equal(named(calls.tg, "edit").length, 1);
  assert.equal(named(calls.tg, "edit")[0][1], 55);
}
// Review Focus 5: approve a task already done -> no change, "already closed"
{
  const { calls, deps } = fakes([task(7, "omar", "done", "Post")]);
  await handleUpdate(cb("ap:7"), deps);
  assert.equal(named(calls.office, "updateTask").length, 0);
  assert.ok(calls.tg.some((c) => c.some((x) => typeof x === "string" && x.includes(ALREADY_CLOSED))));
}
// send back: the next text is the note, then the task starts again
{
  const tasks = [task(7, "omar", "review", "Post")];
  const { calls, deps } = fakes(tasks);
  await handleUpdate(cb("sb:7"), deps);
  await handleUpdate(msg("Make it shorter"), deps);
  const up = named(calls.office, "updateTask");
  assert.equal(up.length, 1);
  assert.deepEqual([up[0][1], up[0][2]], [7, { status: "todo", note: "Make it shorter" }]);
  assert.deepEqual(named(calls.office, "startTask").map((c) => c[1]), [7]);
  const order = calls.office.map((c) => c[0]).filter((n) => n === "updateTask" || n === "startTask");
  assert.deepEqual(order, ["updateTask", "startTask"]);
}
// /task: a review task for a known employee, started; an unknown id lists the ids
{
  const { calls, deps } = fakes([]);
  await handleUpdate(msg("/task sara Write the weekly post"), deps);
  assert.deepEqual(named(calls.office, "addTask")[0][1], { owner: "sara", title: "Write the weekly post", review: true });
  assert.deepEqual(named(calls.office, "startTask").map((c) => c[1]), [9]);
  const f2 = fakes([]);
  await handleUpdate(msg("/task nobody Hi"), f2.deps);
  assert.equal(named(f2.calls.office, "addTask").length, 0);
  const said = named(f2.calls.tg, "send").map((c) => c[1]).join("\n");
  assert.ok(said.includes("sara") && said.includes("omar"));
}
// send back, but the task was closed in the office meanwhile: the reply changes nothing
{
  const tasks = [task(7, "omar", "review", "Post")];
  const { calls, deps } = fakes(tasks);
  await handleUpdate(cb("sb:7"), deps);
  tasks[0].status = "done";
  await handleUpdate(msg("Make it shorter"), deps);
  assert.equal(named(calls.office, "updateTask").length, 0);
  assert.equal(named(calls.office, "startTask").length, 0);
  assert.ok(named(calls.tg, "send").some((c) => c[1].includes(ALREADY_CLOSED)));
}
// the bot token stays out of the office process (its employees could read it): only the bot sources the env file
{
  const fs = (await import("node:fs")).default;
  const sh = fs.readFileSync(path.resolve(import.meta.dirname, "install-launchd.sh"), "utf8");
  const office = sh.split("\n").find((l) => l.startsWith("install_one office"));
  assert.ok(office && !office.includes("ENV_FILE"), "the office does not source ~/.pixel-agency.env");
}
// a reject from Telegram blocks the task: the watcher must not then send a ⚠️ card for it
{
  const tasks = [task(7, "omar", "review", "Post")];
  const { deps } = fakes(tasks);
  const prev = new Map([[7, "review"]]);
  await handleUpdate(cb("rj:7"), deps);
  tasks[0].status = "blocked";
  assert.deepEqual(diffBoard(prev, { tasks }, employees, quota, deps.state), []);
  assert.equal(deps.state.quiet.size, 0, "the quiet mark is used once");
  // a task blocked by anything else still gets its card
  const other = [task(8, "omar", "blocked", "Other")];
  assert.equal(diffBoard(new Map([[8, "doing"]]), { tasks: other }, employees, quota, deps.state).length, 1);
}
// ---- HR proposals ----
{
  const { proposalCard, parseCallback } = await import(path.join(dist, "format.js"));
  const { newProposalCards } = await import(path.join(dist, "bot.js"));
  const team = [...employees, { id: "nour", name: "Nour" }];
  const prop = (id, kind, extra) => ({ id, kind, by: "nour", reason: `reason ${id}`, status: "pending", created: now, ...extra });
  const hire = prop(3, "hire", { hire: { name: "Mona", role: "كاتبة", department: "المحتوى", prompt: "x".repeat(600), permissionMode: "default" } });
  const edit = prop(4, "edit", { target: "omar", change: { prompt: "New instructions." } });
  const retire = prop(5, "retire", { target: "sara" });
  for (const p of [hire, edit, retire]) {
    const c = proposalCard(p, team);
    assert.deepEqual(c.buttons.map((b) => b.data), [`ha:${p.id}`, `hx:${p.id}`], "two buttons");
    assert.ok(c.text.includes(`reason ${p.id}`) && c.text.includes("Nour"), "HR's reason, from whom");
  }
  const hc = proposalCard(hire, team).text;
  assert.ok(hc.includes("Mona") && hc.includes("كاتبة") && hc.includes("المحتوى"));
  assert.ok(hc.includes("x".repeat(400)) && !hc.includes("x".repeat(401)), "the first 400 characters of the prompt");
  assert.ok(proposalCard(edit, team).text.includes("Omar") && proposalCard(retire, team).text.includes("Sara"));
  assert.deepEqual(parseCallback("ha:3"), { act: "ha", id: 3 });
  assert.deepEqual(parseCallback("hx:12"), { act: "hx", id: 12 });

  // approve a pending one: the office applies it, the card is edited to the result
  {
    const props = [structuredClone(hire)];
    const { calls, deps } = fakes([], props);
    await handleUpdate(cb("ha:3"), deps);
    assert.deepEqual(named(calls.office, "approveProposal").map((c) => c[1]), [3]);
    const ed = named(calls.tg, "edit");
    assert.equal(ed.length, 1);
    assert.ok(ed[0][2].includes("Mona"), "the card says what happened");
    // Review Focus 3: pressed again -> already decided, no second call
    await handleUpdate(cb("ha:3"), deps);
    assert.equal(named(calls.office, "approveProposal").length, 1);
    assert.equal(named(calls.tg, "answer").at(-1)[2], ALREADY_CLOSED);
  }
  // reject
  {
    const props = [structuredClone(retire)];
    const { calls, deps } = fakes([], props);
    await handleUpdate(cb("hx:5"), deps);
    assert.deepEqual(named(calls.office, "rejectProposal").map((c) => c[1]), [5]);
    assert.equal(props[0].status, "rejected");
    assert.equal(named(calls.tg, "edit").length, 1);
  }
  // an approve the office refuses (the cap was reached meanwhile): the card says why
  {
    const { calls, deps } = fakes([], [structuredClone(hire)]);
    deps.office.approveProposal = () => Promise.reject(new Error('409 Conflict: {"error":"The team is at its cap of 12 employees."}'));
    await handleUpdate(cb("ha:3"), deps);
    assert.ok(named(calls.tg, "edit")[0][2].includes("cap of 12"));
  }
  // another chat -> nothing
  {
    const { calls, deps } = fakes([], [structuredClone(hire)]);
    await handleUpdate(cb("ha:3", 999), deps);
    assert.equal(calls.office.length + calls.tg.length, 0);
  }
  // the watcher: one card per newly pending proposal
  {
    const seen = new Set();
    assert.equal(newProposalCards(seen, [hire, edit], team).length, 2);
    assert.equal(newProposalCards(seen, [hire, edit], team).length, 0, "not twice");
    const cards = newProposalCards(seen, [hire, edit, retire], team);
    assert.equal(cards.length, 1);
    assert.deepEqual(cards[0].buttons.map((b) => b.data), ["ha:5", "hx:5"]);
  }
}
// report times: "9:00" is 09:00
assert.equal(normHHMM("9:00"), "09:00");
assert.equal(normHHMM("21:05"), "21:05");
assert.equal(normHHMM("bad", "21:00"), "21:00");
console.log("telegram ok");
