import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Meta (Facebook Page + Instagram professional account) through the Graph API with plain fetch. The page token lives only in
// ~/.pixel-office/meta.json (mode 600); nothing this module returns or prints contains it.

export interface MetaConfig { pageId: string; igUserId?: string; pageToken: string; graphVersion: string }
export type Fetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

const DEFAULT_VERSION = "v21.0";
export const metaFile = () => path.join(process.env.PIXEL_OFFICE_HOME || path.join(os.homedir(), ".pixel-office"), "meta.json");

let warned = false;
export function loadMetaConfig(file = metaFile()): MetaConfig | null {
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
  const s = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const pageId = s(raw.pageId), pageToken = s(raw.pageToken);
  if (!pageId || !pageToken) return null;
  try {
    if (!warned && process.platform !== "win32" && (fs.statSync(file).mode & 0o077)) {
      warned = true;
      console.warn(`[meta] ${file} can be read by other users: run chmod 600 "${file}"`);
    }
  } catch {}
  const v = s(raw.graphVersion);
  return { pageId, pageToken, graphVersion: /^v\d+\.\d+$/.test(v) ? v : DEFAULT_VERSION, ...(s(raw.igUserId) ? { igUserId: s(raw.igUserId) } : {}) };
}

// The token removed from any text (Graph errors can echo the request).
export function strip(cfg: MetaConfig | null | undefined, text: string): string {
  if (!cfg?.pageToken) return text;
  return text.split(cfg.pageToken).join("«token»");
}

export class GraphError extends Error { constructor(message: string, public status: number, public code?: number) { super(message); } }

// One Graph call. GET params go in the query; POST params as a form (or a FormData for uploads). Errors come back stripped.
export async function graph<T = any>(cfg: MetaConfig, f: Fetch, method: "GET" | "POST" | "DELETE", p: string, params: Record<string, unknown> | FormData = {}): Promise<T> {
  const url = new URL(`https://graph.facebook.com/${cfg.graphVersion}${p.startsWith("/") ? p : `/${p}`}`);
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
  try { res = await f(url, { method, ...(body ? { body } : {}) }); }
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
  const cfg = loadMetaConfig();
  if (!cfg) { console.error(`No usable ${metaFile()} (pageId and pageToken are required): see docs/AGENCY.md`); process.exit(1); }
  for (const l of await checkMeta(cfg)) console.log(l);
}
