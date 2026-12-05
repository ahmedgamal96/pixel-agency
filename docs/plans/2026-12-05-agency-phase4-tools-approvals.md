# Virtual Agency — Phase 4 (Tools and the Approval Gate) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the office role-free tools the founder can hand to any employee — publish to Facebook/Instagram, read and answer Messenger/Instagram messages and comments, read performance numbers — and one approval gate: every tool that acts outside the office turns into a request that Ahmed approves on Telegram, and the office's code carries it out and tells the employee the result.

**Architecture:** Builds on Phase 3 (founder, `capabilities.ts` with its `extra` hook, capabilities on employees). A pure module `src/server/approvals.ts` holds the request model; the office keeps `actions.json`, runs approved requests through a handler registry, and reports back with `Employee.sendWhenFree`. Meta access is one client (`src/server/meta.ts`, plain `fetch`, token held by the office only) behind three capabilities: `meta.publish`, `meta.inbox`, `meta.insights`. Tools appear for an employee only if the employee holds the capability; which employee gets what is the founder's call, approved by Ahmed.

**Tech Stack:** unchanged (Node ≥ 20, TypeScript, Express 5, `node:assert` scripts against `dist/`, Telegram Bot API, Meta Graph API v21+ via `fetch`).

**Spec:** "تصميم الإيجنسي الافتراضية", section "المرحلة 4: الأدوات وبوابة الموافقة" — https://claude.ai/artifact/L86MeKSy5wW2YjA4Cx26CG

## Global Constraints

- Every Phase 1–3 constraint still holds. No role names in this phase's code: tools are gated by capability only.
- An action outside the office (publish, send, reply) runs only after Ahmed approved that exact request; employees have no tool that acts directly.
- The Meta token lives only in `~/.pixel-office/meta.json` (mode `600`; `pageId`, `igUserId`, `pageToken`, `graphVersion`). No tool result, log, event, note, chat line, Telegram message or REST response contains it; Graph errors are passed on with the token stripped.
- Messenger/Instagram DMs are sent only while `now - lastCustomerAt < 24 h`, with `messaging_type: "RESPONSE"`.
- Meta capabilities are `available` only when `meta.json` loads; the founder sees the missing setup as the `why`.
- Browser actions cannot be gated by code: `request_approval` is the tool for them, and the guide says so.

## Review Focus

1. An action approved twice (Telegram twice, or Telegram + REST) → runs once; the second answer is "already decided".
2. A scheduled publish approved after its time → runs on the next tick, once.
3. The office stops while a publish runs (Facebook done, Instagram not) → after restart Facebook is not posted again; Instagram is retried (max 3 tries, 10 min apart).
4. A reply approved after the customer wrote again, or after the 24-hour window closed → not sent; the employee is told why (stale / expired) and the card says so.
5. An employee without the capability calls `meta_publish` (the tool list is cached in a running session) → refused, nothing queued.

Tests: line 1 in Task 3, 2–3 in Task 5, 4 in Task 6, 5 in Task 3.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `src/server/approvals.ts` (new) | Pure: request type, statuses, allowed moves, what is due |
| `src/server/index.ts` (modify) | `actions.json`, handler registry, execute on approval or when due, report back, `/actions` routes, tick |
| `src/server/office-tools.ts` (modify) | `request_approval`, `list_my_requests`; capability-gated Meta tools |
| `src/server/meta.ts` (new) | Meta Graph client: publish, conversations/comments, send, insights, `strip`, `--check` |
| `src/server/inbox.ts` (new) | Pure: threads, dedupe, stale, window |
| `src/server/capabilities.ts` (modify) | `meta.publish`, `meta.inbox`, `meta.insights` through `extra` |
| `src/telegram/format.ts`, `api.ts`, `bot.ts` (modify) | Generic request card with images; results |
| `docs/AGENCY.md`, `templates/agency/founder/agent.md` (modify) | Meta setup; the founder learns the gate |
| `scripts/test-approvals.mjs`, `scripts/test-meta.mjs`, `scripts/test-inbox.mjs` (new), `scripts/test-telegram.mjs` (extend) | Tests |

---

### Task 1: Meta setup and check (Ahmed + a command)

**Files:** Create `src/server/meta.ts` (config + check only); Modify `docs/AGENCY.md`, `package.json` (`"meta:check": "node dist/server/meta.js --check"`)

**Interfaces:**
- Produces: `interface MetaConfig { pageId: string; igUserId?: string; pageToken: string; graphVersion: string }`; `loadMetaConfig(file = ~/.pixel-office/meta.json): MetaConfig | null` (warns once if the mode is wider than `600`); `strip(cfg, s: string): string`.

- [ ] **Step 1:** Guide (Arabic): Meta app (Business type) in the Business Manager that owns the page; products Instagram Graph API + Facebook Login for Business; permissions `pages_manage_posts`, `pages_read_engagement`, `pages_messaging`, `pages_read_user_content`, `pages_manage_engagement`, `read_insights`, `instagram_basic`, `instagram_content_publish`, `instagram_manage_messages`, `instagram_manage_comments`, `instagram_manage_insights`, `business_management`; a System User with the page and Instagram account and a non-expiring token; "Allow access to messages" on Instagram; that messaging customers may need business verification + App Review (Advanced Access); writing `meta.json` and `chmod 600`.
- [ ] **Step 2:** `--check` prints the page name, the Instagram username, and one `ok` / Graph error (token stripped) per feature: publish (`/me/permissions`), DMs (`/{pageId}/conversations?limit=1`), Instagram DMs (`?platform=instagram`), insights (`/{pageId}/insights?metric=page_follows&period=day`).
- [ ] **Step 3:** Test in `scripts/test-meta.mjs` with a fake `fetch`: an error body containing the token is printed stripped. Run → ok; add to `npm test`.
- [ ] **Step 4:** Commit `feat: Meta config, setup guide and check`.

---

### Task 2: Requests (pure)

**Files:** Create `src/server/approvals.ts`; Test `scripts/test-approvals.mjs`

**Interfaces:**
- Produces:
  - `type ActionStatus = "pending" | "approved" | "rejected" | "sent_back" | "running" | "done" | "failed"`
  - `interface Action { id: number; by: string; capability: string; kind: string; summary: string; preview: { text: string; images: string[] }; payload: unknown; at?: number; status: ActionStatus; created: number; decided?: number; result?: { text: string; links: string[] }; error?: string; tries: number; progress?: Record<string, unknown> }` (`progress` = per-step results a handler stores as it goes, Review Focus 3)
  - `decide(a: Action, to: "approved" | "rejected" | "sent_back", now: number): Action | { error: "already decided" }`
  - `due(actions: Action[], now: number): Action[]` — `approved` with `at` absent or `<= now`, plus `failed` with `tries < 3` and 10 min since the last try for kinds that declare `retry: true` (passed in as a set).
  - `finish(a: Action, r: { ok: true; text: string; links: string[] } | { ok: false; error: string }, now: number): Action`

- [ ] **Step 1: Failing tests:** decide twice → `already decided`; `due` for an `at` in the past → listed once, not after `running`; retry rules; `finish` both ways.
- [ ] **Step 2:** `npm run build && node scripts/test-approvals.mjs` → FAIL. **Step 3:** Implement. **Step 4:** Run → ok; add to `npm test`.
- [ ] **Step 5:** Commit `feat: approval requests`.

---

### Task 3: The gate in the office

**Files:** Modify `src/server/index.ts`, `src/server/office-tools.ts` (`Colleagues`), `locales/{en,tr,ar}.json`; Test `scripts/test-approvals.mjs` (harness part)

**Interfaces:**
- Consumes: Task 2; Phase 3 `cfg.capabilities`.
- Produces:
  - `interface Handler { capability: string; retry: boolean; precheck?(payload: unknown, o: OfficeRt, a: Action): string | undefined; run(payload: unknown, o: OfficeRt, a: Action, save: (progress: Record<string, unknown>) => void): Promise<{ text: string; links: string[] }> }`; `registerHandler(kind: string, h: Handler)`.
  - `Colleagues.request(self: Employee, r: { capability: string; kind: string; summary: string; preview: { text: string; images: string[] }; payload: unknown; at?: number }): { ok: true; id: number } | { ok: false; error: string }` — refuses when `self.cfg.capabilities` lacks `capability` (Review Focus 5) or `kind` has no handler (`manual` excepted).
  - `actions.json` per office `{ next: number; actions: Action[] }`; broadcast `{ type: "actions", office, actions }`.
  - Routes: `GET /actions?status`, `POST /actions/:id/approve`, `POST /actions/:id/reject {note?}`, `POST /actions/:id/sendback {note}`; `GET /actions/:id/image/:n` (serves only files inside the requesting employee's cwd or the office data dir).
  - Running: approve with `at` absent/past → run now; tick runs `due`. Before `run`, `precheck`; a precheck message ends the action `failed` with that error, no retry. Status written `running` before `run` and the result after (Review Focus 1, 3).
  - Report back with `employee.sendWhenFree(text)`: approved+done → result text and links; rejected → the note; sent back → the note and "ابعت طلب جديد"; failed → the error. Kind `manual` (from `request_approval`) has no `run`: approve only tells the employee "اتوافق — كمّل".
  - Tools for every employee: `request_approval({ summary, details, images? })` → `manual` request; `list_my_requests({ status? })`.

- [ ] **Step 1: Failing tests** (harness, a fake handler kind `test.echo` on capability `test`): employee with `test` requests → pending; approve → `run` called once, employee gets the result message; approve again → 409; employee without `test` → refused, nothing stored; `request_approval` → approve → the "كمّل" message; sendback → the note reaches the employee.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** `npm test` → ok.
- [ ] **Step 5:** Commit `feat: approval gate — requests, handlers, report back`.

---

### Task 4: Requests on Telegram

**Files:** Modify `src/telegram/format.ts`, `src/telegram/api.ts`, `src/telegram/bot.ts`; Test `scripts/test-telegram.mjs`

**Interfaces:**
- Consumes: Task 3 routes.
- Produces:
  - `TelegramClient.sendPhotos(files: Array<{ data: Buffer; name: string }>, caption?: string): Promise<number[]>` (`sendPhoto` / `sendMediaGroup`, max 10).
  - `OfficeClient.actions(status?)`, `.actionImage(id, n)`, `.approveAction(id)`, `.rejectAction(id, note?)`, `.sendBackAction(id, note)`.
  - `actionCard(a: Action, employeeName: string): { text: string; buttons: Button[] }` — who asks, the capability's Arabic title, the summary, the preview text (first 1500 characters), the time if `at`; buttons `xa:<id>`, `xr:<id>`, `xs:<id>` (send back: next text is the note).
  - Watcher: a new pending action → its images (if any) then the card; `done` / `failed` → one line with the links or the error, replying to the card.

- [ ] **Step 1: Failing tests:** card text and buttons; `xa:3` → `approveAction(3)`, card edited; on a decided one → `ALREADY_CLOSED`; images sent before the card; a `failed` action → one message with the error.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → ok.
- [ ] **Step 5:** Commit `feat: approval requests on Telegram`.

---

### Task 5: Capability `meta.publish`

**Files:** Modify `src/server/meta.ts`, `src/server/capabilities.ts`, `src/server/office-tools.ts`, `src/server/index.ts` (register handler); Test `scripts/test-meta.mjs`

**Interfaces:**
- Consumes: Task 1 config, Task 3 gate.
- Produces:
  - Capability `meta.publish` (title "النشر على فيسبوك وإنستجرام", external, available when `meta.json` loads).
  - Tool `meta_publish({ platforms: Array<"facebook" | "instagram">, caption: string, captions?: { facebook?: string; instagram?: string }, images?: string[], at?: string /* "YYYY-MM-DD HH:MM" local */ })` → validates (Instagram needs ≥ 1 image; ≤ 10 images; Instagram caption ≤ 2200; files exist inside the employee's cwd) → `request` kind `meta.publish`, preview = captions per platform + images.
  - `metaClient(cfg, f = fetch)`: `publishFacebook({ text, images })` (text → `/{pageId}/feed`; one image → `/{pageId}/photos` multipart; several → unpublished photos then `/feed` with `attached_media`), `publishInstagram({ text, images })` (each image uploaded to the page unpublished to get a public `images[0].source`; `/{igUserId}/media` or carousel children + `CAROUSEL` container; poll `status_code` to `FINISHED`, max 60 s; `/media_publish`; `permalink` as the link).
  - Handler `meta.publish` (`retry: true`): per platform, skip it when `progress[platform]` has an id; otherwise publish and `save({ [platform]: { id, url } })` before the next one (Review Focus 3). Result text lists the links; a platform error makes the action `failed` with `progress` kept, so a retry posts only what is missing.

- [ ] **Step 1: Failing tests** with a fake `fetch`: Facebook text / one image / carousel; Instagram one image / carousel with the poll; Facebook ok + Instagram error → `failed`, retry after 10 min calls only Instagram; restart simulation (action left `running` with Facebook in `progress`) → on load it goes back to `approved` and Facebook is not called; `at` in the past at approval → runs on the next tick once.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → ok.
- [ ] **Step 5:** Commit `feat: meta.publish capability`.

---

### Task 6: Capability `meta.inbox`

**Files:** Create `src/server/inbox.ts`; Modify `src/server/meta.ts`, `src/server/capabilities.ts`, `src/server/office-tools.ts`, `src/server/index.ts`; Test `scripts/test-inbox.mjs`

**Interfaces:**
- Produces:
  - `inbox.ts`: `type Channel = "messenger" | "instagram_dm" | "facebook_comment" | "instagram_comment"`; `interface Thread { id: string; channel: Channel; externalId: string; customer: { id: string; name: string }; messages: Array<{ id: string; from: "customer" | "page"; text: string; at: number }>; lastCustomerAt: number; status: "open" | "answered" | "closed"; updated: number }`; `mergeFetched(threads, fetched, now): { threads: Thread[]; newCustomerMessages: number }` (dedupe by message id; a page message we did not send → `answered`); `windowOpen(t, now)` (comments always; DMs < 24 h); `lastCustomerId(t): string`.
  - `meta.ts`: `fetchDMs(since)`, `fetchComments(postIds, since)`, `sendDM(t, text)` (`messaging_type: "RESPONSE"`), `replyComment(t, text)` (Facebook `/{id}/comments`, Instagram `/{id}/replies`).
  - Capability `meta.inbox` (title "الرسايل والكومنتات على فيسبوك وإنستجرام", external).
  - `inbox.json` per office; tick step every 2 min while some employee holds `meta.inbox` (`PIXEL_OFFICE_INBOX_MS` for tests): fetch DMs and comments on posts the office published in the last 30 days (from `meta.publish` results), merge; when there are new customer messages and the first holder (lowest id) has no open task titled with the inbox prefix → task `رسايل جديدة (<n>)`, `review: false`, launched. Back-off on Graph errors (2, 5, 15, 30 min), one `inbox_error` office event per hour.
  - Tools for holders: `meta_threads({ status? })` (read; last 10 messages, time left in the window); `meta_reply({ thread, text })` → request kind `meta.reply`, payload `{ thread, text, basedOn: lastCustomerId }`, preview = customer's last messages + the reply.
  - Handler `meta.reply` (`retry: false`): `precheck` → `stale` if the thread's last customer message is not `basedOn`, `expired` if the window closed (Review Focus 4); `run` → send, store the page message with its Graph id, thread `answered`.

- [ ] **Step 1: Failing tests** for `mergeFetched` (dedupe, own reply detection) and `windowOpen`; harness: a new DM → one task for the holder, none on the next tick; `meta_reply` → request; approve → Graph send called once; customer writes again before approval → approve ends `failed: stale`, no send, the employee is told; 24 h passed → `failed: expired`; Graph permission error → back-off and one `inbox_error`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → ok; add `test-inbox.mjs` to `npm test`.
- [ ] **Step 5:** Commit `feat: meta.inbox capability`.

---

### Task 7: Capability `meta.insights`

**Files:** Modify `src/server/meta.ts`, `src/server/capabilities.ts`, `src/server/office-tools.ts`; Test `scripts/test-meta.mjs`

**Interfaces:**
- Produces:
  - Capability `meta.insights` (title "أرقام أداء فيسبوك وإنستجرام", not external — read only, no approval).
  - `meta.ts`: `postInsights({ facebookId?, instagramId? })` (Facebook `post_impressions_unique`, `post_impressions`, `post_reactions_by_type_total`, comments, shares; Instagram `reach`, `views`, `likes`, `comments`, `shares`, `saved`), `accountCounts()` (followers on both).
  - Tool `meta_insights({ days?: number /* default 7, max 30 */ })` → per post the office published in that window: date, platforms, first 80 characters of the caption, reach, engagement (= reactions/likes + comments + shares + saves), rate; plus followers now. Cached 1 h per office.

- [ ] **Step 1: Failing tests** with a fake `fetch`: shapes parsed; zero reach gives rate 0; second call within an hour does not hit `fetch`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → ok.
- [ ] **Step 5:** Commit `feat: meta.insights capability`.

---

### Task 8: The founder learns the tools; end to end

**Files:** Modify `templates/agency/founder/agent.md`, `docs/AGENCY.md`

- [ ] **Step 1:** Founder instructions: tools that act outside the office always go through Ahmed's approval, so plan roles around requests (prepare, request, wait for the result message); give `meta.inbox` to one employee only (the first holder gets the inbox tasks); an employee with `chrome` must be told in its prompt to call `request_approval` before anything it publishes or sends in the browser, and to stop if refused.
- [ ] **Step 2:** `docs/AGENCY.md`: the gate (what a card means, approve / reject / send back, scheduled publishes, what happens after restart), the three Meta capabilities and what each needs, the browser caveat.
- [ ] **Step 3:** End to end on the Mac: `npm run meta:check` all ok → ask the founder (`/goal` or a message) to cover publishing and replies → approve its proposal → the new employee asks to publish a test post 5 minutes ahead → approve on Telegram → live on Facebook and Instagram, links back on Telegram and in the employee's chat; a DM from a second account → a reply request on Telegram within 5 minutes → approve → delivered.
- [ ] **Step 4:** Commit `feat: the founder plans around the approval gate`.
