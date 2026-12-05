# Virtual Agency — Phase 3 (Founder) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The office builds its own team. One founder employee reads the company goal, designs the team (departments, roles, instructions, models, tools, recurring work) and hires, changes and retires employees over time; every change is applied only after Ahmed approves it on Telegram. The code defines no roles or departments.

**Architecture:** Builds on `agency` as it is now (Phase 1 + Phase 2 HR: `hr.ts` proposals hire/edit/retire, founder-like tools, `/hr/proposals` routes, Telegram proposal cards, extracted `hireEmployee`/`editEmployee`/`fireEmployee`). This phase first removes the content and inbox work (the old Phase 3 and 4 plans, cancelled by Ahmed on 2026-12-05), then generalises HR into the founder: a capability catalogue, team proposals in groups, recurring work and tools inside a hire, the company goal, and appointing the manager.

**Tech Stack:** unchanged (Node ≥ 20, TypeScript, Express 5, `node:assert` scripts against `dist/`, Telegram Bot API via `fetch`).

**Spec:** "تصميم الإيجنسي الافتراضية", sections "المبدأ" and "المرحلة 2: المؤسِّس" — https://claude.ai/artifact/L86MeKSy5wW2YjA4Cx26CG

## Global Constraints

- Every Phase 1–2 constraint still holds (founder proposes, only Ahmed applies; `permissionMode` `default` | `plan` | `acceptEdits` only; headcount cap `settings.maxEmployees`, default 12).
- No role, department or employee is hard-coded. The only employee template the code ships is the founder (`daily-summary` stays as an example file, not installed).
- Every capability on a proposed employee comes from the catalogue, is `available`, and is shown by its Arabic title on the approval card.
- The `hr` flag, `hr.ts` names and `/hr/*` routes are renamed to `founder`, `org.ts` and `/org/*`. An agent file that still says `hr: true` is read as `founder: true` (one-way migration, written back as `founder: true`).

## Review Focus

1. A group approve where the cap is reached halfway (hire 3 of 4) → hires 1–3 are applied, 4 is refused with the cap message and stays pending; the answer lists both.
2. A hire asks for a capability that was available at proposal time but its integration was disconnected before approval → that proposal is refused at approval, nothing created.
3. Retiring an employee who owns schedules → the schedules are disabled, not left creating tasks for nobody.
4. Two `PUT /company/goal` in a row while the founder still works on the first → one open "review the team" task, its detail replaced, not two tasks.
5. An old agent file with `hr: true` and a second employee marked `founder: true` → one founder after load (the explicit `founder` wins), and a log line names the other.

Tests: lines 1–2 in Task 4, 3 in Task 4, 4 in Task 4, 5 in Task 2.

---

## File Structure

| File | Responsibility |
| --- | --- |
| content/inbox files listed in Task 1 (delete) | Old Phase 3–4 work, cancelled |
| `src/server/capabilities.ts` (new) | The catalogue and how capabilities apply to an employee config |
| `src/server/hr.ts` → `src/server/org.ts` (rename + extend) | Proposals with groups, capabilities, schedules, `appoint_manager`; team stats |
| `src/server/agents.ts`, `src/server/employee.ts` (modify) | `founder` and `capabilities` fields; `hr` migration |
| `src/server/office-tools.ts`, `src/server/index.ts` (modify) | Founder tools, goal, group approve, `/org/*` routes |
| `src/telegram/format.ts`, `api.ts`, `bot.ts` (modify) | Team card, `/goal` |
| `templates/agency/founder/agent.md` (new, replaces `templates/agency/hr/`), `docs/AGENCY.md` (modify) | The founder and the guide |
| `scripts/test-hr.mjs` → `scripts/test-org.mjs`, `scripts/test-telegram.mjs` (extend) | Tests |

---

### Task 1: Remove the cancelled content and inbox work

The old Phase 3 (content department) and Phase 4 (replies and monitoring) hard-coded roles and role-gated tools. Ahmed cancelled both on 2026-12-05. Remove whatever of them reached the code, on every branch that will be merged into `agency`.

**Files (delete if present; check `git log --all --stat` for anything else those plans created):**
- `src/server/content.ts`, `src/server/inbox.ts`, `src/server/metrics.ts`
- `src/server/meta.ts` — delete it too; Phase 4 rebuilds a Meta client as role-free capabilities
- `templates/agency/content/`, `templates/agency/replies/`, `templates/agency/brand/`
- `scripts/test-content.mjs`, `scripts/test-meta.mjs`, `scripts/test-inbox.mjs`, `scripts/test-metrics.mjs` and their lines in `package.json` `test`; `"meta:check"` script
- `docs/plans/2026-12-05-agency-phase3-content.md`, `docs/plans/2026-12-05-agency-phase4-inbox-monitoring.md`
- In `src/server/index.ts`: `content.json` / `inbox.json` / `metrics.json` stores, `/content/*`, `/inbox/*`, `/metrics/*` routes, their tick steps
- In `src/server/office-tools.ts`: `list_posts`, `create_post`, `edit_post`, `submit_post`, `mark_published`, `report_publish_problem`, `list_threads`, `draft_reply`, `skip_thread`, `flag_lead`, `get_metrics` and the department checks that gate them
- In `src/server/agents.ts` / `employee.ts`: the `publisher` and `responder` flags
- In `src/telegram/*`: post cards (`pa`/`pr`/`ps`), reply cards (`rs`/`re`/`rk`), weekly report, `sendPhotos` if nothing else uses it
- In `docs/AGENCY.md` and `locales/*.json`: their sections and keys

- [ ] **Step 1:** `git grep -n -E "content\.json|inbox\.json|metrics\.json|publisher|responder|create_post|draft_reply|meta:check"` → list every hit.
- [ ] **Step 2:** Remove them; `node scripts/check-locales.mjs` → ok (keys removed from all three files).
- [ ] **Step 3:** `npm run build && npm test` → all remaining tests pass; the grep of Step 1 finds nothing.
- [ ] **Step 4:** Commit `revert: remove the cancelled content and inbox departments`.

---

### Task 2: Founder fields and the capability catalogue

**Files:** Create `src/server/capabilities.ts`; Modify `src/server/employee.ts` (`EmployeeConfig`), `src/server/agents.ts`, every `cfg.hr` reader; Test `scripts/test-org.mjs` (renamed from `test-hr.mjs`)

**Interfaces:**
- Produces:
  - `EmployeeConfig.founder?: boolean` (replaces `hr`), `.capabilities?: string[]`; agent file keys `founder: true`, `capabilities: a, b`; `hr: true` read as `founder` (Review Focus 5: explicit `founder` wins, extra founders are cleared with a log line).
  - `interface Capability { id: string; title: string; description: string; external: boolean; available: boolean; why?: string }`
  - `listCapabilities(ctx: { integrations: Array<{ id: string; name: string; connected: boolean; writes: boolean }>; extra?: Capability[] }): Capability[]` — built-in `chrome` (external, "يتحكم في Chrome بتاع أحمد"); one `integration:<id>` per Integration Market entry (`available` = connected, `external` = the entry writes); `extra` is how Phase 4 adds its own.
  - `applyCapabilities(cfg: EmployeeConfig, ids: string[]): EmployeeConfig` — sets `chrome`, `integrations`, `capabilities`; unknown id throws `unknown capability <id>`.

- [ ] **Step 1: Failing tests:** `hr: true` loads as `founder` and writes back as `founder: true`; two founders → one; disconnected integration listed with `available: false`; `applyCapabilities` sets chrome + integrations; unknown id throws.
- [ ] **Step 2:** `npm run build && node scripts/test-org.mjs` → FAIL. **Step 3:** Implement (rename `hr` everywhere, keep behaviour). **Step 4:** `npm test` → ok.
- [ ] **Step 5:** Commit `feat: founder flag and capability catalogue`.

---

### Task 3: Proposals with teams, capabilities and recurring work

**Files:** Rename `src/server/hr.ts` → `src/server/org.ts`; Modify it; Test `scripts/test-org.mjs`

**Interfaces:**
- Consumes: Task 2; Phase 1 `parseWhen`.
- Produces (changes to the existing types):
  - `HireSpec` gains `capabilities: string[]` and `schedules: Array<{ when: string; title: string; detail: string; review: boolean }>`.
  - `ProposalKind` gains `"appoint_manager"`; `Proposal` gains `group?: number` and `change?: Partial<Pick<HireSpec, "role" | "department" | "prompt" | "model" | "fallbackModel" | "capabilities" | "schedules">>` (replaces the bare `prompt` of an edit).
  - `validateProposal(p, ctx)` — `ctx` gains `capabilities: Capability[]` and `founderId` (replaces `hrId`); new refusals: unknown or unavailable capability, a schedule failing `parseWhen`, appoint of an unknown employee or of the founder.

- [ ] **Step 1: Failing tests:** each new refusal; a valid hire with two capabilities and a schedule; a valid edit changing only capabilities; a valid appoint.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → ok.
- [ ] **Step 5:** Commit `feat: team proposals carry tools and recurring work`.

---

### Task 4: Goal, team proposals and applying them

**Files:** Modify `src/server/index.ts`, `src/server/office-tools.ts`, `locales/{en,tr,ar}.json`; Test `scripts/test-org.mjs` (harness part)

**Interfaces:**
- Consumes: Tasks 2–3; existing `hireEmployee`, `editEmployee`, `fireEmployee`, schedules store.
- Produces:
  - Routes renamed `/hr/proposals*` → `/org/proposals*` (old paths answer 308 to the new ones for one release); new `POST /org/groups/:group/approve` — approves the group's pending proposals in id order, re-validating each; a refusal stops only that proposal (Review Focus 1); answers `{ applied: number[]; refused: Array<{ id: number; error: string }> }`.
  - Applying: hire → `hireEmployee` + `applyCapabilities` + its schedules added to the schedules store; edit → `editEmployee` with `change` (+ capabilities; its schedules replace that owner's); retire → `fireEmployee` + that owner's schedules `enabled: false` (Review Focus 3); appoint → the existing one-manager switch. Re-validation at approval checks capabilities are still available (Review Focus 2).
  - `company/goal.md` in the office cwd; `GET /company/goal`, `PUT /company/goal {text}` — writes the file, then creates or updates one open founder task "الهدف اتغير: راجع الهيكل" with the goal as detail, and launches it (Review Focus 4).
  - Founder tools (renamed from the HR ones, founder-only): `read_goal()`, `list_capabilities()`, `team_stats({ days? })`, `propose_team({ reason, hires: HireSpec[] })` (one `hire` proposal per item, sharing a new `group`), `propose_hire`, `propose_change({ employee, reason, change })`, `propose_retire({ employee, reason })`, `propose_manager({ employee, reason })`, `list_proposals({ status? })`.

- [ ] **Step 1: Failing tests:** goal set twice → one founder task with the second text; `propose_team` with 4 hires and cap room for 3 → group approve gives `applied` 3, `refused` 1; hire with `integration:canva` → employee has it; disconnect canva before approve → refused; retire an owner of 2 schedules → both disabled; appoint → that employee is manager and the previous one is not; a non-founder calling `propose_team` is refused.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** `npm test` → ok.
- [ ] **Step 5:** Commit `feat: company goal and founder team proposals`.

---

### Task 5: Team card and `/goal` on Telegram

**Files:** Modify `src/telegram/format.ts`, `src/telegram/api.ts`, `src/telegram/bot.ts`; Test `scripts/test-telegram.mjs`

**Interfaces:**
- Consumes: Task 4 routes.
- Produces:
  - `OfficeClient` methods move to `/org/*`; add `.approveGroup(group)`, `.goal()`, `.setGoal(text)`.
  - `teamCard(group: Proposal[], caps: Capability[]): { text: string; buttons: Button[] }` — the founder's reason, then per hire: number, name, role, department, model, capabilities by Arabic title, schedules in words ("كل خميس 11:00 — …"); buttons `ga:<group>` (approve all) and `gr:<group>` (reject all; next text is the note to the founder). The single-proposal cards (`oa:<id>` / `or:<id>`, renamed from the HR prefixes) still come for each hire so one can be dropped.
  - `proposalCard` shows edit (before → after for changed fields), retire, appoint.
  - `/goal <text>` → `setGoal`; `/goal` alone → the current goal.
  - Group approve answer → one message: applied names, refused with reasons.

- [ ] **Step 1: Failing tests:** team card lists every hire with capability titles and schedules; `ga:4` → `approveGroup(4)` and the reply lists applied/refused; `/goal …` → `setGoal`; `/goal` → shows it; another chat → nothing.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → ok.
- [ ] **Step 5:** Commit `feat: team cards and the company goal on Telegram`.

---

### Task 6: The founder

**Files:** Create `templates/agency/founder/agent.md`; Delete `templates/agency/hr/`; Modify `docs/AGENCY.md`, `scripts/install-launchd.sh`

- [ ] **Step 1:** `templates/agency/founder/agent.md`: `name: المؤسِّس`, `role: يصمم الفريق ويتابعه`, `department: الإدارة`, `founder: true`, `model: claude-opus-5-5`, default fallback. Instructions (Arabic): read the goal and `list_capabilities`; design the smallest team that reaches the goal; for each hire write a complete prompt (what they own, how they work, which tools and when, what needs Ahmed's approval, how they hand work to colleagues), pick the model by how hard the work is, give only the capabilities the role needs, add recurring schedules; send with `propose_team` and a clear reason; never propose an unavailable capability — name the missing setup in the reason; propose a manager once the team has more than 3 people; every Sunday read `team_stats` and propose changes only with numbers behind them; after a rejection, read the note and send a revised proposal.
- [ ] **Step 2:** Founder schedule `weekly sun 10:00`, "مراجعة أداء الفريق الأسبوعية", `review: false`.
- [ ] **Step 3:** `install-launchd.sh`: on an office with no employees, copy the founder template in before starting.
- [ ] **Step 4:** `docs/AGENCY.md`: start with only the founder, `/goal`, team cards, the cap, changing the goal later; remove the HR section.
- [ ] **Step 5:** End to end on the Mac: empty office → founder appears → `/goal` → team card on Telegram → approve all → employees at their desks, their schedules on the board.
- [ ] **Step 6:** Commit `feat: the founder replaces HR`.
