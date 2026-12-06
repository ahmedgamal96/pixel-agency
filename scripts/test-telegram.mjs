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
function fakes(tasks, props = [], acts = []) {
  const calls = { office: [], tg: [] };
  const rec = (who, name, ret) => (...a) => { calls[who].push([name, ...a]); return Promise.resolve(typeof ret === "function" ? ret(...a) : ret); };
  const office = {
    employees: rec("office", "employees", employees),
    chat: rec("office", "chat", { reply: "Employee reply", model: "gpt-5" }),
    board: rec("office", "board", () => ({ tasks })),
    quota: rec("office", "quota", quota),
    addTask: rec("office", "addTask", (b) => ({ id: 9, ...b, status: "todo" })),
    startTask: rec("office", "startTask", { launch: "started" }),
    stopTask: rec("office", "stopTask", { status: "todo" }),
    updateTask: rec("office", "updateTask", (id, p) => { const k = tasks.find((x) => x.id === id); if (k && p.status) k.status = p.status; return k; }),
    proposals: rec("office", "proposals", (st) => props.filter((x) => !st || x.status === st)),
    approveProposal: rec("office", "approveProposal", (id) => { const x = props.find((q) => q.id === id); x.status = "approved"; x.result = "mona"; return x; }),
    rejectProposal: rec("office", "rejectProposal", (id) => { const x = props.find((q) => q.id === id); x.status = "rejected"; return x; }),
    approveGroup: rec("office", "approveGroup", (g) => { const list = props.filter((q) => q.group === g && q.status === "pending"); list.forEach((q) => { q.status = "approved"; }); return { applied: list.map((q) => q.id), refused: [] }; }),
    rejectGroup: rec("office", "rejectGroup", (g) => { const list = props.filter((q) => q.group === g && q.status === "pending"); list.forEach((q) => { q.status = "rejected"; }); return { rejected: list.map((q) => q.id) }; }),
    capabilities: rec("office", "capabilities", [{ id: "chrome", title: "يتحكم في Chrome بتاع أحمد", available: true, external: true }, { id: "integration:canva", title: "يستخدم Canva", available: true, external: true }]),
    goal: rec("office", "goal", { text: "" }),
    setGoal: rec("office", "setGoal", (text) => ({ text, task: 12 })),
    actions: rec("office", "actions", (st) => acts.filter((x) => !st || x.status === st)),
    actionImage: rec("office", "actionImage", (id, n) => ({ data: Buffer.from([1, 2, n]), name: `img${n}.png` })),
    approveAction: rec("office", "approveAction", (id) => { const x = acts.find((q) => q.id === id); x.status = "approved"; return x; }),
    rejectAction: rec("office", "rejectAction", (id, note) => { const x = acts.find((q) => q.id === id); x.status = "rejected"; x.note = note; return x; }),
    sendBackAction: rec("office", "sendBackAction", (id, note) => { const x = acts.find((q) => q.id === id); x.status = "sent_back"; x.note = note; return x; }),
  };
  const tg = { send: rec("tg", "send", { message_id: 1 }), edit: rec("tg", "edit", {}), answer: rec("tg", "answer", {}), sendPhotos: rec("tg", "sendPhotos", (files) => files.map((_, i) => 100 + i)) };
  return { calls, deps: { office, tg, chatId: "42", now: () => new Date(now) } };
}
const cb = (data, chat = 42) => ({ update_id: 1, callback_query: { id: "cq1", data, from: { id: chat }, message: { message_id: 55, chat: { id: chat } } } });
const msg = (text, chat = 42) => ({ update_id: 2, message: { message_id: 3, text, chat: { id: chat }, from: { id: chat } } });
const named = (list, name) => list.filter((c) => c[0] === name);

{
  const { calls, deps } = fakes([]);
  const selection = { platform: "gpt-5", models: [{ id: "gpt-5", provider: "codex" }], employees: [{ id: "sara", name: "Sara", primary: "gpt-5", manual: null }] };
  deps.office.models = async () => selection;
  deps.office.setModel = async (...args) => { calls.office.push(args); return selection; };
  await handleUpdate(msg("/model"), deps);
  await handleUpdate(msg("/model all gpt-5"), deps);
  await handleUpdate(msg("/model sara auto"), deps);
  await handleUpdate(msg("/model all auto", 999), deps);
  assert.deepEqual(calls.office, [["gpt-5", undefined], [null, "sara"]]);
  assert.match(calls.tg[0][1], /gpt-5 · codex/);
}

{
  const { calls, deps } = fakes([]);
  deps.office.usage = async () => ({ byModel: [{ model: "claude-sonnet", engine: "claude", today: 900, total: 1200, input: 1100, output: 100, incomplete: true }] });
  await handleUpdate(msg("/usage"), deps);
  assert.match(calls.tg[0][1], /claude-sonnet.*\*\n.*900.*1,200/);
  await handleUpdate(msg("/usage", 999), deps);
  assert.equal(calls.tg.length, 1);
}

// The private bot keeps a direct conversation without creating a board task.
{
  const { calls, deps } = fakes([]);
  await handleUpdate(msg("/chat sara Hi Sara"), deps);
  await handleUpdate(msg("Follow-up"), deps);
  await handleUpdate(msg("/endchat"), deps);
  await handleUpdate(msg("Text after leaving"), deps);
  await handleUpdate(msg("/chat sara Wrong chat", 999), deps);
  assert.deepEqual(named(calls.office, "chat"), [["chat", "sara", "Hi Sara"], ["chat", "sara", "Follow-up"]]);
  assert.equal(named(calls.office, "addTask").length, 0);
  assert.ok(named(calls.tg, "send").some((c) => c[1].includes("Employee reply") && c[3] === 3));
}

{
  const { calls, deps } = fakes([]);
  const image = { media_type: "image/png", data: "test-image" };
  const downloaded = [];
  deps.tg.downloadImage = async (id) => { downloaded.push(id); return image; };
  const photo = (chat, caption) => ({ update_id: 3, message: { message_id: 11, chat: { id: chat }, from: { id: chat }, caption, photo: [{ file_id: "small" }, { file_id: "large" }] } });
  await handleUpdate(photo(42), deps);
  assert.match(calls.tg[0][1], /\/chat/);
  await handleUpdate(photo(999, "/chat sara"), deps);
  assert.deepEqual(downloaded, []);
  await handleUpdate(photo(42, "/chat sara Read the code"), deps);
  await handleUpdate({ update_id: 4, message: { message_id: 12, chat: { id: 42 }, from: { id: 42 }, document: { file_id: "full-screenshot" } } }, deps);
  assert.deepEqual(downloaded, ["large", "full-screenshot"]);
  assert.deepEqual(named(calls.office, "chat"), [["chat", "sara", "Read the code", [image]], ["chat", "sara", "", [image]]]);
}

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
// Daily operations use the same board and staffing approval workflow as the office.
{
  const { calls, deps } = fakes([task(41, "sara", "done", "Finished brief"), task(42, "omar", "doing", "Running report"), task(43, "omar", "todo", "Waiting work")]);
  deps.office.employees = async () => [...employees, { id: "hr", name: "HR", capabilities: ["org.hr"] }];
  await handleUpdate(msg("/status"), deps);
  assert.match(named(calls.tg, "send").at(-1)[1], /#41 Finished brief[\s\S]*الاستهلاك/);
  await handleUpdate(msg("/employees"), deps);
  assert.match(named(calls.tg, "send").at(-1)[1], /HR.*\(hr\)/);
  await handleUpdate(msg("/tasks done"), deps);
  assert.match(named(calls.tg, "send").at(-1)[1], /#41/);
  assert.doesNotMatch(named(calls.tg, "send").at(-1)[1], /#42/);
  await handleUpdate(msg("/task 42"), deps);
  assert.equal(named(calls.tg, "send").at(-1)[2][0].data, "tx:42");
  await handleUpdate(cb("tx:42"), deps);
  assert.deepEqual(named(calls.office, "stopTask").at(-1), ["stopTask", 42]);
  await handleUpdate(cb("ts:43"), deps);
  assert.deepEqual(named(calls.office, "startTask").at(-1), ["startTask", 43]);
  await handleUpdate(cb("ts:41"), deps);
  assert.equal(named(calls.office, "startTask").length, 1, "a stale Start button cannot restart a completed task");
  await handleUpdate(msg("/assign 43 sara"), deps);
  assert.deepEqual(named(calls.office, "updateTask").at(-1), ["updateTask", 43, { owner: "sara" }]);
  await handleUpdate(msg("/task sara Draft | Include the handoff"), deps);
  assert.equal(named(calls.office, "addTask").at(-1)[1].detail, "Include the handoff");
  await handleUpdate(msg("/hire محلل أداء"), deps);
  assert.equal(named(calls.office, "addTask").at(-1)[1].owner, "hr");
  assert.match(named(calls.office, "addTask").at(-1)[1].detail, /محلل أداء/);
  await handleUpdate(msg("/approvals"), deps);
  assert.match(named(calls.tg, "send").at(-1)[1], /مستني موافقتك/);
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
// ---- the founder's proposals ----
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
    assert.deepEqual(c.buttons.map((b) => b.data), [`oa:${p.id}`, `or:${p.id}`], "two buttons");
    assert.ok(c.text.includes(`reason ${p.id}`) && c.text.includes("Nour"), "the founder's reason, from whom");
  }
  const hc = proposalCard(hire, team).text;
  assert.ok(hc.includes("Mona") && hc.includes("كاتبة") && hc.includes("المحتوى"));
  assert.ok(hc.includes("x".repeat(400)) && !hc.includes("x".repeat(401)), "the first 400 characters of the prompt");
  assert.ok(proposalCard(edit, team).text.includes("Omar") && proposalCard(retire, team).text.includes("Sara"));
  assert.deepEqual(parseCallback("oa:3"), { act: "oa", id: 3 });
  assert.deepEqual(parseCallback("or:12"), { act: "or", id: 12 });
  assert.deepEqual(parseCallback("ga:4"), { act: "ga", id: 4 });
  assert.deepEqual(parseCallback("gr:4"), { act: "gr", id: 4 });
  assert.equal(parseCallback("ha:3"), null, "the Phase 2 prefixes are gone");

  // approve a pending one: the office applies it, the card is edited to the result
  {
    const props = [structuredClone(hire)];
    const { calls, deps } = fakes([], props);
    await handleUpdate(cb("oa:3"), deps);
    assert.deepEqual(named(calls.office, "approveProposal").map((c) => c[1]), [3]);
    const ed = named(calls.tg, "edit");
    assert.equal(ed.length, 1);
    assert.ok(ed[0][2].includes("Mona"), "the card says what happened");
    // Review Focus 3: pressed again -> already decided, no second call
    await handleUpdate(cb("oa:3"), deps);
    assert.equal(named(calls.office, "approveProposal").length, 1);
    assert.equal(named(calls.tg, "answer").at(-1)[2], ALREADY_CLOSED);
  }
  // reject
  {
    const props = [structuredClone(retire)];
    const { calls, deps } = fakes([], props);
    await handleUpdate(cb("or:5"), deps);
    assert.deepEqual(named(calls.office, "rejectProposal").map((c) => c[1]), [5]);
    assert.equal(props[0].status, "rejected");
    assert.equal(named(calls.tg, "edit").length, 1);
  }
  // an approve the office refuses (the cap was reached meanwhile): the card says why
  {
    const { calls, deps } = fakes([], [structuredClone(hire)]);
    deps.office.approveProposal = () => Promise.reject(new Error('409 Conflict: {"error":"The team is at its cap of 12 employees."}'));
    await handleUpdate(cb("oa:3"), deps);
    assert.ok(named(calls.tg, "edit")[0][2].includes("cap of 12"));
  }
  // another chat -> nothing
  {
    const { calls, deps } = fakes([], [structuredClone(hire)]);
    await handleUpdate(cb("oa:3", 999), deps);
    assert.equal(calls.office.length + calls.tg.length, 0);
  }
  // the watcher: one card per newly pending proposal
  {
    const seen = new Set();
    assert.equal(newProposalCards(seen, [hire, edit], team).length, 2);
    assert.equal(newProposalCards(seen, [hire, edit], team).length, 0, "not twice");
    const cards = newProposalCards(seen, [hire, edit, retire], team);
    assert.equal(cards.length, 1);
    assert.deepEqual(cards[0].buttons.map((b) => b.data), ["oa:5", "or:5"]);
  }

  // ---- teams, edits, appointments, the goal ----
  const { teamCard } = await import(path.join(dist, "format.js"));
  const caps = [{ id: "chrome", title: "يتحكم في Chrome بتاع أحمد", available: true, external: true }, { id: "integration:canva", title: "يستخدم Canva", available: true, external: true }];
  const tHire = (id, name, extra = {}) => prop(id, "hire", { group: 4, reason: "We need a content team", hire: { name, role: `role ${name}`, department: "المحتوى", prompt: "p", model: "claude-sonnet-5-5", permissionMode: "default", capabilities: [], schedules: [], ...extra } });
  const group = [
    tHire(6, "Hala", { capabilities: ["integration:canva"], schedules: [{ when: "weekly thu 11:00", title: "Weekly designs", detail: "", review: true }] }),
    tHire(7, "Dina", { capabilities: ["chrome"], schedules: [{ when: "daily 09:00", title: "Morning check", detail: "", review: false }, { when: "weekdays 14:30", title: "Replies", detail: "", review: false }] }),
    tHire(8, "Ramy"),
  ];
  {
    const tc = teamCard(group, caps);
    assert.deepEqual(tc.buttons.map((b) => b.data), ["ga:4", "gr:4"]);
    for (const s of ["We need a content team", "1.", "2.", "3.", "Hala", "Dina", "Ramy", "role Hala", "المحتوى", "claude-sonnet-5-5", "يستخدم Canva", "يتحكم في Chrome بتاع أحمد", "كل خميس 11:00 — Weekly designs", "كل يوم 09:00 — Morning check", "14:30 — Replies"]) assert.ok(tc.text.includes(s), `team card has ${s}`);
    assert.ok(!tc.text.includes("integration:canva"), "capabilities by their Arabic title, not their id");
    // a single hire card in the team shows the same capabilities and schedules
    const one = proposalCard(group[0], team, caps).text;
    assert.ok(one.includes("يستخدم Canva") && one.includes("كل خميس 11:00"));
  }
  // the watcher: one team card per new group (before its hires' own cards), then a card per hire
  {
    const seen = new Set();
    const cards = newProposalCards(seen, group, team, caps);
    assert.equal(cards.length, 4);
    assert.deepEqual(cards[0].buttons.map((b) => b.data), ["ga:4", "gr:4"]);
    assert.deepEqual(cards.slice(1).map((c) => c.buttons[0].data), ["oa:6", "oa:7", "oa:8"]);
    assert.equal(newProposalCards(seen, group, team, caps).length, 0, "not twice");
  }
  // ga:4 → approveGroup(4); one reply lists applied and refused with reasons
  {
    const props = structuredClone(group);
    const { calls, deps } = fakes([], props);
    deps.office.approveGroup = (g) => { calls.office.push(["approveGroup", g]); props[0].status = props[1].status = "approved"; props[2].status = "approved"; return Promise.resolve({ applied: [6, 7], refused: [{ id: 8, error: "The team is at its cap of 8 employees." }] }); };
    await handleUpdate(cb("ga:4"), deps);
    assert.deepEqual(named(calls.office, "approveGroup").map((c) => c[1]), [4]);
    const said = [...named(calls.tg, "send"), ...named(calls.tg, "edit")].map((c) => c.slice(1).join(" ")).join("\n");
    for (const s of ["Hala", "Dina", "Ramy", "cap of 8"]) assert.ok(said.includes(s), `group answer has ${s}`);
    assert.equal(named(calls.tg, "send").length + named(calls.tg, "edit").length, 1, "one message");
    // pressed again → already decided, no office call
    await handleUpdate(cb("ga:4"), deps);
    assert.equal(named(calls.office, "approveGroup").length, 1);
    assert.equal(named(calls.tg, "answer").at(-1)[2], ALREADY_CLOSED);
  }
  // gr:4 → the next text is the note to the founder, then the whole team is rejected with it
  {
    const props = structuredClone(group);
    const { calls, deps } = fakes([], props);
    await handleUpdate(cb("gr:4"), deps);
    assert.equal(named(calls.office, "rejectGroup").length, 0, "waits for the note");
    await handleUpdate(msg("Too many people, start with two"), deps);
    assert.deepEqual(named(calls.office, "rejectGroup").map((c) => [c[1], c[2]]), [[4, "Too many people, start with two"]]);
    assert.ok(props.every((q) => q.status === "rejected"));
  }
  // an edit card: before → after for what changes; retire; appoint
  {
    const staff = [...team.map((e) => e.id === "omar" ? { ...e, role: "Writer", department: "المحتوى", model: "claude-sonnet-5-5", capabilities: [] } : e)];
    const ec = proposalCard(prop(9, "edit", { target: "omar", change: { role: "Senior writer", capabilities: ["integration:canva"], prompt: "New text" } }), staff, caps).text;
    for (const s of ["Omar", "Writer", "Senior writer", "→", "يستخدم Canva", "New text"]) assert.ok(ec.includes(s), `edit card has ${s}`);
    assert.ok(!ec.includes("claude-sonnet-5-5"), "fields that do not change are not listed");
    const ac = proposalCard(prop(10, "appoint_manager", { target: "sara" }), staff, caps);
    assert.ok(ac.text.includes("Sara") && ac.text.includes("مدير"));
    assert.deepEqual(ac.buttons.map((b) => b.data), ["oa:10", "or:10"]);
  }
  // /goal <text> → setGoal; /goal → the current goal; another chat → nothing
  {
    const { calls, deps } = fakes([]);
    await handleUpdate(msg("/goal Grow the shop to 100 orders a month\nwith ads on Meta"), deps);
    assert.deepEqual(named(calls.office, "setGoal").map((c) => c[1]), ["Grow the shop to 100 orders a month\nwith ads on Meta"]);
    assert.ok(named(calls.tg, "send").at(-1)[1].includes("🎯"));
    deps.office.goal = () => Promise.resolve({ text: "Grow the shop" });
    await handleUpdate(msg("/goal"), deps);
    assert.ok(named(calls.tg, "send").at(-1)[1].includes("Grow the shop"));
    const f3 = fakes([]);
    await handleUpdate(msg("/goal Steal everything", 999), f3.deps);
    assert.equal(f3.calls.office.length + f3.calls.tg.length, 0);
  }
}
// ---- approval requests (the gate) ----
{
  const { actionCard, parseCallback } = await import(path.join(dist, "format.js"));
  const { syncActions } = await import(path.join(dist, "bot.js"));
  const caps = [{ id: "meta.publish", title: "النشر على فيسبوك وإنستجرام", available: true, external: true }];
  const action = (id, extra = {}) => ({ id, by: "sara", capability: "meta.publish", kind: "meta.publish", summary: `Post #${id}`, preview: { text: "x".repeat(2000), images: [] }, payload: {}, status: "pending", created: now, tries: 0, ...extra });
  // the card: who, the capability's Arabic title, the summary, the first 1500 characters, the time; three buttons
  {
    const c = actionCard(action(3, { at: new Date(2026, 11, 6, 18, 30).getTime() }), "Sara", caps);
    for (const s of ["Sara", "النشر على فيسبوك وإنستجرام", "Post #3", "18:30"]) assert.ok(c.text.includes(s), `action card has ${s}`);
    assert.ok(c.text.includes("x".repeat(2000)), "the whole text Ahmed approves is on the card");
    assert.deepEqual(c.buttons.map((b) => b.data), ["xa:3", "xr:3", "xs:3"]);
    assert.deepEqual(parseCallback("xs:3"), { act: "xs", id: 3 });
    assert.ok(actionCard(action(4, { kind: "manual", capability: "manual" }), "Sara", caps).text.includes("Post #4"));
  }
  // xa → approveAction, the card edited; pressed again → already closed, no second call
  {
    const acts = [action(3)];
    const { calls, deps } = fakes([], [], acts);
    await handleUpdate(cb("xa:3"), deps);
    assert.deepEqual(named(calls.office, "approveAction").map((c) => c[1]), [3]);
    assert.equal(named(calls.tg, "edit").length, 1);
    assert.ok(named(calls.tg, "edit")[0][2].includes("Post #3"));
    await handleUpdate(cb("xa:3"), deps);
    assert.equal(named(calls.office, "approveAction").length, 1);
    assert.equal(named(calls.tg, "answer").at(-1)[2], ALREADY_CLOSED);
  }
  // xr → reject; xs → the next text is the note
  {
    const acts = [action(3), action(4)];
    const { calls, deps } = fakes([], [], acts);
    await handleUpdate(cb("xr:3"), deps);
    assert.deepEqual(named(calls.office, "rejectAction").map((c) => c[1]), [3]);
    await handleUpdate(cb("xs:4"), deps);
    assert.equal(named(calls.office, "sendBackAction").length, 0, "waits for the note");
    await handleUpdate(msg("Use the new logo"), deps);
    assert.deepEqual(named(calls.office, "sendBackAction").map((c) => [c[1], c[2]]), [[4, "Use the new logo"]]);
    // another chat → nothing
    const f2 = fakes([], [], [action(5)]);
    await handleUpdate(cb("xa:5", 999), f2.deps);
    assert.equal(f2.calls.office.length + f2.calls.tg.length, 0);
  }
  {
    const ref = "a".repeat(24);
    const { deps, calls } = fakes([], [], [action(3, { approvalRef: ref, account: "111:222" })]);
    deps.approverId = "101";
    const button = (data, user) => { const update = cb(data); update.callback_query.from = { id: user }; return update; };
    await handleUpdate(button(`xa:3:${ref}`, 999), deps);
    await handleUpdate(button(`xa:3:${"b".repeat(24)}`, 101), deps);
    assert.equal(named(calls.office, "approveAction").length, 0, "other group members and old office buttons cannot approve");
    await handleUpdate(button(`xa:3:${ref}`, 101), deps);
    assert.equal(named(calls.office, "approveAction").length, 1);
    assert.match(actionCard(action(3, { account: "111:222" }), "Sara", caps).text, /Facebook: 111.*Instagram: 222/);
  }
  // the watcher: images first, then the card; a failed one → one message with the error, replying to the card
  {
    const acts = [action(7, { preview: { text: "caption", images: ["/a.png", "/b.png"] } })];
    const { calls, deps } = fakes([], [], acts);
    deps.state = {};
    await syncActions(deps, acts, employees, caps);
    const order = calls.tg.map((c) => c[0]);
    assert.deepEqual(order, ["sendPhotos", "send"], "the images come before the card");
    assert.equal(named(calls.tg, "sendPhotos")[0][1].length, 2);
    assert.deepEqual(named(calls.tg, "send")[0][2].map((b) => b.data), ["xa:7", "xr:7", "xs:7"]);
    await syncActions(deps, acts, employees, caps);
    assert.equal(calls.tg.length, 2, "not twice");
    acts[0].status = "failed"; acts[0].error = "Graph said no (code 200)"; acts[0].tries = 1;
    await syncActions(deps, acts, employees, caps);
    const last = named(calls.tg, "send").at(-1);
    assert.ok(last[1].includes("Graph said no"));
    assert.equal(last[3], 1, "a reply to the card");
    await syncActions(deps, acts, employees, caps);
    assert.equal(named(calls.tg, "send").length, 2, "one message per outcome");
    acts[0].status = "done"; acts[0].result = { text: "posted", links: ["https://fb.com/p/1"] }; acts[0].tries = 2;
    await syncActions(deps, acts, employees, caps);
    assert.ok(named(calls.tg, "send").at(-1)[1].includes("https://fb.com/p/1"));
  }
  // A missing image withholds the controls. Confirmed preview parts survive a temporary failure before the buttons.
  {
    const long = Array.from({ length: 9000 }, (_, i) => String.fromCharCode(97 + (i % 26))).join("");
    const acts = [action(9, { preview: { text: long, images: ["/a.png", "/b.png"] } })];
    const { calls, deps } = fakes([], [], acts);
    let missing = true;
    deps.office.actionImage = async (id, n) => { if (n === 1 && missing) throw new Error("404"); return { data: Buffer.from([1]), name: "a.png" }; };
    deps.state = {};
    await assert.rejects(syncActions(deps, acts, employees, caps), /404/);
    assert.equal(calls.tg.length, 0, "nothing to approve without all images");
    missing = false;
    const send = deps.tg.send;
    let failure = true;
    deps.tg.send = async (text, buttons, replyTo) => {
      if (buttons && failure) { failure = false; throw new Error("temporary send error"); }
      return send(text, buttons, replyTo);
    };
    await assert.rejects(syncActions(deps, acts, employees, caps), /temporary send error/);
    await syncActions(deps, acts, employees, caps);
    const sends = named(calls.tg, "send");
    assert.ok(sends.length >= 3, "parts, then the card");
    assert.ok(sends.every((c) => c[1].length <= 4096), "each message fits Telegram");
    assert.ok(sends.map((c) => c[1]).join("").replace(/[^a-z]/g, "").includes(long), "the whole text reached Telegram");
    const card = sends.at(-1);
    assert.deepEqual(card[2].map((b) => b.data), ["xa:9", "xr:9", "xs:9"]);
    assert.equal(named(calls.tg, "sendPhotos").length, 1, "already delivered photos are not resent");
    assert.equal(sends.filter((c) => !c[2]).length, 3, "already delivered text is not resent");
    const { actionOutcome } = await import(path.join(dist, "format.js"));
    const failed = action(10, { status: "failed", error: "stale: newer message", tries: 1 });
    assert.ok(!actionOutcome({ ...failed, retry: false }).includes("تاني"), "no retry promised for a reply");
    assert.ok(actionOutcome({ ...failed, retry: true }).includes("تاني"));
    assert.ok(!actionOutcome({ ...failed, retry: true, tries: 3 }).includes("تاني"));
  }
  // on start-up, requests that already ended are not announced again
  {
    const acts = [action(8, { status: "done", result: { text: "ok", links: [] } })];
    const { calls, deps } = fakes([], [], acts);
    deps.state = {};
    await syncActions(deps, acts, employees, caps);
    assert.equal(calls.tg.length, 0);
  }
}
// report times: "9:00" is 09:00
assert.equal(normHHMM("9:00"), "09:00");
assert.equal(normHHMM("21:05"), "21:05");
assert.equal(normHHMM("bad", "21:00"), "21:00");
console.log("telegram ok");
