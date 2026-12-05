// The Meta Graph client: config, the setup check, publishing, insights. A fake fetch records every call; nothing real is called.
// Runs against dist/ (npm run build).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dist = path.resolve(import.meta.dirname, "..", "dist", "server");
const meta = await import(path.join(dist, "meta.js"));
const TOKEN = "EAAtoken-SECRET-123";
const cfg = { pageId: "111", igUserId: "222", pageToken: TOKEN, graphVersion: "v21.0" };

// a fake Graph: routes by path, records calls (with the token, so tests can check it never leaks elsewhere)
export function fakeGraph(routes) {
  const calls = [];
  const f = async (url, init = {}) => {
    const u = new URL(String(url));
    calls.push({ method: init.method ?? "GET", path: u.pathname.replace(/^\/v[\d.]+/, ""), query: Object.fromEntries(u.searchParams), body: init.body });
    for (const [key, fn] of Object.entries(routes)) {
      const [m, p] = key.includes(" ") ? key.split(" ") : ["GET", key];
      if (m === (init.method ?? "GET") && new RegExp(`^${p}$`).test(u.pathname.replace(/^\/v[\d.]+/, ""))) {
        const r = await fn(u, init);
        return new Response(JSON.stringify(r.body ?? r), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
      }
    }
    return new Response(JSON.stringify({ error: { message: `no route ${u.pathname}` } }), { status: 404 });
  };
  return { f, calls };
}

// ---- config ----
{
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "po-meta-"));
  const file = path.join(home, "meta.json");
  assert.equal(meta.loadMetaConfig(file), null, "no file → null");
  fs.writeFileSync(file, JSON.stringify({ pageId: "111", pageToken: TOKEN }));
  fs.chmodSync(file, 0o600);
  const c = meta.loadMetaConfig(file);
  assert.equal(c.pageId, "111");
  assert.match(c.graphVersion, /^v\d+\.\d+$/, "a default Graph version");
  fs.writeFileSync(file, JSON.stringify({ pageId: "111" }));
  assert.equal(meta.loadMetaConfig(file), null, "no token → null");
  fs.rmSync(home, { recursive: true, force: true });
}
// strip: the token never appears in a text
assert.equal(meta.strip(cfg, `bad token ${TOKEN} here`).includes(TOKEN), false);
assert.equal(meta.strip(null, "plain"), "plain");

// ---- the setup check ----
{
  const { f, calls } = fakeGraph({
    "/111": () => ({ name: "Double Business", id: "111" }),
    "/222": () => ({ username: "doublebusiness", id: "222" }),
    "/me/permissions": () => ({ data: [{ permission: "pages_manage_posts", status: "granted" }] }),
    "/111/conversations": (u) => u.searchParams.get("platform") === "instagram"
      ? { status: 400, body: { error: { message: `(#3) App does not have Advanced Access; token=${TOKEN}`, code: 3 } } }
      : { data: [] },
    "/111/insights": () => ({ data: [] }),
  });
  const lines = await meta.checkMeta(cfg, f);
  const out = lines.join("\n");
  assert.ok(out.includes("Double Business") && out.includes("doublebusiness"), "page name and Instagram username");
  assert.ok(!out.includes(TOKEN), "the token is stripped from Graph errors");
  assert.match(out, /Advanced Access/, "the Graph error itself is shown");
  assert.equal(lines.filter((l) => /\bok\b/.test(l)).length, 3, "publish, Messenger DMs, insights ok");
  assert.ok(calls.every((c) => c.query.access_token === TOKEN || /Bearer/.test(String(c.body ?? ""))), "the token goes to Graph only");
}
console.log("meta config ok");

// ---- publishing ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "po-pub-"));
const img = (n) => { const f = path.join(tmp, `p${n}.jpg`); fs.writeFileSync(f, Buffer.from([0xff, 0xd8, n])); return f; };
const noSleep = async () => {};
function graphFor({ igFails = false, pollsBeforeFinished = 2, permalinkFails = false } = {}) {
  let nextId = 1000, polls = 0;
  return fakeGraph({
    "POST /111/feed": () => ({ id: `111_${++nextId}` }),
    "POST /111/photos": (u, init) => ({ id: `${++nextId}`, ...(init.body.get("published") === "false" ? {} : { post_id: `111_${nextId}` }) }),
    "/c?\\d+": (u) => u.searchParams.get("fields") === "images" ? { images: [{ source: `https://cdn.fb/${u.pathname.split("/").pop()}.jpg` }] }
      : u.searchParams.get("fields") === "status_code" ? { status_code: ++polls > pollsBeforeFinished ? "FINISHED" : "IN_PROGRESS" }
      : permalinkFails ? { status: 500, body: { error: { message: "temporarily unavailable" } } } : { permalink: `https://instagram.com/p/${u.pathname.split("/").pop()}` },
    "POST /222/media": (u, init) => igFails ? { status: 400, body: { error: { message: `IG says no ${TOKEN}`, code: 9004 } } } : ({ id: `c${++nextId}` }),
    "POST /222/media_publish": () => ({ id: `${++nextId}` }),
  });
}
{
  // Facebook: text → /feed; one image → /photos; several → unpublished photos then /feed with attached_media
  let g = graphFor();
  let c = meta.metaClient(cfg, g.f, noSleep);
  let r = await c.publishFacebook({ text: "Hello", images: [] });
  assert.deepEqual(g.calls.map((x) => `${x.method} ${x.path}`), ["POST /111/feed"]);
  assert.match(r.url, /facebook\.com/);
  g = graphFor(); c = meta.metaClient(cfg, g.f, noSleep);
  await c.publishFacebook({ text: "One", images: [img(1)] });
  assert.deepEqual(g.calls.map((x) => `${x.method} ${x.path}`), ["POST /111/photos"]);
  assert.equal(g.calls[0].body.get("caption"), "One");
  g = graphFor(); c = meta.metaClient(cfg, g.f, noSleep);
  await c.publishFacebook({ text: "Three", images: [img(1), img(2), img(3)] });
  assert.deepEqual(g.calls.map((x) => `${x.method} ${x.path}`), ["POST /111/photos", "POST /111/photos", "POST /111/photos", "POST /111/feed"]);
  assert.ok(g.calls.slice(0, 3).every((x) => x.body.get("published") === "false"));
  assert.equal(JSON.parse(new URLSearchParams(g.calls[3].body).get("attached_media")).length, 3);
  // Instagram: one image → container, poll to FINISHED, publish, permalink; several → carousel
  g = graphFor(); c = meta.metaClient(cfg, g.f, noSleep);
  r = await c.publishInstagram({ text: "IG one", images: [img(1)] });
  const igSteps = g.calls.map((x) => `${x.method} ${x.path.replace(/\d{4,}/, "N").replace(/c\d+/, "C")}`);
  assert.deepEqual(igSteps.filter((x) => x.startsWith("POST")), ["POST /111/photos", "POST /222/media", "POST /222/media_publish"]);
  assert.equal(g.calls.filter((x) => x.query.fields === "status_code").length, 3, "polled until FINISHED");
  assert.match(r.url, /instagram\.com\/p\//);
  const mediaBody = new URLSearchParams(g.calls.find((x) => x.path === "/222/media").body);
  assert.match(mediaBody.get("image_url"), /^https:\/\/cdn\.fb\//);
  assert.equal(mediaBody.get("caption"), "IG one");
  g = graphFor(); c = meta.metaClient(cfg, g.f, noSleep);
  await c.publishInstagram({ text: "IG three", images: [img(1), img(2), img(3)] });
  const media = g.calls.filter((x) => x.path === "/222/media").map((x) => new URLSearchParams(x.body));
  assert.equal(media.length, 4);
  assert.ok(media.slice(0, 3).every((m) => m.get("is_carousel_item") === "true"));
  assert.equal(media[3].get("media_type"), "CAROUSEL");
  assert.equal(media[3].get("children").split(",").length, 3);
  // Final review: published, then the permalink read fails → still a success (a retry would post it twice)
  g = graphFor({ permalinkFails: true }); c = meta.metaClient(cfg, g.f, noSleep);
  r = await c.publishInstagram({ text: "IG once", images: [img(1)] });
  assert.ok(r.id && r.url, "published counts even without its permalink");
  assert.equal(g.calls.filter((x) => x.path === "/222/media_publish").length, 1);
  // a container that never finishes → an error after 60 s worth of polls
  g = graphFor({ pollsBeforeFinished: 1e9 }); c = meta.metaClient(cfg, g.f, noSleep);
  await assert.rejects(c.publishInstagram({ text: "x", images: [img(1)] }), /FINISHED|60/);
}
// the handler's run: Facebook ok + Instagram error → throws with Facebook kept in progress; the retry posts only Instagram
{
  let g = graphFor({ igFails: true });
  let progress = {};
  const payload = { platforms: ["facebook", "instagram"], captions: { facebook: "FB text", instagram: "IG text" } };
  await assert.rejects(meta.runPublish(meta.metaClient(cfg, g.f, noSleep), payload, [img(1)], progress, (p) => { progress = { ...progress, ...p }; }), (e) => {
    assert.ok(!e.message.includes(TOKEN), "stripped");
    assert.match(e.message, /instagram/i);
    return true;
  });
  assert.ok(progress.facebook?.id, "Facebook is kept");
  assert.equal(progress.instagram, undefined);
  g = graphFor();
  const r = await meta.runPublish(meta.metaClient(cfg, g.f, noSleep), payload, [img(1)], progress, (p) => { progress = { ...progress, ...p }; });
  assert.ok(!g.calls.some((x) => x.path.startsWith("/111/feed") || (x.path === "/111/photos" && x.body.get("published") !== "false")), "Facebook is not posted again");
  assert.ok(g.calls.some((x) => x.path === "/222/media_publish"));
  assert.equal(r.links.length, 2);
  assert.ok(progress.instagram?.url);
}
// Review Focus 3 + 2 in the request model: a request left running after a restart goes back to approved (Facebook in its progress
// stays), and is due once; an `at` in the past is due at once
{
  const { recover, due } = await import(path.join(dist, "approvals.js"));
  const a = { id: 1, by: "s", capability: "meta.publish", kind: "meta.publish", account: "111:222", summary: "p", preview: { text: "", images: [] }, payload: {}, status: "running", created: 1, tries: 1, triedAt: 5, progress: { facebook: { id: "111_1" } } };
  const [b] = recover([a]);
  assert.equal(b.status, "approved");
  assert.deepEqual(b.progress, a.progress);
  assert.deepEqual(due([b], 10, new Set(["meta.publish"])).map((x) => x.id), [1]);
  assert.deepEqual(due([{ ...b, at: 9 }], 10, new Set()).map((x) => x.id), [1]);
  const pendingReply = { ...a, kind: "meta.reply", retry: false, progress: { reply: "sending" } };
  const confirmedReply = { ...pendingReply, progress: { reply: { id: "msg-1", text: "sent" } } };
  const [uncertain, reply, confirmed, old] = recover([{ ...a, progress: { instagram: "sending" } }, pendingReply, confirmedReply, { ...a, account: undefined }]);
  assert.equal(uncertain.retry, false);
  assert.equal(uncertain.status, "failed");
  assert.equal(reply.status, "failed");
  assert.equal(confirmed.status, "done");
  assert.equal(old.status, "failed", "old running actions have no write marker or account binding");
  assert.deepEqual(due([uncertain, reply], 1e10, new Set(["meta.publish", "meta.reply"])), []);
}
// A provider accepted the post, but saving its receipt failed. Keep the marker and never make a second public write.
{
  const g = graphFor();
  const payload = { platforms: ["facebook"], captions: { facebook: "One post" } };
  let progress = {};
  const client = meta.metaClient(cfg, g.f, noSleep);
  await assert.rejects(meta.runPublish(client, payload, [], progress, (step) => {
    if (step.facebook !== "sending") throw new Error("local checkpoint failed");
    progress = { ...progress, ...step };
  }), /checkpoint failed/);
  assert.deepEqual(progress, { facebook: "sending" });
  await assert.rejects(meta.runPublish(client, payload, [], progress, () => {}), /already have published/);
  assert.equal(g.calls.filter((x) => x.method === "POST" && x.path === "/111/feed").length, 1);
}
// the capability: available only with a usable meta.json
{
  const { metaCapabilities } = await import(path.join(dist, "capabilities.js"));
  const on = metaCapabilities(true).find((c) => c.id === "meta.publish");
  assert.equal(on.title, "النشر على فيسبوك وإنستجرام");
  assert.equal(on.external, true);
  assert.equal(on.available, true);
  const off = metaCapabilities(false).find((c) => c.id === "meta.publish");
  assert.equal(off.available, false);
  assert.match(off.why, /meta\/<office-id>\.json/);
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log("meta publish ok");

// ---- insights ----
{
  const g = fakeGraph({
    "/111_1/insights": () => ({ data: [
      { name: "post_impressions_unique", values: [{ value: 100 }] }, { name: "post_impressions", values: [{ value: 150 }] },
      { name: "post_reactions_by_type_total", values: [{ value: { like: 7, love: 3 } }] }] }),
    "/111_1": () => ({ id: "111_1", comments: { summary: { total_count: 4 } }, shares: { count: 1 } }),
    "/ig1/insights": () => ({ data: ["reach", "views", "likes", "comments", "shares", "saved"].map((name, i) => ({ name, values: [{ value: [200, 300, 20, 5, 2, 3][i] }] })) }),
    "/111_2/insights": () => ({ data: [{ name: "post_impressions_unique", values: [{ value: 0 }] }, { name: "post_reactions_by_type_total", values: [{ value: {} }] }] }),
    "/111_2": () => ({ id: "111_2" }),
    "/111": () => ({ followers_count: 1200, fan_count: 1150 }),
    "/222": () => ({ followers_count: 3400 }),
  });
  const c = meta.metaClient(cfg, g.f, noSleep);
  const one = await c.postInsights({ facebookId: "111_1", instagramId: "ig1" });
  assert.deepEqual(one.facebook, { reach: 100, impressions: 150, reactions: 10, comments: 4, shares: 1 });
  assert.deepEqual(one.instagram, { reach: 200, views: 300, likes: 20, comments: 5, shares: 2, saved: 3 });
  assert.deepEqual(await c.accountCounts(), { facebook: 1200, instagram: 3400 });
  const cache = new Map();
  const posts = [
    { action: 1, at: new Date(2026, 11, 1).getTime(), caption: "A".repeat(120), facebookId: "111_1", instagramId: "ig1" },
    { action: 2, at: new Date(2026, 11, 3).getTime(), caption: "Zero reach", facebookId: "111_2" },
  ];
  const T0 = new Date(2026, 11, 5).getTime();
  const r = await meta.insightsReport(c, posts, 7, T0, cache);
  const p1 = r.posts.find((x) => x.action === 1), p2 = r.posts.find((x) => x.action === 2);
  assert.equal(p1.caption.length, 80);
  assert.deepEqual(p1.platforms, ["facebook", "instagram"]);
  assert.equal(p1.reach, 300);
  assert.equal(p1.engagement, 10 + 4 + 1 + 20 + 5 + 2 + 3);
  assert.equal(p1.rate, Math.round((45 / 300) * 1000) / 10);
  assert.equal(p2.rate, 0, "zero reach → rate 0");
  assert.deepEqual(r.followers, { facebook: 1200, instagram: 3400 });
  const n = g.calls.length;
  await meta.insightsReport(c, posts, 7, T0 + 30 * 60e3, cache);
  assert.equal(g.calls.length, n, "cached for an hour");
  await meta.insightsReport(c, posts, 7, T0 + 61 * 60e3, cache);
  assert.ok(g.calls.length > n, "fetched again after an hour");
}
{
  const { metaCapabilities } = await import(path.join(dist, "capabilities.js"));
  const ins = metaCapabilities(true).find((c) => c.id === "meta.insights");
  assert.equal(ins.title, "أرقام أداء فيسبوك وإنستجرام");
  assert.equal(ins.external, false, "read only: no approval");
}
console.log("meta insights ok");
console.log("meta ok");
