# Virtual Agency — Phase 3 (Content Department) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A content department that plans, writes and designs posts for Facebook, Instagram, TikTok and LinkedIn on a content calendar; each post reaches Ahmed on Telegram with its image and captions, and once he approves it is published at its time — Facebook and Instagram by the office's own code through the Meta Graph API, TikTok and LinkedIn by a publisher employee driving Ahmed's Chrome.

**Architecture:** Builds on Phase 2 (`agency-phase2`: departments, HR). Posts are data (`content.json` per office) managed by a pure module `src/server/content.ts`; content employees work on them through office tools; the office tick publishes due Meta posts with `src/server/meta.ts` (plain `fetch`, token held by the office only) and turns due TikTok/LinkedIn posts into board tasks for the publisher. The Telegram bot gets a post card with the image.

**Tech Stack:** unchanged (Node ≥ 20, TypeScript, Express 5, `node:assert` scripts against `dist/`, Telegram Bot API, Meta Graph API v21+ via `fetch`, Claude in Chrome through the existing `chrome: true` employee flag, Canva through the existing Integration Market).

**Spec:** "تصميم الإيجنسي الافتراضية", section "المرحلة 3: قسم المحتوى" — https://claude.ai/artifact/L86MeKSy5wW2YjA4Cx26CG

## Global Constraints

- Every Phase 1–2 constraint still holds.
- No post is published, by code or by an employee, unless its status is `approved` and Ahmed approved it (Telegram or REST). The approval is per post.
- The Meta token lives only in `~/.pixel-office/meta.json` (file mode `600`, keys `pageId`, `igUserId`, `pageToken`, `graphVersion`). No tool, log line, event, board note, chat message or REST response contains it; Graph errors are passed on with the token stripped.
- The publisher employee runs on Claude only (`chrome: true` needs the Claude engine): its `fallbackModel` is another Claude model, never Codex.
- The publisher posts only the approved post's media and caption, on the platform the post names, once. It does not like, follow, comment or message.
- Image generation by AI is out of scope; designs come from Canva (Integration Market, Ahmed's own login) or files Ahmed drops in `brand/media/`.
- Platforms: `facebook`, `instagram`, `tiktok`, `linkedin`. Media kinds this phase: single image, image carousel (2–10), text only (Facebook, LinkedIn). Video/reels are out of scope.

## Review Focus

1. Ahmed approves a post after its time has passed (approved at 15:00 for 10:00) → it publishes on the next tick, once; it is not skipped and not published twice.
2. Meta publishes on Facebook but Instagram fails (e.g. media URL rejected) → the post is `partly_published`, the Facebook result is kept, only Instagram is retried (max 3 tries, 10 min apart), Ahmed gets one Telegram message with the error.
3. A post is edited (caption or media) after approval → it goes back to `review` and needs a new approval.
4. The office restarts while a Meta publish is in flight → no double post: each platform result is written before the next platform starts, and a platform with a stored result is never published again.
5. The publisher employee marks a TikTok/LinkedIn post published without a URL, or for a post that is not `approved` → refused.

Each line has its test in Tasks 2, 4, 2, 4 and 5.

---

## File Structure

| File | Responsibility |
| --- | --- |
| `src/server/content.ts` (new) | Pure: `Post` type, validation, status changes, captions per platform limits, what is due |
| `src/server/meta.ts` (new) | Meta Graph client: Facebook photo / carousel / text, Instagram image / carousel; token stripping |
| `src/server/index.ts` (modify) | `content.json` store, `/content` routes, tick: publish due Meta posts, create publisher tasks |
| `src/server/office-tools.ts` (modify) | Content tools for the content department; `mark_published` for the publisher |
| `src/telegram/format.ts`, `api.ts`, `bot.ts` (modify) | Post card with photo, approve / reject / send back for posts, publish results |
| `templates/agency/content/{planner,writer,designer,publisher}/agent.md` (new) | The four employees |
| `templates/agency/brand/{voice.md,pillars.md,offers.md}` (new) | Brand folder skeleton Ahmed fills in |
| `docs/AGENCY.md` (modify) | Meta app setup, tokens, Chrome sign-in, brand folder |
| `scripts/test-content.mjs`, `scripts/test-meta.mjs` (new), `scripts/test-telegram.mjs` (extend) | Tests |

---

### Task 1: Meta app setup guide (Ahmed, no code)

**Files:** Modify `docs/AGENCY.md`

- [ ] **Step 1:** Write the Arabic steps: create a Meta app (type Business) in the Business Manager that owns the Double Business page; add the Instagram Graph API and Facebook Login for Business products; permissions `pages_manage_posts`, `pages_read_engagement`, `instagram_basic`, `instagram_content_publish`, `business_management`; create a System User with access to the page and the Instagram account and generate a non-expiring token for it; find `pageId` and `igUserId` (`GET /{pageId}?fields=instagram_business_account`); write `~/.pixel-office/meta.json` and `chmod 600` it.
- [ ] **Step 2:** Add a check command to the guide: `npm run meta:check` (built in Task 4) prints the page name and the Instagram username, never the token.
- [ ] **Step 3:** Commit `docs: Meta app setup for publishing`.

---

### Task 2: Posts (pure)

**Files:** Create `src/server/content.ts`; Test `scripts/test-content.mjs`

**Interfaces:**
- Produces:
  - `type Platform = "facebook" | "instagram" | "tiktok" | "linkedin"`
  - `type PostStatus = "draft" | "review" | "approved" | "publishing" | "published" | "partly_published" | "failed" | "rejected"`
  - `interface Media { path: string; kind: "image" }` (absolute path under the office's `brand/media/` or the content folder)
  - `interface PlatformResult { id?: string; url?: string; error?: string; tries: number; at?: number; task?: number }` (`task` = the board task of a browser publish)
  - `interface Post { id: number; platforms: Platform[]; at: number; pillar: string; captions: Partial<Record<Platform, string>>; media: Media[]; status: PostStatus; by: string; notes: Array<{ ts: number; by: string; text: string }>; results: Partial<Record<Platform, PlatformResult>>; approvedAt?: number; created: number; updated: number }`
  - `LIMITS = { facebook: 63206, instagram: 2200, tiktok: 2200, linkedin: 3000 }` (caption characters), `MAX_CAROUSEL = 10`
  - `validatePost(p: Partial<Post>): string[]` (empty = valid): each platform has a caption within its limit; Instagram and TikTok need ≥ 1 image; more than one image only up to `MAX_CAROUSEL`; `at` is a finite timestamp.
  - `editPost(post: Post, patch: Partial<Pick<Post, "platforms" | "at" | "pillar" | "captions" | "media">>, by: string): Post` — an edit to `captions`, `media` or `platforms` of an `approved` post sets `status: "review"` and clears `approvedAt` (Review Focus 3); an edit of `at` alone keeps the approval.
  - `setStatus(post: Post, to: PostStatus, by: string, note?: string): Post` — allowed moves: `draft→review`, `review→approved|rejected|draft`, `approved→publishing|review`, `publishing→published|partly_published|failed`, `partly_published→publishing`, `failed→publishing|review`; anything else throws `bad move <from>→<to>`.
  - `duePosts(posts: Post[], now: number): { meta: Post[]; browser: Array<{ post: Post; platform: "tiktok" | "linkedin" }> }` — `approved` (or `partly_published` with a Meta platform still under 3 tries and 10 min since its last try) and `at <= now`; each platform listed only while it has no `id`/`url` result (Review Focus 1 and 4).

- [ ] **Step 1: Failing tests** for every rule above, including: approved at 15:00 for a 10:00 post → due at 15:01 once, and not due after `results.facebook.id` is set; edit caption of an approved post → `review`; edit `at` only → still `approved`; `setStatus(draft→published)` throws.
- [ ] **Step 2:** `npm run build && node scripts/test-content.mjs` → FAIL.
- [ ] **Step 3:** Implement. **Step 4:** Run → ok; add to `npm test`.
- [ ] **Step 5:** Commit `feat: content posts, statuses and due rules`.

---

### Task 3: Content store, routes and office tools

**Files:** Modify `src/server/index.ts`, `src/server/office-tools.ts`, `locales/{en,tr,ar}.json`; Test `scripts/test-content.mjs` (office harness part)

**Interfaces:**
- Consumes: Task 2 exports; Phase 2 `EmployeeConfig.department`.
- Produces:
  - `content.json` per office `{ next: number; posts: Post[] }` via `readJsonSafe` / `writeJsonAtomicSync`; every change broadcasts `{ type: "content", office, posts }`.
  - Routes: `GET /content/posts?from&to&status`, `GET /content/posts/:id`, `GET /content/posts/:id/media/:n` (serves the file, only paths inside the office's `brand/` or content folder), `POST /content/posts/:id/approve`, `POST /content/posts/:id/reject {note}`, `POST /content/posts/:id/sendback {note}` (→ `draft` with the note).
  - Office tools for employees with `department: المحتوى` (others get `server.content.deptOnly`): `list_posts({ from?, to?, status? })`, `create_post({ platforms, at, pillar, captions?, media? })` → `draft`, `edit_post({ id, platforms?, at?, pillar?, captions?, media? })` (uses `editPost`), `submit_post({ id })` → `review` only when `validatePost` is empty, else returns the list of problems. No tool can approve, reject or publish.
  - Brand folder: `<office cwd>/brand/`, created from `templates/agency/brand/` at office start if missing. Content employees work in the office cwd, so they read it with their normal file tools.

- [ ] **Step 1: Failing tests:** a writer (department المحتوى) creates and submits a post → `GET` shows `review`; a non-content employee calling `create_post` is refused; `submit_post` on an Instagram post without an image returns the problem and stays `draft`; approve twice → second is 409 `already decided`; media route refuses `../../etc/passwd` with 404.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** `npm test` → ok.
- [ ] **Step 5:** Commit `feat: content calendar store, routes and tools`.

---

### Task 4: Publishing to Facebook and Instagram

**Files:** Create `src/server/meta.ts`; Modify `src/server/index.ts` (tick), `package.json` (`"meta:check": "node dist/server/meta.js --check"`); Test `scripts/test-meta.mjs`

**Interfaces:**
- Consumes: Task 2 `duePosts`, `setStatus`; Task 3 store.
- Produces:
  - `interface MetaConfig { pageId: string; igUserId?: string; pageToken: string; graphVersion: string }`; `loadMetaConfig(file?: string): MetaConfig | null` (null when missing; warns once if the file mode is wider than `600`).
  - `metaClient(cfg: MetaConfig, f: typeof fetch = fetch)` with:
    - `publishFacebook(post: Post): Promise<PlatformResult>` — text: `POST /{pageId}/feed {message}`; one image: `POST /{pageId}/photos` (multipart `source` + `caption`); carousel: each image `POST /{pageId}/photos {published:false}` then `POST /{pageId}/feed {message, attached_media}`.
    - `publishInstagram(post: Post): Promise<PlatformResult>` — Instagram needs a public `image_url`: upload each image to the page as an unpublished photo, read its `images[0].source`, then `POST /{igUserId}/media {image_url, caption}` (carousel: children with `is_carousel_item:true`, then a `CAROUSEL` container), poll the container `status_code` until `FINISHED` (max 60 s), then `POST /{igUserId}/media_publish {creation_id}`; `url` from the media `permalink`.
    - `strip(s: string): string` — removes the token from any text.
  - Tick step: for each `duePosts(...).meta` post: `setStatus(publishing)`, save; for each Meta platform without a result: call, store the platform result and save **before** the next platform (Review Focus 4); then `published` if every platform of the post has a result with `id`, `partly_published` if some failed and tries < 3, `failed` after 3 failed tries. On start-up, a post left in `publishing` goes back to `approved` (its stored results keep the done platforms from being redone).
  - Every final status emits an office event `content_published` / `content_failed` with the post id and per-platform `url`/`error` (the bot reads events through the board diff, Task 6).

- [ ] **Step 1: Failing tests** with a fake `fetch` that records calls and answers like Graph: text, single image and carousel on Facebook; single image and carousel on Instagram including the status poll; a Graph error body containing the token comes back stripped; Review Focus 2: Facebook ok + Instagram error → `partly_published`, next due check after 10 min retries only Instagram, third failure → `failed`; Review Focus 4: results written between platforms (simulate a crash after Facebook by throwing in the store save hook, reload, tick → Facebook not called again).
- [ ] **Step 2:** `npm run build && node scripts/test-meta.mjs` → FAIL.
- [ ] **Step 3:** Implement; `meta:check` calls `GET /{pageId}?fields=name,instagram_business_account{username}` and prints the two names.
- [ ] **Step 4:** Run → ok; add to `npm test`.
- [ ] **Step 5:** Commit `feat: publish approved posts to Facebook and Instagram from the office tick`.

---

### Task 5: Publishing to TikTok and LinkedIn through Chrome

**Files:** Modify `src/server/index.ts` (tick), `src/server/office-tools.ts`; Create `templates/agency/content/publisher/agent.md`; Test `scripts/test-content.mjs`

**Interfaces:**
- Consumes: Task 2 `duePosts(...).browser`; existing `chrome: true` flag; board `addTask`, `launch`.
- Produces:
  - Tick step: for each due browser item without an open board task for the same post and platform, create a task for the employee whose agent file has `publisher: true` (new boolean in the agent file, read like `hr`): title `نشر بوست #<id> على <platform>`, detail = caption, absolute media paths, the account URL from `brand/accounts.md`, `review: false` (already approved). Store the task id in `results[platform].task`.
  - Tool `mark_published({ post, platform, url })` for the publisher only: refused unless the post is `approved`/`publishing`/`partly_published`, the platform is `tiktok` or `linkedin` and is in the post, and `url` starts with `https://www.tiktok.com/` or `https://www.linkedin.com/` (Review Focus 5); stores the result and re-computes the post status as in Task 4.
  - Tool `report_publish_problem({ post, platform, reason })` → stores `error`, counts a try, and blocks the task with the reason (Ahmed sees it on Telegram as a blocked task).
  - Publisher agent file: `name: الناشر`, `department: المحتوى`, `publisher: true`, `chrome: true`, `model: claude-sonnet-5-5`, `fallbackModel: claude-opus-5-5`. Instructions (Arabic): open the account from `brand/accounts.md` in Chrome, upload exactly the listed files, paste exactly the caption, publish, copy the post URL, call `mark_published`; if signed out, a captcha, or anything unexpected → `report_publish_problem`, never try another way; never like, follow, comment or message.

- [ ] **Step 1: Failing tests:** an approved TikTok post at `now` → one task for the publisher after a tick, none after a second tick; `mark_published` with a non-TikTok URL, or on a `review` post, or by a non-publisher → refused; valid call → result stored and post `published` when it was the last platform.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → ok.
- [ ] **Step 5:** Commit `feat: TikTok and LinkedIn publishing through the publisher's Chrome`.

---

### Task 6: Posts on Telegram

**Files:** Modify `src/telegram/format.ts`, `src/telegram/api.ts`, `src/telegram/bot.ts`; Test `scripts/test-telegram.mjs`

**Interfaces:**
- Consumes: Task 3 routes (including the media route).
- Produces:
  - `TelegramClient.sendPhotos(files: Array<{ data: Buffer; name: string }>, caption?: string): Promise<number[]>` (`sendPhoto` for one, `sendMediaGroup` for 2–10).
  - `OfficeClient.posts(q)`, `.post(id)`, `.postMedia(id, n): Promise<Buffer>`, `.approvePost(id)`, `.rejectPost(id, note)`, `.sendBackPost(id, note)`.
  - `postCard(p: Post): { text: string; buttons: Button[] }` — time (Cairo), platforms, pillar, each platform's caption (first 700 characters, with the platform name above it); buttons with data `pa:<id>`, `pr:<id>`, `ps:<id>`; `parseCallback` accepts them; send back works like tasks' `sb` (next text is the note).
  - Watcher: a post newly in `review` → photos then the card; a post newly `published` / `partly_published` / `failed` → one line per platform with the link or the error.
  - Morning report gets a "بوستات النهارده" block: today's posts with time, platforms and status.

- [ ] **Step 1: Failing tests:** `postCard` buttons; `pa:5` on a `review` post → `approvePost(5)`; on an `approved` one → `ALREADY_CLOSED`; a post entering `review` → `sendPhotos` called with the post's images, then the card; a `partly_published` post → one message listing the Facebook link and the Instagram error.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → ok.
- [ ] **Step 5:** Commit `feat: post approvals and publish results on Telegram`.

---

### Task 7: The content employees and the weekly cycle

**Files:** Create `templates/agency/content/{planner,writer,designer}/agent.md`, `templates/agency/brand/{voice.md,pillars.md,offers.md,accounts.md}`; Modify `docs/AGENCY.md`

- [ ] **Step 1:** Brand skeleton: `voice.md` (tone, words to use and avoid, Egyptian Arabic vs MSA per platform), `pillars.md` (content pillars and their share of the week), `offers.md` (current offers and links), `accounts.md` (the four account URLs). Placeholders in Arabic for Ahmed to fill.
- [ ] **Step 2:** Planner (`department: المحتوى`): every Thursday, reads `brand/` and last week's posts (`list_posts`), creates next week's drafts with `create_post` (platform mix and times from `pillars.md`), then assigns writing and design tasks with `message_colleague`. Writer: writes each platform's caption within its limit, in the voice from `voice.md`, LinkedIn in professional Arabic, TikTok short with hooks; `edit_post`. Designer: makes the image or carousel in Canva (Integration Market, Ahmed's login), exports PNG to `brand/media/<post id>/`, attaches with `edit_post`, then `submit_post`. All three: Claude primary, default fallback.
- [ ] **Step 3:** Schedule in `docs/AGENCY.md`: `weekly thu 11:00`, owner `planner`, title "خطة محتوى الأسبوع الجاي", `review: false` (the posts themselves are what Ahmed approves).
- [ ] **Step 4:** `docs/AGENCY.md`: install the four templates (or ask HR to hire them from the templates), connect Canva in the Integration Market and give it to the designer only, sign in to TikTok and LinkedIn in Chrome once and turn on Chrome for the publisher only, fill `brand/`.
- [ ] **Step 5:** End to end on the Mac: run the planner's schedule by hand → drafts appear → writer and designer finish them → cards with images arrive on Telegram → approve one Facebook+Instagram post set 5 minutes ahead and one LinkedIn post → both are live at their time and the links arrive on Telegram.
- [ ] **Step 6:** Commit `feat: content department employees, brand folder and guide`.
