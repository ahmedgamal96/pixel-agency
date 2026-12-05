import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { HOME_DIR, loadSettings, officeSecretFile, resolveRoot, type Root } from "./config.js";
import type { Fetched, Thread, InboxMessage } from "./inbox.js";

// Meta (Facebook Page + Instagram professional account) through the Graph API with plain fetch.

export interface MetaConfig { pageId: string; igUserId?: string; pageToken: string; graphVersion: string }
export type Fetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

const DEFAULT_VERSION = "v21.0";
export const metaFile = () => path.join(HOME_DIR(), "meta.json");
export const metaAccount = (cfg: MetaConfig) => `${cfg.pageId}:${cfg.igUserId ?? ""}`;

// The old shared file belongs only to the original standalone main office. Named offices opt in individually.
export function officeMetaConfig(root: Root, officeId: string, officeIds: string[], allowLegacy: boolean): MetaConfig | null {
  const configFor = (id: string) => {
    const file = officeSecretFile(root, id, "meta", "json");
    return loadMetaConfig(allowLegacy && root.mode === "global" && id === "main" && officeIds.length === 1 && !fs.existsSync(file) ? metaFile() : file);
  };
  const cfg = configFor(officeId);
  if (!cfg) return null;
  for (const id of officeIds) {
    if (id === officeId) continue;
    const other = configFor(id);
    if (other && (other.pageId === cfg.pageId || (cfg.igUserId && other.igUserId === cfg.igUserId))) return null;
  }
  return cfg;
}

const warnedFiles = new Set<string>();
export function loadMetaConfig(file = metaFile()): MetaConfig | null {
  let raw: Record<string, unknown>;
  try {
    const fd = fs.openSync(file, "r");
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile()) return null;
      if (process.platform !== "win32" && (st.mode & 0o077)) {
        if (!warnedFiles.has(file)) console.warn(`[meta] refusing ${file}: run chmod 600 on the configuration file`);
        warnedFiles.add(file);
        return null;
      }
      warnedFiles.delete(file);
      raw = JSON.parse(fs.readFileSync(fd, "utf8"));
    } finally { fs.closeSync(fd); }
  } catch { return null; }
  if (!raw || typeof raw !== "object") return null;
  const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const pageId = s(raw.pageId), pageToken = s(raw.pageToken);
  const igUserId = s(raw.igUserId);
  if (!/^[1-9]\d*$/.test(pageId) || !pageToken || (igUserId && !/^[1-9]\d*$/.test(igUserId))) return null;
  const v = s(raw.graphVersion);
  return { pageId, pageToken, graphVersion: /^v\d+\.\d+$/.test(v) ? v : DEFAULT_VERSION, ...(igUserId ? { igUserId } : {}) };
}

// The token removed from any text (Graph errors can echo the request).
export function strip(cfg: MetaConfig | null | undefined, text: string): string {
  if (!cfg?.pageToken) return text;
  return text.split(cfg.pageToken).join("«token»");
}

export class GraphError extends Error { constructor(message: string, public status: number, public code?: number) { super(message); } }

// One Graph call. GET params go in the query; POST params as a form (or a FormData for uploads). Errors come back stripped.
export async function graph<T = any>(cfg: MetaConfig, f: Fetch, method: "GET" | "POST" | "DELETE", p: string, params: Record<string, unknown> | FormData = {}): Promise<T> {
  const url = new URL(`${process.env.PIXEL_OFFICE_GRAPH_BASE || "https://graph.facebook.com"}/${cfg.graphVersion}${p.startsWith("/") ? p : `/${p}`}`);
  let body: BodyInit | undefined;
  if (params instanceof FormData) { params.set("access_token", cfg.pageToken); body = params; }
  else if (method === "GET") {
    for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, typeof v === "string" ? v : JSON.stringify(v));
    url.searchParams.set("access_token", cfg.pageToken);
  } else {
    const form = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined) form.set(k, typeof v === "string" ? v : JSON.stringify(v));
    form.set("access_token", cfg.pageToken);
    body = form;
  }
  let res: Response;
  try { res = await f(url, { method, redirect: "error", signal: AbortSignal.timeout(30_000), ...(body ? { body } : {}) }); }
  catch (err) { throw new GraphError(strip(cfg, `network: ${(err as Error).message}`), 0); }
  const text = await res.text();
  let json: any;
  try { json = JSON.parse(text); } catch { json = undefined; }
  if (!res.ok || json?.error) {
    const e = json?.error;
    throw new GraphError(strip(cfg, e?.message ? `${e.message}${e.code ? ` (code ${e.code})` : ""}` : `${res.status} ${text.slice(0, 200)}`), res.status, e?.code);
  }
  return json as T;
}

// `npm run meta:check`: the page, the Instagram account, and one line per feature.
export async function checkMeta(cfg: MetaConfig, f: Fetch = fetch): Promise<string[]> {
  const out: string[] = [];
  const line = async (label: string, run: () => Promise<string | void>) => {
    try { const extra = await run(); out.push(`${label}: ok${extra ? ` (${extra})` : ""}`); }
    catch (err) { out.push(`${label}: ${strip(cfg, (err as Error).message)}`); }
  };
  try { out.push(`Page: ${(await graph(cfg, f, "GET", `/${cfg.pageId}`, { fields: "name" })).name}`); }
  catch (err) { out.push(`Page: ${strip(cfg, (err as Error).message)}`); }
  if (cfg.igUserId) {
    try { out.push(`Instagram: @${(await graph(cfg, f, "GET", `/${cfg.igUserId}`, { fields: "username" })).username}`); }
    catch (err) { out.push(`Instagram: ${strip(cfg, (err as Error).message)}`); }
  } else out.push("Instagram: no igUserId in meta.json");
  await line("Publish", async () => { const r = await graph(cfg, f, "GET", "/me/permissions"); return (r.data ?? []).filter((x: any) => x.status === "granted").map((x: any) => x.permission).join(", "); });
  await line("Messenger DMs", async () => { await graph(cfg, f, "GET", `/${cfg.pageId}/conversations`, { limit: "1" }); });
  if (cfg.igUserId) await line("Instagram DMs", async () => { await graph(cfg, f, "GET", `/${cfg.pageId}/conversations`, { platform: "instagram", limit: "1" }); });
  await line("Insights", async () => { await graph(cfg, f, "GET", `/${cfg.pageId}/insights`, { metric: "page_follows", period: "day" }); });
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv.includes("--check")) {
  const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1]; };
  const root = resolveRoot({ dir: arg("--dir"), global: process.argv.includes("--global") });
  const settings = loadSettings(root);
  const offices = settings.offices.map((o) => o.id);
  const id = arg("--office") ?? (offices.length === 1 ? offices[0] : "");
  const cfg = offices.includes(id) ? officeMetaConfig(root, id, offices, !settings.multiOffice) : null;
  if (!cfg) { console.error("No unique, usable Meta configuration for the selected office. Pass --office <id> for multiple offices. See docs/AGENCY.md."); process.exit(1); }
  for (const l of await checkMeta(cfg)) console.log(l);
}

// ---- publishing ----
export interface Published { id: string; url: string }
const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const POLL_MS = 2000, POLL_MAX = 60e3;

function fileBlob(file: string): { blob: Blob; name: string } {
  const data = fs.readFileSync(file);
  const ext = path.extname(file).toLowerCase();
  const type = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
  return { blob: new Blob([new Uint8Array(data)], { type }), name: path.basename(file) };
}

export function metaClient(cfg: MetaConfig, f: Fetch = fetch, sleep: (ms: number) => Promise<void> = sleepMs) {
  const g = <T = any>(method: "GET" | "POST", p: string, params?: Record<string, unknown> | FormData) => graph<T>(cfg, f, method, p, params ?? {});
  // a photo uploaded to the page; unpublished ones give a media id (and a public URL Instagram can fetch)
  const pagePhoto = async (file: string, published: boolean, caption?: string) => {
    const form = new FormData();
    const { blob, name } = fileBlob(file);
    form.set("source", blob, name);
    form.set("published", published ? "true" : "false");
    if (caption) form.set("caption", caption);
    return g<{ id: string; post_id?: string }>("POST", `/${cfg.pageId}/photos`, form);
  };
  const fbUrl = (id: string) => `https://www.facebook.com/${id}`;
  return {
    async publishFacebook(post: { text: string; images: string[] }, beforePublish = () => {}): Promise<Published> {
      if (!post.images.length) { beforePublish(); const r = await g<{ id: string }>("POST", `/${cfg.pageId}/feed`, { message: post.text }); return { id: r.id, url: fbUrl(r.id) }; }
      if (post.images.length === 1) { beforePublish(); const r = await pagePhoto(post.images[0], true, post.text); const id = r.post_id ?? r.id; return { id, url: fbUrl(id) }; }
      const media: Array<{ media_fbid: string }> = [];
      for (const file of post.images) media.push({ media_fbid: (await pagePhoto(file, false)).id });
      beforePublish();
      const r = await g<{ id: string }>("POST", `/${cfg.pageId}/feed`, { message: post.text, attached_media: media });
      return { id: r.id, url: fbUrl(r.id) };
    },
    async publishInstagram(post: { text: string; images: string[] }, beforePublish = () => {}): Promise<Published> {
      if (!cfg.igUserId) throw new Error("no igUserId in meta.json");
      if (!post.images.length) throw new Error("Instagram needs at least one image");
      const urls: string[] = [];
      for (const file of post.images) {
        const { id } = await pagePhoto(file, false);
        const r = await g<{ images?: Array<{ source: string }> }>("GET", `/${id}`, { fields: "images" });
        if (!r.images?.[0]?.source) throw new Error("the uploaded image has no public URL");
        urls.push(r.images[0].source);
      }
      let container: string;
      if (urls.length === 1) container = (await g<{ id: string }>("POST", `/${cfg.igUserId}/media`, { image_url: urls[0], caption: post.text })).id;
      else {
        const children: string[] = [];
        for (const u of urls) children.push((await g<{ id: string }>("POST", `/${cfg.igUserId}/media`, { image_url: u, is_carousel_item: "true" })).id);
        container = (await g<{ id: string }>("POST", `/${cfg.igUserId}/media`, { media_type: "CAROUSEL", children: children.join(","), caption: post.text })).id;
      }
      for (let waited = 0; ; waited += POLL_MS) {
        const st = (await g<{ status_code?: string }>("GET", `/${container}`, { fields: "status_code" })).status_code;
        if (st === "FINISHED") break;
        if (st === "ERROR" || st === "EXPIRED") throw new Error(`Instagram could not prepare the post (${st})`);
        if (waited >= POLL_MAX) throw new Error("Instagram did not finish preparing the post within 60 s (status_code never FINISHED)");
        await sleep(POLL_MS);
      }
      beforePublish();
      const { id } = await g<{ id: string }>("POST", `/${cfg.igUserId}/media_publish`, { creation_id: container });
      // published now: a failed link read must not fail the step (a retry would post it a second time)
      const link = await g<{ permalink?: string }>("GET", `/${id}`, { fields: "permalink" }).then((r) => r.permalink, () => undefined) ?? `https://www.instagram.com/`;
      return { id, url: link };
    },

    // ---- numbers ----
    async postInsights(ids: { facebookId?: string; instagramId?: string }) {
      const val = (data: any[] | undefined, name: string) => { const x = (data ?? []).find((d) => d.name === name); const v = x?.values?.[0]?.value ?? x?.total_value?.value; return v; };
      const num = (v: unknown) => (typeof v === "number" ? v : 0);
      const out: { facebook?: { reach: number; impressions: number; reactions: number; comments: number; shares: number }; instagram?: { reach: number; views: number; likes: number; comments: number; shares: number; saved: number } } = {};
      if (ids.facebookId) {
        const ins = await g<{ data?: any[] }>("GET", `/${ids.facebookId}/insights`, { metric: "post_impressions_unique,post_impressions,post_reactions_by_type_total" });
        const post = await g<any>("GET", `/${ids.facebookId}`, { fields: "comments.summary(true).limit(0),shares" });
        const reactions = val(ins.data, "post_reactions_by_type_total");
        out.facebook = {
          reach: num(val(ins.data, "post_impressions_unique")), impressions: num(val(ins.data, "post_impressions")),
          reactions: reactions && typeof reactions === "object" ? Object.values(reactions as Record<string, unknown>).reduce<number>((a, b) => a + num(b), 0) : 0,
          comments: num(post?.comments?.summary?.total_count), shares: num(post?.shares?.count),
        };
      }
      if (ids.instagramId) {
        const ins = await g<{ data?: any[] }>("GET", `/${ids.instagramId}/insights`, { metric: "reach,views,likes,comments,shares,saved" });
        out.instagram = { reach: num(val(ins.data, "reach")), views: num(val(ins.data, "views")), likes: num(val(ins.data, "likes")), comments: num(val(ins.data, "comments")), shares: num(val(ins.data, "shares")), saved: num(val(ins.data, "saved")) };
      }
      return out;
    },
    async accountCounts(): Promise<{ facebook: number; instagram?: number }> {
      const page = await g<{ followers_count?: number; fan_count?: number }>("GET", `/${cfg.pageId}`, { fields: "followers_count,fan_count" });
      const ig = cfg.igUserId ? await g<{ followers_count?: number }>("GET", `/${cfg.igUserId}`, { fields: "followers_count" }) : undefined;
      return { facebook: page.followers_count ?? page.fan_count ?? 0, ...(ig ? { instagram: ig.followers_count ?? 0 } : {}) };
    },

    // ---- the inbox ----
    // Messenger and Instagram conversations with messages since `since` (the last 10 of each).
    async fetchDMs(since: number): Promise<Fetched[]> {
      const out: Fetched[] = [];
      for (const platform of ["messenger", "instagram"] as const) {
        if (platform === "instagram" && !cfg.igUserId) continue;
        const own = platform === "instagram" ? cfg.igUserId : cfg.pageId;
        const r = await g<{ data?: any[] }>("GET", `/${cfg.pageId}/conversations`, { platform, fields: "participants,updated_time,messages.limit(10){id,from,message,created_time}", limit: "25" });
        for (const c of r.data ?? []) {
          const other = (c.participants?.data ?? []).find((x: any) => x.id !== own && x.id !== cfg.pageId);
          if (!other) continue;
          const messages: InboxMessage[] = (c.messages?.data ?? [])
            .map((x: any) => ({ id: String(x.id), from: x.from?.id === own || x.from?.id === cfg.pageId ? "page" : "customer", text: String(x.message ?? ""), at: timeOf(x.created_time) }) as InboxMessage)
            .filter((x: InboxMessage) => x.at >= since).sort((a: InboxMessage, b: InboxMessage) => a.at - b.at);
          if (messages.length) out.push({ channel: platform === "instagram" ? "instagram_dm" : "messenger", externalId: String(c.id), customer: { id: String(other.id), name: String(other.name ?? other.username ?? other.id) }, messages });
        }
      }
      return out;
    },
    // Top-level comments (and the replies under them) on the given posts, since `since`. One thread per top-level comment.
    async fetchComments(posts: Array<{ platform: "facebook" | "instagram"; id: string }>, since: number): Promise<Fetched[]> {
      const out: Fetched[] = [];
      for (const post of posts) {
        const fb = post.platform === "facebook";
        const r = await g<{ data?: any[] }>("GET", `/${post.id}/comments`, fb
          ? { fields: "id,from,message,created_time,comments{id,from,message,created_time}", filter: "toplevel", limit: "50" }
          : { fields: "id,from,username,text,timestamp,replies{id,from,username,text,timestamp}", limit: "50" });
        for (const c of r.data ?? []) {
          const own = fb ? cfg.pageId : cfg.igUserId;
          const msg = (x: any): InboxMessage => ({ id: String(x.id), from: x.from?.id && x.from.id === own ? "page" : "customer", text: String((fb ? x.message : x.text) ?? ""), at: timeOf(fb ? x.created_time : x.timestamp) });
          const messages = [msg(c), ...((fb ? c.comments?.data : c.replies?.data) ?? []).map(msg)].filter((x) => x.at >= since).sort((a, b) => a.at - b.at);
          if (!messages.length) continue;
          const name = fb ? c.from?.name : c.username ?? c.from?.username;
          out.push({ channel: fb ? "facebook_comment" : "instagram_comment", externalId: String(c.id), customer: { id: String(c.from?.id ?? name ?? c.id), name: String(name ?? "?") }, messages });
        }
      }
      return out;
    },
    // A DM answer inside the 24-hour window (the caller checks it).
    async sendDM(t: Thread, text: string): Promise<{ id: string }> {
      const r = await g<{ message_id: string }>("POST", `/${cfg.pageId}/messages`, { recipient: { id: t.customer.id }, messaging_type: "RESPONSE", message: { text } });
      if (!r.message_id) throw new Error("Meta did not return a message ID");
      return { id: r.message_id };
    },
    // A reply under a comment: Facebook /{comment}/comments, Instagram /{comment}/replies.
    async replyComment(t: Thread, text: string): Promise<{ id: string }> {
      const r = await g<{ id: string }>("POST", `/${t.externalId}/${t.channel === "instagram_comment" ? "replies" : "comments"}`, { message: text });
      if (!r.id) throw new Error("Meta did not return a comment ID");
      return { id: r.id };
    },
  };
}
export type MetaClient = ReturnType<typeof metaClient>;

const timeOf = (s: unknown) => Date.parse(String(s ?? "").replace(/([+-]\d{2})(\d{2})$/, "$1:$2")) || 0;

export interface PublishPayload { platforms: Array<"facebook" | "instagram">; captions: { facebook?: string; instagram?: string } }
// The meta.publish handler's work: each platform once. A platform already in `progress` (an earlier try, or before a restart) is
// skipped; each one is saved as soon as it is live, so a failure on the next does not post it again.
export async function runPublish(client: MetaClient, p: PublishPayload, images: string[], progress: Record<string, unknown>, save: (x: Record<string, unknown>) => void): Promise<{ text: string; links: string[] }> {
  const done: Record<string, Published> = { ...(progress as Record<string, Published>) };
  for (const platform of p.platforms) {
    if (done[platform]?.id) continue;
    if (progress[platform] === "sending") throw new Error(`${platform}: Meta may already have published this post. Check the account before asking again.`);
    const text = p.captions[platform] ?? "";
    try {
      const beforePublish = () => save({ [platform]: "sending" });
      const r = platform === "facebook" ? await client.publishFacebook({ text, images }, beforePublish) : await client.publishInstagram({ text, images }, beforePublish);
      if (!r.id) throw new Error("Meta did not return a post ID");
      done[platform] = r;
      save({ [platform]: r });
    } catch (err) { throw new Error(`${platform === "facebook" ? "Facebook" : "Instagram"}: ${(err as Error).message}`); }
  }
  const links = p.platforms.map((x) => done[x]?.url).filter((x): x is string => !!x);
  return { text: p.platforms.map((x) => `${x === "facebook" ? "Facebook" : "Instagram"}: ${done[x]?.url ?? "-"}`).join("\n"), links };
}

// meta_insights: each post the office published in the window (one line per request, Facebook and Instagram together), and the
// followers now. Reach and engagement add up both platforms; engagement = reactions/likes + comments + shares + saves; rate in %.
export interface PostRef { action: number; at: number; caption: string; facebookId?: string; instagramId?: string }
export interface InsightsReport { days: number; posts: Array<{ action: number; date: string; platforms: string[]; caption: string; reach: number; engagement: number; rate: number }>; followers: { facebook: number; instagram?: number } }
const CACHE_MS = 3600e3;
export async function insightsReport(client: MetaClient, posts: PostRef[], days: number, now: number, cache: Map<string, { at: number; report: InsightsReport }>): Promise<InsightsReport> {
  const key = `${days}:${posts.map((p) => p.action).join(",")}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < CACHE_MS) return hit.report;
  const rows: InsightsReport["posts"] = [];
  for (const p of posts) {
    const r = await client.postInsights({ facebookId: p.facebookId, instagramId: p.instagramId });
    const reach = (r.facebook?.reach ?? 0) + (r.instagram?.reach ?? 0);
    const engagement = (r.facebook ? r.facebook.reactions + r.facebook.comments + r.facebook.shares : 0)
      + (r.instagram ? r.instagram.likes + r.instagram.comments + r.instagram.shares + r.instagram.saved : 0);
    const d = new Date(p.at);
    rows.push({ action: p.action, date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`,
      platforms: [p.facebookId ? "facebook" : "", p.instagramId ? "instagram" : ""].filter(Boolean), caption: p.caption.replace(/\s+/g, " ").slice(0, 80),
      reach, engagement, rate: reach ? Math.round((engagement / reach) * 1000) / 10 : 0 });
  }
  const report = { days, posts: rows, followers: await client.accountCounts() };
  cache.set(key, { at: now, report });
  return report;
}
