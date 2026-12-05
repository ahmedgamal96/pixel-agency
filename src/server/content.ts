// The content department's posts: what a post is, which status moves are allowed, and when a post is due to be published.
// Pure: the office (index.ts) keeps posts in content.json, publishes Meta posts itself and gives TikTok / LinkedIn to the publisher.

export type Platform = "facebook" | "instagram" | "tiktok" | "linkedin";
export type PostStatus = "draft" | "review" | "approved" | "publishing" | "published" | "partly_published" | "failed" | "rejected";
export interface Media { path: string; kind: "image" }
export interface PlatformResult { id?: string; url?: string; error?: string; tries: number; at?: number; task?: number }
export interface Post {
  id: number; platforms: Platform[]; at: number; pillar: string; captions: Partial<Record<Platform, string>>; media: Media[];
  status: PostStatus; by: string; notes: Array<{ ts: number; by: string; text: string }>; results: Partial<Record<Platform, PlatformResult>>;
  approvedAt?: number; created: number; updated: number;
}

export const PLATFORMS: readonly Platform[] = ["facebook", "instagram", "tiktok", "linkedin"];
export const META_PLATFORMS: readonly Platform[] = ["facebook", "instagram"];
export const BROWSER_PLATFORMS = ["tiktok", "linkedin"] as const;
export const LIMITS: Record<Platform, number> = { facebook: 63206, instagram: 2200, tiktok: 2200, linkedin: 3000 };
export const MAX_CAROUSEL = 10;
export const MAX_TRIES = 3;
export const RETRY_MS = 10 * 60e3;
const NEEDS_IMAGE: readonly Platform[] = ["instagram", "tiktok"];

// The problems that keep a post from going to Ahmed (empty = ready).
export function validatePost(p: Partial<Post>): string[] {
  const out: string[] = [];
  const platforms = Array.isArray(p.platforms) ? p.platforms : [];
  if (!platforms.length) out.push("at least one platform is needed");
  for (const pl of platforms) if (!PLATFORMS.includes(pl)) out.push(`unknown platform: ${String(pl)}`);
  for (const pl of platforms.filter((x) => PLATFORMS.includes(x))) {
    const c = p.captions?.[pl];
    if (typeof c !== "string" || !c.trim()) out.push(`${pl}: the caption is missing`);
    else if (c.length > LIMITS[pl]) out.push(`${pl}: the caption has ${c.length} characters, the limit is ${LIMITS[pl]}`);
  }
  const media = Array.isArray(p.media) ? p.media : [];
  for (const pl of platforms.filter((x) => NEEDS_IMAGE.includes(x))) if (!media.length) out.push(`${pl}: at least one image is needed`);
  if (media.length > MAX_CAROUSEL) out.push(`at most ${MAX_CAROUSEL} images (${media.length} given)`);
  for (const m of media) if (!m || typeof m.path !== "string" || !m.path || m.kind !== "image") out.push("every media item is an image with a path");
  if (typeof p.at !== "number" || !Number.isFinite(p.at)) out.push("the publish time is missing");
  return out;
}

const MOVES: Record<PostStatus, PostStatus[]> = {
  draft: ["review"],
  review: ["approved", "rejected", "draft"],
  approved: ["publishing", "review"],
  publishing: ["published", "partly_published", "failed"],
  partly_published: ["publishing"],
  failed: ["publishing", "review"],
  published: [],
  rejected: [],
};

export function setStatus(post: Post, to: PostStatus, by: string, note?: string): Post {
  if (!MOVES[post.status]?.includes(to)) throw new Error(`bad move ${post.status}→${to}`);
  const now = Date.now();
  const next: Post = { ...post, status: to, updated: now, notes: note ? [...post.notes, { ts: now, by, text: note }] : post.notes };
  if (to === "approved") {
    next.approvedAt = now;
    // a new approval gives the platforms not yet published their tries back
    next.results = Object.fromEntries(Object.entries(post.results ?? {}).map(([k, r]) => [k, r && !r.id && !r.url ? { ...r, tries: 0, error: undefined, at: undefined } : r]));
  }
  if (to === "review" || to === "draft") delete next.approvedAt;
  return next;
}

const LOCKED: readonly PostStatus[] = ["publishing", "published", "partly_published"];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// An edit to what is published (captions, media, platforms) of an approved post needs a new approval; moving the time does not.
export function editPost(post: Post, patch: Partial<Pick<Post, "platforms" | "at" | "pillar" | "captions" | "media">>, by: string): Post {
  if (LOCKED.includes(post.status)) throw new Error(`a ${post.status} post cannot be edited`);
  const next: Post = { ...post, updated: Date.now() };
  if (patch.platforms !== undefined) next.platforms = patch.platforms;
  if (patch.at !== undefined) next.at = patch.at;
  if (patch.pillar !== undefined) next.pillar = patch.pillar;
  if (patch.captions !== undefined) next.captions = patch.captions;
  if (patch.media !== undefined) next.media = patch.media;
  const content = !same(next.platforms, post.platforms) || !same(next.captions, post.captions) || !same(next.media, post.media);
  if (post.status === "approved" && content) {
    next.status = "review";
    delete next.approvedAt;
    next.notes = [...post.notes, { ts: next.updated, by, text: "edited after approval: needs a new approval" }];
  }
  return next;
}

const done = (r?: PlatformResult) => !!(r?.id || r?.url);
// A platform still to publish: no result yet, under the try limit, and 10 minutes after its last failed try.
const pending = (r: PlatformResult | undefined, now: number) => !done(r) && (r?.tries ?? 0) < MAX_TRIES && (!r?.at || !r.error || now - r.at >= RETRY_MS);

// What the tick publishes now: Meta posts the office sends itself, and TikTok / LinkedIn items for the publisher.
export function duePosts(posts: Post[], now: number): { meta: Post[]; browser: Array<{ post: Post; platform: "tiktok" | "linkedin" }> } {
  const meta: Post[] = [], browser: Array<{ post: Post; platform: "tiktok" | "linkedin" }> = [];
  for (const p of posts) {
    if (p.at > now) continue;
    if (p.status === "approved" || p.status === "partly_published") {
      if (p.platforms.some((pl) => META_PLATFORMS.includes(pl) && pending(p.results[pl], now))) meta.push(p);
    }
    if (p.status === "approved" || p.status === "publishing" || p.status === "partly_published") {
      for (const pl of BROWSER_PLATFORMS) if (p.platforms.includes(pl) && pending(p.results[pl], now)) browser.push({ post: p, platform: pl });
    }
  }
  return { meta, browser };
}
