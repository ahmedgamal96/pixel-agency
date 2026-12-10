import { createHash } from "node:crypto";
import { LIMITS, scanText, skillCatalog, type Flag } from "./skills.js";
import { qualityId, splitMarkdown } from "./skills-lib.js";

export interface SkillSource { repo: string; path: string; note?: string; added: string }
export interface RemoteSkill {
  source: string; repo: string; sha: string; path: string; name: string; description: string; license: string | null;
  files: Array<[string, number]>; hash: string;
}
export type RemoteFolder = Omit<RemoteSkill, "hash">;
export interface ScannedSkill extends RemoteSkill { flags: Flag[]; scripts: string[] }
export const DEFAULT_SKILL_SOURCES: SkillSource[] = [{ repo: "anthropics/skills", path: "skills", added: "default" }];
const SHA = /^[a-f0-9]{40}$/;
const HASH = /^[a-f0-9]{64}$/;
const API = "https://api.github.com";
const RAW = "https://raw.githubusercontent.com";
const token = () => process.env.GITHUB_TOKEN?.trim();
type Fetch = typeof fetch;

export const safeSkillPath = (v: unknown): v is string => typeof v === "string" && v.length > 0 && v.length < 300
  && v.split("/").every(p => p !== "." && p !== ".." && /^[\p{L}\p{N}_.() +@-]+$/u.test(p));
export const normalizedRepo = (v: unknown) => typeof v === "string" && /^[\w.-]+\/[\w.-]+$/.test(v)
  && safeSkillPath(v) ? v.toLowerCase() : undefined;
export const sourceKey = (s: { repo: string; path: string }) => s.repo.toLowerCase() + ":" + s.path;
export function normalizeSource(value: unknown): SkillSource | undefined {
  if (!value || typeof value !== "object") return;
  const { repo, path = "skills", note, added } = value as Partial<SkillSource>;
  const normalized = normalizedRepo(repo);
  if (!normalized || (path !== "" && !safeSkillPath(path))) return;
  return { repo: normalized, path, ...(typeof note === "string" && note.trim() ? { note: note.trim().slice(0, 500) } : {}),
    added: typeof added === "string" && added ? added.slice(0, 40) : new Date().toISOString() };
}

export function licenseAllowed(license: unknown, catalogue = false): license is string {
  return typeof license === "string" && (/^(MIT|Apache-2\.0|BSD-(?:2|3)-Clause|CC-BY-(?:[1-4]\.0))$/i.test(license)
    || (catalogue && /^ISC$/i.test(license)));
}
const licenseFiles = /(^|\/)(license|licence|copying|notice)(\.[^/]+)?$/i;
function licenseIn(text: string) {
  const spdx = /SPDX-License-Identifier:\s*([\w.-]+)/i.exec(text)?.[1];
  if (spdx) return spdx;
  if (/Permission is hereby granted, free of charge/i.test(text)) return "MIT";
  if (/Apache License\s+Version 2\.0/i.test(text)) return "Apache-2.0";
  if (/Redistribution and use in source and binary forms/i.test(text)) return /Neither the name/i.test(text) ? "BSD-3-Clause" : "BSD-2-Clause";
  return null;
}
const script = (p: string) => /(^|\/)(scripts|bin)\//i.test(p) || /\.(py|sh|bash|zsh|js|mjs|cjs|ts|rb|ps1|bat|cmd|pl|exe|wasm)$/i.test(p);
const textFile = (buf: Buffer) => !buf.includes(0) || /^\xff\xfe|^\xfe\xff/.test(buf.toString("latin1", 0, 2));
const decoded = (buf: Buffer) => buf[0] === 0xff && buf[1] === 0xfe ? buf.subarray(2).toString("utf16le")
  : buf[0] === 0xfe && buf[1] === 0xff ? Buffer.from(buf.subarray(2, buf.length - buf.length % 2)).swap16().toString("utf16le")
  : buf.toString("utf8");
const restricted = new Set(["hiddenChars", "secrets"]);
export const isRestrictedFlag = (flag: Flag) => restricted.has(flag.flag);
export const isSkillScript = script;

export class RateLimited extends Error {
  constructor(readonly retryAfter: number) { super("GitHub request limit reached"); }
}

export class SkillRequests {
  private count = 0;
  readonly cached = new Map<string, Buffer>();
  constructor(private readonly fetcher: Fetch = fetch, readonly limit = token() ? 180 : 60) {}
  get remaining() { return this.limit - this.count; }
  private async get(host: string, route: string, max: number) {
    const url = host + route;
    const cached = this.cached.get(url);
    if (cached) return cached;
    if (!this.remaining) throw new RateLimited(Date.now() + 86400_000);
    this.count++;
    const authorization = host === API ? token() : undefined;
    const testHost = host === API ? process.env.PO_SKILLS_API_BASE : process.env.PO_SKILLS_RAW_BASE;
    const res = await this.fetcher((testHost?.replace(/\/$/, "") || host) + route, {
      redirect: "error", signal: AbortSignal.timeout(12000),
      headers: { ...(host === API ? { accept: "application/vnd.github+json" } : {}), ...(authorization && !testHost ? { authorization: `Bearer ${authorization}` } : {}) },
    });
    if (res.status === 403 || res.status === 429) {
      const reset = Number(res.headers.get("x-ratelimit-reset") || 0) * 1000;
      const retry = Number(res.headers.get("retry-after") || 0) * 1000;
      throw new RateLimited(Math.max(reset, Date.now() + (retry || 3600_000)));
    }
    if (!res.ok) throw new Error(`GitHub HTTP ${res.status}`);
    if (Number(res.headers.get("content-length")) > max) {
      await res.body?.cancel();
      throw new Error("skill file exceeds the size limit");
    }
    const parts: Buffer[] = [];
    let size = 0;
    const reader = res.body?.getReader();
    if (reader) {
      try {
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          size += part.value.length;
          if (size > max) { await reader.cancel(); throw new Error("skill file exceeds the size limit"); }
          parts.push(Buffer.from(part.value));
        }
      } finally { reader.releaseLock(); }
    }
    const data = Buffer.concat(parts);
    this.cached.set(url, data);
    return data;
  }
  async json<T>(route: string): Promise<T> {
    return JSON.parse((await this.get(API, route, 10 * 1024 * 1024)).toString("utf8")) as T;
  }
  raw(repo: string, sha: string, file: string, max: number) {
    if (!normalizedRepo(repo) || !SHA.test(sha) || !safeSkillPath(file)) throw new Error("invalid pinned file");
    return this.get(RAW, `/${repo}/${sha}/` + file.split("/").map(encodeURIComponent).join("/"), max);
  }
}

function fileList(files: unknown): files is RemoteFolder["files"] {
  if (!Array.isArray(files) || !files.length || files.length > LIMITS.files) return false;
  const names = new Set<string>();
  let total = 0;
  for (const file of files) {
    if (!Array.isArray(file) || !safeSkillPath(file[0]) || !Number.isSafeInteger(file[1]) || file[1] < 0 || file[1] > LIMITS.file) return false;
    const key = file[0].normalize("NFC").toLowerCase();
    if (names.has(key)) return false;
    names.add(key);
    total += file[1];
  }
  // macOS may put the same case-insensitive path on both sides of a copy.
  return files.some(f => f[0] === "SKILL.md") && total <= LIMITS.bytes &&
    [...names].every(name => name.split("/").slice(0, -1).every((_p, i) => !names.has(name.split("/").slice(0, i + 1).join("/"))));
}
export function remoteAllowed(value: unknown, sources: SkillSource[]): value is RemoteSkill {
  if (!value || typeof value !== "object") return false;
  const r = value as RemoteSkill;
  if (!normalizedRepo(r.repo) || !SHA.test(r.sha) || !HASH.test(r.hash) || !qualityId(r.name) ||
    (r.path !== "" && !safeSkillPath(r.path)) || !fileList(r.files) || !licenseAllowed(r.license, r.source === "catalogue")) return false;
  if (r.source === "catalogue") return skillCatalog().skills.some(e => e.repo.toLowerCase() === r.repo.toLowerCase() && e.path === r.path
    && e.sha === r.sha && e.license === r.license && JSON.stringify(e.files) === JSON.stringify(r.files));
  return r.source === r.repo && sources.some(s => s.repo === r.repo && (!s.path || r.path === s.path || r.path.startsWith(s.path + "/")));
}
export function catalogueFolders(): RemoteFolder[] {
  return skillCatalog().skills.filter(e => qualityId(e.name) && fileList(e.files)).map(e => ({
    source: "catalogue", repo: e.repo.toLowerCase(), sha: e.sha, path: e.path, name: e.name, description: e.description, license: e.license, files: e.files,
  }));
}

type TreeEntry = { path: string; size: number; mode: string; type: string };
export async function listSkillFolders(source: SkillSource, requests: SkillRequests): Promise<RemoteFolder[]> {
  const trusted = normalizeSource(source);
  if (!trusted) throw Error("invalid GitHub skill source");
  const api = "/repos/" + trusted.repo;
  const repo = await requests.json<{ default_branch?: string; private?: boolean; license?: { spdx_id?: string } }>(api);
  if (!repo.default_branch || repo.private) throw new Error("only public GitHub sources can be scouted");
  const head = await requests.json<{ sha: string; commit?: { tree?: { sha?: string } } }>(api + "/commits/" + encodeURIComponent(repo.default_branch));
  if (!SHA.test(head.sha)) throw new Error("GitHub returned an invalid commit");
  const treeSha = head.commit?.tree?.sha ?? head.sha;
  if (!SHA.test(treeSha)) throw new Error("GitHub returned an invalid tree");
  const tree = await requests.json<{ tree: TreeEntry[]; truncated?: boolean }>(api + "/git/trees/" + treeSha + "?recursive=1");
  if (tree.truncated || !Array.isArray(tree.tree)) throw new Error("GitHub returned an incomplete tree");
  const root = trusted.path ? trusted.path + "/" : "";
  const headings = tree.tree.filter(node => node.path.startsWith(root) &&
    (node.path === root + "SKILL.md" || node.path.endsWith("/SKILL.md")) && node.type === "blob" && /^100(?:644|755)$/.test(node.mode));
  const folders = headings.map(node => node.path.slice(0, -"SKILL.md".length).replace(/\/$/, ""));
  const repoLicense = tree.tree.find(node => !node.path.includes("/") && licenseFiles.test(node.path) && node.type === "blob" && node.mode === "100644");
  // Resolve the repository license from the pinned tree. The API license endpoint may report the current branch.
  const fallback = repoLicense && repoLicense.size <= 160_000
    ? licenseIn((await requests.raw(trusted.repo, head.sha, repoLicense.path, 160_000)).toString("utf8"))
    : null;
  return folders.flatMap(folder => {
    const prefix = folder ? folder + "/" : "";
    const children = tree.tree.filter(n => n.path.startsWith(prefix) && !folders.some(f => f !== folder && f.startsWith(prefix) && n.path.startsWith(f + "/")));
    if (children.some(n => n.mode === "120000" || n.type === "commit")) return [];
    const files = children.filter(n => n.type === "blob").map(n => [n.path.slice(prefix.length), n.size] as [string, number]);
    const name = folder.split("/").at(-1) || trusted.repo.split("/")[1];
    if (!fileList(files) || !qualityId(name)) return [];
    return [{ source: trusted.repo, repo: trusted.repo, path: folder, sha: head.sha, name, description: "", license: fallback, files }];
  });
}

export async function skillHeader(r: RemoteFolder, requests: SkillRequests): Promise<RemoteFolder> {
  if (!fileList(r.files)) throw new Error("invalid skill file manifest");
  const raw = (file: string, size: number) => requests.raw(r.repo, r.sha, [r.path, file].filter(Boolean).join("/"), size);
  const md = (await raw("SKILL.md", Math.min(120_000, r.files.find(f => f[0] === "SKILL.md")![1]))).toString("utf8");
  const fields = splitMarkdown(md).fields;
  const localLicense = r.files.find(([file]) => !file.includes("/") && licenseFiles.test(file) && !/^notice/i.test(file));
  const declared = fields.get("license");
  const reference = declared && /(?:^|\s)(license[^\s]*|copying[^\s]*)$/i.exec(declared)?.[1];
  const stated = declared && !reference ? declared : undefined;
  const license = stated ?? (localLicense ? licenseIn((await raw(localLicense[0], Math.min(160_000, localLicense[1]))).toString("utf8")) : r.license);
  return { ...r, license, description: (fields.get("description") || r.description).slice(0, 500) };
}

export function skillHash(files: Map<string, Buffer>): string {
  const hash = createHash("sha256");
  for (const [file, bytes] of [...files].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    hash.update(JSON.stringify([file, bytes.length]) + "\n").update(bytes);
  }
  return hash.digest("hex");
}

export async function fetchSkill(r: RemoteFolder | RemoteSkill, f: SkillRequests | Fetch = new SkillRequests()) {
  const requests = f instanceof SkillRequests ? f : new SkillRequests(f);
  if (!fileList(r.files) || !licenseAllowed(r.license, r.source === "catalogue")) throw new Error("skill licence missing or outside the allowlist");
  const files = new Map<string, Buffer>(), flags: Flag[] = [], scripts: string[] = [];
  for (const [file, size] of r.files) {
    const data = await requests.raw(r.repo, r.sha, [r.path, file].filter(Boolean).join("/"), size);
    if (data.length !== size) throw new Error(`pinned file size changed: ${file}`);
    if (script(file) || data.subarray(0, 2).toString() === "#!") scripts.push(file);
    // The approved license text may quote a shell command as legal boilerplate. The file is still scanned for blocked patterns.
    if (textFile(data)) flags.push(...scanText(decoded(data), file));
    files.set(file, data);
  }
  const blocked = flags.filter(isRestrictedFlag);
  if (blocked.length) throw new Error(blocked.map(f => `${f.flag}: ${f.file}`).join(", ").slice(0, 400));
  const hash = skillHash(files);
  if ("hash" in r && r.hash !== hash) throw new Error("pinned skill hash mismatch");
  return { files, flags, scripts, hash };
}

export async function listSkills(source: SkillSource, f: Fetch = fetch): Promise<ScannedSkill[]> {
  const requests = new SkillRequests(f), found: ScannedSkill[] = [];
  for (const folder of await listSkillFolders(source, requests)) {
    const remote = await skillHeader(folder, requests);
    if (!licenseAllowed(remote.license)) continue;
    try {
      const data = await fetchSkill(remote, requests);
      found.push({ ...remote, hash: data.hash, flags: data.flags, scripts: data.scripts });
    } catch (error) { if (error instanceof RateLimited) throw error; }
  }
  return found;
}

export const remoteSkillUrl = (r: Pick<RemoteSkill, "repo" | "sha" | "path">) => `https://github.com/${r.repo}/tree/${r.sha}${r.path ? "/" + r.path.split("/").map(encodeURIComponent).join("/") : ""}`;
