# Virtual Agency — Phase 2 (HR + Phase 1 fixes) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the gaps the Phase 1 review found, then add the HR department: an HR employee who proposes hires, instruction changes and retirements from the team's real workload, and Ahmed approves each proposal from Telegram before anything changes.

**Architecture:** Same fork, branch `agency-phase2` off `agency`. Proposals are data (`hr.json` per office) managed by a pure module `src/server/hr.ts`; HR-only office tools create them; applying one reuses the office's existing hire / edit / fire code, extracted from the REST handlers into functions. The Telegram bot gets a second card type for proposals.

**Tech Stack:** unchanged from Phase 1 (Node ≥ 20, TypeScript, Express 5, `node:assert` scripts against `dist/`, Telegram Bot API via `fetch`).

**Spec:** "تصميم الإيجنسي الافتراضية — المرحلة 1: المحرك والمكتب", section "قسم HR: التعيين حسب الاحتياج" — https://claude.ai/artifact/L86MeKSy5wW2YjA4Cx26CG

## Global Constraints

- Every Phase 1 constraint still holds (local only, subscriptions only, `review: true` for anything leaving the office, no new runtime dependencies, Telegram answers only `TELEGRAM_CHAT_ID`, Arabic strings through `locales/` except bot texts in `src/telegram/format.ts`).
- HR proposes; only Ahmed applies. No code path lets an employee approve a proposal, its own or anyone's.
- A hire proposed by HR may carry `permissionMode` `default`, `plan` or `acceptEdits` only — never `bypassPermissions` — and never integrations, Chrome, `manager` or `hr`.
- Headcount cap: `settings.maxEmployees`, default `12`. A hire that would pass it is refused at proposal time and again at approval time.
- Every employee without its own `fallbackModel` falls back to the first active model of the other engine (Claude ↔ Codex).

## Review Focus

1. Ahmed approves a hire after the cap was reached by a hire made in the UI meanwhile → approval refused with a clear message, nothing created.
2. HR proposes retiring the employee who currently runs a task → on approval the task is blocked with the existing "owner left" note, not lost.
3. The same proposal approved twice (Telegram button pressed twice, or Telegram + REST) → second call answers "already decided", no second employee.
4. HR proposes a hire whose prompt asks for `bypassPermissions` or integrations in text → the created employee still has `default` permissions and no integrations (fields are set by code, not by the prompt).
5. A Claude usage limit that surfaces as a thrown SDK error instead of an error result → the task still switches or parks (Phase 1 only handled the result path).

Lines 1–4 are tested in Tasks 6–7; line 5 in Task 2.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `src/server/fallback.ts` (modify) | `defaultFallback`; per-engine availability for the wait time |
| `src/server/employee.ts` (modify) | Default fallback; usage-limit handling on the thrown-error path; `department`, `hr` config |
| `src/telegram/bot.ts`, `src/telegram/format.ts` (modify) | No double card after a reject; `H:MM` report times; proposal cards and buttons |
| `src/server/hr.ts` (new) | Pure: proposal types and validation, `teamStats` |
| `src/server/office-tools.ts` (modify) | HR-only tools `team_stats`, `propose_hire`, `propose_change`, `list_proposals` |
| `src/server/index.ts` (modify) | Extract `hireEmployee`, `editEmployee`, `fireEmployee`; `hr.json`; `/hr/proposals` routes |
| `src/server/agents.ts` (modify) | `department`, `hr` in the agent file |
| `templates/agency/hr/agent.md` (new), `docs/AGENCY.md` (modify) | The HR employee and how to use it |
| `scripts/test-hr.mjs` (new), `scripts/test-fallback.mjs`, `scripts/test-telegram.mjs` (extend) | Tests |

---

### Task 1: Default fallback model

Review finding: hires from the UI and the existing employees have no `fallbackModel`, so a used-up plan parks every task instead of switching, against the spec ("Claude first, Codex fallback by default").

**Files:** Modify `src/server/fallback.ts`, `src/server/employee.ts` (`onUsageLimit`); Test `scripts/test-fallback.mjs`

**Interfaces:**
- Produces: `defaultFallback(primary: string, models: Array<{ id: string; provider: string }>): string | undefined` — first model whose provider is the other engine (`claude` ↔ `codex`); `undefined` for other engines or when none is active.
- `onUsageLimit` passes `fallback: this.cfg.fallbackModel ?? defaultFallback(primary, activeModels())`.

- [ ] **Step 1: Failing tests:** `defaultFallback("claude-opus-5-5", [{id:"claude-sonnet-5-5",provider:"claude"},{id:"gpt-5.6",provider:"codex"}]) === "gpt-5.6"`; reversed for a Codex primary; `undefined` for `[]` and for a Gemini primary. Plus the engine case from Phase 1's test with `fallbackModel` removed from the employee and the fake Gemini replaced by a fake second engine listed as active → task switches.
- [ ] **Step 2:** Run `npm run build && node scripts/test-fallback.mjs` → FAIL.
- [ ] **Step 3:** Implement; run → ok.
- [ ] **Step 4:** Commit `fix: default fallback to the other engine when an employee names none`.

---

### Task 2: Usage limit on the thrown-error path

Review finding: `consume()`'s `catch` sends errors to `retryLater` and then shows them; a limit reported as a thrown SDK error never reaches `onUsageLimit`. Phase 1's tests only exercise Codex/Gemini (result path).

**Files:** Modify `src/server/employee.ts` (`consume` catch); Test `scripts/test-fallback.mjs`

**Interfaces:**
- Consumes: `onUsageLimit(key, detail): boolean` (Phase 1).

- [ ] **Step 1: Failing test:** make the fake Codex exit with code 1 and print `You've hit your usage limit` on stderr only (the thrown-error shape of `runCodexTurn`); with a fallback available assert the task switches (`switches === 1`); with none, assert it parks (`limitWaitUntil` set, status `blocked`).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** In the `catch`, before `retryLater`: `if (taskOf(key) !== undefined && isUsageLimit(msg) && this.onUsageLimit(key, msg)) return;` and when `onUsageLimit` parked the task, skip the generic error push. Apply the same check where the Codex/Gemini runners turn a failed process into `endTurn` if the stderr text is not already passed as `detail`.
- [ ] **Step 4:** Run `test-fallback.mjs` and `test-retry.mjs` → ok.
- [ ] **Step 5:** Manual check on the Mac, recorded in `docs/AGENCY.md`: the exact text Claude shows when a plan runs out (from a real limit or the `rate_limit_event` with `status: "rejected"` in the office log) matches `isUsageLimit`; add it to the test list.
- [ ] **Step 6:** Commit `fix: plan limits reported as thrown errors switch or park the task`.

---

### Task 3: Phase 1 small fixes

**Files:** Modify `src/server/fallback.ts`, `src/telegram/bot.ts`; Tests `scripts/test-fallback.mjs`, `scripts/test-telegram.mjs`

- [ ] **Step 1: Wait time per engine.** Failing test: Codex 5-hour window full until `now+1h` and Codex weekly full until `now+50h`, Claude full until `now+3h` → `decideFallback` waits until `now+3h` (Codex is not usable at `now+1h`). Implement: an engine is free at the latest `resetsAt` of its full windows; wait until the earliest such time among the primary's and fallback's engines.
- [ ] **Step 2: No double card on reject.** Failing test: after `rj:7`, the next board diff that sees #7 `blocked` sends nothing. Implement: `handleUpdate` records `state.quiet: Set<number>` for tasks it just changed; `watch` skips and clears them.
- [ ] **Step 3: Report times.** Failing test: `REPORT_MORNING="9:00"` is treated as `09:00`. Implement a `normHHMM` used for both env values.
- [ ] **Step 4:** Run tests → ok. Commit `fix: wait for a usable engine, quiet reject, padded report times`.

---

### Task 4: Departments and the HR flag on employees

**Files:** Modify `src/server/employee.ts` (`EmployeeConfig`), `src/server/agents.ts` (`loadEmployee`, `writeAgentFile`, `createEmployeeDir` input), `src/telegram/format.ts` (`morningReport` groups by department); Test `scripts/test-hr.mjs`

**Interfaces:**
- Produces: `EmployeeConfig.department?: string` (agent file `department:`), `EmployeeConfig.hr?: boolean` (agent file `hr: true`, only one per office: setting it on one clears it on others, the same way `manager` works in `PUT /employees/:id`). `publicInfo(e)` includes both, so the bot can group.
- Departments in use: `الإدارة`, `HR`, `المحتوى`, `الردود`, `الإعلانات`, `السيلز` (free text; these are the spec's names).

- [ ] **Step 1: Failing test:** write an agent file with `department: المحتوى` and `hr: true`, load it, write it back → both survive the round trip; `morningReport` with two departments prints a heading per department.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → ok.
- [ ] **Step 5:** Commit `feat: department and HR flag on employees`.

---

### Task 5: Team stats and proposals (pure)

**Files:** Create `src/server/hr.ts`; Test `scripts/test-hr.mjs`

**Interfaces:**
- Produces:
  - `interface MemberStats { id: string; name: string; department?: string; done: number; review: number; blocked: number; open: number; limitParks: number; lastActive: number }`
  - `teamStats(tasks: Task[], members: Array<{ id: string; name: string; department?: string; lastActivity: number }>, now: number, days = 7): { members: MemberStats[]; unowned: number }` — counts tasks updated within `days`; `open` = `todo` + `doing`; `limitParks` = tasks with a `server.fallback.waiting` note in the window; `unowned` = open tasks whose owner is not a member.
  - `type ProposalKind = "hire" | "edit" | "retire"`
  - `interface Proposal { id: number; kind: ProposalKind; by: string; reason: string; status: "pending" | "approved" | "rejected"; created: number; decided?: number; result?: string; hire?: HireSpec; target?: string; prompt?: string }`
  - `interface HireSpec { name: string; role: string; department: string; prompt: string; model?: string; fallbackModel?: string; permissionMode: "default" | "plan" | "acceptEdits" }`
  - `validateProposal(p: unknown, ctx: { employeeIds: string[]; headcount: number; max: number; pending: Proposal[] }): { ok: true; value: Omit<Proposal, "id" | "status" | "created"> } | { ok: false; error: string }` — refuses: missing `reason`; hire without name/role/department/prompt; `permissionMode` outside the three (Review Focus 4: any other value → refused, never coerced up); hire when `headcount + pendingHires >= max`; a pending hire with the same `role`; edit/retire whose `target` is unknown or is the HR employee itself.

- [ ] **Step 1: Failing tests** for `teamStats` (fixed tasks over 10 days: only the last 7 count; an unknown owner counts in `unowned`) and for each `validateProposal` refusal above plus one valid case of each kind.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → ok; add `node scripts/test-hr.mjs` to `npm test`.
- [ ] **Step 5:** Commit `feat: team stats and HR proposal validation`.

---

### Task 6: Proposals in the office — store, tools, apply

**Files:** Modify `src/server/index.ts`, `src/server/office-tools.ts`, `src/server/config.ts` (`maxEmployees`), `locales/{en,tr,ar}.json`; Test `scripts/test-hr.mjs` (office harness part)

**Interfaces:**
- Consumes: Task 5 exports; existing hire / edit / fire code.
- Produces:
  - In `index.ts`, the bodies of `POST /employees`, `PUT /employees/:id` (prompt part) and `DELETE /employees/:id` move into `hireEmployee(o, input, by: string): Employee`, `editEmployee(o, e, patch: { prompt?: string }, by: string): Promise<void>`, `fireEmployee(o, e, by: string): Promise<{ archived: string | null }>`; the routes call them with `by = "user"`, unchanged behaviour.
  - `hr.json` per office: `{ next: number; proposals: Proposal[] }` via `readJsonSafe` / `writeJsonAtomicSync`.
  - `Colleagues` gains `propose(by: Employee, p: unknown): { ok: true; id: number } | { ok: false; error: string }`, `proposals(status?: Proposal["status"]): Proposal[]`, `stats(days: number): ReturnType<typeof teamStats>`.
  - HR-only office tools (refuse with `server.hr.hrOnly` unless `self.cfg.hr`): `team_stats({ days? })`, `propose_hire({ name, role, department, prompt, reason, model?, fallback_model?, permission_mode? })`, `propose_change({ employee, kind: "edit" | "retire", reason, prompt? })`, `list_proposals({ status? })`. Added to `OFFICE_TOOLS`.
  - Routes: `GET /hr/proposals?status=`, `POST /hr/proposals/:id/approve`, `POST /hr/proposals/:id/reject` (body `{ note? }`). Approve applies the proposal: hire → `hireEmployee` with fields from `HireSpec` only (no integrations, no chrome, no manager/hr); edit → `editEmployee`; retire → `fireEmployee`. Stores `decided`, `result`; logs an office event `hr_decided`.
  - Every new pending proposal emits a board `change` broadcast so the UI and the bot see it.

- [ ] **Step 1: Failing tests** (office harness, fake engines as in `test-retry.mjs`): an HR employee calls `propose_hire` through `officeToolDefs` → `GET /hr/proposals` shows it pending; a non-HR employee calling it gets the refusal; `POST …/approve` creates the employee with `permissionMode` `default` and `department` set, writes `hired` event; Review Focus 3: a second approve answers 409 `already decided` and the employee count is unchanged; Review Focus 1: cap reached between proposal and approval (hire one more via `POST /employees`) → approve answers 409 with the cap message, nothing created; Review Focus 2: approve a `retire` for an employee with a `doing` task → task `blocked` with the "owner left" note.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Extract the three functions first and run the full `npm test` (no behaviour change), then add the store, tools and routes.
- [ ] **Step 4:** Run `npm test` → all ok.
- [ ] **Step 5:** Commit `feat: HR proposals — tools, approval routes, applied through the office's own hire/edit/fire`.

---

### Task 7: Proposals on Telegram

**Files:** Modify `src/telegram/format.ts`, `src/telegram/api.ts`, `src/telegram/bot.ts`; Test `scripts/test-telegram.mjs`

**Interfaces:**
- Consumes: Task 6 routes.
- Produces: `OfficeClient.proposals(status?)`, `.approveProposal(id)`, `.rejectProposal(id, note?)`; `proposalCard(p: Proposal, names: Member[]): { text: string; buttons: Button[] }` with callback data `ha:<id>` (approve) and `hx:<id>` (reject); `parseCallback` accepts both prefixes.
  - Card text in Arabic: kind, who it is for, role/department or target employee, HR's reason, and for a hire the first 400 characters of the prompt.

- [ ] **Step 1: Failing tests:** `proposalCard` for each kind has exactly the two buttons; `ha:3` on a pending proposal → `approveProposal(3)` and the message is edited to the result; `ha:3` on an already decided one → `ALREADY_CLOSED`, no call (Review Focus 3); the board watcher sends a card once for each newly pending proposal; a press from another chat → nothing (Phase 1 guard still holds).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → ok.
- [ ] **Step 5:** Commit `feat: HR proposals on Telegram`.

---

### Task 8: The HR employee

**Files:** Create `templates/agency/hr/agent.md`; Modify `docs/AGENCY.md`

- [ ] **Step 1:** `templates/agency/hr/agent.md`: `name: الموارد البشرية`, `role: التعيين وتقييم الأداء`, `department: HR`, `hr: true`, `model: claude-sonnet-5-5`, no `fallbackModel` (Task 1 default). Instructions in Arabic: when Ahmed or a colleague asks for a role, or `team_stats` shows open work piling on one person or `unowned` tasks, write a full job description and call `propose_hire`; once a week call `team_stats` and propose `edit` for an employee whose tasks keep getting blocked or sent back, `retire` for one idle all week; never propose more than one hire per role; explain every proposal in `reason` with the numbers from `team_stats`.
- [ ] **Step 2:** Schedule in `docs/AGENCY.md` (added with `PUT /schedules`): `weekly sun 10:00`, owner `hr`, title "مراجعة أداء الفريق الأسبوعية", `review: false`.
- [ ] **Step 3:** `docs/AGENCY.md`: how to install the HR employee (copy the template to `~/.pixel-office/employees/hr/`), how a proposal reaches Telegram, what approve/reject do, the headcount cap and how to change `maxEmployees`.
- [ ] **Step 4:** End to end on the Mac: send `/task hr نحتاج كاتب محتوى عربي للسوشيال` → a hire proposal arrives on Telegram → approve → the new employee has a desk in the office with `department: المحتوى`.
- [ ] **Step 5:** Commit `feat: HR employee template and guide`.
