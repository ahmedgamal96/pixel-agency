import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { readJsonSafe, writeJsonAtomicSync } from "./fsutil.js";
import { checkClientPath, mkdirClient, relativeClientPath } from "./client-guard.js";

export interface Client {
  id: string; name: string; folder: string; marker: string; kind: "client" | "leads"; status: "active" | "paused" | "missing";
  services: string[]; kpis: string[]; accounts: string[]; added: number;
}
const sections = ["brief", "assets", "designs", "reports", "ads"] as const;
const deliveries = ["designs", "reports", "copy", "other"] as const;
export type DeliveryKind = typeof deliveries[number];
export type ClientMap = Record<typeof sections[number], string[]> & { deliver: Record<DeliveryKind, string>; other: Record<string, string> };
export interface ClientDraft {
  folder: string; name: string; kind: Client["kind"]; services: string[]; kpis: string[]; accounts: string[];
  map: ClientMap; summary: string; team: Array<{ employee: string; role: string }>; folderIdentity?: string;
}
export interface Delivery { task: number; path: string; at: number; approved?: number }
const meta = "_agency";
const item = (text: unknown, max = 500) => typeof text === "string" ? text.replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, max) : "";
const safe = (v: unknown) => typeof v === "string" && relativeClientPath(v.trim().replace(/\/+$/, "")) ? v.trim().replace(/\/+$/, "") : undefined;
export function clientRootPath(input: string, cloud: string, force: boolean) {
  if (!path.isAbsolute(input)) throw Error("استخدم المسار الكامل لمجلد Active Clients.");
  const real = fs.realpathSync(input);
  if (!fs.lstatSync(real).isDirectory()) throw Error("مسار العملاء لازم يكون مجلد.");
  if (!force && !real.startsWith(cloud + path.sep)) throw Error("المسار خارج Drive for desktop. أكّد اختيار المسار.");
  if (real === path.parse(real).root) throw Error("اختار مجلد العملاء نفسه.");
  return real;
}

function folderPath(root: string, name: string) {
  if (name.includes("/") || name.startsWith(".") || name.startsWith("_")) throw Error("اختار مجلد عميل مباشر من Active Clients.");
  const result = checkClientPath(root, name);
  if (!fs.lstatSync(result).isDirectory()) throw Error("مجلد العميل مش متاح.");
  return result;
}
const markerOf = (root: string) => {
  try {
    const file = checkClientPath(root, `${meta}/client.json`);
    if (!fs.lstatSync(file).isFile() || fs.statSync(file).size > 4096) return;
    const marker = JSON.parse(fs.readFileSync(file, "utf8")).marker;
    return typeof marker === "string" ? marker : undefined;
  } catch { return; }
};
export function discover(root: string, known: Client[]) {
  if (fs.realpathSync(root) !== root) throw Error("مجلد Active Clients اتغيّر.");
  const list = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory() && !/^[._]/.test(d.name))
    .flatMap(d => {
      try { return [{ folder: d.name, marker: markerOf(folderPath(root, d.name)) }]; }
      catch { return []; }
    });
  const moved: { client: Client; folder: string }[] = [], missing: Client[] = [];
  const used = new Set<string>();
  for (const client of known) {
    const matches = list.filter(f => f.marker === client.marker);
    if (matches.length !== 1) { missing.push(client); continue; }
    used.add(matches[0].folder);
    if (client.folder !== matches[0].folder || client.status === "missing") moved.push({ client, folder: matches[0].folder });
  }
  const added = list.filter(e => !e.marker && !used.has(e.folder) && !known.some(c => c.folder === e.folder)).map(e => e.folder);
  return { added, missing, moved };
}

export function parseClientMap(markdown: string): ClientMap {
  const block = markdown.split(/^## الخريطة\s*$/m)[1]?.split(/^## /m)[0] ?? "";
  const read: Record<string, string[]> = {};
  for (const line of block.split("\n")) {
    const entry = /^\s*-\s+([a-z_.-]+):\s*(.*)$/i.exec(line);
    if (entry) read[entry[1]] = entry[2].split(",").flatMap(s => safe(s) ?? []);
  }
  return {
    brief: read.brief ?? read.briefs ?? [], assets: read.assets ?? [], designs: read.designs ?? [], reports: read.reports ?? [], ads: read.ads ?? [],
    deliver: Object.fromEntries(deliveries.map(k => [k, read["deliver." + k]?.[0] ?? "_agency/deliveries"])) as ClientMap["deliver"],
    other: Object.fromEntries(Object.entries(read).filter(([key, values]) => key.startsWith("other.") && values[0]).map(([key, values]) => [key.slice(6), values[0]])),
  };
}
export function validateClientDraft(value: unknown): ClientDraft {
  if (!value || typeof value !== "object") throw Error("بيانات العميل مطلوبة.");
  const v = value as ClientDraft, folder = item(v.folder, 180), name = item(v.name, 100);
  if (!folder || folder !== v.folder || !relativeClientPath(folder) || folder.includes("/") || /^[._]/.test(folder) || !name || !["client", "leads"].includes(v.kind)) throw Error("اسم ومجلد ونوع العميل مطلوبين.");
  const list = (entries: unknown) => Array.isArray(entries) ? [...new Set(entries.slice(0, 20).map(e => item(e)).filter(Boolean))] : [];
  const routes = (entries: unknown) => {
    if (!Array.isArray(entries)) return [];
    if (entries.length > 20 || entries.some(x => !safe(x))) throw Error("خريطة العميل تستخدم مسارات نسبية جوّه مجلده.");
    return entries.map(x => safe(x)!);
  };
  const map = parseClientMap("");
  for (const key of sections) map[key] = routes(v.map?.[key]);
  for (const key of deliveries) if (v.map?.deliver?.[key]) map.deliver[key] = routes([v.map.deliver[key]])[0];
  for (const [key, val] of Object.entries(v.map?.other ?? {}).slice(0, 15)) if (/^[a-z][a-z-]+$/.test(key)) map.other[key] = routes([val])[0];
  if (Object.values(map.deliver).some(d => d === "_agency" || /^(?:_agency\/)?(?:client\.(?:md|json)|preferences\.md|lessons\.md|deliveries\.md)(?:\/|$)/i.test(d))) throw Error("اختار مجلد تسليم منفصل عن ملفات إدارة العميل.");
  const team = Array.isArray(v.team) ? v.team.slice(0, 30).map(e => ({ employee: item(e?.employee, 65), role: item(e?.role, 120) })) : [];
  if (team.some(e => !e.employee || !e.role) || new Set(team.map(e => e.employee)).size !== team.length) throw Error("أعضاء فريق العميل أو أدوارهم غير صالحة.");
  return { name, folder, kind: v.kind, services: list(v.services), kpis: list(v.kpis), accounts: list(v.accounts), map, team, summary: item(v.summary, 4000),
    ...(v.folderIdentity ? { folderIdentity: v.folderIdentity } : {}) };
}

export class ClientOffice {
  private readonly file: string;
  private readonly deliveryFile: string;
  constructor(data: string, private root: () => string | null) {
    this.file = path.join(data, "clients.json");
    this.deliveryFile = path.join(data, "client-deliveries.json");
  }
  list() { return readJsonSafe<Client[]>(this.file, () => [], { validate: Array.isArray, label: "clients" }); }
  save(list: Client[]) { writeJsonAtomicSync(this.file, list); }
  get(id: string) { return this.list().find(c => c.id === id); }
  deliveries(id: string) { return this.deliveryDoc()[id] ?? []; }
  private deliveryDoc() { return readJsonSafe<Record<string, Delivery[]>>(this.deliveryFile, () => ({}), { label: "client deliveries" }); }
  folder(name: string) {
    const root = this.root();
    if (!root) throw Error("مجلد Active Clients لسه مش متوصل.");
    return folderPath(root, name);
  }
  identity(name: string) {
    const st = fs.statSync(this.folder(name));
    return `${st.dev}:${st.ino}:${st.birthtimeMs}`;
  }
  base(id: string, active = true) {
    const client = this.get(id);
    if (!client || active && client.status !== "active") throw Error("مجلد العميل متوقف أو غير متاح.");
    const folder = this.folder(client.folder);
    if (markerOf(folder) !== client.marker) throw Error("علامة مجلد العميل مش مطابقة.");
    return folder;
  }
  refresh() {
    const root = this.root();
    if (!root) return { added: [], missing: [], moved: [] };
    const all = this.list(), diff = discover(root, all);
    for (const c of diff.missing) if (c.status !== "missing") c.status = "missing";
    for (const change of diff.moved) {
      change.client.folder = change.folder;
      if (change.client.status === "missing") change.client.status = "paused";
    }
    if (diff.missing.length || diff.moved.length) this.save(all);
    return diff;
  }
  onboard(draft: ClientDraft) {
    const dir = this.folder(draft.folder), list = this.list();
    if (draft.folderIdentity !== this.identity(draft.folder) || list.some(c => c.folder === draft.folder) || markerOf(dir)) throw Error("مجلد العميل اتغيّر أو مربوط بالفعل.");
    const c: Client = { id: randomUUID().slice(0, 10), marker: randomUUID(), name: draft.name, folder: draft.folder, kind: draft.kind,
      status: "active", services: draft.services, kpis: draft.kpis, accounts: draft.accounts, added: Date.now() };
    mkdirClient(dir, meta);
    const lines = sections.map(k => `- ${k}: ${draft.map[k].join(", ")}`);
    for (const k of deliveries) lines.push(`- deliver.${k}: ${draft.map.deliver[k]}`);
    for (const [key, value] of Object.entries(draft.map.other)) lines.push(`- other.${key}: ${value}`);
    const md = [`# ${c.name}`, draft.summary, "## الخدمات", ...c.services.map(x => "- " + x), "## KPIs", ...c.kpis.map(x => "- " + x),
      "## الحسابات", ...c.accounts.map(x => "- " + x), "## الفريق", ...draft.team.map(e => `- ${e.employee}: ${e.role}`), "## الخريطة", ...lines].join("\n\n") + "\n";
    const docs = { "client.md": md, "preferences.md": "# تفضيلات العميل\n", "lessons.md": "# دروس العميل\n", "client.json": JSON.stringify({ marker: c.marker, name: c.name }, null, 2) + "\n" };
    const files = Object.keys(docs).map(file => checkClientPath(dir, `${meta}/${file}`, "write"));
    if (files.some(file => fs.existsSync(file))) throw Error("ملفات إدارة العميل موجودة بالفعل. راجعها قبل الاعتماد.");
    const created: string[] = [];
    try {
      Object.entries(docs).forEach(([, data], i) => {
        const fd = fs.openSync(files[i], "wx", 0o640);
        created.push(files[i]);
        try { fs.writeFileSync(fd, data); } finally { fs.closeSync(fd); }
      });
      this.save([...list, c]);
    } catch (e) { for (const file of created.reverse()) fs.rmSync(file, { force: true }); throw e; }
    return c;
  }
  text(id: string, name: "client.md" | "preferences.md" | "lessons.md") {
    try {
      const file = checkClientPath(this.base(id, false), `${meta}/${name}`);
      if (!fs.lstatSync(file).isFile() || fs.statSync(file).size > 250_000) return "";
      const text = fs.readFileSync(file, "utf8");
      return name === "lessons.md" ? text.split("\n").filter(l => l.startsWith("- ")).slice(-20).join("\n") : text;
    } catch { return ""; }
  }
  map(id: string) { return parseClientMap(this.text(id, "client.md")); }
  note(id: string, kind: "preferences" | "lessons", text: string) {
    const file = checkClientPath(this.base(id), `${meta}/${kind}.md`);
    const fd = fs.openSync(file, fs.constants.O_APPEND | fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW);
    try { fs.writeFileSync(fd, `\n- ${item(text, 4000)}\n`); }
    finally { fs.closeSync(fd); }
  }
  record(id: string, task: number, relative: string, approved = false) {
    const doc = this.deliveryDoc(), all = doc[id] ??= [];
    if (approved) {
      const old = all.find(d => d.path === relative && d.task === task);
      if (!old || old.approved) return;
      old.approved = Date.now();
    } else if (!all.some(d => d.task === task && d.path === relative)) all.push({ task, path: relative, at: Date.now() });
    const file = checkClientPath(this.base(id), `${meta}/deliveries.md`, "write");
    const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o640);
    try { fs.writeFileSync(fd, `- ${new Date().toISOString()} · #${task} · ${relative} · ${approved ? "اتعتمد" : "اتسلّم"}\n`); }
    finally { fs.closeSync(fd); }
    writeJsonAtomicSync(this.deliveryFile, doc);
  }
}
