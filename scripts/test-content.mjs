// Content department: posts, their statuses and when they are due. Runs against dist/ (npm run build). Nothing real is called.
import assert from "node:assert/strict";
import path from "node:path";

const dist = path.resolve(import.meta.dirname, "..", "dist", "server");
const { LIMITS, MAX_CAROUSEL, validatePost, editPost, setStatus, duePosts } = await import(path.join(dist, "content.js"));

const H = 3600e3, M = 60e3;
const today = (h, m = 0) => new Date(2026, 11, 7, h, m).getTime();
const img = (n) => ({ path: `/brand/media/1/${n}.png`, kind: "image" });
const post = (extra = {}) => ({
  id: 1, platforms: ["facebook", "instagram"], at: today(10), pillar: "tips",
  captions: { facebook: "fb text", instagram: "ig text" }, media: [img(1)], status: "draft", by: "writer",
  notes: [], results: {}, created: today(8), updated: today(8), ...extra,
});

// ---- validation ----
assert.deepEqual(validatePost(post()), []);
assert.ok(validatePost(post({ captions: { facebook: "x" } })).length, "every platform needs its caption");
assert.ok(validatePost(post({ captions: { facebook: "x", instagram: "y".repeat(LIMITS.instagram + 1) } })).length, "caption over the platform limit");
assert.deepEqual(validatePost(post({ captions: { facebook: "y".repeat(LIMITS.instagram + 1), instagram: "ok" } })), [], "Facebook allows long text");
assert.ok(validatePost(post({ media: [] })).length, "Instagram needs an image");
assert.ok(validatePost(post({ platforms: ["tiktok"], captions: { tiktok: "t" }, media: [] })).length, "TikTok needs an image");
assert.deepEqual(validatePost(post({ platforms: ["facebook", "linkedin"], captions: { facebook: "a", linkedin: "b" }, media: [] })), [], "text only is fine on Facebook and LinkedIn");
assert.ok(validatePost(post({ media: Array.from({ length: MAX_CAROUSEL + 1 }, (_, i) => img(i)) })).length, "carousel limit");
assert.ok(validatePost(post({ at: NaN })).length, "a time is needed");
assert.ok(validatePost(post({ platforms: [] })).length, "at least one platform");
assert.ok(validatePost(post({ platforms: ["myspace"] })).length, "known platforms only");
console.log("content validation ok");

// ---- status moves ----
let p = setStatus(post(), "review", "writer");
assert.equal(p.status, "review");
p = setStatus(p, "approved", "user", "looks good");
assert.equal(p.status, "approved");
assert.equal(typeof p.approvedAt, "number");
assert.equal(p.notes.at(-1).text, "looks good");
assert.throws(() => setStatus(post(), "published", "x"), /bad move draft→published/);
assert.throws(() => setStatus(setStatus(post(), "review", "w"), "publishing", "x"), /bad move review→publishing/);
for (const [from, to] of [["approved", "publishing"], ["publishing", "partly_published"], ["partly_published", "publishing"], ["publishing", "failed"], ["failed", "review"], ["review", "rejected"], ["review", "draft"], ["approved", "review"]])
  assert.equal(setStatus(post({ status: from }), to, "x").status, to, `${from}→${to}`);
// a re-approval after failures starts the tries again for the platforms not yet done
const again = setStatus(post({ status: "review", results: { facebook: { id: "f1", tries: 1 }, instagram: { error: "bad", tries: 3, at: today(9) } } }), "approved", "user");
assert.equal(again.results.instagram.tries, 0);
assert.equal(again.results.facebook.id, "f1");

// ---- Review Focus 3: an edit after approval needs a new approval ----
const approved = setStatus(setStatus(post(), "review", "w"), "approved", "user");
const e1 = editPost(approved, { captions: { facebook: "new", instagram: "ig text" } }, "writer");
assert.equal(e1.status, "review");
assert.equal(e1.approvedAt, undefined);
assert.equal(editPost(approved, { media: [img(2)] }, "designer").status, "review");
assert.equal(editPost(approved, { platforms: ["facebook"] }, "writer").status, "review");
const moved = editPost(approved, { at: today(12) }, "planner");
assert.equal(moved.status, "approved", "moving the time keeps the approval");
assert.equal(moved.at, today(12));
assert.equal(editPost(approved, { captions: { ...approved.captions } }, "writer").status, "approved", "no real change, no new approval");
assert.throws(() => editPost(post({ status: "published" }), { pillar: "x" }, "w"), /published/);
console.log("content statuses ok");

// ---- Review Focus 1: approved after its time → due once ----
{
  const late = { ...approved, approvedAt: today(15) };
  let d = duePosts([late], today(15, 1));
  assert.deepEqual(d.meta.map((x) => x.id), [1], "due on the next tick");
  assert.equal(duePosts([late], today(9)).meta.length, 0, "not before its time");
  const fbDone = { ...late, results: { facebook: { id: "f1", tries: 1, at: today(15, 1) } } };
  d = duePosts([{ ...fbDone, results: { ...fbDone.results, instagram: { id: "i1", tries: 1, at: today(15, 1) } } }], today(15, 2));
  assert.equal(d.meta.length, 0, "every platform done → not due again");
  assert.equal(duePosts([{ ...late, status: "publishing" }], today(15, 1)).meta.length, 0, "in flight is not due");
  for (const s of ["draft", "review", "rejected", "published", "failed"]) assert.equal(duePosts([{ ...late, status: s }], today(16)).meta.length, 0, s);
}
// partly published: only a platform under 3 tries, 10 minutes after its last try
{
  const part = { ...approved, status: "partly_published", results: { facebook: { id: "f1", tries: 1, at: today(10) }, instagram: { error: "x", tries: 1, at: today(10) } } };
  assert.equal(duePosts([part], today(10, 5)).meta.length, 0, "not before 10 minutes");
  assert.equal(duePosts([part], today(10, 10)).meta.length, 1);
  assert.equal(duePosts([{ ...part, results: { ...part.results, instagram: { error: "x", tries: 3, at: today(10) } } }], today(11)).meta.length, 0, "3 tries is the end");
}
// browser platforms
{
  const tk = setStatus(setStatus(post({ platforms: ["tiktok", "linkedin", "facebook"], captions: { tiktok: "t", linkedin: "l", facebook: "f" } }), "review", "w"), "approved", "user");
  let d = duePosts([tk], today(10));
  assert.deepEqual(d.browser.map((x) => x.platform).sort(), ["linkedin", "tiktok"]);
  assert.equal(d.meta.length, 1);
  d = duePosts([{ ...tk, results: { tiktok: { url: "https://www.tiktok.com/@a/video/1", tries: 1 } } }], today(10));
  assert.deepEqual(d.browser.map((x) => x.platform), ["linkedin"], "a platform with a result is never listed again");
}
console.log("content due ok");

// ---- the content calendar in a running office: tools for the content department, approval through the API ----
{
  const fs = (await import("node:fs")).default;
  const { startOffice } = await import("./office-harness.mjs");
  const now = Date.now();
  const bad = { ...post({ id: 1, status: "review", media: [{ path: "/etc/passwd", kind: "image" }], at: now + H }) };
  const off = await startOffice({
    employees: { writer: "department: المحتوى\n", other: "" },
    files: { "data/content.json": JSON.stringify({ next: 2, posts: [bad] }) },
  });
  try {
    const { cwd, get, post: POST, call } = off;
    // the brand folder is there for the team to read
    assert.ok(fs.existsSync(path.join(cwd, "brand", "media")), "brand/media created at start");
    // Review: media outside brand/ or the content folder is never served
    assert.equal((await fetch(off.O + "/content/posts/1/media/0")).status, 404);
    assert.equal((await fetch(off.O + "/content/posts/1/media/..%2F..%2Fetc%2Fpasswd")).status, 404);

    const refused = await call("other", "create_post", { platforms: ["facebook"], at: "2030-01-01T10:00", pillar: "tips", captions: { facebook: "x" } });
    assert.equal(refused.isError, true, "only the content department");
    const at = new Date(now + 2 * H), local = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}T${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
    const made = await call("writer", "create_post", { platforms: ["facebook", "instagram"], at: local, pillar: "tips", captions: { facebook: "fb", instagram: "ig" } });
    assert.equal(made.isError, false, made.text);
    const id = Number(/#(\d+)/.exec(made.text)[1]);
    assert.equal((await get(`/content/posts/${id}`)).status, "draft");
    // Instagram without an image: the problem comes back, the post stays a draft
    const nope = await call("writer", "submit_post", { id });
    assert.equal(nope.isError, true);
    assert.match(nope.text, /instagram/);
    assert.equal((await get(`/content/posts/${id}`)).status, "draft");
    // an image from brand/media, then submit
    fs.mkdirSync(path.join(cwd, "brand", "media", String(id)), { recursive: true });
    fs.writeFileSync(path.join(cwd, "brand", "media", String(id), "1.png"), "PNG");
    assert.equal((await call("writer", "edit_post", { id, media: ["/etc/hosts"] })).isError, true, "media outside brand/ refused");
    assert.equal((await call("writer", "edit_post", { id, media: [`brand/media/${id}/1.png`] })).isError, false);
    assert.equal((await call("writer", "submit_post", { id })).isError, false);
    const inReview = await get(`/content/posts/${id}`);
    assert.equal(inReview.status, "review");
    assert.equal(inReview.at, at.setSeconds(0, 0), "local time");
    assert.equal((await get("/content/posts?status=review")).length, 2);
    const media = await fetch(off.O + `/content/posts/${id}/media/0`);
    assert.equal(media.status, 200);
    assert.equal(await media.text(), "PNG");
    assert.match((await call("writer", "list_posts", {})).text, new RegExp(`#${id}`));
    // no tool approves
    assert.equal((await call("writer", "approve_post", { id }).catch(() => ({ isError: true }))).isError, true);
    // approve twice
    assert.equal((await POST(`/content/posts/${id}/approve`, {})).status, 200);
    const twice = await POST(`/content/posts/${id}/approve`, {});
    assert.equal(twice.status, 409);
    assert.match((await twice.json()).error, /already decided/i);
    // send back and reject
    assert.equal((await POST("/content/posts/1/sendback", { note: "fix the image" })).status, 200);
    const back = await get("/content/posts/1");
    assert.equal(back.status, "draft");
    assert.equal(back.notes.at(-1).text, "fix the image");
    assert.equal((await POST("/content/posts/1/reject", { note: "no" })).status, 409, "a draft is not waiting for a decision");
  } catch (e) { console.error(off.log().slice(-3000)); throw e; }
  finally { await off.stop(); }
}
console.log("content office ok");
console.log("content ok");
