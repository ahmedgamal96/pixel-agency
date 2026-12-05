# Virtual Agency — Phase 1 (Foundation) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn a fork of Pixel Office into the base of Ahmed's virtual agency: tasks switch between Claude and Codex when a plan's usage limit runs out, recurring tasks run on a schedule, Ahmed follows and approves the work from a Telegram bot, the UI speaks Arabic, and the office stays up on his Mac.

**Architecture:** Fork of `basriayaz/pixel-office` (MIT, Node 20 + TypeScript, Express + WebSocket, Claude Agent SDK, `codex exec`). New logic goes in small, pure modules (`fallback.ts`, `schedules.ts`, `src/telegram/format.ts`) that are tested alone; thin wiring goes into the existing `employee.ts` and `index.ts`. The Telegram bot is a separate process that talks to the office only through its local REST API.

**Tech Stack:** Node ≥ 20, TypeScript (`tsc`), Express 5, `node:assert` test scripts in `scripts/test-*.mjs` run against `dist/`, Telegram Bot HTTP API via built-in `fetch`, macOS `launchd` + `caffeinate`.

**Spec:** "تصميم الإيجنسي الافتراضية — المرحلة 1: المحرك والمكتب" — https://claude.ai/artifact/L86MeKSy5wW2YjA4Cx26CG

## Global Constraints

- Runs on Ahmed's MacBook Pro M1 Pro, one user, local only; the server stays bound to `127.0.0.1`.
- Subscriptions only, no API keys: Claude through the signed-in Claude login, Codex through `codex login` (ChatGPT plan). No code path may read, copy or forward either login's credentials.
- Claude is the first choice and Codex the fallback by default; each employee can change that order.
- Anything that leaves the office (publishing, replying to a customer, spending on ads) waits for Ahmed's approval: such tasks are created with `review: true`.
- No new runtime dependencies (`package.json` `dependencies` stays as it is).
- Telegram bot answers only the chat id in `TELEGRAM_CHAT_ID`; everything else is ignored silently.
- User-facing strings go through `locales/*.json`; Arabic is added as `ar`.
- Times are Africa/Cairo local time (the Mac's clock).

## Review Focus

1. Both plans out at once and no reset time known → the task waits a fixed 30 minutes and tries again; it never loops tightly or burns turns.
2. A task that keeps hitting limits → at most 2 engine switches per task, then it waits for the earliest reset instead of ping-ponging.
3. Mac asleep or office stopped at a schedule's time → on the next tick the missed run happens once, not once per missed day.
4. A Telegram message or button press from any chat other than `TELEGRAM_CHAT_ID` → ignored, no reply, no API call to the office.
5. Ahmed presses "approve" in Telegram on a task he already approved in the office UI → the bot answers "already closed" and changes nothing.

Each line has its test in the owning task (Tasks 1, 1, 3, 5, 5).

---

## File Structure

| File | Responsibility |
| --- | --- |
| `src/server/fallback.ts` (new) | Pure: is this error a plan usage limit; given quotas, switch to which model or wait until when |
| `src/server/employee.ts` (modify) | Per-task model override; on a usage-limit error call `fallback.ts` and switch or park the task |
| `src/server/agents.ts` (modify) | Read/write `fallbackModel` in the agent file |
| `src/server/board.ts` (modify) | `Task.limitWaitUntil`, `Task.switches`; `markTask` accepts them |
| `src/server/schedules.ts` (new) | Pure: parse schedule specs, compute the next run, decide what is due |
| `src/server/index.ts` (modify) | Per-office tick: create due scheduled tasks, resume parked tasks, keep the Mac awake in the night window; `/schedules` API |
| `src/telegram/format.ts` (new) | Pure: build report and notification texts and button payloads |
| `src/telegram/api.ts` (new) | Thin Telegram + office REST clients |
| `src/telegram/bot.ts` (new) | Long-poll loop, chat-id guard, commands, buttons, timed reports, board diffing |
| `locales/ar.json` (new), `web/shared.js` (modify) | Arabic strings; `dir="rtl"` when the locale is `ar` |
| `deploy/com.doublebusiness.agency.plist`, `scripts/install-launchd.sh` (new) | Start office + bot at login, restart on crash |
| `templates/agency/daily-summary/agent.md` (new), `docs/AGENCY.md` (new) | Trial employee and the Arabic how-to |
| `scripts/test-fallback.mjs`, `scripts/test-schedules.mjs`, `scripts/test-telegram.mjs` (new) | Tests, added to `npm test` |

---

### Task 0: Fork baseline

**Files:**
- Modify: `package.json` (name, `test` script later tasks extend)

- [ ] **Step 1:** Create the GitHub fork `pixel-agency` from `basriayaz/pixel-office`, clone it, branch `agency`.
- [ ] **Step 2:** Run `npm ci && npm test`. Expected: every existing test script prints its `ok` lines and exits 0. If any fails before our changes, stop and report it.
- [ ] **Step 3:** Set `"name": "pixel-agency"` in `package.json`; keep `version`, license and credits untouched.
- [ ] **Step 4:** Manual gate (Ahmed): read OpenAI's current terms for running `codex exec` unattended on a ChatGPT plan. If not allowed, Codex stays manual-only and Task 2's switching targets only the other Claude model; record the answer in `docs/AGENCY.md`.
- [ ] **Step 5:** Commit `chore: fork pixel-office as pixel-agency`.

---

### Task 1: Fallback decision logic

**Files:**
- Create: `src/server/fallback.ts`
- Test: `scripts/test-fallback.mjs`

**Interfaces:**
- Consumes: `Quota`, `Window` from `quota.ts`; `Engine`, `engineOf` from `providers.ts`.
- Produces:
  - `isUsageLimit(detail: string | undefined): boolean`
  - `type FallbackDecision = { kind: "switch"; model: string } | { kind: "wait"; until: number }`
  - `decideFallback(i: { current: string; primary: string; fallback?: string; quota: Quota; now: number; switches: number }): FallbackDecision`
  - `engineExhausted(engine: Engine, quota: Quota, now: number): boolean`
  - `export const MAX_SWITCHES = 2`, `export const UNKNOWN_RESET_WAIT_MS = 30 * 60e3`

- [ ] **Step 1: Write the failing tests** in `scripts/test-fallback.mjs` (style of `test-retry.mjs`, imports from `dist/server/fallback.js`):

```js
// usage limit vs other errors
for (const s of ["You've hit your limit · resets 5pm", "You've hit your usage limit. Try again in 3 hours.", "Claude usage limit reached. Your limit will reset at 5pm"])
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
console.log("fallback ok");
```

- [ ] **Step 2:** `npm run build && node scripts/test-fallback.mjs` → FAIL (module not found).
- [ ] **Step 3: Implement `src/server/fallback.ts`.**
  - `isUsageLimit`: `/hit your (usage )?limit|usage limit|limit will reset/i`, and false when `isTransient(detail)` is true.
  - `engineExhausted`: Claude = any of `fiveHour`/`week` with `pct >= 100 && resetsAt > now`; Codex = any of `primary`/`secondary` likewise; other engines and `null` quota → `false`.
  - `decideFallback`: `other = current === primary ? fallback : primary`. If `switches < MAX_SWITCHES` and `other` is set and `!engineExhausted(engineOf(other), …)` → switch to `other`. Otherwise wait until the smallest `resetsAt > now` among the exhausted windows of both engines; none → `now + UNKNOWN_RESET_WAIT_MS`.
- [ ] **Step 4:** Re-run → `fallback ok`.
- [ ] **Step 5:** Add `node scripts/test-fallback.mjs` to the `test` script in `package.json`; commit `feat: fallback decision for plan usage limits`.

---

### Task 2: Switch or park a task on a usage limit

**Files:**
- Modify: `src/server/board.ts` (`Task`, `markTask`)
- Modify: `src/server/agents.ts` (`loadEmployee`, `writeAgentFile`, `createEmployeeDir` input)
- Modify: `src/server/employee.ts` (`EmployeeConfig`, `engine` getter, model reads at lines ~966/975/1069/1195/1283, `endTurn`)
- Test: `scripts/test-fallback.mjs` (second half)

**Interfaces:**
- Consumes: Task 1 exports; `getQuota()` from `quota.ts`.
- Produces:
  - `Task.limitWaitUntil?: number`, `Task.switches?: number`, `Task.model?: string` (the model the task currently runs on; absent = employee's own)
  - `Board.markTask(id, patch: { autoStart?: string | null; session?: string | null; limitWaitUntil?: number | null; switches?: number; model?: string | null })`
  - `EmployeeConfig.fallbackModel?: string` (agent file frontmatter key `fallbackModel`)
  - `Employee.activeModel: string | undefined` (getter: running task's `model` ?? `cfg.model`); `engine` uses it; every former `this.cfg.model` read in the turn paths uses `this.activeModel`.

- [ ] **Step 1: Write the failing test** (append to `scripts/test-fallback.mjs`, reusing the fake-engine helper from `test-retry.mjs`): employee with `model` = a Codex model and `fallbackModel` = a Gemini model (both fakeable); fake `codex` prints `turn.failed` with `"You've hit your usage limit. Try again in 3 hours."` every time; fake `gemini` answers `ok`. Start a board task. Assert within 5 s: task `status === "review"` or `"done"`, `task.model` is the Gemini model, `task.switches === 1`, gemini was called once, the chat history contains one system line about the switch.
- [ ] **Step 2:** Second case: both fakes fail with the usage-limit text. Assert: task `status === "blocked"`, `typeof task.limitWaitUntil === "number"` and `> Date.now()`, the note mentions the wait time, and no third engine call happens within 2 s.
- [ ] **Step 3:** Run → FAIL.
- [ ] **Step 4: Implement.**
  - `board.ts`: add the three optional fields; extend `markTask` to set/clear them (`null` deletes).
  - `agents.ts`: parse `fallbackModel` like `model`; write it back in `writeAgentFile`.
  - `employee.ts`: add `get activeModel()`; replace the listed `this.cfg.model` reads. In `endTurn`, before `blockTaskOnError`: if `taskOf(key) !== undefined && isUsageLimit(detail)` call new `private onUsageLimit(key: string, detail: string): void` and return. It calls `decideFallback` with `primary = cfg.model`, `fallback = cfg.fallbackModel`, `current = activeModel`, `switches = task.switches ?? 0`.
    - `switch`: `markTask(id, { model, switches: +1, session: null })`, push a system line `server.fallback.switched` (`{from}`, `{to}`), then restart the task the way `recoverSession` does (new session, `taskRecap` in front of the unanswered messages).
    - `wait`: `updateTask(id, { status: "blocked", note: t("server.fallback.waiting", { time: HH:MM }) }, "system")` and `markTask(id, { limitWaitUntil: until })`.
  - When a task reaches `done`, clear `model`, `switches`, `limitWaitUntil` (so the next task starts on the primary).
  - Add `server.fallback.switched` / `server.fallback.waiting` to `locales/en.json` and `tr.json`.
- [ ] **Step 5:** `npm run build && node scripts/test-fallback.mjs && node scripts/test-retry.mjs` → all ok (retry behaviour unchanged).
- [ ] **Step 6:** Commit `feat: switch task to fallback model or park it when a plan limit is hit`.

---

### Task 3: Schedule specs

**Files:**
- Create: `src/server/schedules.ts`
- Test: `scripts/test-schedules.mjs`

**Interfaces:**
- Produces:
  - `interface Schedule { id: string; owner: string; title: string; detail: string; when: string; review: boolean; lastRun?: number; enabled: boolean }`
  - `parseWhen(when: string): { days: number[]; hour: number; minute: number } | null` — accepted forms: `daily HH:MM`, `weekdays HH:MM` (Sun–Thu, Egypt work week), `weekly <sat|sun|mon|tue|wed|thu|fri> HH:MM`
  - `nextRun(when: string, after: Date): Date | null`
  - `dueSchedules(list: Schedule[], now: Date): Schedule[]` — enabled and `nextRun(when, new Date(lastRun ?? created-at-load)) <= now`

- [ ] **Step 1: Write the failing tests:**

```js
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
console.log("schedules ok");
```

- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement with plain `Date` local-time arithmetic (no dependency).
- [ ] **Step 4:** Run → `schedules ok`; add to `npm test`; commit `feat: schedule specs`.

---

### Task 4: Office tick — scheduled tasks, parked tasks, staying awake

**Files:**
- Modify: `src/server/index.ts` (office start-up next to `new Board(store.dir)` ~line 456; routes after `/board/tasks` ~line 851)
- Modify: `src/server/config.ts` (`OfficeSettings.awakeWindow?: { from: string; to: string }`, default `{ from: "23:00", to: "11:00" }`)
- Test: `scripts/test-schedules.mjs` (API part, using `scripts/lib/office-harness.mjs`)

**Interfaces:**
- Consumes: Task 3 exports; Task 2 `Task.limitWaitUntil`; existing `launch(o, k)`, `Board.addTask`.
- Produces:
  - `schedules.json` in the office data dir (`store.dir`), array of `Schedule`
  - `GET /api/offices/:office/schedules` → `Schedule[]`; `PUT /api/offices/:office/schedules` (whole list; 400 on any `parseWhen` null or unknown owner)
  - `function tick(o: OfficeRt, now = new Date()): void`, run every 60 s per office and once at start-up

- [ ] **Step 1: Write the failing test:** with the office harness, PUT one schedule `daily HH:MM` set one minute in the past and `lastRun` yesterday; call the tick (expose via `PIXEL_OFFICE_TICK_MS=200`); assert one new task with the schedule's title, `review === true`, `createdBy === "schedule"`, and that `lastRun` was saved. A second tick creates nothing. A PUT with `when: "monthly 10:00"` returns 400.
- [ ] **Step 2:** Second test: a `blocked` task with `limitWaitUntil` in the past → after a tick it is `doing` (launched) and `limitWaitUntil` is cleared; one with a future value stays `blocked`.
- [ ] **Step 3:** Run → FAIL.
- [ ] **Step 4: Implement `tick`:** (a) for each `dueSchedules` → `board.addTask(owner, title, detail, "schedule", review)`, `launch`, set `lastRun = now`, save; (b) for each task `blocked` with `limitWaitUntil <= now` → `updateTask(status "todo")`, `markTask(limitWaitUntil null)`, `launch`; (c) on macOS only, when `now` is inside `awakeWindow` and no `caffeinate` child is alive, spawn `caffeinate -i -t <seconds until window end>` and keep its handle; kill it on shutdown.
- [ ] **Step 5:** Run → ok; `npm test` all green.
- [ ] **Step 6:** Commit `feat: office tick for schedules, parked tasks and the night window`.

---

### Task 5: Telegram bot

**Files:**
- Create: `src/telegram/format.ts`, `src/telegram/api.ts`, `src/telegram/bot.ts`
- Modify: `package.json` (`"bot": "node dist/telegram/bot.js"`), `tsconfig.json` if `src/telegram` is outside `include`
- Test: `scripts/test-telegram.mjs`

**Interfaces:**
- Consumes: office REST: `GET /api/offices`, `GET …/board`, `GET …/quota`, `POST …/board/tasks`, `POST …/board/tasks/:id/start`, `PUT …/board/tasks/:id`.
- Produces:
  - env: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `PO_URL` (default `http://127.0.0.1:<port from config>`), `PO_OFFICE` (default: first office), `REPORT_MORNING` (default `09:00`), `REPORT_EVENING` (default `21:00`)
  - `format.ts`: `morningReport(board, quota, employees): string`, `eveningReport(board, quota, employees, since: number): string`, `reviewCard(task, ownerName): { text: string; buttons: Array<{ text: string; data: string }> }`, `problemCard(task | null, quota): string`, callback data `ap:<id>` / `rj:<id>` / `sb:<id>`
  - `bot.ts`: `handleUpdate(update, deps): Promise<void>` exported for tests, where `deps = { office: OfficeClient; tg: TelegramClient; chatId: string; now(): Date }`

- [ ] **Step 1: Write the failing tests** (`format.ts` with fixed boards; `handleUpdate` with fake `office`/`tg` objects that record calls):
  - `morningReport` lists each employee's `todo`/`doing` tasks, and Claude/Codex usage as `%` with reset time `HH:MM`.
  - `eveningReport` lists tasks moved to `done`/`review`/`blocked` since `since`.
  - `reviewCard` has exactly the three buttons with data `ap:7`, `rj:7`, `sb:7`.
  - Review Focus 4: an update from chat id `999` (≠ `TELEGRAM_CHAT_ID`) → zero `office` calls and zero `tg` calls.
  - `ap:7` on a task in `review` → `PUT …/tasks/7 {status:"done"}` and the card is edited to "approved". Review Focus 5: `ap:7` on a task already `done` → no PUT, answer text "already closed".
  - `sb:7` then a text reply → `PUT {status:"todo", note:<reply>}` then `POST …/7/start`.
  - `/task <employee-id> <title>` → `POST …/board/tasks {owner, title, review:true}` then start; unknown id → reply listing the employee ids.
- [ ] **Step 2:** `npm run build && node scripts/test-telegram.mjs` → FAIL.
- [ ] **Step 3: Implement.** `api.ts`: `fetch` wrappers; Telegram `getUpdates` long poll (`timeout=50`), `sendMessage`, `editMessageText`, `answerCallbackQuery`, inline keyboard. `bot.ts` main loop: poll updates → `handleUpdate`; every 30 s diff `GET …/board` against the last snapshot and send `reviewCard` for tasks newly in `review` and `problemCard` for tasks newly `blocked`; send reports at `REPORT_MORNING` / `REPORT_EVENING` once per day (remember the date sent). Arabic texts live in `format.ts` (the bot has one reader).
- [ ] **Step 4:** Run → ok; add to `npm test`.
- [ ] **Step 5:** Commit `feat: Telegram bot for daily follow-up and approvals`.

---

### Task 6: Arabic interface

**Files:**
- Create: `locales/ar.json`
- Modify: `web/shared.js` (set `document.documentElement.dir = "rtl"` and `lang = "ar"` when the locale is `ar`), `web/style.css` (only the rules that break under RTL)

- [ ] **Step 1:** `node scripts/check-locales.mjs` with `ar.json` copied from `en.json` → passes (same keys).
- [ ] **Step 2:** Translate every value to Egyptian-friendly Modern Standard Arabic, keeping `{placeholders}` exactly; run `check-locales` again → passes.
- [ ] **Step 3:** Add the RTL switch; open the office with `PUT /api/locale {"locale":"ar"}`, check the office, board, chat and hire pages render right-to-left with no clipped text; fix only CSS that breaks.
- [ ] **Step 4:** Commit `feat: Arabic locale and RTL layout`.

---

### Task 7: Always on, trial employee, how-to

**Files:**
- Create: `deploy/com.doublebusiness.agency.plist`, `scripts/install-launchd.sh`, `templates/agency/daily-summary/agent.md`, `docs/AGENCY.md`

- [ ] **Step 1:** Plist: two programs are needed, so two plists from one template — `…agency.office` runs `node bin/pixel-office.js`, `…agency.bot` runs `node dist/telegram/bot.js` with the env from `~/.pixel-agency.env`; both `RunAtLoad` and `KeepAlive`, logs in `~/Library/Logs/pixel-agency/`.
- [ ] **Step 2:** `install-launchd.sh`: builds, writes the plists to `~/Library/LaunchAgents/`, `launchctl bootstrap gui/$UID …`; re-running replaces them. Verify: `launchctl print gui/$UID/com.doublebusiness.agency.office` shows `state = running`.
- [ ] **Step 3:** Trial employee `daily-summary` (`model: claude-sonnet-5-5`, `fallbackModel` = a Codex model): reads the office activity of the last 24 h and writes a short Arabic note to the board. Schedule `daily 08:30` with `review: false` (it only writes a note).
- [ ] **Step 4:** `docs/AGENCY.md` in Arabic: install, `claude auth login`, `codex login`, creating the Telegram bot with BotFather, finding the chat id, the env file, adding a schedule, the Codex terms answer from Task 0.
- [ ] **Step 5:** End-to-end on the Mac: the trial task runs at its time, the morning report arrives on Telegram, a task created with `/task` reaches review and is approved from Telegram.
- [ ] **Step 6:** Commit `feat: launchd setup, trial employee and Arabic guide`.

---

## Not in this plan

- Claude through `claude -p` instead of the Agent SDK (spec, change 4) is a reserve option for a terms change. The engine switch in Task 2 already goes through `activeModel`/`engine`, so a `claude-cli` engine can be added later in its own plan without touching this work.
- The HR department and the other departments each get their own plan after this one.
