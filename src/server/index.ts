import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { spawn, execFile, execFileSync } from "node:child_process";
import express, { type Request } from "express";
import { WebSocketServer, WebSocket } from "ws";
import { Employee, listConnectors, type EmployeeConfig } from "./employee.js";
import { CHAT_IMAGE_MAX, imageMediaType, type ImageInput } from "./chat-images.js";
import { Store } from "./store.js";
import { Meeting } from "./meeting.js";
import { Board, TASK_STATUSES, IDEA_STATUSES, type TaskStatus, type Task, type IdeaStatus, type Effort } from "./board.js";
import { expandHome, ensureWorktree, loadEmployees, loadEmployee, listSkills, listProjectSkills, writeAgentFile, createEmployeeDir, archiveEmployeeDir, writeSkill, readSkill, deleteSkill, syncClaudeAgents } from "./agents.js";
import { loadSettings, ensureProjectIgnores, configPath, readRawConfig, writeRawConfig, officeDefFromRaw, officeIdOf, officeSecretFile, absPath, displayPath, rootFromEnv, initRoot, PKG_ROOT, THEMES, type OfficeDef, type Theme } from "./config.js";
import { loadLocale, availableLocales, detectLocale, Translator } from "./i18n.js";
import { initRuntime, t } from "./runtime.js";
import crypto from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { teamStats, validateProposal, type Proposal, type ScheduleSpec, type Change } from "./org.js";
import { listCapabilities, applyCapabilities, canStaffOffice, hasHrCapability, HR_CAPABILITY, metaCapabilities } from "./capabilities.js";
import { officeToolDefs, type RequestIn } from "./office-tools.js";
import { decide, due as dueActions, start as startAction, finish as finishAction, recover, isMetaAction, unconfirmedDelivery, UNCONFIRMED_DELIVERY, MAX_TRIES, type Action } from "./approvals.js";
import { checkMeta, officeMetaConfig, metaAccount, metaClient, runPublish, insightsReport, strip as stripToken, type MetaConfig, type PublishPayload, type Published, type PostRef, type InsightsReport } from "./meta.js";
import { mergeFetched, windowOpen, lastCustomerId, type Thread } from "./inbox.js";
import { initSkills, skillCatalog, viewOfSkill, skillById, previewSkill, installSkill, uninstallSkill, installedIds } from "./skills.js";
import { CATEGORIES, initIntegrations, listIntegrations, saveIntegration, checkIntegration, removeIntegration, entryOf, startOAuth, finishOAuth, addCustom, gateway, setOwnClient } from "./integrations.js";
import { CLAUDE_MODELS, PROVIDERS, activeModels, engineOf, isActiveModel, initProviders, providersReady, providerStatuses, updateProvider, installProvider, loginProvider, refreshProvider, canInstall, canLogin, type ProviderId } from "./providers.js";
import { createGuard, isLoopbackHost } from "./security.js";
import { dashboardAuthorized, dashboardLocal, openDashboardSession } from "./admin-session.js";
import { acquireLock } from "./lock.js";
import { writeFileAtomicSync, readJsonSafe, writeJsonAtomicSync } from "./fsutil.js";
import { dueSchedules, nextRun, parseWhen, type Schedule } from "./schedules.js";
import { Ledger, dayKey, type Cap } from "./ledger.js";
import { initPrices, pricesFile, customPrices, parsePrices, saveCustomPrices, DEFAULT_PRICES } from "./prices.js";
import { EventLog, type OfficeEvent } from "./events.js";
import { Progress } from "./progress.js";
import { OfficeLayout } from "./layout.js";
import { RunLog, sessionTranscript, type RunStatus } from "./runs.js";
import { getQuota, onQuota } from "./quota.js";
import type { Spend } from "./employee.js";
import type { ModelTokens } from "./model-usage.js";
import { QualityOffice } from "./quality-office.js";
import { SkillScout, cleanAdaptation, installedSource, mergeUpstream, type Need } from "./skill-scout.js";
import { normalizeSource, sourceKey, type SkillSource } from "./skill-sources.js";
import { installScoutedSkill } from "./skill-install.js";
import { ClientOffice, clientRootPath, type Client } from "./clients.js";
import { checkClientPath } from "./client-guard.js";
import { lintSkill, officeSkillText } from "./skills-lib.js";
import { readLessons, examplePaths } from "./lessons.js";

const R = rootFromEnv();
// Global mode sets itself up on first run; project mode expects `pixel-office init`.
let firstRun = false;
if (!fs.existsSync(configPath(R))) {
  if (R.mode === "global") { initRoot(R, { locale: detectLocale() }); console.log(`Created ${configPath(R)}`); firstRun = true; }
  else console.log(`No ${configPath(R)} — using defaults (run "pixel-office init" to create one).`);
}
ensureProjectIgnores(R);
const settings = loadSettings(R);
let locale = loadLocale(settings.locale);
initRuntime(settings, new Translator(locale.data));
initPrices(settings.dataDir);

// No login exists, so listening beyond this machine would hand every employee's shell to the whole network.
if (!isLoopbackHost(settings.host) && process.env.PIXEL_OFFICE_ALLOW_REMOTE !== "1") {
  console.error(`Refusing to listen on ${settings.host}: the office has no login, so anyone on the network could command your employees.\n` +
    `Use host 127.0.0.1 (the default), or set PIXEL_OFFICE_ALLOW_REMOTE=1 if you really mean it.`);
  process.exit(1);
}

// One server per data folder: taken before anything below reads or moves data (see lock.ts).
const PID_FILE = path.join(settings.dataDir, "server.pid");
const lock = (() => {
  try { return acquireLock(PID_FILE, settings.port); }
  catch (err) { console.warn(`Could not create ${PID_FILE} (${(err as Error).message}); starting without the one-server-per-folder lock.`); return null; }
})();
if (lock && !lock.ok) {
  console.error(`Another Pixel Office server (pid ${lock.pid}${lock.port ? `, http://localhost:${lock.port}` : ""}) already uses ${settings.dataDir}.\n` +
    `Only one server may run per data folder. Stop it first ("pixel-office stop"), or use another PIXEL_OFFICE_HOME.`);
  process.exit(1);
}
const releaseLock = () => { if (lock?.ok) lock.release(); };
process.on("exit", releaseLock);

// ---- errors must not take the office down ----
// One bad message, route or timer used to end the process, and with it every employee's running session. Before the
// server listens, a crash is a real startup failure and still exits; afterwards it is logged and the office keeps going,
// unless errors pile up so fast that something is clearly broken for good.
let listening = false, stopping = false;
const crashTimes: number[] = [];
function logError(where: string, err: unknown) {
  console.error(`[error] ${where}:`, err instanceof Error ? err.stack ?? err.message : err);
}
function onFatal(kind: string, err: unknown) {
  logError(kind, err);
  if (!listening || stopping) { releaseLock(); process.exit(1); }
  const now = Date.now();
  crashTimes.push(now);
  while (crashTimes.length && now - crashTimes[0] > 60e3) crashTimes.shift();
  if (crashTimes.length > 20) { console.error("[error] more than 20 uncaught errors in a minute; shutting down."); void shutdown(1); }
}
process.on("unhandledRejection", (reason) => onFatal("unhandled promise rejection", reason));
process.on("uncaughtException", (err) => onFatal("uncaught exception", err));
// Wraps a callback so a throw inside it is logged instead of travelling into whoever called it (an Employee's turn loop,
// the Board's save, a timer).
const safe = <A extends unknown[]>(where: string, fn: (...a: A) => unknown) => (...a: A) => {
  try { const r = fn(...a); if (r instanceof Promise) r.catch((err) => logError(where, err)); }
  catch (err) { logError(where, err); }
};

interface OfficeRt {
  def: OfficeDef;
  store: Store;
  employees: Map<string, Employee>;
  meeting?: Meeting; // the running meeting, or the one that just ended (kept until the panel is closed)
  board: Board;      // shared notebook + task list
  quality: QualityOffice;
  scout: SkillScout;
  clients: ClientOffice;
  nextClientScan?: number;
  ledger: Ledger;    // costs.jsonl: what every turn spent, never reset
  events: EventLog;  // events.jsonl: the activity feed
  runs: RunLog;      // runs.jsonl: one line per finished task run
  openRuns: Map<number, OpenRun>;
  progress: Progress; // progress.json: XP per employee, office unlocks, daily badge
  layout: OfficeLayout; // layout.json: where the furniture stands (null = the classic layout)
}
const offices = new Map<string, OfficeRt>();

// ---- activity log ----
const whoName = (o: OfficeRt, id?: string) => (!id ? undefined : id === "user" ? t("server.meeting.boss") : id === "office" ? t("server.events.office") : o.employees.get(id)?.cfg.name ?? id);
function logEvent(o: OfficeRt, ev: Omit<OfficeEvent, "id" | "ts">): OfficeEvent {
  const by = ev.by === "system" ? "office" : ev.by;
  const k = ev.task !== undefined ? o.board.tasks.find((x) => x.id === ev.task) : undefined;
  const event = o.events.add({
    ...ev, by, byName: ev.byName ?? whoName(o, by),
    empName: ev.empName ?? whoName(o, ev.emp), taskTitle: ev.taskTitle ?? k?.title,
  });
  broadcast({ type: "activity", office: o.def.id, event });
  return event;
}

// ---- daily cap: stops what the office starts by itself, never what the boss starts ----
const capOf = (o: OfficeRt): Cap => ({ daily: 0, codexTokens: 0, ...(o.store.getMeta<Partial<Cap>>("_office", "cap") ?? {}) });
function capState(o: OfficeRt) {
  const c = capOf(o), today = o.ledger.today();
  const daily = c.daily > 0 && today.cost >= c.daily, codex = c.codexTokens > 0 && today.codexTokens >= c.codexTokens;
  return { daily: c.daily, codexTokens: c.codexTokens, reached: daily || codex, reason: daily ? "daily" : codex ? "codex" : null } as const;
}
const capReached = (o: OfficeRt) => capState(o).reached;
const capText = (o: OfficeRt) => { const c = capState(o); return c.reason === "codex" ? t("server.cap.codex", { limit: c.codexTokens }) : t("server.cap.daily", { limit: c.daily }); };
const costsBrief = (o: OfficeRt) => { const td = o.ledger.today(); return { today: td.cost, todayTokens: { codex: td.codexTokens }, cap: capState(o) }; };
const costsPayload = (o: OfficeRt, days: number) => ({ ...o.ledger.summary(days, (id) => o.board.tasks.find((x) => x.id === id)?.title), cap: capState(o) });
// cap_reached once per day and kind
function checkCap(o: OfficeRt) {
  const c = capOf(o), today = o.ledger.today(), day = dayKey(Date.now());
  const seen = o.store.getMeta<{ day: string; kinds: string[] }>("_office", "capNotified");
  const kinds = seen?.day === day ? [...seen.kinds] : [];
  const hit: Array<["daily" | "codex", number]> = [];
  if (c.daily > 0 && today.cost >= c.daily && !kinds.includes("daily")) hit.push(["daily", c.daily]);
  if (c.codexTokens > 0 && today.codexTokens >= c.codexTokens && !kinds.includes("codex")) hit.push(["codex", c.codexTokens]);
  if (!hit.length) return;
  o.store.setMeta("_office", "capNotified", { day, kinds: [...kinds, ...hit.map((h) => h[0])] });
  for (const [what, limit] of hit) {
    logEvent(o, { kind: "cap_reached", by: "office", data: { what, limit } });
    console.log(`[cap] [${o.def.name}] daily ${what === "daily" ? "spend" : "Codex token"} cap reached (${limit}): the office starts nothing by itself until tomorrow`);
  }
}
function recordSpend(o: OfficeRt, e: Employee, s: Spend) {
  o.ledger.add({ ts: Date.now(), emp: e.cfg.id, empName: e.cfg.name, ...s });
  if (s.task !== undefined && !o.openRuns.has(s.task)) { const k = o.board.tasks.find((x) => x.id === s.task); if (k?.status === "doing") openRun(o, k); }
  broadcast({ type: "costs", office: o.def.id, ...costsBrief(o) });
  checkCap(o);
}

// ---- task runs: from "doing" until it left "doing" and the owner's turn ended (the last turn's cost belongs to the run) ----
interface OpenRun { task: number; emp: string; startedAt: number; closing?: RunStatus }
function openRun(o: OfficeRt, k: Task) { o.openRuns.set(k.id, { task: k.id, emp: k.owner, startedAt: Date.now() }); }
function closeRun(o: OfficeRt, run: OpenRun, status: RunStatus) {
  o.openRuns.delete(run.task);
  const endedAt = Date.now(), spent = o.ledger.forTask(run.task, run.startedAt, endedAt);
  const e = o.employees.get(run.emp), k = o.board.tasks.find((x) => x.id === run.task);
  o.runs.add({ task: run.task, emp: run.emp, empName: e?.cfg.name ?? run.emp, startedAt: run.startedAt, endedAt, durationMs: endedAt - run.startedAt, cost: spent.cost, ...(spent.codexTokens ? { codexTokens: spent.codexTokens } : {}), status, ...(k?.session ? { session: k.session } : {}) });
  logEvent(o, { kind: "run_end", emp: run.emp, task: run.task, data: { status, durationMs: endedAt - run.startedAt, cost: spent.cost } });
}
// runs of this employee that already left "doing" end with the turn that is ending now
function settleRuns(o: OfficeRt, emp: string, all = false) {
  for (const run of [...o.openRuns.values()]) if (run.emp === emp && (run.closing || all)) closeRun(o, run, run.closing ?? "stopped");
}
function trackRun(o: OfficeRt, k: Task, prev: TaskStatus, by: string) {
  if (k.status === "doing") { if (!o.openRuns.has(k.id)) openRun(o, k); return; }
  const run = o.openRuns.get(k.id);
  if (!run || prev !== "doing") return;
  const last = k.notes[k.notes.length - 1]?.text;
  run.closing = k.status === "todo" && by === "user" ? "stopped" : k.status === "blocked" && last?.startsWith(t("server.board.sessionError")) ? "error" : k.status;
  if (!o.employees.get(run.emp)?.busy) closeRun(o, run, run.closing);
}

// Store folder per office: dataDir itself for a single office, dataDir/<id> once there are several.
// A single office that became one of several keeps its data at dataDir until the next start (employees, the board and
// meetings hold on to their folder, so nothing may move under them while they run); at that start, before anything is
// opened, the first office's data is moved under dataDir/<id>: chat histories, state, board, meetings and attachments.
const LEGACY_DATA = /^(history|meetings|attachments|(state|board)\.json(\.bak|\.corrupt-.+)?)$/;
const RESERVED_OFFICE_IDS = new Set(["history", "meetings", "attachments"]);
function migrateSingleOfficeData(dir: string) {
  const root = settings.dataDir;
  let entries: string[] = [];
  try { entries = fs.readdirSync(root).filter((f) => LEGACY_DATA.test(f)); } catch { return; }
  if (!entries.length) return;
  if (fs.existsSync(path.join(dir, "state.json")) || fs.existsSync(path.join(dir, "board.json"))) {
    console.warn(`[data] ${root} still has single-office data (${entries.join(", ")}), but ${dir} already has its own; leaving both untouched. Merge them by hand.`);
    return;
  }
  fs.mkdirSync(dir, { recursive: true });
  for (const f of entries) {
    const src = path.join(root, f), dst = path.join(dir, f);
    if (!fs.existsSync(dst)) { fs.renameSync(src, dst); continue; }
    // a folder the office already has (usually an empty history/ a Store created): move what it does not have yet
    if (fs.statSync(src).isDirectory() && fs.statSync(dst).isDirectory()) {
      for (const c of fs.readdirSync(src)) if (!fs.existsSync(path.join(dst, c))) fs.renameSync(path.join(src, c), path.join(dst, c));
      try { fs.rmdirSync(src); } catch { console.warn(`[data] left ${src} in place: ${dir} already had some of the same files.`); }
    } else console.warn(`[data] left ${src} in place: ${dst} already exists.`);
  }
  console.log(`[data] moved the first office's data into ${dir}`);
}
function storeFor(def: OfficeDef): Store {
  if (!settings.multiOffice) return new Store(settings.dataDir);
  const dir = path.join(settings.dataDir, def.id);
  if (def.id === settings.offices[0].id) migrateSingleOfficeData(dir);
  return new Store(dir);
}

const colleaguesOf = (o: OfficeRt) => ({
  list: () => [...o.employees.values()], board: () => o.board, launch: (k: Task, from: Employee) => launch(o, k, from),
  clients: o.clients, clientProblem: (task: Task, employee: Employee) => clientProblem(o, task.client, employee),
  clientContext: (id: string) => [
    o.clients.text(id, "client.md"), o.clients.text(id, "preferences.md"), o.clients.text(id, "lessons.md"),
  ].filter(Boolean).map(x => x.slice(0, 20_000)).join("\n\n"),
  quality: o.quality, scout: o.scout, skillNeeds: () => scoutNeeds(o),
  proposeImport: (by: Employee, input: ScoutImport) => proposeScouted(o, by, input),
  proposeUpdate: (by: Employee, input: ScoutUpdate) => proposeScoutedUpdate(o, by, input),
  qualityCwd: () => o.def.cwd,
  capBlock: () => (capReached(o) ? capText(o) : undefined),
  discoveryBlock: () => {
    if (capReached(o)) return capText(o);
    const c = cycleOf(o);
    if (c.phase !== "discovering") return undefined; // research the boss asked for is not counted
    if (c.tasks >= MAX_DISCOVERY_TASKS) return t("server.cycle.limit", { n: MAX_DISCOVERY_TASKS });
    return spent(o, c) > budgetOf(o) ? t("server.cycle.budget", { spent: spent(o, c).toFixed(2), budget: budgetOf(o) }) : undefined;
  },
  autoMoveBlock: () => { const c = cycleOf(o); return modeOf(o) === "auto" && c.phase !== "idle" && spent(o, c) > budgetOf(o) ? t("server.cycle.budget", { spent: spent(o, c).toFixed(2), budget: budgetOf(o) }) : undefined; },
  countDiscovery: () => { const c = cycleOf(o); if (c.phase === "discovering") saveCycle(o, { ...c, tasks: c.tasks + 1 }); },
  mcpUrl: (self: Employee) => `http://127.0.0.1:${settings.port}/mcp/${mcpToken(self)}`,
  gatewayUrl: (self: Employee, id: string) => `http://127.0.0.1:${settings.port}/gw/${mcpToken(self)}/${id}`,
  propose: (by: Employee, p: unknown) => propose(o, by, [p]),
  proposeTeam: (by: Employee, items: unknown[]) => propose(o, by, items, true),
  proposals: (status?: Proposal["status"]) => loadOrg(o).proposals.filter((x) => !status || x.status === status),
  goal: () => readGoal(o),
  capabilities: () => capabilitiesNow(o),
  request: (self: Employee, r: RequestIn) => request(o, self, r),
  inbox: () => loadInbox(o).threads,
  insights: (days: number) => insightsOf(o, days),
  myRequests: (self: Employee, status?: Action["status"]) => loadActions(o).actions.filter((a) => a.by === self.cfg.id && (self.clientTask ? a.client === self.clientTask : !a.client) && (!status || a.status === status)),
  stats: (days: number) => teamStats(o.board.tasks, [...o.employees.values()].map((e) => ({ id: e.cfg.id, name: e.cfg.name, department: e.cfg.department, lastActivity: e.lastActivity })), Date.now(), days, isParkNote),
});

// ---- the founder's proposals (org.ts): kept in org.json per office (hr.json before Phase 3); Ahmed decides, the office applies them
interface OrgDoc { next: number; nextGroup?: number; proposals: Proposal[] }
const orgFile = (o: OfficeRt) => path.join(o.store.dir, "org.json");
const okDoc = (d: unknown) => !!d && typeof (d as OrgDoc).next === "number" && Array.isArray((d as OrgDoc).proposals);
const loadOrg = (o: OfficeRt): OrgDoc => fs.existsSync(orgFile(o)) || !fs.existsSync(path.join(o.store.dir, "hr.json"))
  ? readJsonSafe<OrgDoc>(orgFile(o), () => ({ next: 1, proposals: [] }), { validate: okDoc, label: "org" })
  : upgradeHr(readJsonSafe<OrgDoc>(path.join(o.store.dir, "hr.json"), () => ({ next: 1, proposals: [] }), { validate: okDoc, label: "hr" }));
// Phase 2 proposals: a hire had no tools or schedules, an edit carried its new instructions as `prompt`.
function upgradeHr(doc: OrgDoc): OrgDoc {
  for (const p of doc.proposals as Array<Proposal & { prompt?: string }>) {
    if (p.hire) { p.hire.capabilities ??= []; p.hire.schedules ??= []; }
    if (p.kind === "edit" && !p.change && typeof p.prompt === "string") { p.change = { prompt: p.prompt }; delete p.prompt; }
  }
  return doc;
}
const saveOrg = (o: OfficeRt, doc: OrgDoc) => writeJsonAtomicSync(orgFile(o), doc);
// The park note is in the office's language: it is told by the text before its first placeholder.
const isParkNote = (text: string) => { const head = t("server.fallback.waiting", { time: "\u0000" }).split("\u0000")[0].trim(); return !!head && text.includes(head); };
// The capability catalogue as it stands now: Chrome, and every Integration Market entry (available = connected and working).
const metaForOffice = (o: OfficeRt) => officeMetaConfig(R, o.def.id, settings.offices.map((d) => d.id), !settings.multiOffice);
const capabilitiesNow = (o: OfficeRt) => listCapabilities({
  integrations: listIntegrations().map((i) => ({ id: i.id, name: i.name, connected: i.added && i.ok !== false, writes: !i.readOnly && (i.tools ? i.tools.write > 0 : true) })),
  extra: metaCapabilities(!!metaForOffice(o)),
});
const founderOf = (o: OfficeRt) => [...o.employees.values()].find((e) => e.cfg.founder);
const orgCtx = (o: OfficeRt, pending: Proposal[]) => ({
  employeeIds: [...o.employees.keys()], headcount: o.employees.size, max: settings.maxEmployees, pending,
  founderId: founderOf(o)?.cfg.id, capabilities: capabilitiesNow(o), knownModel: (m: string) => !!pickModel(m),
  sources: settings.skillSources,
  knownClient: (id: string) => o.clients.get(id)?.status === "active",
  clientFolder: (folder: string) => o.clients.identity(folder),
  knownSource: (remote: { repo: string; path: string }) => o.quality.library().some(s => {
    const installed = installedSource(s);
    return !!installed && sourceKey(installed) === sourceKey(remote);
  }),
  knownSkill: (name: string) => o.quality.library().some(s => s.name === name),
  sketchedSkill: (name: string) => o.quality.library().some(s => s.name === name && s.criteria.length > 0),
});
function canSubmitHrProposal(o: OfficeRt, author: Employee | undefined, p: Pick<Proposal, "kind" | "target" | "hire" | "change">): boolean {
  if (!author || !hasHrCapability(author.cfg) || (p.kind !== "hire" && p.kind !== "edit")) return false;
  const target = p.target ? o.employees.get(p.target) : undefined;
  if (target && (target === author || target.cfg.founder || target.cfg.manager || hasHrCapability(target.cfg))) return false;
  const requested = p.hire?.capabilities ?? p.change?.capabilities;
  return requested?.includes(HR_CAPABILITY) !== true;
}

type ScoutImport = { source: string; path: string; sha: string; adapted: string; assign: string[]; exam?: unknown; reason: string };
type ScoutUpdate = { name: string; sha: string; adapted: string; reason: string };

function scoutNeeds(o: OfficeRt): Need[] {
  const needs: Need[] = [...o.scout.wants()];
  const goal = readGoal(o).trim();
  if (goal) needs.push({ text: goal.slice(0, 500), from: "goal", weight: 3 });
  for (const member of o.employees.values()) if (!member.cfg.founder && member.cfg.role) {
    needs.push({ text: member.cfg.role + (member.cfg.department ? " · " + member.cfg.department : ""), from: "role", weight: 2 });
  }
  for (const l of o.quality.listLessons().slice(0, 12)) needs.push({ text: l.note.slice(0, 400), from: "lesson", weight: 2 });
  const failed = new Map<string, number>();
  const library = new Map(o.quality.library().map(s => [s.name, s]));
  for (const task of o.board.tasks) {
    if (!task.skill || task.updated < Date.now() - 30 * 86400_000) continue;
    const skill = library.get(task.skill), check = task.method?.checks.at(-1);
    for (const c of check?.results ?? []) if (!c.pass) {
      const criterion = skill?.criteria.find(rule => rule.n === c.n);
      if (criterion) failed.set(criterion.text, (failed.get(criterion.text) ?? 0) + 1);
    }
  }
  for (const [text, count] of [...failed].sort((a, b) => b[1] - a[1]).slice(0, 8)) needs.push({ text, from: "failed_check", weight: Math.min(5, 2 + count) });
  return needs;
}

function setSkillSources(sources: SkillSource[]) {
  const raw = readRawConfig(R);
  raw.skillSources = sources;
  writeRawConfig(R, raw);
  settings.skillSources = sources;
}
async function proposeScouted(o: OfficeRt, founder: Employee, input: ScoutImport) {
  const candidate = o.scout.picked(input.source, input.path, input.sha);
  if (!candidate || !founder.cfg.founder || founder.externalBlocked) return { ok: false as const, error: "candidate unavailable from the last trusted scout" };
  const matched = o.scout.report()?.candidates.find(c => c.skill.hash === candidate.hash)?.matched ?? [];
  return propose(o, founder, [{ kind: "skill_import", reason: input.reason, scouting: {
    name: candidate.name, source: candidate, adapted: input.adapted, assign: input.assign, cases: input.exam,
    flags: candidate.flags, scripts: candidate.scripts, matched,
  } }]);
}
async function proposeScoutedUpdate(o: OfficeRt, founder: Employee, input: ScoutUpdate) {
  if (!founder.cfg.founder || founder.externalBlocked) return { ok: false as const, error: "founder only" };
  const current = o.quality.library().find(s => s.name === input.name), old = current && installedSource(current);
  const update = o.scout.report()?.updates.find(u => u.name === input.name && u.to === input.sha);
  if (!current || !old || old.sha !== update?.from) return { ok: false as const, error: "skill update is no longer available" };
  try {
    const archived = path.join(current.dir, "upstream", "SKILL.md");
    if (!fs.lstatSync(archived).isFile()) throw Error("original SKILL.md is missing");
    const prior = fs.readFileSync(archived, "utf8");
    const original = await o.scout.read(update.skill);
    const proposed = mergeUpstream(prior, officeSkillText(current), original.files.get("SKILL.md")!.toString("utf8"), cleanAdaptation(input.adapted));
    if (o.quality.library().find(s => s.name === input.name)?.hash !== current.hash) throw Error("skill changed while reviewing the update");
    return propose(o, founder, [{ kind: "skill_update", reason: input.reason, scouting: {
      name: current.name, source: update.skill, assign: [], flags: original.flags, scripts: original.scripts, matched: [], baseHash: current.hash, ...proposed,
    } }]);
  } catch (err) { return { ok: false as const, error: (err as Error).message }; }
}

// Each hire in a team counts the ones before it. Store the group as a whole after validation.
function propose(o: OfficeRt, by: Employee, items: unknown[], team = false): { ok: true; ids: number[]; group?: number } | { ok: false; error: string } {
  if (by.externalBlocked) return { ok: false, error: t("server.method.externalBlocked") };
  if (!canStaffOffice(by.cfg)) return { ok: false, error: t("server.org.staffingOnly") };
  const delegated = !by.cfg.founder;
  if (!items.length) return { ok: false, error: "nothing to propose" };
  const doc = loadOrg(o);
  const group = team ? (doc.nextGroup ?? 1) : undefined;
  const pending = doc.proposals.filter((x) => x.status === "pending");
  const made: Proposal[] = [];
  for (const [i, p] of items.entries()) {
    const r = validateProposal({ ...(p as object), by: by.cfg.id, ...(group !== undefined ? { group } : {}) }, orgCtx(o, [...pending, ...made]));
    if (!r.ok) return { ok: false, error: items.length > 1 ? `#${i + 1}: ${r.error}` : r.error };
    if (delegated && !canSubmitHrProposal(o, by, r.value)) return { ok: false, error: t("server.org.hrRestricted") };
    const candidate = r.value;
    if (candidate.retrain) {
      const target = o.employees.get(candidate.target ?? "");
      if (!target || !o.quality.training(target).includes(candidate.retrain.skill)) return { ok: false, error: t("server.method.examUnavailable") };
    }
    if (candidate.skill) {
      const current = o.quality.library().find(s => s.name === candidate.skill?.name);
      candidate.skill.baseHash = current?.hash;
      candidate.skill.before = current && officeSkillText(current);
    }
    made.push({ ...candidate, ...(delegated ? { delegated: true as const } : {}), id: doc.next + i, status: "pending", created: Date.now() });
  }
  saveOrg(o, { next: doc.next + made.length, nextGroup: group !== undefined ? group + 1 : doc.nextGroup, proposals: [...doc.proposals, ...made] });
  broadcast({ type: "board", office: o.def.id, board: boardPayload(o) }); // the UI and the bot see new proposals with the board
  return { ok: true, ids: made.map((x) => x.id), ...(group !== undefined ? { group } : {}) };
}

// Approving one proposal: checked again against the office as it is now (the cap, the employee, the capabilities), marked decided
// before anything is applied (a second click finds it decided), then applied with the office's own hire / edit / fire.
async function approveProposal(o: OfficeRt, id: number): Promise<{ ok: true; p: Proposal } | { ok: false; status: number; error: string }> {
  let doc = loadOrg(o);
  let p = doc.proposals.find((x) => x.id === id);
  if (!p) return { ok: false, status: 404, error: t("server.notFound") };
  let files: Map<string, Buffer> | undefined;
  if (p.status === "pending" && p.scouting) {
    const pinned = p.scouting;
    try {
      const checked = await o.scout.read(pinned.source);
      files = checked.files;
      if (JSON.stringify(checked.flags) !== JSON.stringify(pinned.flags) || JSON.stringify(checked.scripts) !== JSON.stringify(pinned.scripts)) {
        throw Error("skill scan changed after proposal");
      }
    } catch (error) { return { ok: false, status: 409, error: (error as Error).message }; }
    doc = loadOrg(o);
    p = doc.proposals.find(x => x.id === id);
    if (!p || JSON.stringify(p.scouting) !== JSON.stringify(pinned)) return { ok: false, status: 409, error: "skill proposal changed" };
  }
  if (p.status !== "pending") return { ok: false, status: 409, error: t("server.org.alreadyDecided", { id: p.id }) };
  if (p.kind === "hire" && o.employees.size >= settings.maxEmployees) return { ok: false, status: 409, error: t("server.org.cap", { max: settings.maxEmployees }) };
  const target = p.target ? o.employees.get(p.target) : undefined;
  const qualityProposal = p.kind === "client" || p.kind === "client_prefs" || p.kind === "skill" || p.kind === "exam" || p.kind === "skill_source" || !!p.scouting;
  if (p.kind !== "hire" && !qualityProposal && (!target || target.cfg.founder)) return { ok: false, status: 409, error: t("server.org.targetGone", { id: p.target ?? "" }) };
  if ((qualityProposal || p.kind === "retrain") && founderOf(o)?.cfg.id !== p.by) return { ok: false, status: 409, error: t("server.org.founderOnly") };
  if (p.skill && o.quality.library().find(s => s.name === p.skill?.name)?.hash !== p.skill.baseHash) return { ok: false, status: 409, error: t("server.method.skillChanged") };
  if (p.kind === "skill_update" && o.quality.library().find(s => s.name === p?.scouting?.name)?.hash !== p.scouting?.baseHash) {
    return { ok: false, status: 409, error: t("server.method.skillChanged") };
  }
  const again = validateProposal(p, orgCtx(o, []));
  if (!again.ok) return { ok: false, status: 409, error: again.error };
  if (p.delegated && !canSubmitHrProposal(o, o.employees.get(p.by), again.value)) return { ok: false, status: 409, error: t("server.org.hrRestricted") };
  let onboarded: Client | undefined;
  if (again.value.client) {
    try { onboarded = o.clients.onboard(again.value.client); }
    catch (error) { return { ok: false, status: 409, error: (error as Error).message }; }
  }
  if (p.scouting && files) {
    try { installScoutedSkill(o.def.cwd, p.scouting.name, p.scouting.adapted, p.scouting.source, files, p.kind === "skill_update"); }
    catch (error) { return { ok: false, status: 409, error: (error as Error).message }; }
  }
  p.status = "approved";
  p.decided = Date.now();
  saveOrg(o, doc);
  try { p.result = await applyProposal(o, { ...p, ...again.value }, target, onboarded); } // the checked copy: every field complete
  catch (err) { p.result = `failed: ${(err as Error).message}`; console.error(`[org] proposal #${p.id}: ${(err as Error).message}`); }
  saveOrg(o, { ...loadOrg(o), proposals: loadOrg(o).proposals.map((x) => (x.id === p.id ? p : x)) });
  decided(o, p, target?.cfg.name);
  return { ok: true, p };
}
function noteToProposers(o: OfficeRt, list: Proposal[], note?: string) {
  if (!note) return;
  const recipients = new Map<string, string[]>();
  for (const p of list) {
    const author = o.employees.get(p.by);
    const recipient = author && canStaffOffice(author.cfg) ? author : founderOf(o);
    if (!recipient) continue;
    const ids = recipients.get(recipient.cfg.id) ?? [];
    ids.push(`#${p.id}`);
    recipients.set(recipient.cfg.id, ids);
  }
  for (const [recipient, proposals] of recipients) {
    const ids = proposals.join(", ");
    const k = o.board.addTask(recipient, t("server.org.rejectedTask", { ids }), t("server.org.rejectedTaskDetail", { note, ids }), "user", false);
    launch(o, k);
  }
}
function decided(o: OfficeRt, p: Proposal, targetName?: string) {
  logEvent(o, { kind: "org_decided", emp: p.target, empName: p.hire?.name ?? targetName, by: "user", data: { id: p.id, proposal: p.kind, status: p.status } });
  broadcast({ type: "board", office: o.def.id, board: boardPayload(o) });
}
async function applyProposal(o: OfficeRt, p: Proposal, target?: Employee, onboarded?: Client): Promise<string> {
  if (p.client && onboarded) {
    for (const entry of p.client.team) {
      const member = o.employees.get(entry.employee);
      if (member) await saveEmployee(o, member, { ...member.cfg, clients: [...new Set([...member.cfg.clients ?? [], onboarded.id])] });
    }
    for (const hire of p.client.hires ?? []) await applyProposal(o, { ...p, kind: "hire", hire: { ...hire, clients: [...new Set([...hire.clients ?? [], onboarded.id])] }, client: undefined });
    return onboarded.id;
  }
  if (p.clientPrefs) {
    o.clients.note(p.clientPrefs.id, "preferences", p.clientPrefs.text);
    return p.clientPrefs.id;
  }
  if (p.kind === "skill_source" && p.skillSource) {
    setSkillSources([...settings.skillSources, p.skillSource]);
    return p.skillSource.repo;
  }
  if (p.scouting) {
    const skill = p.scouting;
    if (skill.cases?.length) o.quality.writeExam(skill.name, skill.cases);
    o.quality.syncLibrary();
    const holders = p.kind === "skill_update" ? [...o.employees.values()].filter(e => e.cfg.officeSkills?.includes(skill.name)) :
      skill.assign.flatMap(id => o.employees.get(id) ?? []);
    for (const member of holders) {
      if (!member.cfg.officeSkills?.includes(skill.name)) {
        await saveEmployee(o, member, { ...member.cfg, officeSkills: [...member.cfg.officeSkills ?? [], skill.name] });
        o.quality.sync(member);
      }
      o.quality.enrollSkill(member, skill.name, p.id);
    }
    return skill.name;
  }
  if (p.kind === "skill" && p.skill) { o.quality.applySkill(p.skill, p.id); return p.skill.name; }
  if (p.kind === "exam" && p.exam) { o.quality.writeExam(p.exam.skill, p.exam.cases); return p.exam.skill; }
  if (p.kind === "hire" && p.hire) {
    const h = p.hire; // HireSpec fields only: never manager or founder; tools only from the catalogue
    const e = hireEmployee(o, { name: h.name, role: h.role, prompt: h.prompt, department: h.department, model: pickModel(h.model), fallbackModel: pickModel(h.fallbackModel), permissionMode: h.permissionMode }, "user");
    const cfg = applyCapabilities({ ...e.cfg, officeSkills: h.skills, clients: h.clients }, h.capabilities);
    cfg.trainee = h.skills?.some(skill => o.quality.cases(skill).length && o.quality.library().some(s => s.name === skill && s.criteria.length)) || undefined;
    await saveEmployee(o, e, cfg);
    o.quality.sync(e);
    setSchedulesOf(o, e.cfg.id, h.schedules, `org${p.id}`);
    if (cfg.trainee) for (const skill of o.quality.training(e)) o.quality.startExam(e, skill);
    return e.cfg.id;
  }
  if (!target) throw new Error("the employee left");
  if (p.kind === "retrain" && p.retrain) {
    const tasks = o.quality.startExam(target, p.retrain.skill);
    if (!tasks) throw Error(t("server.method.examUnavailable"));
    return tasks.map(task => `#${task.id}`).join(", ");
  }
  if (p.kind === "edit" && p.change) {
    await editEmployee(o, target, p.change, "user");
    if (p.change.schedules) setSchedulesOf(o, target.cfg.id, p.change.schedules, `org${p.id}`);
    return target.cfg.id;
  }
  if (p.kind === "retire") {
    const id = target.cfg.id;
    const r = await fireEmployee(o, target, "user");
    return r.archived ?? id;
  }
  if (p.kind === "appoint_manager") { await appointManager(o, target); return target.cfg.id; }
  throw new Error(`cannot apply ${p.kind}`);
}
// An employee's recurring work from a proposal replaces what that employee had.
function setSchedulesOf(o: OfficeRt, owner: string, list: ScheduleSpec[], prefix: string) {
  const now = Date.now();
  const kept = loadSchedules(o).filter((s) => s.owner !== owner);
  saveSchedules(o, [...kept, ...list.map((s, i): Schedule => ({ id: `${prefix}-${i + 1}`, owner, title: s.title, detail: s.detail, when: s.when, review: s.review, enabled: true, lastRun: now }))]);
}
// One project manager per office: appointing a new one relieves the previous.
async function appointManager(o: OfficeRt, e: Employee) {
  for (const other of o.employees.values()) if (other !== e && other.cfg.manager) await saveEmployee(o, other, { ...other.cfg, manager: false });
  if (!e.cfg.manager) await saveEmployee(o, e, { ...e.cfg, manager: true });
}

// ---- the approval gate: requests in actions.json per office; Ahmed decides; approved ones run through a handler ----
export interface Handler {
  capability: string;
  retry: boolean;
  // a reason this request must not run now (e.g. the customer wrote again): the request ends failed with it, no retry
  precheck?(payload: unknown, o: OfficeRt, a: Action): string | undefined;
  run(payload: unknown, o: OfficeRt, a: Action, save: (progress: Record<string, unknown>) => void): Promise<{ text: string; links: string[] }>;
}
const handlers = new Map<string, Handler>();
export function registerHandler(kind: string, h: Handler) { handlers.set(kind, h); }
if (process.env.PIXEL_OFFICE_TEST_HANDLERS === "1") {
  let runs = 0;
  registerHandler("test.echo", { capability: "test", retry: false, run: async (p) => ({ text: `echo ${(p as { text: string }).text} (run ${++runs})`, links: [] }) });
}
const META_ACCOUNT_CHANGED = "حساب Meta للمكتب اتغيّر أو مش متاح. اربط الحساب الصحيح واطلب موافقة جديدة.";
function actionMetaConfig(o: OfficeRt, a: Action): MetaConfig {
  const cfg = metaForOffice(o);
  if (!cfg || a.account !== metaAccount(cfg)) throw new Error(META_ACCOUNT_CHANGED);
  return cfg;
}

registerHandler("meta.publish", {
  capability: "meta.publish", retry: true,
  run: async (payload, o, a, save) => {
    const cfg = actionMetaConfig(o, a);
    try { return await runPublish(metaClient(cfg), payload as PublishPayload, a.preview.images, a.progress ?? {}, (progress) => {
      if (Object.values(progress).includes("sending")) actionMetaConfig(o, a);
      save(progress);
    }); }
    catch (err) { throw new Error(stripToken(cfg, (err as Error).message)); }
  },
});
// ---- the inbox: DMs and comments, kept in inbox.json per office; the first holder of meta.inbox gets a task when customers write ----
interface InboxDoc { account?: string; threads: Thread[]; lastFetch?: number }
const inboxFile = (o: OfficeRt) => path.join(o.store.dir, "inbox.json");
function loadInbox(o: OfficeRt, cfg = metaForOffice(o)): InboxDoc {
  const account = cfg && metaAccount(cfg);
  if (!account) return { threads: [] };
  const doc = readJsonSafe<InboxDoc>(inboxFile(o), () => ({ threads: [] }), { validate: (d) => !!d && Array.isArray((d as InboxDoc).threads), label: "inbox" });
  return doc.account === account ? doc : { account, threads: [] };
}
const saveInbox = (o: OfficeRt, doc: InboxDoc) => writeJsonAtomicSync(inboxFile(o), doc);
const INBOX_MS = Number(process.env.PIXEL_OFFICE_INBOX_MS) > 0 ? Number(process.env.PIXEL_OFFICE_INBOX_MS) : 2 * 60e3;
const INBOX_BACKOFF = [2, 5, 15, 30].map((m) => m * 60e3);
const inboxState = new Map<string, { account: string; nextAt: number; fails: number; lastErrorEvent: number; running: boolean }>();
const inboxHolders = (o: OfficeRt) => [...o.employees.values()].filter((e) => e.cfg.capabilities?.includes("meta.inbox")).sort((a, b) => a.cfg.id.localeCompare(b.cfg.id));
// Posts the office published in the last 30 days (their comments are watched), from finished meta.publish requests.
function publishedPosts(o: OfficeRt, account: string, days = 30) {
  const since = Date.now() - days * 86400e3, out: Array<{ platform: "facebook" | "instagram"; id: string; at: number; caption: string }> = [];
  for (const a of loadActions(o).actions) {
    if (a.kind !== "meta.publish" || a.account !== account || !a.progress || (a.triedAt ?? a.created) < since) continue;
    for (const platform of ["facebook", "instagram"] as const) {
      const p = a.progress[platform] as Published | undefined;
      if (p?.id) out.push({ platform, id: p.id, at: a.triedAt ?? a.created, caption: (a.payload as PublishPayload).captions?.[platform] ?? "" });
    }
  }
  return out;
}
// meta_insights: the office's posts in the window, one entry per publish request; cached an hour per office.
const insightsCache = new Map<string, { account: string; reports: Map<string, { at: number; report: InsightsReport }> }>();
async function insightsOf(o: OfficeRt, days: number): Promise<InsightsReport> {
  const cfg = metaForOffice(o);
  if (!cfg) throw new Error(META_ACCOUNT_CHANGED);
  const account = metaAccount(cfg);
  const since = Date.now() - days * 86400e3, posts: PostRef[] = [];
  for (const a of loadActions(o).actions) {
    if (a.kind !== "meta.publish" || a.account !== account || !a.progress || (a.triedAt ?? a.created) < since) continue;
    const fb = (a.progress.facebook as Published | undefined)?.id, ig = (a.progress.instagram as Published | undefined)?.id;
    if (!fb && !ig) continue;
    const c = (a.payload as PublishPayload).captions ?? {};
    posts.push({ action: a.id, at: a.triedAt ?? a.created, caption: c.facebook ?? c.instagram ?? "", ...(fb ? { facebookId: fb } : {}), ...(ig ? { instagramId: ig } : {}) });
  }
  const previous = insightsCache.get(o.def.id);
  const reports = previous?.account === account ? previous.reports : new Map();
  insightsCache.set(o.def.id, { account, reports });
  try {
    const report = await insightsReport(metaClient(cfg), posts, days, Date.now(), reports);
    const current = metaForOffice(o);
    if (!current || metaAccount(current) !== account) throw new Error(META_ACCOUNT_CHANGED);
    return report;
  }
  catch (err) { throw new Error(stripToken(cfg, (err as Error).message)); }
}
async function checkInbox(o: OfficeRt) {
  const cfg = metaForOffice(o);
  const holders = inboxHolders(o);
  if (!cfg || !holders.length) return;
  const account = metaAccount(cfg);
  const previous = inboxState.get(o.def.id);
  if (previous?.running) return;
  const st = previous?.account === account ? previous : { account, nextAt: 0, fails: 0, lastErrorEvent: 0, running: false };
  inboxState.set(o.def.id, st);
  const now = Date.now();
  if (st.running || now < st.nextAt) return;
  st.running = true;
  try {
    const doc = loadInbox(o, cfg);
    const since = doc.lastFetch ? doc.lastFetch - 10 * 60e3 : now - 7 * 86400e3;
    const c = metaClient(cfg);
    const fetched = [...await c.fetchDMs(since), ...await c.fetchComments(publishedPosts(o, account).map(({ platform, id }) => ({ platform, id })), since)];
    const current = metaForOffice(o);
    if (!current || metaAccount(current) !== account) return;
    const cur = loadInbox(o, cfg); // a reply may have been stored meanwhile
    const r = mergeFetched(cur.threads, fetched, now);
    saveInbox(o, { account, threads: r.threads, lastFetch: now });
    st.fails = 0;
    st.nextAt = now + INBOX_MS;
    if (r.newCustomerMessages > 0) {
      const head = t("server.meta.inboxTask", { n: "" }).split("(")[0].trim();
      const holder = holders[0];
      const open = o.board.tasks.some((k) => k.owner === holder.cfg.id && k.status !== "done" && k.title.startsWith(head));
      if (!open) {
        const k = o.board.addTask(holder.cfg.id, t("server.meta.inboxTask", { n: r.newCustomerMessages }), t("server.meta.inboxTaskDetail"), "system", false);
        launch(o, k);
      }
    }
  } catch (err) {
    const msg = stripToken(cfg, err instanceof Error ? err.message : String(err));
    st.fails++;
    st.nextAt = now + INBOX_BACKOFF[Math.min(st.fails, INBOX_BACKOFF.length) - 1];
    if (now - st.lastErrorEvent >= 3600e3) {
      st.lastErrorEvent = now;
      logEvent(o, { kind: "inbox_error", by: "system", data: { message: msg.slice(0, 300) } });
      console.warn(`[inbox] ${o.def.id}: ${msg}`);
    }
  } finally { st.running = false; }
}
registerHandler("meta.reply", {
  capability: "meta.inbox", retry: false,
  precheck: (payload, o, a) => {
    const p = payload as { thread: string; basedOn: string };
    const th = loadInbox(o).threads.find((x) => x.id === p.thread);
    if (!th) return t("server.meta.noThread", { thread: p.thread });
    if (lastCustomerId(th) !== p.basedOn) return t("server.meta.stale", { name: th.customer.name });
    if (!windowOpen(th, Date.now())) return t("server.meta.expired", { name: th.customer.name });
    if (th.status !== "open") return "المحادثة اترد عليها أو اتقفلت بالفعل.";
    if (loadActions(o).actions.some((other) => {
      if (other.id === a.id || other.kind !== a.kind || other.account !== a.account || !other.progress?.reply) return false;
      const reply = other.payload as typeof p;
      return reply.thread === p.thread && reply.basedOn === p.basedOn;
    })) return "فيه رد اتبعت أو في انتظار تأكيد Meta على نفس رسالة العميل.";
    return undefined;
  },
  run: async (payload, o, a, save) => {
    const p = payload as { thread: string; text: string; basedOn: string };
    const cfg = actionMetaConfig(o, a);
    const th = loadInbox(o, cfg).threads.find((x) => x.id === p.thread);
    if (!th) throw new Error(t("server.meta.noThread", { thread: p.thread }));
    save({ reply: "sending" });
    let sent: { id: string };
    try { sent = th.channel === "messenger" || th.channel === "instagram_dm" ? await metaClient(cfg).sendDM(th, p.text) : await metaClient(cfg).replyComment(th, p.text); }
    catch (err) { throw new Error(stripToken(cfg, (err as Error).message)); }
    const text = t("server.meta.sent", { name: th.customer.name });
    save({ reply: { id: sent.id, text } });
    try {
      const current = metaForOffice(o);
      if (current && metaAccount(current) === a.account) {
        const doc = loadInbox(o, current);
        const cur = doc.threads.find((x) => x.id === p.thread);
        if (cur && !cur.messages.some((m) => m.id === sent.id)) {
          cur.messages.push({ id: sent.id, from: "page", text: p.text, at: Date.now() });
          if (lastCustomerId(cur) === p.basedOn) cur.status = "answered";
          cur.updated = Date.now();
          saveInbox(o, doc);
        }
      }
    } catch (err) { console.warn("[inbox] Could not update the local inbox after a confirmed reply", (err as Error).message); }
    return { text, links: [] };
  },
});
interface ActionsDoc { next: number; actions: Action[] }
const actionsFile = (o: OfficeRt) => path.join(o.store.dir, "actions.json");
function loadActions(o: OfficeRt): ActionsDoc {
  const file = actionsFile(o);
  try {
    const doc: ActionsDoc = JSON.parse(fs.readFileSync(file, "utf8"));
    if (Number.isSafeInteger(doc?.next) && doc.next > 0 && Array.isArray(doc.actions)) return doc;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT" && !fs.existsSync(`${file}.bak`)) return { next: 1, actions: [] };
  }
  // Restoring an older snapshot could erase a marker for a write Meta already accepted.
  throw new Error("actions.json is missing or unreadable. Check Meta before recovering the action log.");
}
function saveActions(o: OfficeRt, doc: ActionsDoc) {
  writeJsonAtomicSync(actionsFile(o), doc, { backup: false });
}
function updateAction(o: OfficeRt, id: number, fn: (a: Action) => Action): Action | undefined {
  const doc = loadActions(o);
  const i = doc.actions.findIndex((x) => x.id === id);
  if (i < 0) return undefined;
  doc.actions[i] = fn(doc.actions[i]);
  saveActions(o, doc);
  return doc.actions[i];
}
// What a request may show: JPEG, PNG or WebP (by their first bytes, not the name), 8 MB at most (Instagram's limit).
const IMAGE_MAX = 8 * 1024 * 1024;
function imageType(b: Buffer): string | undefined {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return ".jpg";
  if (b.length >= 4 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return ".png";
  if (b.length >= 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return ".webp";
  return undefined;
}
// A file an employee may show with a request: inside its working folder (or the office data folder), and there.
function imageOf(o: OfficeRt, e: Employee | undefined, file: string): string | undefined {
  const roots = [e?.cfg.cwd, o.store.dir].filter((x): x is string => !!x).map((r) => path.resolve(r));
  const abs = path.resolve(e?.cfg.cwd ?? o.store.dir, file);
  let real: string;
  try { real = fs.realpathSync(abs); } catch { return undefined; }
  return roots.some((r) => { try { const rr = fs.realpathSync(r); return real === rr || real.startsWith(rr + path.sep); } catch { return false; } }) && fs.statSync(real).isFile() ? real : undefined;
}
function request(o: OfficeRt, self: Employee, r: RequestIn): { ok: true; id: number } | { ok: false; error: string } {
  if (self.externalBlocked) return { ok: false, error: t("server.method.externalBlocked") };
  if (r.kind !== "manual") {
    const h = handlers.get(r.kind);
    if (!h || h.capability !== r.capability) return { ok: false, error: t("server.actions.unknownKind", { kind: r.kind }) };
    if (!self.cfg.capabilities?.includes(r.capability)) return { ok: false, error: t("server.actions.noCapability", { capability: r.capability }) }; // Review Focus 5
  }
  if (self.clientTask && clientProblem(o, self.clientTask, self)) return { ok: false, error: "مهمة العميل مش متاحة." };
  if (self.clientTask && isMetaAction(r)) return { ok: false, error: "ربط Meta هنا للمكتب. موافقة العميل لازم تحدد حسابه من إعداد مستقل." };
  const cfg = isMetaAction(r) ? metaForOffice(o) : null;
  if (isMetaAction(r) && !cfg) return { ok: false, error: META_ACCOUNT_CHANGED };
  if (r.preview.text.length > 20_000) return { ok: false, error: "Approval preview is too long. Shorten the request before submitting it." };
  const summary = clean(r.summary, 300).replace(/\s+/g, " ");
  if (!summary) return { ok: false, error: "a summary is required" };
  const doc = loadActions(o);
  // the images are copied when asked: what Ahmed sees on the card is what runs, whatever happens to the files after
  const found: Array<{ data: Buffer; ext: string }> = [];
  for (const f of r.preview.images.slice(0, 10)) {
    let real: string | undefined;
    if (self.clientTask) {
      try { real = checkClientPath(o.clients.base(self.clientTask), f); } catch {}
    } else {
      real = imageOf(o, self, f);
      // Non-client tasks cannot attach images from the Drive mirror.
      if (real && settings.clientsRoot && (real === settings.clientsRoot || real.startsWith(settings.clientsRoot + path.sep))) real = undefined;
    }
    if (!real) return { ok: false, error: t("server.actions.badImage", { file: f }) };
    const stat = fs.lstatSync(real);
    const data = stat.isFile() && stat.size <= IMAGE_MAX ? fs.readFileSync(real) : Buffer.alloc(0);
    const ext = imageType(data);
    if (!ext) return { ok: false, error: t("server.actions.badImage", { file: f }) }; // only real images: never a config file or a key
    found.push({ data, ext });
  }
  const dir = path.join(o.store.dir, "action-images");
  if (found.length) fs.mkdirSync(dir, { recursive: true });
  const images = found.map((x, n) => { const f = path.join(dir, `${doc.next}-${n}${x.ext}`); fs.writeFileSync(f, x.data); return f; });
  const client = self.clientTask ? o.clients.get(self.clientTask) : undefined;
  const a: Action = { id: doc.next, by: self.cfg.id, task: self.currentTask, ...(client ? { client: client.id, clientName: client.name } : {}), capability: r.capability, kind: r.kind, summary, preview: { text: r.preview.text, images }, payload: r.payload,
    approvalRef: crypto.randomBytes(12).toString("hex"),
    ...(cfg ? { account: metaAccount(cfg) } : {}),
    ...(r.at !== undefined ? { at: r.at } : {}), status: "pending", created: Date.now(), tries: 0, retry: r.kind !== "manual" && !!handlers.get(r.kind)?.retry };
  saveActions(o, { next: doc.next + 1, actions: [...doc.actions, a] });
  logEvent(o, { kind: "action_requested", emp: self.cfg.id, empName: self.cfg.name, by: self.cfg.id, data: { id: a.id, action: a.kind } });
  return { ok: true, id: a.id };
}
// Tell the employee what became of its request (when it is free: never in the middle of a turn).
function reportBack(o: OfficeRt, a: Action) {
  const e = o.employees.get(a.by);
  if (!e) return;
  const v = { id: a.id, summary: a.summary };
  const note = a.note ? t("server.actions.notePrefix", { note: a.note }) : "";
  const msg = a.status === "done" ? (a.kind === "manual" ? t("server.actions.approvedManual", v) : t("server.actions.done", { ...v, result: [a.result?.text, ...(a.result?.links ?? [])].filter(Boolean).join(" ") }))
    : a.status === "failed" ? t("server.actions.failed", { ...v, error: a.error ?? "" })
    : a.status === "rejected" ? t("server.actions.rejected", { ...v, note })
    : a.status === "sent_back" ? t("server.actions.sentBack", { ...v, note: a.note ?? "" }) : "";
  if (msg) e.sendWhenFree(msg);
}
// Runs one request if it is (still) due. Marked running and saved before the handler starts, its progress saved as it goes.
async function runAction(o: OfficeRt, id: number) {
  const now = Date.now();
  const retryKinds = new Set([...handlers].filter(([, h]) => h.retry).map(([k]) => k));
  const cur = loadActions(o).actions.find((x) => x.id === id);
  if (!cur || !dueActions([cur], now, retryKinds).length) return;
  if (cur.kind === "manual") { const a = updateAction(o, id, (x) => finishAction(startAction(x, now), { ok: true, text: "", links: [] }, now)); if (a) reportBack(o, a); return; }
  const h = handlers.get(cur.kind);
  const fail = (error: string, final: boolean) => {
    const a = updateAction(o, id, (x) => {
      const uncertain = unconfirmedDelivery(x);
      return { ...finishAction(x, { ok: false, error: uncertain ? `${UNCONFIRMED_DELIVERY}\n${error}` : error }, Date.now()), ...(final || uncertain ? { retry: false } : {}) };
    });
    if (!a) return;
    logEvent(o, { kind: "action_failed", emp: a.by, by: "system", data: { id: a.id, action: a.kind, error } });
    // a request that will be tried again says so only when it gives up
    if (a.retry === false || !h?.retry || a.tries >= MAX_TRIES) reportBack(o, a);
  };
  if (!h) return fail(t("server.actions.unknownKind", { kind: cur.kind }), true);
  if (isMetaAction(cur)) {
    try { actionMetaConfig(o, cur); } catch { return fail(META_ACCOUNT_CHANGED, true); }
    const owner = o.employees.get(cur.by);
    if (!owner?.cfg.capabilities?.includes(h.capability)) return fail(t("server.actions.noCapability", { capability: h.capability }), true);
  }
  const stop = h.precheck?.(cur.payload, o, cur);
  if (stop) return fail(stop, true);
  const running = updateAction(o, id, (x) => startAction(x, now))!;
  try {
    const r = await h.run(running.payload, o, running, (progress) => {
      if (!updateAction(o, id, (x) => ({ ...x, progress: { ...(x.progress ?? {}), ...progress } }))) throw new Error("Could not save delivery progress");
    });
    const a = updateAction(o, id, (x) => finishAction(x, { ok: true, text: r.text, links: r.links }, Date.now()));
    if (a) { logEvent(o, { kind: "action_done", emp: a.by, by: "system", data: { id: a.id, action: a.kind } }); reportBack(o, a); }
  } catch (err) { fail(err instanceof Error ? err.message : String(err), false); }
}
const runningNow = new Set<string>();
function runDue(o: OfficeRt) {
  const retryKinds = new Set([...handlers].filter(([, h]) => h.retry).map(([k]) => k));
  for (const a of dueActions(loadActions(o).actions, Date.now(), retryKinds)) {
    const key = `${o.def.id}:${a.id}`;
    if (runningNow.has(key)) continue;
    runningNow.add(key);
    void runAction(o, a.id).catch((err) => console.error(`[actions] #${a.id}: ${err instanceof Error ? err.message : err}`)).finally(() => runningNow.delete(key));
  }
}
function recoverActions(o: OfficeRt) {
  const doc = loadActions(o);
  if (!doc.actions.some((a) => a.status === "running")) return;
  const actions = recover(doc.actions);
  saveActions(o, { ...doc, actions });
  for (let i = 0; i < actions.length; i++) {
    if (doc.actions[i].status === "running" && (actions[i].status === "failed" || actions[i].status === "done")) reportBack(o, actions[i]);
  }
}
function decideAction(o: OfficeRt, id: number, to: "approved" | "rejected" | "sent_back", note?: string, ref?: string): { ok: true; a: Action } | { ok: false; status: number; error: string } {
  const doc = loadActions(o);
  const cur = doc.actions.find((x) => x.id === id);
  if (!cur) return { ok: false, status: 404, error: t("server.notFound") };
  if (ref !== undefined && cur.approvalRef !== ref) return { ok: false, status: 409, error: t("server.org.alreadyDecided", { id }) };
  const r = decide(cur, to, Date.now(), note);
  if ("error" in r) return { ok: false, status: 409, error: t("server.org.alreadyDecided", { id }) };
  doc.actions = doc.actions.map((x) => (x.id === id ? r : x));
  saveActions(o, doc);
  logEvent(o, { kind: "action_decided", emp: r.by, by: "user", data: { id, action: r.kind, status: to } });
  if (to === "approved") runDue(o);
  else {
    o.quality.lesson(o.employees.get(r.by), note, o.board.tasks.find(k => k.id === r.task));
    reportBack(o, r);
  }
  return { ok: true, a: r };
}

// ---- the company goal: company/goal.md in the office cwd; a new goal gives the founder one open "review the team" task ----
const goalFile = (o: OfficeRt) => path.join(o.def.cwd, "company", "goal.md");
const readGoal = (o: OfficeRt) => { try { return fs.readFileSync(goalFile(o), "utf8").trim(); } catch { return ""; } };
function setGoal(o: OfficeRt, text: string): Task | undefined {
  fs.mkdirSync(path.dirname(goalFile(o)), { recursive: true });
  writeFileAtomicSync(goalFile(o), text.trim() + "\n");
  const f = founderOf(o);
  if (!f) return undefined;
  const title = t("server.org.goalTask");
  const open = o.board.tasks.find((k) => k.owner === f.cfg.id && k.title === title && k.status !== "done");
  const detail = t("server.org.goalTaskDetail", { goal: text.trim() });
  if (open) {
    o.board.updateTask(open.id, { detail }, "user");
    if (open.status !== "doing") { if (open.status !== "todo") o.board.updateTask(open.id, { status: "todo" }, "user"); launch(o, open); }
    return open;
  }
  const k = o.board.addTask(f.cfg.id, title, detail, "user", false);
  launch(o, k);
  return k;
}

// Office tools for engines that run as a separate program (Codex): the same definitions Claude gets in-process, served over
// MCP streamable HTTP. One unguessable address per employee and server run, so a process can only ever act as the employee it serves.
const mcpTokens = new Map<string, Employee>();
function mcpToken(e: Employee): string {
  for (const [tok, emp] of mcpTokens) if (emp === e) return tok;
  const tok = crypto.randomBytes(24).toString("hex");
  mcpTokens.set(tok, e);
  return tok;
}

// ---- how an office works: by hand, in approved rounds, or on its own ----
// manual: nothing begins unless the boss starts it. cycle: when the board is empty a discovery round runs (research only) and its
// ideas wait for the boss. auto: the project manager also moves ideas to the board, inside the round's budget.
export const MODES = ["manual", "cycle", "auto"] as const;
type Mode = (typeof MODES)[number];
interface Cycle { phase: "idle" | "discovering" | "waiting"; no: number; startedAt: number; costAtStart: number; tasks: number; day: string; today: number }
const MAX_DISCOVERY_TASKS = 4;
const modeOf = (o: OfficeRt): Mode => o.store.getMeta<Mode>("_office", "mode") ?? "manual";
const budgetOf = (o: OfficeRt) => o.store.getMeta<number>("_office", "budget") ?? 10;
const roundsPerDay = (o: OfficeRt) => o.store.getMeta<number>("_office", "roundsPerDay") ?? 3;
const cycleOf = (o: OfficeRt): Cycle => o.store.getMeta<Cycle>("_office", "cycle") ?? { phase: "idle", no: 0, startedAt: 0, costAtStart: 0, tasks: 0, day: "", today: 0 };
const totalCost = (o: OfficeRt) => [...o.employees.values()].reduce((a, e) => a + e.cost, 0);
const spent = (o: OfficeRt, c: Cycle) => Math.max(0, totalCost(o) - c.costAtStart);
const managerOf = (o: OfficeRt) => [...o.employees.values()].find((e) => e.cfg.manager);
const quiet = (o: OfficeRt) => o.board.tasks.every((k) => k.status === "done");
const boardPayload = (o: OfficeRt) => {
  const c = cycleOf(o), names = o.board.tasks.some(k => k.client) ? new Map(o.clients.list().map(c => [c.id, c.name])) : new Map<string, string>();
  return { ...o.board.state(), tasks: o.board.tasks.map(k => k.client ? { ...k, clientName: names.get(k.client) ?? k.client } : k), mode: modeOf(o), budget: budgetOf(o), roundsPerDay: roundsPerDay(o), cycle: { phase: c.phase, no: c.no, spent: c.phase === "idle" ? 0 : spent(o, c), tasks: c.tasks } }; };
function saveCycle(o: OfficeRt, c: Cycle) {
  const prev = cycleOf(o);
  o.store.setMeta("_office", "cycle", c);
  if (c.phase === "discovering" && prev.phase !== "discovering") logEvent(o, { kind: "discovery_start", emp: managerOf(o)?.cfg.id, by: "office", data: { no: c.no } });
  else if (prev.phase === "discovering" && c.phase !== "discovering") logEvent(o, { kind: "discovery_end", emp: managerOf(o)?.cfg.id, by: "office", data: { no: prev.no } });
  broadcast({ type: "board", office: o.def.id, board: boardPayload(o) });
}

// A discovery round: the project manager sends a few people to look around; nothing in the project is touched.
function startDiscovery(o: OfficeRt, byBoss = false): string | undefined {
  const pm = managerOf(o), c = cycleOf(o), day = new Date().toISOString().slice(0, 10);
  if (!pm) return t("server.cycle.noManager");
  if (c.phase === "discovering") return t("server.cycle.running");
  if (!quiet(o)) return t("server.cycle.notQuiet");
  const today = c.day === day ? c.today : 0;
  if (!byBoss && today >= roundsPerDay(o)) return t("server.cycle.dayLimit");
  if (!byBoss && capReached(o)) return capText(o);
  // what already waits for the boss comes first: no new round on top of a pile of undecided ideas
  const undecided = o.board.ideas.filter((x) => x.status === "new").length;
  if (!byBoss && undecided >= 5) return t("server.cycle.undecided");
  saveCycle(o, { phase: "discovering", no: c.no + 1, startedAt: Date.now(), costAtStart: totalCost(o), tasks: 0, day, today: today + 1 });
  pm.sendWhenFree(t("server.cycle.discover", { n: MAX_DISCOVERY_TASKS, budget: budgetOf(o) }));
  return undefined;
}

// Called whenever something ended: a task changed state, or the project manager finished a turn.
function advanceCycle(o: OfficeRt, event: { task?: Task; managerTurn?: boolean; turnEnd?: boolean }) {
  const c = cycleOf(o), mode = modeOf(o);
  if (c.phase === "waiting" && event.task?.status === "doing" && event.task.kind !== "discovery") return saveCycle(o, { ...c, phase: "idle" });
  if (c.phase === "discovering" && quiet(o)) {
    const pm = managerOf(o);
    // not at the moment the last task is ticked: its owner may still be writing ideas in the same turn
    const looking = [...o.employees.values()].some((e) => e !== pm && e.busy);
    if (c.tasks > 0 && !looking && pm) {
      saveCycle(o, { ...c, phase: "waiting" });
      if (capReached(o)) return; // the findings wait on the board; the manager is not called past the cap
      wokeManager(o, t("server.events.wake.compile"));
      pm.sendWhenFree(t(mode === "auto" ? "server.cycle.compileAuto" : "server.cycle.compile", { budget: budgetOf(o), spent: spent(o, c).toFixed(2) }));
    } else if (event.managerTurn && c.tasks === 0 && pm && !pm.busy && !pm.hasOfficeMessages) saveCycle(o, { ...c, phase: "waiting" }); // the manager looked around alone and already reported
    return;
  }
  if (mode !== "manual" && c.phase === "idle" && event.task?.status === "done" && event.task.kind !== "discovery" && quiet(o)) startDiscovery(o);
}


// A start that was approved (the Start button, or the project manager's start) goes through here. With open prerequisites the
// approval is remembered on the task and it begins by itself when they are done; nothing starts that nobody approved.
function launch(o: OfficeRt, k: Task, from?: Employee): "started" | "queued" | "waiting" {
  const by = from?.cfg.id ?? "user";
  logEvent(o, { kind: "task_started", emp: k.owner, task: k.id, by, data: { by } });
  const owner = o.employees.get(k.owner);
  if (owner && k.client) {
    const error = clientProblem(o, k.client, owner);
    if (error) { o.board.updateTask(k.id, { status: "blocked", note: error }, "system"); return "waiting"; }
  }
  if (owner && !k.exam && o.quality.trainingStatus(owner, k.skill)) return "waiting";
  if ((owner?.cfg.trainee && !k.exam) || (k.stage === "brief" && k.method?.brief?.questions.length)) return "waiting";
  if (!owner || o.board.waitingOn(k).length) { o.board.markTask(k.id, { autoStart: by }); return "waiting"; }
  const r = owner.startTask(k.id, from);
  if (r === "queued") o.board.markTask(k.id, { autoStart: by });
  return r;
}

// What follows from a task changing state, without any model having to tell another one about it.
function onTaskStatus(o: OfficeRt, k: Task, by: string) {
  const owner = o.employees.get(k.owner);
  owner?.poke();
  if (k.exam) {
    if (k.status === "done" || k.status === "blocked") setImmediate(safe("exam result", () => tickExams(o)));
    return;
  }
  advanceCycle(o, { task: k });
  if (k.status === "done") for (const w of o.board.tasks) {
    // a start the boss approved goes ahead; one the office approved waits past the cap
    if (w.status === "todo" && w.autoStart && w.after?.includes(k.id) && !o.board.waitingOn(w).length && (w.autoStart === "user" || !capReached(o))) launch(o, w, o.employees.get(w.autoStart));
  }
  const pm = managerOf(o);
  if (!pm || !owner || pm === owner || (by !== k.owner && by !== "system") || !["done", "review", "blocked"].includes(k.status)) return;
  const note = k.notes[k.notes.length - 1]?.text.replace(/\s+/g, " ").slice(0, 400) ?? "";
  pm.addDigest(t("server.board.digestLine", { id: k.id, title: k.title, name: owner.cfg.name, status: k.status, note: note || "-" }));
  nudgeManager(o);
}

// The office calls the project manager when there is something for them to do. How eagerly depends on how the office works:
// by hand / approved rounds: once per wave, when nothing runs any more (the promise "the office tells the manager" is kept, at one turn per wave);
// on its own: also while others still work, whenever something waits for the manager (a review, a blocked task, approved work nobody started).
// The call waits for a free moment and identical calls collapse, so news that pile up during a manager turn cost one turn, not one each.
function managerNeeded(o: OfficeRt): boolean {
  const pm = managerOf(o), mode = modeOf(o);
  if (!pm || cycleOf(o).phase === "discovering") return false; // a discovery round has its own calls
  if (capReached(o)) return false; // past the daily cap the office starts nothing by itself
  const open = o.board.tasks.filter((x) => x.status !== "done");
  const running = open.some((x) => taskRunning(o, x)); // approved and queued is as good as running; a "doing" nobody works on is not
  const waiting = open.some((x) => x.status === "review" || x.status === "blocked");
  const unstarted = open.some((x) => x.status === "todo" && !x.autoStart && x.owner !== pm.cfg.id && !o.board.waitingOn(x).length);
  return mode === "auto" ? waiting || unstarted || (!running && pm.hasNews) : !running && (waiting || pm.hasNews);
}
function nudgeManager(o: OfficeRt) {
  if (!managerNeeded(o)) return;
  wokeManager(o, t(`server.events.wake.${modeOf(o)}`));
  managerOf(o)!.sendWhenFree(t(`server.board.wake.${modeOf(o)}`), () => managerNeeded(o));
}
// one line in the feed per wave, not one per nudge (identical calls collapse into one turn anyway)
const lastWoken = new Map<string, number>();
function wokeManager(o: OfficeRt, reason: string) {
  const now = Date.now();
  if (now - (lastWoken.get(o.def.id) ?? 0) < 60e3) return;
  lastWoken.set(o.def.id, now);
  logEvent(o, { kind: "pm_woken", emp: managerOf(o)?.cfg.id, by: "office", data: { reason } });
}

// ---- stuck work ----
// "doing" on the board is only a label. After a restart (shutdown keeps running tasks "doing"), a reset, or a queue that was only
// in memory, nobody works on such a task, yet it used to count as running forever: the manager was never called and no round began.
// The one answer to "is it running": its owner has it in hand (its turn, its session between turns, or its queue); an approved task
// also while it waits for its prerequisites; and a "doing" task while its owner works in the chat (task sessions off).
function taskRunning(o: OfficeRt, k: Task): boolean {
  const owner = o.employees.get(k.owner);
  if (!owner || (k.status !== "doing" && k.status !== "todo")) return false;
  if (owner.holdsTask(k.id)) return true;
  if (k.status === "todo") return !!k.autoStart && o.board.waitingOn(k).length > 0;
  return owner.busy && owner.currentTask === undefined;
}
const STUCK_TASK_MS = Number(process.env.PIXEL_OFFICE_STUCK_MS) || 5 * 60e3; // "doing", nobody holds it and its owner sits idle for this long: picked up again
const STUCK_DISCOVERY_MS = 30 * 60e3;                                       // a discovery round with nothing running in it is closed after this long
const STUCK_CHECK_MS = Number(process.env.PIXEL_OFFICE_STUCK_CHECK_MS) || 60e3; // looks at the board and the employees in memory only; never calls a model

// A "doing" task nobody works on. By hand, nothing begins by itself: it goes back to "todo" and Start continues it in its own
// session (the session stays on the task). In approved rounds and on its own, the owner continues it in that session right away.
function reviveTask(o: OfficeRt, k: Task, why: "restart" | "stuck") {
  const owner = o.employees.get(k.owner), mode = modeOf(o);
  const log = (what: string) => console.log(`[stuck] [${o.def.name}] #${k.id} "${k.title.slice(0, 60)}" (${why}, ${mode}): ${what}`);
  if (!owner) {
    o.board.updateTask(k.id, { status: "todo", note: t("server.stuck.noOwner") }, "system");
    return log(`owner ${k.owner} is gone; back to todo`);
  }
  if (mode === "manual" || capReached(o)) { // past the cap nothing is picked up again by itself either
    o.board.updateTask(k.id, { status: "todo", note: t(`server.stuck.${why}Manual`) }, "system");
    return log("back to todo; Start continues it");
  }
  const note = t(`server.stuck.${why}Resumed`);
  if (o.board.waitingOn(k).length) { // prerequisites still open: approved, it begins by itself when they are done
    o.board.updateTask(k.id, { status: "todo", note }, "system");
    return log(`waits for #${o.board.waitingOn(k).join(", #")}, then continues (${launch(o, k)})`);
  }
  o.board.updateTask(k.id, { note }, "system");
  if (o.quality.trainingStatus(owner, k.skill)) return;
  log(`continues in its own session (${owner.startTask(k.id)})`);
}

// Once after start: nothing runs yet, so every "doing" task was left behind by the last run, and an approved task that sat in an
// owner's queue (memory only) was forgotten. Then, every minute, the same for work that got stuck while the server ran.
function reconcileAtStart(o: OfficeRt) {
  let changed = false;
  for (const k of [...o.board.tasks]) {
    if (taskRunning(o, k)) continue;
    if (k.status === "doing") { reviveTask(o, k, "restart"); changed = true; }
    else if (k.status === "todo" && k.autoStart && o.employees.has(k.owner)) {
      changed = true;
      if (modeOf(o) === "manual" || (k.autoStart !== "user" && capReached(o))) {
        o.board.markTask(k.id, { autoStart: null });
        o.board.updateTask(k.id, { note: t("server.stuck.restartQueued") }, "system");
        console.log(`[stuck] [${o.def.name}] #${k.id} "${k.title.slice(0, 60)}" (restart, manual): queued start forgotten; waits for Start`);
      } else console.log(`[stuck] [${o.def.name}] #${k.id} "${k.title.slice(0, 60)}" (restart): queued start begins again (${launch(o, k, o.employees.get(k.autoStart))})`);
    }
  }
  closeStuckDiscovery(o);
  if (changed) nudgeManager(o); // the wave these tasks held up is over: the manager hears of it once, as after any wave
}

const stuckSince = new Map<string, number>(); // office:task -> first seen "doing" with nobody on it
function checkStuck(o: OfficeRt, now = Date.now()) {
  // without task sessions a task is worked on in the chat and nobody "holds" it between turns: only the start check applies there
  if (settings.taskSessions) for (const k of [...o.board.tasks]) {
    const key = `${o.def.id}:${k.id}`;
    const owner = o.employees.get(k.owner);
    if (k.status !== "doing" || taskRunning(o, k) || owner?.busy) { stuckSince.delete(key); continue; }
    const since = stuckSince.get(key);
    if (since === undefined) { stuckSince.set(key, now); continue; }
    if (now - since < STUCK_TASK_MS) continue;
    stuckSince.delete(key);
    reviveTask(o, k, "stuck");
  }
  for (const key of stuckSince.keys()) if (key.startsWith(`${o.def.id}:`) && !o.board.tasks.some((k) => `${o.def.id}:${k.id}` === key && k.status === "doing")) stuckSince.delete(key);
  closeStuckDiscovery(o, now);
}

// A discovery round nobody works on any more (its tasks were lost, the manager's call went down with a restart) would keep the
// office in "discovering" for good, and the manager is never called then. It is closed, with a note in the notebook and a line for the manager.
function closeStuckDiscovery(o: OfficeRt, now = Date.now()) {
  const c = cycleOf(o);
  if (c.phase !== "discovering" || now - c.startedAt < STUCK_DISCOVERY_MS) return;
  if (o.board.tasks.some((k) => taskRunning(o, k)) || [...o.employees.values()].some((e) => e.busy || e.hasOfficeMessages)) return;
  const min = Math.round((now - c.startedAt) / 60e3);
  saveCycle(o, { ...c, phase: "waiting" });
  o.board.addNote("system", t("server.stuck.by"), t("server.stuck.discoveryTitle", { no: c.no }), t("server.stuck.discoveryText", { no: c.no, min }), [t("server.stuck.by")]);
  managerOf(o)?.addDigest(t("server.stuck.discoveryDigest", { no: c.no, min }));
  console.log(`[stuck] [${o.def.name}] discovery round ${c.no} closed after ${min} min with nothing running`);
  nudgeManager(o);
}

// ---- the office tick: recurring tasks, tasks parked on a used-up plan, and keeping the Mac awake at night ----
const schedulesFile = (o: OfficeRt) => path.join(o.store.dir, "schedules.json");
const loadSchedules = (o: OfficeRt): Schedule[] => readJsonSafe<Schedule[]>(schedulesFile(o), () => [], { validate: Array.isArray, label: "schedules" });
const saveSchedules = (o: OfficeRt, list: Schedule[]) => writeJsonAtomicSync(schedulesFile(o), list);

const scoutScheduleId = "founder-skill-scout";
function queueScout(o: OfficeRt, founder: Employee, report?: ReturnType<SkillScout["report"]>) {
  const existing = o.board.tasks.find(k => k.createdBy === scoutScheduleId && k.owner === founder.cfg.id && k.status !== "done");
  if (existing) return existing;
  const needs = scoutNeeds(o).slice(0, 18).map(n => `- [${n.from}] ${n.text}`).join("\n");
  const targets = report?.updates.map(u => `- ${u.name} · ${u.from.slice(0, 7)} → ${u.to.slice(0, 7)}`).join("\n");
  const k = o.board.addTask(founder.cfg.id, t("server.scout.title"), t("server.scout.detail", { needs }) +
    (targets ? "\n\n" + t("server.scout.updates", { targets }) : ""), scoutScheduleId);
  if (!capReached(o)) launch(o, k);
  return k;
}

async function scheduledScout(o: OfficeRt, founder: Employee, now: Date) {
  const needs = scoutNeeds(o);
  if (!needs.length || o.board.tasks.some(k => k.createdBy === scoutScheduleId && k.status !== "done")) return;
  const before = o.scout.report();
  const report = await o.scout.scan(needs, now.getTime());
  const seen = new Set([...before?.candidates.map(c => c.skill.hash) ?? [], ...before?.updates.map(u => u.skill.hash) ?? []]);
  if ([...report.candidates.map(c => c.skill.hash), ...report.updates.map(u => u.skill.hash)].some(hash => !seen.has(hash))) queueScout(o, founder, report);
}

function tick(o: OfficeRt, now = new Date()) {
  o.quality.syncLibrary();
  tickExams(o);
  if (settings.clientsRoot && (o.nextClientScan ?? 0) <= now.getTime()) {
    o.nextClientScan = now.getTime() + 600_000;
    discoverClients(o);
  }
  // (a) recurring tasks whose time came; a run missed while the Mac slept happens once
  const list = loadSchedules(o);
  const founder = founderOf(o);
  if (founder && !o.store.getMeta<boolean>("_office", "qualitySchedule")) {
    if (!list.some(s => s.id === "founder-quality-weekly")) {
      list.push({ id: "founder-quality-weekly", owner: founder.cfg.id, title: t("server.method.weeklyTitle"), detail: t("server.method.weeklyDetail"), when: "weekly sun 10:00", enabled: true, review: false, lastRun: now.getTime() });
      saveSchedules(o, list);
    }
    o.store.setMeta("_office", "qualitySchedule", true);
  }
  const priorScout = list.find(s => s.id === scoutScheduleId);
  if (founder && settings.scoutDaily && !priorScout) {
    list.push({ id: scoutScheduleId, owner: founder.cfg.id, title: t("server.scout.title"), detail: t("server.scout.schedule"),
      when: settings.scoutDaily, enabled: true, review: false, lastRun: now.getTime() });
    saveSchedules(o, list);
  }
  const due = dueSchedules(list, now);
  for (const s of due) {
    const employee = o.employees.get(s.owner);
    if (!employee || employee.cfg.trainee) continue;
    if (s.id === scoutScheduleId) {
      if (settings.scoutDaily && founder === employee) {
        void scheduledScout(o, founder, now).catch(err => logError("skill scout", err));
      }
      s.lastRun = now.getTime();
      continue;
    }
    const k = o.board.addTask(s.owner, s.title, s.detail, "schedule", s.review);
    s.lastRun = now.getTime();
    launch(o, k);
  }
  if (due.length) saveSchedules(o, list);
  // (b) tasks parked on a used-up plan whose reset time came
  for (const k of o.board.tasks) {
    if (k.status !== "blocked" || k.limitWaitUntil === undefined || k.limitWaitUntil > now.getTime()) continue;
    const primary = k.primaryModel ?? o.employees.get(k.owner)?.cfg.model;
    const resetSession = k.model && engineOf(k.model) !== engineOf(primary);
    o.board.updateTask(k.id, { status: "todo" }, "system");
    o.board.markTask(k.id, { limitWaitUntil: null, switches: 0, model: null, ...(resetSession ? { session: null } : {}) });
    launch(o, k);
  }
  // (c) approved requests whose time came, and failed ones that retry
  runDue(o);
  // (d) the inbox, every 2 minutes while someone holds meta.inbox (backs off on Graph errors)
  void checkInbox(o).catch((err) => console.error(`[inbox] ${err instanceof Error ? err.message : err}`));
  // (e) the night window: the Mac stays awake (caffeinate) so nightly work runs
  keepAwake(now);
}

let caffeinate: ReturnType<typeof spawn> | undefined;
const hm = (s: string) => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };
function keepAwake(now: Date) {
  if (process.platform !== "darwin" || (caffeinate && caffeinate.exitCode === null)) return;
  const w = settings.awakeWindow ?? { from: "23:00", to: "11:00" };
  const from = hm(w.from), to = hm(w.to), cur = now.getHours() * 60 + now.getMinutes();
  const inside = from <= to ? cur >= from && cur < to : cur >= from || cur < to;
  if (!inside) return;
  const left = ((to - cur + 1440) % 1440) * 60 - now.getSeconds();
  try {
    caffeinate = spawn("caffeinate", ["-i", "-t", String(Math.max(60, left))], { stdio: "ignore" });
    caffeinate.on("error", () => { caffeinate = undefined; });
  } catch { caffeinate = undefined; }
}
const TICK_MS = Number(process.env.PIXEL_OFFICE_TICK_MS) > 0 ? Number(process.env.PIXEL_OFFICE_TICK_MS) : 60e3;

function tickExams(o: OfficeRt) {
  for (const result of o.quality.examTick()) logEvent(o, { kind: "exam_result", emp: result.employee, by: "system", data: { ...result } });
}

function openOffice(def: OfficeDef): OfficeRt {
  if (!def.name) def.name = t("ui.offices.default");
  const store = storeFor(def);
  const employees = new Map<string, Employee>();
  let manager: string | undefined;
  const cfgs = loadEmployees(def);
  // one founder per office: an explicit `founder: true` wins over an old `hr: true`; the others lose the flag (and say so)
  const founders = cfgs.filter((c) => c.founder);
  const keeper = founders.find((c) => !c.founderFromHr) ?? founders[0];
  for (const f of founders) {
    if (f !== keeper) { console.warn(`[office] ${f.name} (${f.id}) was also marked as the founder; ${keeper.name} stays the founder`); f.founder = undefined; }
    if (f !== keeper || f.founderFromHr) { f.founderFromHr = undefined; writeAgentFile(f); } // hr: true is written back as founder: true
  }
  for (const cfg of cfgs) {
    if (employees.has(cfg.id)) throw new Error(t("server.duplicateId", { id: cfg.id }));
    // one project manager per office, also when agent.md files were edited by hand: the first one keeps the role
    if (cfg.manager && manager) { console.warn(t("server.board.extraManager", { name: cfg.name, manager })); cfg.manager = false; writeAgentFile(cfg); }
    else if (cfg.manager) manager = cfg.name;
    employees.set(cfg.id, new Employee(cfg, store, () => settings.manualModel));
  }
  const board = new Board(store.dir);
  const clients = new ClientOffice(store.dir, () => settings.offices[0]?.id === def.id ? settings.clientsRoot : null);
  const quality: QualityOffice = new QualityOffice(() => def.cwd, store.dir, board, employees, k => { launch(o, k); }, clients);
  const scout: SkillScout = new SkillScout(store.dir, () => settings.skillSources, () => quality.library(), () => loadOrg(o).proposals);
  const o: OfficeRt = { def, store, employees, board, quality, scout, clients, ledger: new Ledger(store.dir), events: new EventLog(store.dir), runs: new RunLog(store.dir), openRuns: new Map(), progress: new Progress(store.dir, board.tasks), layout: new OfficeLayout(store.dir) };
  offices.set(def.id, o);
  o.layout.ensure([...employees.keys()]); // a saved layout gets a desk for everybody (and remembers who sits where)
  board.on("change", safe("board change", () => broadcast({ type: "board", office: def.id, board: boardPayload(o) })));
  board.on("status", safe("task status", (k: Task, _prev: TaskStatus, by: string) => onTaskStatus(o, k, by)));
  board.on("status", safe("quality decision", (k: Task, prev: TaskStatus, by: string, note?: string) => o.quality.review(k, prev, by, note)));
  // the activity feed and the run log hear of every change to the board, whoever made it
  board.on("status", safe("task status log", (k: Task, prev: TaskStatus, by: string) => {
    const last = k.notes[k.notes.length - 1];
    const note = last && last.by === by && Date.now() - last.ts < 2000 ? last.text.replace(/\s+/g, " ").slice(0, 300) : undefined;
    logEvent(o, { kind: "task_status", emp: k.owner, task: k.id, by, data: { from: prev, to: k.status, ...(note ? { note } : {}) } });
    trackRun(o, k, prev, by);
  }));
  board.on("added", safe("task added log", (k: Task) => logEvent(o, { kind: "task_created", emp: k.owner, task: k.id, by: k.createdBy, data: {} })));
  board.on("edited", safe("task edited log", (k: Task, ch: { owner?: string; edited: boolean }, by: string) => {
    if (ch.owner !== undefined) logEvent(o, { kind: "task_owner", emp: k.owner, task: k.id, by, data: { from: ch.owner, to: k.owner, fromName: whoName(o, ch.owner), toName: whoName(o, k.owner) } });
    if (ch.edited) logEvent(o, { kind: "task_edited", emp: k.owner, task: k.id, by, data: {} });
  }));
  board.on("idea", safe("idea log", (x: { id: number; by: string; title: string }) => logEvent(o, { kind: "idea_new", emp: x.by === "user" ? undefined : x.by, idea: x.id, by: x.by, data: { title: x.title } })));
  board.on("ideaEdited", safe("idea edit log", (x: { id: number; title: string }, ed: { by: string; summary: string; fields: string[] }) => logEvent(o, { kind: "idea_edited", emp: ed.by, idea: x.id, by: ed.by, data: { title: x.title, summary: ed.summary } })));
  board.on("promoted", safe("idea promoted log", (x: { id: number; title: string }, k: Task, by: string) => logEvent(o, { kind: "idea_promoted", emp: k.owner, idea: x.id, task: k.id, by, data: { title: x.title } })));
  // finished work earns XP; a failure here never touches the work itself
  board.on("status", safe("progress", (k: Task, prev: TaskStatus) => { if (!k.exam && k.status === "done" && prev !== "done") o.progress.award(k); }));
  o.progress.on("change", safe("progress change", () => broadcast({ type: "progress", office: def.id, progress: o.progress.state() })));
  for (const e of employees.values()) e.setColleagues(colleaguesOf(o));
  o.quality.syncLibrary();
  safe(`action recovery of ${def.id}`, () => recoverActions(o))();
  return o;
}
// A brand-new office gets three sample employees so the first screen isn't empty (PIXEL_OFFICE_SAMPLES=0 disables).
const SAMPLE_LOOKS: Array<{ color: string; look: Record<string, unknown> }> = [
  { color: "#61afef", look: { body: "slim", skin: "#f1c9a5", hair: "#3b2a1a", hairStyle: "short", top: "#61afef", bottom: "#2f3548", glasses: "round", shoes: "sneakers" } },
  { color: "#c678dd", look: { body: "slim", fem: true, skin: "#e9bd9a", hair: "#8a3b1f", hairStyle: "long", top: "#c678dd", bottom: "#2f3548", shoes: "heels" } },
  { color: "#e5c07b", look: { body: "normal", skin: "#c68642", hair: "#1c1a20", hairStyle: "curly", top: "#e5c07b", bottom: "#3f3a4a", topStyle: "hoodie", shoes: "dark" } },
];
function seedSamples(def: OfficeDef) {
  if (process.env.PIXEL_OFFICE_SAMPLES === "0") return;
  const samples = (locale.data.ui as { samples?: Array<{ name: string; preset: number }> }).samples ?? [];
  const presets = (locale.data.ui as { presets?: Array<{ role: string; prompt: string }> }).presets ?? [];
  samples.forEach((sm, i) => {
    const pr = presets[sm.preset]; if (!pr) return;
    const L = SAMPLE_LOOKS[i % SAMPLE_LOOKS.length];
    createEmployeeDir(def, { name: sm.name, role: pr.role, prompt: pr.prompt.replace(/\{name\}/g, sm.name), color: L.color, look: L.look });
  });
}
if (firstRun) seedSamples(settings.offices[0]);
for (const def of settings.offices) openOffice(def);
const defaultOfficeId = () => settings.offices[0].id;

const app = express();
// Refuses foreign pages (Origin) and DNS rebinding (Host) before anything is served; see security.ts.
initProviders(R, settings.dataDir);
initIntegrations(settings.dataDir);
initSkills(settings.dataDir);
const guard = createGuard({ port: settings.port, host: settings.host, extraHosts: (process.env.PIXEL_OFFICE_ALLOWED_HOSTS ?? "").split(",") });
app.use(guard.middleware);
const parseJson = express.json({ limit: "1mb" });
const parseChatJson = express.json({ limit: "7mb" });
app.use((req, res, next) => {
  const chat = req.method === "POST" && /^\/api\/(?:offices\/[^/]+\/)?employees\/[^/]+\/chat\/?$/i.test(req.path);
  (chat ? parseChatJson : parseJson)(req, res, next);
});
const adminDir = path.join(PKG_ROOT, "dist", "admin");
app.post("/api/admin/session", openDashboardSession);
app.use("/admin", (req, res, next) => {
  if (!dashboardLocal(req)) return res.status(403).send("Open the dashboard directly on this Mac.");
  next();
}, express.static(adminDir, { index: false }));
app.get(/^\/admin(?:\/.*)?$/, (req, res, next) => {
  if (req.path.startsWith("/admin/assets/")) return next();
  res.sendFile(path.join(adminDir, "index.html"), err => {
    if (err && !res.headersSent) res.status(404).send("Build the dashboard with npm run build.");
  });
});
app.use(express.static(path.join(PKG_ROOT, "web")));

// What an employee can use now, as capability ids: Chrome and the integrations set on it (by the founder or by hand).
// what an employee holds: Chrome and its integrations from their switches, and the office's own capabilities (meta.*) from its list
const toolsOf = (cfg: EmployeeConfig) => [...(cfg.chrome ? ["chrome"] : []), ...(cfg.integrations ?? []).map((i) => `integration:${i}`),
  ...(cfg.capabilities ?? []).filter((c) => c !== "chrome" && !c.startsWith("integration:"))];
function publicInfo(e: Employee) {
  const { id, name, role, color, look, officeId } = e.cfg;
  return { id, office: officeId, name, role, color, look, engine: e.engine, status: e.status, cost: e.cost, context: e.context, task: e.currentTask ?? null, model: e.model ?? e.cfg.model ?? null, sickUntil: e.sickUntil || undefined, manager: !!e.cfg.manager, founder: !!e.cfg.founder, department: e.cfg.department ?? null, capabilities: toolsOf(e.cfg), clients: e.cfg.clients ?? [], primaryModel: e.primaryModel ?? e.cfg.model ?? null, fallbackModel: e.cfg.fallbackModel ?? null, queued: e.queue.length, compacting: e.isCompacting,
    pendingAsks: e.pendingAsks, unread: unreadOf(e), skills: e.cfg.officeSkills ?? [], trainee: !!e.cfg.trainee };
}
// Answers of an employee the boss has not seen yet; kept in the office state so a reload does not forget them.
const unreadOf = (e: Employee) => offices.get(e.cfg.officeId)?.store.getMeta<number>(e.cfg.id, "unread") ?? 0;
function setUnread(e: Employee, n: number) {
  const o = offices.get(e.cfg.officeId);
  if (!o || unreadOf(e) === n) return false;
  o.store.setMeta(e.cfg.id, "unread", n);
  return true;
}

const readText = (p?: string) => { try { return p ? fs.readFileSync(p, "utf8") : ""; } catch { return ""; } };
const MODELS = CLAUDE_MODELS;
const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
const PERMS = ["default", "acceptEdits", "plan", "dontAsk", "bypassPermissions"] as const;
const clean = (v: unknown, max = 200) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const pickModel = (v: unknown): string | undefined => pick(v, MODELS) ?? (typeof v === "string" && isActiveModel(v) ? v : undefined);
const pick = <T extends string>(v: unknown, list: readonly T[]): T | undefined => (list as readonly string[]).includes(v as string) ? (v as T) : undefined;

const renderStyle = (o: OfficeRt) => o.store.getMeta<string>("_office", "renderStyle") === "pixel" ? "pixel" : "smooth";
const officeInfo = (o: OfficeRt) => ({ renderStyle: renderStyle(o), id: o.def.id, name: o.def.name, cwd: o.def.cwd, employeesDir: o.def.employeesDir, theme: o.def.theme });
const roster = (o: OfficeRt) => [...o.employees.values()].map(publicInfo);
const syncAgents = (o: OfficeRt) => syncClaudeAgents(o.def, [...o.employees.values()].map((e) => e.cfg));

// Client-side strings and options, served as a script so static pages can use them synchronously.
const clientConfig = () => ({
  locale: locale.code,
  locales: availableLocales(),
  strings: { ui: locale.data.ui, rooms: locale.data.rooms, status: locale.data.status },
  models: MODELS, extraModels: activeModels().filter((m) => m.provider !== "claude"), efforts: EFFORTS, permissions: PERMS, themes: THEMES,
  project: R.defaultCwd, projectDisplay: displayPath(R.defaultCwd), mode: R.mode, root: R.root, firstRun, memoryFile: settings.memoryFile, multiOffice: settings.multiOffice, defaultOffice: defaultOfficeId(),
  offices: [...offices.values()].map(officeInfo),
});
app.all("/mcp/:token", async (req, res) => {
  const e = mcpTokens.get(String(req.params.token));
  const o = e && offices.get(e.cfg.officeId);
  if (!e || !o || o.employees.get(e.cfg.id) !== e) { res.status(404).end(); return; }
  if (req.method !== "POST") { res.status(405).json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed" }, id: null }); return; }
  const server = new McpServer({ name: "office", version: "1.0.0" }, { instructions: t("server.office.instructions") });
  for (const d of officeToolDefs(e, colleaguesOf(o))) server.registerTool(d.name, { description: d.description, inputSchema: d.inputSchema }, d.handler as never);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined }); // stateless: every request stands alone
  res.on("close", () => { void transport.close(); void server.close(); });
  try { await server.connect(transport); await transport.handleRequest(req, res, req.body); }
  catch (err) { if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: (err as Error).message }, id: null }); }
});

// The integrations gateway: an employee's session reaches a connected server only through here (credentials are added, the grant and read-only mode enforced).
app.all("/gw/:token/:id", async (req, res) => {
  const e = mcpTokens.get(String(req.params.token));
  const o = e && offices.get(e.cfg.officeId);
  const id = String(req.params.id);
  if (!e || !o || o.employees.get(e.cfg.id) !== e || !e.cfg.integrations?.includes(id)) { res.status(404).end(); return; }
  if (e.externalBlocked) { res.status(403).json({ error: t("server.method.externalBlocked") }); return; }
  await gateway(req, res, id);
});

app.get("/i18n.js", async (_req, res) => { await providersReady; res.type("application/javascript").send(`window.PO = ${JSON.stringify(clientConfig())};`); });
app.get("/api/options", (_req, res) => res.json(clientConfig()));
// Images pasted into a chat, stored per office and employee.
app.get("/attachments/:office/:emp/:file", (req, res) => {
  const o = offices.get(String(req.params.office));
  const p = o?.store.attachmentPath(String(req.params.emp), String(req.params.file));
  if (!p) { res.status(404).end(); return; }
  res.sendFile(path.basename(p), { root: path.dirname(p) });
});

// Native "choose folder" dialog on the machine the server runs on (macOS Finder, Windows, zenity/kdialog on Linux).
let picking = false;
app.post("/api/pick-folder", (req, res) => {
  if (picking) return res.status(409).json({ error: t("server.pickBusy") });
  const start = absPath(R.base, String(req.body?.start || ".")) ;
  const prompt = String(req.body?.prompt || "").slice(0, 120);
  let cmd: string, args: string[];
  if (process.platform === "darwin") {
    const esc = (v: string) => v.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    cmd = "osascript";
    args = ["-e", 'tell application "System Events"', "-e", "activate",
      "-e", `set f to choose folder with prompt "${esc(prompt)}" default location (POSIX file "${esc(start)}")`,
      "-e", "POSIX path of f", "-e", "end tell"];
  } else if (process.platform === "win32") {
    cmd = "powershell";
    args = ["-NoProfile", "-STA", "-Command", `Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = '${prompt.replace(/'/g, "''")}'; $d.SelectedPath = '${start.replace(/'/g, "''")}'; if ($d.ShowDialog() -eq 'OK') { Write-Output $d.SelectedPath } else { exit 1 }`];
  } else {
    cmd = "sh";
    args = ["-c", `if command -v zenity >/dev/null; then zenity --file-selection --directory --title="$1" --filename="$2/"; elif command -v kdialog >/dev/null; then kdialog --getexistingdirectory "$2" --title "$1"; else echo "no dialog tool (install zenity)" >&2; exit 2; fi`, "pick", prompt, start];
  }
  picking = true;
  let out = "", err = "";
  const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { err += d; });
  child.on("error", (e) => { picking = false; res.status(500).json({ error: e.message }); });
  child.on("close", (code) => {
    picking = false;
    if (res.headersSent) return;
    const chosen = out.trim().replace(/[\\/]+$/, "");
    if (code !== 0 || !chosen) return res.json({ cancelled: true, error: code === 2 ? err.trim() : undefined });
    res.json({ path: chosen, display: displayPath(chosen), relative: chosen === R.defaultCwd ? "." : R.mode === "project" && !path.relative(R.base, chosen).startsWith("..") ? path.relative(R.base, chosen) : null });
  });
});

// Switch the UI + prompt language live. Idle employees get the new prompt on their next message; busy ones on reset.
app.put("/api/locale", async (req, res) => {
  const code = String(req.body?.locale ?? "");
  if (!availableLocales().some((l) => l.code === code)) return res.status(400).json({ error: t("server.notFound") });
  const raw = readRawConfig(R); raw.locale = code; writeRawConfig(R, raw);
  settings.locale = code;
  locale = loadLocale(code);
  initRuntime(settings, new Translator(locale.data));
  const defaultNames = new Set(availableLocales().map((l) => String((loadLocale(l.code).data.ui as { offices?: { default?: string } }).offices?.default ?? "")));
  for (const o of offices.values()) {
    if (defaultNames.has(o.def.name)) o.def.name = t("ui.offices.default"); // unnamed single office follows the language
    for (const e of o.employees.values()) if (e.status === "idle") await e.applyConfig(e.cfg).catch(() => {});
  }
  broadcast({ type: "reload" });
  res.json({ ok: true, locale: code });
});

// ---- settings panel: the global switches of config.json, read and changed from the UI ----
// Only this whitelist can be changed here; port, host and the data folder are shown read-only (they need a restart).
const PKG_VERSION = (() => { try { return String(JSON.parse(fs.readFileSync(path.join(PKG_ROOT, "package.json"), "utf8")).version ?? ""); } catch { return ""; } })();
const SETTING_KEYS = ["sickness", "compactAtTokens", "taskSessions", "refreshHours", "syncClaudeAgents"] as const;
const settingsPayload = async () => ({
  locale: locale.code, locales: availableLocales(),
  sickness: settings.sickness, compactAtTokens: settings.compactAtTokens, taskSessions: settings.taskSessions,
  refreshHours: settings.refreshHours, syncClaudeAgents: settings.syncClaudeAgents, multiOffice: settings.multiOffice,
  // an environment variable wins over config.json: the panel shows those switches locked
  envLocked: { sickness: process.env.PIXEL_OFFICE_SICKNESS === "0", compactAtTokens: process.env.PIXEL_OFFICE_COMPACT_AT !== undefined },
  server: {
    port: settings.port, host: settings.host, mode: R.mode, root: displayPath(R.mode === "global" ? R.root : R.base),
    dataDir: displayPath(settings.dataDir), configFile: displayPath(configPath(R)), version: PKG_VERSION, node: process.versions.node,
  },
});
// ---- providers (Settings → Models): which LLM engines are installed and connected, install / sign in / keys from the panel ----
const isProvider = (v: unknown): v is ProviderId => (PROVIDERS as readonly string[]).includes(String(v));
const providersPayload = async (fresh = false) => ({ providers: (await providerStatuses(fresh)).map((p) => ({ ...p, canInstall: canInstall(p.id), canLogin: canLogin(p.id) })), extraModels: activeModels().filter((m) => m.provider !== "claude") });
app.get("/api/providers", async (req, res) => res.json(await providersPayload(req.query.fresh === "1")));
app.put("/api/providers/:id", async (req, res) => {
  const id = req.params.id;
  if (!isProvider(id)) return res.status(404).json({ error: "unknown provider" });
  const b = (req.body ?? {}) as Record<string, unknown>;
  if (b.enabled !== undefined && typeof b.enabled !== "boolean") return res.status(400).json({ error: t("server.settings.invalid", { key: "enabled" }) });
  if (b.apiKey !== undefined && typeof b.apiKey !== "string") return res.status(400).json({ error: t("server.settings.invalid", { key: "apiKey" }) });
  if (b.models !== undefined && !(Array.isArray(b.models) && b.models.every((m) => typeof m === "string"))) return res.status(400).json({ error: t("server.settings.invalid", { key: "models" }) });
  await updateProvider(id, { enabled: b.enabled as boolean | undefined, apiKey: b.apiKey as string | undefined, models: b.models as string[] | undefined });
  res.json(await providersPayload());
});
app.post("/api/providers/:id/install", async (req, res) => {
  const id = req.params.id;
  if (!isProvider(id) || !canInstall(id)) return res.status(404).json({ error: "unknown provider" });
  const r = await installProvider(id);
  res.json({ ...r, ...(await providersPayload()) });
});
app.post("/api/providers/:id/login", (req, res) => {
  const id = req.params.id;
  if (!isProvider(id) || !canLogin(id)) return res.status(404).json({ error: "unknown provider" });
  res.json({ ok: loginProvider(id) });
});
app.post("/api/providers/:id/check", async (req, res) => {
  const id = req.params.id;
  if (!isProvider(id)) return res.status(404).json({ error: "unknown provider" });
  await refreshProvider(id);
  res.json(await providersPayload());
});
// Token prices for Codex and Gemini turns (USD per 1M tokens). The user's rows go in front of the built-in ones, first match
// wins; PUT replaces the user's rows of the engines it names ({"codex": []} clears them).
const pricesPayload = () => ({ file: displayPath(pricesFile()), custom: customPrices(), defaults: DEFAULT_PRICES });
app.get("/api/prices", (_req, res) => res.json(pricesPayload()));
app.put("/api/prices", (req, res) => {
  let next;
  try { next = parsePrices(req.body); } catch (err) { return res.status(400).json({ error: (err as Error).message }); }
  const cur = customPrices(), b = req.body as Record<string, unknown>;
  saveCustomPrices({ codex: b.codex !== undefined ? next.codex : cur.codex, gemini: b.gemini !== undefined ? next.gemini : cur.gemini });
  res.json(pricesPayload());
});
app.get("/api/settings", async (_req, res) => res.json(await settingsPayload()));
app.put("/api/settings", async (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const next: Partial<Record<(typeof SETTING_KEYS)[number], boolean | number>> = {};
  for (const k of ["sickness", "taskSessions", "syncClaudeAgents"] as const) if (b[k] !== undefined) {
    if (typeof b[k] !== "boolean") return res.status(400).json({ error: t("server.settings.invalid", { key: k }) });
    next[k] = b[k];
  }
  if (b.compactAtTokens !== undefined) {
    const n = Math.round(Number(b.compactAtTokens));
    // 0 = the model's own limit; Claude Code ignores anything under 100k
    if (!Number.isFinite(n) || (n !== 0 && (n < 100000 || n > 1000000))) return res.status(400).json({ error: t("server.settings.compact") });
    next.compactAtTokens = n;
  }
  if (b.refreshHours !== undefined) {
    const n = Number(b.refreshHours);
    if (!Number.isFinite(n) || n < 1 || n > 168) return res.status(400).json({ error: t("server.settings.refresh") });
    next.refreshHours = Math.round(n * 10) / 10;
  }
  if (!Object.keys(next).length) return res.status(400).json({ error: t("server.settings.nothing") });
  const raw = readRawConfig(R);
  Object.assign(raw, next);
  writeRawConfig(R, raw);
  // applied live: getSettings() hands out this same object, so new sessions, task starts and the sickness check see it at once
  const prevRefresh = settings.refreshHours;
  if (next.sickness !== undefined && process.env.PIXEL_OFFICE_SICKNESS !== "0") settings.sickness = next.sickness as boolean;
  // switched off: whoever is ill right now gets well at once instead of sitting out the rest of their sick time
  if (!settings.sickness) for (const o of offices.values()) for (const e of o.employees.values()) if (e.sick) e.recover();
  if (next.compactAtTokens !== undefined && process.env.PIXEL_OFFICE_COMPACT_AT === undefined) settings.compactAtTokens = next.compactAtTokens as number;
  if (next.taskSessions !== undefined) settings.taskSessions = next.taskSessions as boolean;
  if (next.refreshHours !== undefined) {
    settings.refreshHours = next.refreshHours as number;
    // employees who never had a value of their own carry the old office default (agent.md leaves it out): they follow the new one
    for (const o of offices.values()) for (const e of o.employees.values()) if (e.cfg.refreshHours === prevRefresh) e.cfg.refreshHours = settings.refreshHours;
  }
  if (next.syncClaudeAgents !== undefined) {
    settings.syncClaudeAgents = next.syncClaudeAgents as boolean;
    if (settings.syncClaudeAgents) for (const o of offices.values()) safe(`agent sync of ${o.def.id}`, () => syncAgents(o))();
  }
  res.json(await settingsPayload());
});

// Shut the server down from the UI / CLI (localhost only, so no auth): interrupts running turns, tells clients, exits.
app.post("/api/shutdown", (_req, res) => {
  res.json({ ok: true });
  console.log(t("server.shutdown"));
  broadcast({ type: "shutdown" });
  setTimeout(() => void shutdown(), 150);
});
app.get("/api/offices", (_req, res) => res.json([...offices.values()].map((o) => ({ ...officeInfo(o), employees: roster(o) }))));

// ---- office management (persisted to config.json, applied live) ----
const officesPayload = () => ({ type: "offices", multiOffice: settings.multiOffice, offices: [...offices.values()].map((o) => ({ ...officeInfo(o), employees: roster(o) })) });
function persistOffices() {
  const raw = readRawConfig(R);
  // Inside the base folder → relative; elsewhere → absolute with ~ for the home folder.
  const rel = (p: string) => { const r = path.relative(R.base, p); return r && !r.startsWith("..") && !path.isAbsolute(r) ? r : displayPath(p); };
  raw.offices = settings.offices.map((d) => {
    const prev = (raw.offices ?? []).find((x) => officeIdOf(String(x.id ?? x.name ?? ""), "") === d.id) ?? {};
    return { ...prev, id: d.id, name: d.name, employeesDir: rel(d.employeesDir), cwd: prev.cwd && absPath(R.base, String(prev.cwd)) === d.cwd ? prev.cwd : d.cwd === R.defaultCwd ? undefined : rel(d.cwd), theme: d.theme, ...(d.extraEmployees.length ? { employees: d.extraEmployees.map(rel) } : {}) };
  });
  writeRawConfig(R, raw);
}

app.post("/api/offices", (req, res) => {
  const name = clean(req.body?.name, 60);
  if (!name) return res.status(400).json({ error: t("server.nameRoleRequired") });
  const base = path.dirname(settings.offices[0].employeesDir);
  let id = officeIdOf(name, "office");
  // office folders sit next to the first office's data until it is moved: an id must not be one of those names
  for (let n = 2; offices.has(id) || RESERVED_OFFICE_IDS.has(id); n++) id = `${officeIdOf(name, "office")}-${n}`;
  const cwdRaw = clean(req.body?.cwd, 500);
  // Converting the single office into a named first office: its data stays at dataDir for now and is moved under
  // dataDir/<id> at the next start (storeFor), because its employees, board and meeting keep writing to the folder they have.
  if (!settings.multiOffice) settings.multiOffice = true;
  const def = officeDefFromRaw(R, { id, name, employeesDir: path.join(base, id), theme: pick(req.body?.theme, THEMES) ?? "default", ...(cwdRaw ? { cwd: cwdRaw } : {}) }, settings.offices.length, settings.offices[0].cwd);
  settings.offices.push(def);
  const o = openOffice(def);
  for (const e of o.employees.values()) wire(e);
  syncAgents(o);
  persistOffices();
  broadcast(officesPayload());
  res.json(officeInfo(o));
});

app.put("/api/offices/:id", async (req, res) => {
  const o = offices.get(req.params.id);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  const name = clean(req.body?.name, 60);
  if (name) o.def.name = name;
  const theme = pick(req.body?.theme, THEMES) as Theme | undefined;
  if (theme) o.def.theme = theme;
  if (req.body?.cwd !== undefined) {
    const raw = clean(req.body.cwd, 500);
    const next = raw ? absPath(R.base, raw) : R.defaultCwd;
    const prevCwd = o.def.cwd;
    o.def.cwd = next;
    for (const e of o.employees.values()) if (e.cfg.cwd === prevCwd) { await e.applyConfig({ ...e.cfg, cwd: next }); }
  }
  syncAgents(o);
  persistOffices();
  broadcast(officesPayload());
  res.json(officeInfo(o));
});

app.delete("/api/offices/:id", async (req, res) => {
  const o = offices.get(req.params.id);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  if (o.employees.size) return res.status(409).json({ error: t("server.officeNotEmpty") });
  if (offices.size <= 1) return res.status(409).json({ error: t("server.lastOffice") });
  offices.delete(o.def.id);
  settings.offices = settings.offices.filter((d) => d.id !== o.def.id);
  persistOffices();
  broadcast(officesPayload());
  res.json({ ok: true });
});

// Office-scoped routes; also mounted at /api for the default office.
const r = express.Router({ mergeParams: true });
type OReq = Request<{ office?: string; id?: string; skill?: string; file?: string }>;
function clientProblem(o: OfficeRt, id: string | undefined, employee: Employee) {
  if (!id) return;
  if (!employee.cfg.clients?.includes(id)) {
    const eligible = [...o.employees.values()].filter(e => e.cfg.clients?.includes(id)).map(e => e.cfg.name);
    return "الموظف مش ضمن فريق العميل." + (eligible.length ? " الفريق: " + eligible.join("، ") : "");
  }
  try { o.clients.base(id); } catch (error) { return (error as Error).message; }
}
function discoverClients(o: OfficeRt) {
  const before = new Map(o.clients.list().map(c => [c.id, c.status]));
  let changed: ReturnType<ClientOffice["refresh"]>;
  try { changed = o.clients.refresh(); }
  catch { return; } // an unavailable mirror is retried without marking every folder as removed
  const founder = founderOf(o);
  if (founder) for (const folder of changed.added) {
    const title = `عميل جديد: ${folder} — اعمل ملفه`;
    if (o.board.tasks.some(k => k.title === title && k.status !== "done")) continue;
    const task = o.board.addTask(founder.cfg.id, title, `افحص ${folder} بأدوات العميل واقترح ملفه وخريطة التسليم والفريق للموافقة.`, "client-discovery", false);
    if (!capReached(o)) launch(o, task);
  }
  for (const { client, folder } of changed.moved) logEvent(o, { kind: "client_moved", by: "system", data: { client: client.id, name: client.name, folder } });
  for (const client of changed.missing) if (before.get(client.id) !== "missing") {
    for (const task of o.board.tasks.filter(k => k.client === client.id && k.status !== "done")) {
      o.board.updateTask(task.id, { status: "blocked", note: "مجلد العميل مش متاح. المهام متوقفة." }, "system");
      const employee = o.employees.get(task.owner);
      if (employee?.currentTask === task.id) void employee.interrupt();
    }
    logEvent(o, { kind: "client_missing", by: "system", data: { client: client.id, name: client.name } });
  }
}
const officeOf = (req: OReq) => offices.get(req.params.office ?? defaultOfficeId());
const empOf = (req: OReq) => officeOf(req)?.employees.get(req.params.id ?? "");

const modelSelection = (o: OfficeRt) => ({
  platform: settings.manualModel ?? null,
  models: activeModels().map(({ id, name, provider }) => ({ id, name, provider })),
  employees: [...o.employees.values()].map((e) => ({ id: e.cfg.id, name: e.cfg.name, manual: e.manualModel ?? null, primary: e.primaryModel ?? null })),
});
r.get("/model-selection", async (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  await providersReady;
  res.json(modelSelection(o));
});
r.put("/model-selection", async (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  const { employee, model } = req.body ?? {};
  const e = typeof employee === "string" ? o.employees.get(employee) : undefined;
  if (employee !== undefined && !e) return res.status(404).json({ error: t("server.notFound") });
  await providersReady;
  const current = e ? e.manualModel : settings.manualModel;
  if (model !== null && (typeof model !== "string" || (model !== current && !isActiveModel(model)))) {
    return res.status(400).json({ error: t("ui.settings.models.manual.unavailable") });
  }
  if (e) e.setManualModel(model ?? undefined);
  else {
    const raw = readRawConfig(R);
    if (model === null) delete raw.manualModel;
    else raw.manualModel = model;
    writeRawConfig(R, raw);
    settings.manualModel = model ?? undefined;
  }
  broadcast({ type: "model_selection", ...(e ? { office: o.def.id } : {}) });
  res.json(modelSelection(o));
});

r.post("/employees/:id/chat", requireApprovalKey, async (req: OReq, res) => {
  const employee = empOf(req);
  if (!employee) return res.status(404).json({ error: t("server.notFound") });
  const message = typeof req.body?.text === "string" ? req.body.text.trim() : "";
  const rawImages = req.body?.images;
  const images = sanitizeImages(rawImages);
  if (rawImages !== undefined && (!Array.isArray(rawImages) || rawImages.length !== images.length)) return res.status(400).json({ error: t("server.chatImageInvalid") });
  if ((!message && !images.length) || message.length > 4096) return res.status(400).json({ error: "Send an image or a chat message of up to 4096 characters." });
  const closed = new AbortController();
  res.once("close", () => closed.abort());
  const reply = await employee.directMessage(message, AbortSignal.any([closed.signal, AbortSignal.timeout(120_000)]), images);
  if (!res.destroyed) res.json(reply);
});

// Shared board: the notebook and the task list. The boss edits both from the panel; employees through their office tools.
r.get("/board", (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  res.json(boardPayload(o));
});
function clientsOverview(o: OfficeRt) {
  return o.clients.list().map(c => ({ ...c,
    team: [...o.employees.values()].filter(e => e.cfg.clients?.includes(c.id)).map(e => ({ id: e.cfg.id, name: e.cfg.name, role: e.cfg.role })),
    open: o.board.tasks.filter(k => k.client === c.id && k.status !== "done").length,
    waiting: o.board.tasks.filter(k => k.client === c.id && (k.status === "review" || k.stage === "brief")).length
      + loadActions(o).actions.filter(a => a.status === "pending" && o.board.tasks.some(k => k.id === a.task && k.client === c.id)).length,
    lastDelivery: o.clients.deliveries(c.id).at(-1) }));
}
function updateClientsRoot(req: OReq, res: express.Response) {
  const o = officeOf(req)!;
  if (o.def.id !== settings.offices[0]?.id) return res.status(403).json({ error: "Clients root belongs to the primary office." });
  const input = typeof req.body?.path === "string" ? expandHome(req.body.path.trim()) : "";
  let root: string;
  try { root = clientRootPath(input, path.join(os.homedir(), "Library", "CloudStorage"), req.body?.force === true); }
  catch (e) { return res.status(400).json({ error: (e as Error).message }); }
  if (settings.clientsRoot === root) return res.json({ path: root });
  if ([...offices.values()].some(office => [...office.employees.values()].some(e => e.busy || e.inMeeting || e.currentTask !== undefined))) {
    return res.status(409).json({ error: "وقّف مهام الموظفين قبل تغيير مجلد العملاء." });
  }
  const raw = readRawConfig(R);
  raw.clientsRoot = root;
  writeRawConfig(R, raw);
  settings.clientsRoot = root;
  o.nextClientScan = Date.now() + 600_000;
  discoverClients(o);
  broadcast({ type: "clients", office: o.def.id });
  return res.json({ path: root });
}
app.put("/settings/clients-root", requireApprovalKey, updateClientsRoot);
r.put("/settings/clients-root", requireApprovalKey, updateClientsRoot);
r.get("/clients", requireApprovalKey, (req: OReq, res) => {
  const o = officeOf(req)!;
  res.json({ configured: !!settings.clientsRoot && o.def.id === settings.offices[0]?.id, clients: clientsOverview(o),
    missing: o.clients.list().filter(c => c.status === "missing").map(c => ({ id: c.id, name: c.name })) });
});
r.get("/clients/:id", requireApprovalKey, (req: OReq, res) => {
  const o = officeOf(req)!, client = clientsOverview(o).find(c => c.id === req.params.id);
  if (!client) return res.status(404).json({ error: t("server.notFound") });
  res.json({ ...client, summary: o.clients.text(client.id, "client.md"), preferences: o.clients.text(client.id, "preferences.md"),
    lessons: o.clients.text(client.id, "lessons.md"), map: o.clients.map(client.id), deliveries: o.clients.deliveries(client.id),
    tasks: o.board.tasks.filter(k => k.client === client.id && k.status !== "done") });
});
r.put("/clients/:id", requireApprovalKey, (req: OReq, res) => {
  const o = officeOf(req)!, all = o.clients.list(), client = all.find(c => c.id === req.params.id);
  if (!client) return res.status(404).json({ error: t("server.notFound") });
  try {
    if (req.body?.preference) o.clients.note(client.id, "preferences", clean(req.body.preference, 4000));
    else if (req.body?.status === "active" || req.body?.status === "paused") {
      if (req.body.status === "active") o.clients.base(client.id, false);
      client.status = req.body.status;
      o.clients.save(all);
      if (client.status === "paused") for (const k of o.board.tasks.filter(k => k.client === client.id && k.status !== "done")) {
        o.board.updateTask(k.id, { status: "blocked", note: "الشغل على العميل متوقف." }, "system");
        const employee = o.employees.get(k.owner);
        if (employee?.currentTask === k.id) void employee.interrupt();
      }
    } else return res.status(400).json({ error: "Client status or preference required" });
    broadcast({ type: "clients", office: o.def.id });
    res.json(client);
  } catch (error) { res.status(409).json({ error: (error as Error).message }); }
});
r.get("/skill-development", requireApprovalKey, (req: OReq, res) => {
  const o = officeOf(req)!;
  res.json({ sources: settings.skillSources, daily: settings.scoutDaily, needs: scoutNeeds(o), scout: o.scout.report() ?? null,
    skills: o.quality.catalogue().length,
    pending: loadOrg(o).proposals.filter(p => p.status === "pending" && (p.scouting || p.skillSource)),
    training: (o.quality.publicState().scoped ?? []).map(s => ({ ...s, name: o.employees.get(s.employee)?.cfg.name ?? s.employee })),
  });
});
r.post("/skill-development/want", requireApprovalKey, (req: OReq, res) => {
  const o = officeOf(req)!, founder = founderOf(o), need = clean(req.body?.text, 500);
  if (!need) return res.status(400).json({ error: t("server.scout.need") });
  if (!founder) return res.status(409).json({ error: t("server.scout.noFounder") });
  const added = o.scout.want(need);
  const task = queueScout(o, founder);
  broadcast({ type: "skill_scout", office: o.def.id });
  res.json({ added, task: task.id });
});
r.put("/skill-development/sources", requireApprovalKey, (req: OReq, res) => {
  const o = officeOf(req)!, source = normalizeSource(req.body);
  if (!source) return res.status(400).json({ error: "Use a GitHub owner/repo and a relative skills folder" });
  const key = sourceKey(source);
  const kept = settings.skillSources.filter(s => sourceKey(s) !== key);
  if (req.body?.remove !== true && kept.length >= 50) return res.status(400).json({ error: "Too many skill sources" });
  setSkillSources(req.body?.remove === true ? kept : [...kept, source]);
  broadcast({ type: "skill_scout", office: o.def.id });
  res.json(settings.skillSources);
});
r.get("/org/proposals/:id/skill-document", requireApprovalKey, (req: OReq, res) => {
  const o = officeOf(req)!, p = loadOrg(o).proposals.find(p => p.id === Number(req.params.id));
  if (!p?.scouting) return res.status(404).json({ error: t("server.notFound") });
  res.attachment(p.scouting.name + "-SKILL.md").type("text/plain").send(p.scouting.adapted);
});
r.get("/render-style", (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  res.json({ style: renderStyle(o) });
});
r.put("/render-style", (req: OReq, res) => {
  const o = officeOf(req), style = req.body?.style;
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  if (style !== "smooth" && style !== "pixel") return res.status(400).json({ error: "Unknown office style" });
  o.store.setMeta("_office", "renderStyle", style);
  broadcast({ type: "render_style", office: o.def.id, style });
  res.json({ style });
});
r.get("/employees/:id/quality", requireApprovalKey, (req: OReq, res) => {
  const o = officeOf(req)!, e = empOf(req);
  if (!e) return res.status(404).json({ error: t("server.notFound") });
  res.json({ lessons: e.cfg.dir ? readLessons(e.cfg.dir).slice(-40).reverse() : [], exams: o.quality.publicState().results.filter(x => x.employee === e.cfg.id).slice(-20).reverse() });
});
r.post("/office-skills/lint", (req: OReq, res) => {
  if (!officeOf(req)) return res.status(404).json({ error: t("server.notFound") });
  const content = req.body?.content;
  if (typeof content !== "string" || content.length > 60_000) return res.status(400).json({ error: "Skill text is required (up to 60000 characters)." });
  res.json({ lint: lintSkill(content) });
});
r.post("/office-skills/proposals", requireApprovalKey, (req: OReq, res) => {
  const o = officeOf(req)!, founder = founderOf(o);
  if (!founder) return res.status(409).json({ error: "المكتب محتاج مؤسس علشان يراجع المهارة." });
  const result = propose(o, founder, [{ kind: "skill", reason: clean(req.body?.reason, 2000), skill: { name: req.body?.name, content: req.body?.content } }]);
  res.status(result.ok ? 201 : 400).json(result);
});
r.get("/office-skills/:skill", (req: OReq, res) => {
  const o = officeOf(req), name = req.params.skill ?? "";
  const content = o?.quality.readSkill(name);
  if (!o || content === undefined) return res.status(404).json({ error: t("server.notFound") });
  res.json({ content, lessons: o.quality.listLessons(name, true), cases: o.quality.cases(name),
    examples: examplePaths(o.def.cwd, name).map(file => path.basename(file)) });
});
r.get("/office-skills/:skill/examples/:file", (req: OReq, res) => {
  const o = officeOf(req), skill = req.params.skill ?? "";
  const relative = o && examplePaths(o.def.cwd, skill).find(f => path.basename(f) === req.params.file);
  if (!o || !relative) return res.status(404).json({ error: t("server.notFound") });
  const cwd = fs.realpathSync(o.def.cwd);
  const real = fs.realpathSync(path.join(cwd, relative));
  if (!real.startsWith(cwd + path.sep) || fs.statSync(real).size > 200_000) return res.status(404).json({ error: t("server.notFound") });
  res.type("text/plain; charset=utf-8").set("X-Content-Type-Options", "nosniff").sendFile(real);
});
r.get("/meta/check", requireApprovalKey, async (req: OReq, res) => {
  const cfg = metaForOffice(officeOf(req)!);
  if (!cfg) return res.json({ configured: false, lines: [] });
  const lines = await checkMeta(cfg, (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(5000) }));
  res.json({ configured: true, lines });
});
r.get("/office-skills", (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  const lessons = o.quality.listLessons();
  res.json(o.quality.catalogue().map(s => ({ ...s, lessons: lessons.filter(l => l.skill === s.name).length })));
});
r.get("/quality", (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  res.json(o.quality.stats(Math.min(90, Math.max(1, Math.round(Number(req.query.days)) || 30))));
});
r.get("/exams", requireApprovalKey, (req: OReq, res) => {
  const o = officeOf(req)!;
  res.json(o.quality.publicState());
});
r.post("/exams/run", requireApprovalKey, (req: OReq, res) => {
  const o = officeOf(req)!, employee = o.employees.get(String(req.body?.employee ?? ""));
  if (!employee) return res.status(404).json({ error: t("server.notFound") });
  const tasks = o.quality.startExam(employee, String(req.body?.skill ?? ""));
  if (!tasks) return res.status(409).json({ error: t("server.method.examUnavailable") });
  res.json({ tasks });
});
r.post("/exams/decision", requireApprovalKey, async (req: OReq, res) => {
  const o = officeOf(req)!;
  const resultId = Number(req.body?.result);
  const result = resultId > 0 ? o.quality.publicState().results.find(r => r.id === resultId) : undefined;
  const employee = o.employees.get(result?.employee ?? String(req.body?.employee ?? ""));
  if (!employee) return res.status(404).json({ error: t("server.notFound") });
  const approve = req.body?.approve;
  if (resultId > 0) {
    if (typeof approve !== "boolean" || !result || !o.quality.decideSkillExam(employee, result.id, approve, clean(req.body?.note, 2000))) {
      return res.status(409).json({ error: t("server.method.examUnavailable") });
    }
    broadcast({ type: "skill_scout", office: o.def.id });
    return res.json({ ok: true });
  }
  if (typeof approve !== "boolean" || !o.quality.examDecision(employee, approve, clean(req.body?.note, 2000))) return res.status(409).json({ error: t("server.method.examUnavailable") });
  if (approve) await saveEmployee(o, employee, { ...employee.cfg, trainee: undefined });
  res.json({ ok: true });
});
r.post("/board/tasks/:id/brief-answer", requireApprovalKey, (req: OReq, res) => {
  const o = officeOf(req)!, answer = clean(req.body?.answer, 4000);
  const task = answer && o.quality.answer(Number(req.params.id), answer, req.body?.askedAt);
  if (!task) return res.status(409).json({ error: t("server.method.needBrief") });
  res.json(task);
});
r.get("/board/tasks/:id/output", requireApprovalKey, (req: OReq, res) => {
  const o = officeOf(req)!, task = o.board.tasks.find(k => k.id === Number(req.params.id));
  const file = task && ["review", "done"].includes(task.status) && o.quality.artifact(task);
  const last = task?.method?.checks.at(-1);
  if (!file || (last?.outputHash && last.outputHash !== file.hash)) return res.status(404).json({ error: t("server.notFound") });
  res.attachment(path.basename(file.rel)).send(file.bytes);
});
// How the office works (manual / cycle / auto), the budget of one round, and a discovery round on demand.
r.put("/board/mode", (req: OReq, res) => {
  const o = officeOf(req), b = req.body ?? {};
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  const mode = pick(b.mode, MODES), prevMode = modeOf(o);
  if (mode) o.store.setMeta("_office", "mode", mode);
  if (mode && mode !== prevMode) logEvent(o, { kind: "mode_change", by: "user", data: { from: prevMode, to: mode } });
  if (b.budget !== undefined) o.store.setMeta("_office", "budget", Math.min(500, Math.max(1, Number(b.budget) || 10)));
  if (b.roundsPerDay !== undefined) o.store.setMeta("_office", "roundsPerDay", Math.min(24, Math.max(1, Math.round(Number(b.roundsPerDay)) || 3)));
  if (mode === "manual") { const c = cycleOf(o); if (c.phase !== "idle") o.store.setMeta("_office", "cycle", { ...c, phase: "idle" }); }
  // switched to "on its own" with work lying around: the manager picks it up now, not at the next accident
  if (mode === "auto" && o.board.tasks.some((x) => x.status !== "done")) nudgeManager(o);
  else if (mode && mode !== "manual" && quiet(o) && o.board.tasks.length) startDiscovery(o);
  broadcast({ type: "board", office: o.def.id, board: boardPayload(o) });
  res.json(boardPayload(o));
});
r.post("/board/discover", (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  const no = startDiscovery(o, true);
  if (no) return res.status(409).json({ error: no });
  res.json({ ok: true });
});
r.post("/board/tasks", (req: OReq, res) => {
  const o = officeOf(req), b = req.body ?? {};
  const owner = o?.employees.get(String(b.owner ?? ""));
  const title = clean(b.title, 160);
  if (!o || !owner || !title) return res.status(400).json({ error: t("server.board.taskFields") });
  const client = typeof b.client === "string" ? b.client.trim() : "";
  const clientError = clientProblem(o, client, owner);
  if (clientError) return res.status(409).json({ error: clientError });
  const skill = typeof b.skill === "string" ? b.skill.trim() : "";
  if (skill && !o.quality.validSkill(owner, skill)) return res.status(400).json({ error: t("server.method.badSkill") });
  // only listed: the owner starts when the boss (or the project manager) says so
  res.json(o.board.addTask(owner.cfg.id, title, clean(b.detail, 8000), "user", !!b.review, Array.isArray(b.after) ? b.after.map(Number).filter(Number.isFinite) : [], undefined, { skill }, client));
  if (modeOf(o) === "auto") nudgeManager(o); // in an office that runs on its own, a task the boss lists is a task to get going
});
// "Start": the task goes to its owner as an ordinary message from the boss, so it shows in the chat and can be answered.
r.post("/board/tasks/:id/start", (req: OReq, res) => {
  const o = officeOf(req);
  const k = o?.board.tasks.find((x) => x.id === Number(req.params.id));
  const owner = k && o?.employees.get(k.owner);
  if (!o || !k || !owner) return res.status(404).json({ error: t("server.notFound") });
  if (owner.cfg.trainee && !k.exam) return res.status(409).json({ error: t("server.method.trainee") });
  if (owner.inMeeting) return res.status(409).json({ error: t("server.board.inMeeting", { id: k.id, name: owner.cfg.name }) });
  res.json({ ...k, launch: launch(o, k) });
});
r.post("/board/tasks/:id/stop", requireApprovalKey, async (req: OReq, res) => {
  const o = officeOf(req), task = o?.board.tasks.find((k) => k.id === Number(req.params.id));
  const owner = task && o?.employees.get(task.owner);
  if (!task || !owner) return res.status(404).json({ error: t("server.notFound") });
  if (task.status !== "doing" || owner.currentTask !== task.id) return res.status(409).json({ error: "This task is not running." });
  await owner.interrupt();
  res.json({ status: task.status });
});
const scheduleRevision = (schedules: Schedule[]) => crypto.createHash("sha256").update(JSON.stringify(schedules)).digest("hex");

// Recurring tasks (schedules.ts): the whole list at once. A bad time spec or an unknown owner refuses the lot.
r.get("/schedules", (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  const now = new Date();
  const list = loadSchedules(o);
  res.set("x-schedule-revision", scheduleRevision(list));
  res.json(list.map(s => ({ ...s, nextRun: s.enabled ? nextRun(s.when, now)?.getTime() ?? null : null })));
});
r.put("/schedules", (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  if (!Array.isArray(req.body)) return res.status(400).json({ error: "array of schedules expected" });
  const revision = req.get("x-schedule-revision");
  if (revision && revision !== scheduleRevision(loadSchedules(o))) return res.status(409).json({ error: "المواعيد اتغيّرت. جرّب تحفظ تاني." });
  const list: Schedule[] = [];
  for (const [i, x] of (req.body as Array<Record<string, unknown>>).entries()) {
    const when = String(x?.when ?? ""), owner = String(x?.owner ?? ""), title = clean(x?.title, 160);
    if (!parseWhen(when)) return res.status(400).json({ error: `schedule ${i + 1}: bad "when" (${when})` });
    if (!o.employees.has(owner)) return res.status(400).json({ error: `schedule ${i + 1}: unknown owner (${owner})` });
    if (!title) return res.status(400).json({ error: `schedule ${i + 1}: title is required` });
    const lastRun = Number(x.lastRun);
    list.push({ id: clean(x.id, 60) || crypto.randomUUID().slice(0, 8), owner, title, detail: clean(x.detail, 8000), when, review: x.review !== false, enabled: x.enabled !== false, ...(Number.isFinite(lastRun) && lastRun > 0 ? { lastRun } : {}) });
  }
  saveSchedules(o, list);
  res.json(list);
});
r.put("/board/tasks/:id", (req: OReq, res) => {
  const o = officeOf(req), b = req.body ?? {};
  const cur = o?.board.tasks.find((x) => x.id === Number(req.params.id));
  if (!o || !cur) return res.status(404).json({ error: t("server.notFound") });
  if (b.expectedReview !== undefined && (cur.status !== "review" || cur.updated !== b.expectedReview)) return res.status(409).json({ error: "اتقرر خلاص" });
  if (cur.exam) return res.status(409).json({ error: t("server.method.examRules") });
  const owner = b.owner !== undefined ? o.employees.get(String(b.owner)) : undefined;
  if (b.owner !== undefined && !owner) return res.status(400).json({ error: t("server.board.taskFields") });
  const clientError = owner && clientProblem(o, cur.client, owner);
  if (clientError) return res.status(409).json({ error: clientError });
  if (cur.client && owner && cur.owner !== owner.cfg.id && cur.method?.output) return res.status(409).json({ error: "افتح مهمة جديدة عند نقل تسليم عميل لموظف تاني." });
  if (owner && cur.skill && !o.quality.validSkill(owner, cur.skill)) return res.status(409).json({ error: t("server.method.badSkill") });
  if ((b.status === "review" || b.status === "done") && cur.status !== b.status) {
    try { o.quality.finish(cur); }
    catch (err) { return res.status(409).json({ error: (err as Error).message }); }
  }
  // a running task keeps its owner: its session, turn and queue belong to them
  if (owner && owner.cfg.id !== cur.owner && (taskRunning(o, cur) || o.employees.get(cur.owner)?.currentTask === cur.id)) return res.status(409).json({ error: t("server.board.ownerRunning", { id: cur.id }) });
  if (Array.isArray(b.after)) {
    const after: number[] = b.after.map(Number).filter(Number.isFinite);
    if (after.includes(cur.id)) return res.status(400).json({ error: t("server.board.depSelf") });
    // a prerequisite that (through its own prerequisites) waits for this task would hold both up forever
    const reaches = (from: number, seen = new Set<number>()): boolean => {
      if (from === cur.id) return true;
      if (seen.has(from)) return false;
      seen.add(from);
      return (o.board.tasks.find((x) => x.id === from)?.after ?? []).some((d) => reaches(d, seen));
    };
    const loop = after.find((d) => reaches(d));
    if (loop !== undefined) return res.status(400).json({ error: t("server.board.depCycle", { id: loop }) });
  }
  const k = o.board.updateTask(Number(req.params.id), {
    status: pick(b.status, TASK_STATUSES) as TaskStatus | undefined, owner: owner?.cfg.id,
    title: b.title !== undefined ? clean(b.title, 160) : undefined, detail: b.detail !== undefined ? clean(b.detail, 8000) : undefined, note: clean(b.note, 2000) || undefined,
    review: b.review !== undefined ? !!b.review : undefined,
    after: Array.isArray(b.after) ? b.after.map(Number).filter(Number.isFinite) : undefined,
  }, "user");
  if (!k) return res.status(404).json({ error: t("server.notFound") });
  res.json(k);
});
// "Do your open tasks": one message instead of one per task; the owner works through them in order and marks each.
r.post("/board/start-all", (req: OReq, res) => {
  const o = officeOf(req);
  const owner = o?.employees.get(String(req.body?.owner ?? ""));
  if (!o || !owner) return res.status(404).json({ error: t("server.notFound") });
  if (owner.inMeeting) return res.status(409).json({ error: t("server.board.inMeeting", { id: "", name: owner.cfg.name }) });
  // each open task in a clean session of its own, one after the other, prerequisites respected
  const open = o.board.tasks.filter((k) => k.owner === owner.cfg.id && (k.status === "todo" || k.status === "blocked"));
  if (settings.taskSessions) for (const k of open) launch(o, k);
  else owner.send(t("server.board.doOpenTasks"));
  res.json({ ok: true, tasks: open.length });
});
r.delete("/board/tasks/:id", (req: OReq, res) => {
  if (!officeOf(req)?.board.deleteTask(Number(req.params.id))) return res.status(404).json({ error: t("server.notFound") });
  officeOf(req)!.openRuns.delete(Number(req.params.id));
  res.json({ ok: true });
});
// Past runs of a task (time, cost, how each ended) and what was said in its session.
r.get("/board/tasks/:id/runs", (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  res.json(o.runs.forTask(Number(req.params.id)));
});
r.get("/board/tasks/:id/transcript", async (req: OReq, res) => {
  const o = officeOf(req);
  const k = o?.board.tasks.find((x) => x.id === Number(req.params.id));
  if (!o || !k) return res.status(404).json({ error: t("server.notFound") });
  const owner = o.employees.get(k.owner);
  if (!k.session) return res.json({ available: false, reason: t("server.runs.noSession"), messages: [] });
  const engine = engineOf(k.model ?? k.primaryModel ?? owner?.cfg.model);
  if (engine === "codex" || engine === "gemini" || /^[0-9a-f]{8}-[0-9a-f]{4}-7/i.test(k.session)) return res.json({ available: false, reason: t("server.runs.codex"), messages: [] });
  const messages = await sessionTranscript(k.session, owner?.cfg.cwd ?? o.def.cwd).catch(() => []);
  if (!messages.length) return res.json({ available: false, reason: t("server.runs.notFound"), messages: [] });
  res.json({ available: true, messages });
});

// ---- costs, daily cap, plan quota, activity ----
r.get("/costs", (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  res.json(costsPayload(o, Math.min(90, Math.max(1, Math.round(Number(req.query.days)) || 7))));
});
r.put("/costs/cap", (req: OReq, res) => {
  const o = officeOf(req), b = req.body ?? {};
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  const cap = capOf(o), num = (v: unknown, max: number) => Math.min(max, Math.max(0, Number(v) || 0));
  if (b.daily !== undefined) cap.daily = Math.round(num(b.daily, 100000) * 100) / 100;
  if (b.codexTokens !== undefined) cap.codexTokens = Math.round(num(b.codexTokens, 1e12));
  const was = capReached(o);
  o.store.setMeta("_office", "cap", cap);
  logEvent(o, { kind: "cap_changed", by: "user", data: { daily: cap.daily, codexTokens: cap.codexTokens } });
  checkCap(o);
  broadcast({ type: "costs", office: o.def.id, ...costsBrief(o) });
  // the cap was raised or switched off: what waited for it may go on
  if (was && !capReached(o)) nudgeManager(o);
  res.json(costsPayload(o, Math.min(90, Math.max(1, Math.round(Number(req.query.days)) || 7))));
});
r.get("/progress", (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  res.json(o.progress.state());
});
// Furniture layout: GET the saved one (null = the classic layout); PUT a new one ({layout: {...}}) or null to go back to the classic one.
// Everything is checked here again: schema, walls / doors / overlaps, and that every desk, hangout spot and doorway can be walked to.
r.get("/layout", (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  res.json({ layout: o.layout.doc });
});
r.put("/layout", (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  const input = req.body?.layout;
  if (input === null) o.layout.set(null);
  else {
    const r = o.layout.check(input, [...o.employees.keys()]);
    if (!r.ok) return res.status(400).json({ error: t("server.layout.invalid", { reason: r.error }), codes: r.codes });
    try { o.layout.set(r.doc); } catch (err) { return res.status(500).json({ error: (err as Error).message }); }
  }
  broadcast({ type: "layout", office: o.def.id, layout: o.layout.doc });
  res.json({ layout: o.layout.doc });
});
r.get("/quota", (_req, res) => res.json(getQuota()));
r.get("/activity", (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  const limit = Math.min(1000, Math.max(1, Math.round(Number(req.query.limit)) || 200));
  res.json({ events: o.events.since(Number(req.query.since) || 0, limit), lastSeen: o.store.getMeta<number>("_office", "lastSeen") ?? 0, now: Date.now() });
});
r.put("/activity/seen", (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  const ts = Math.min(Date.now(), Number(req.body?.ts) || Date.now());
  o.store.setMeta("_office", "lastSeen", Math.max(ts, o.store.getMeta<number>("_office", "lastSeen") ?? 0));
  res.json({ ok: true, lastSeen: o.store.getMeta<number>("_office", "lastSeen") });
});
// Ideas: suggestions from employees (and the boss). Moving one to the board makes it a task; it never starts by that alone.
const effortOf = (v: unknown) => (["S", "M", "L"].includes(String(v)) ? (String(v) as Effort) : undefined);
r.post("/board/ideas", (req: OReq, res) => {
  const o = officeOf(req), b = req.body ?? {};
  const title = clean(b.title, 160);
  if (!o || !title) return res.status(400).json({ error: t("server.board.noteFields") });
  res.json(o.board.addIdea("user", t("server.meeting.boss"), { title, text: clean(b.text, 4000), effort: effortOf(b.effort), owner: o.employees.get(String(b.owner ?? ""))?.cfg.id, tags: Array.isArray(b.tags) ? b.tags.map(String) : [] }));
});
r.put("/board/ideas/:id", (req: OReq, res) => {
  const o = officeOf(req), b = req.body ?? {};
  // optional `rev`: the edit is refused (409, with the idea as it is now) when somebody changed it since the client read it
  const cur = o?.board.ideas.find((x) => x.id === Number(req.params.id));
  if (cur && b.rev !== undefined && Number(b.rev) !== (cur.rev ?? 0)) return res.status(409).json({ error: t("server.ideas.changedMeanwhile", { id: cur.id }), idea: cur });
  const idea = o?.board.updateIdea(Number(req.params.id), {
    title: b.title !== undefined ? clean(b.title, 160) : undefined, text: b.text !== undefined ? clean(b.text, 4000) : undefined,
    effort: b.effort !== undefined ? effortOf(b.effort) ?? null : undefined,
    owner: b.owner !== undefined ? o.employees.get(String(b.owner))?.cfg.id ?? null : undefined,
    status: pick(b.status, IDEA_STATUSES) as IdeaStatus | undefined, comment: b.comment !== undefined ? clean(b.comment, 600) : undefined,
  });
  if (!idea) return res.status(404).json({ error: t("server.notFound") });
  res.json(idea);
});
r.delete("/board/ideas/:id", (req: OReq, res) => {
  if (!officeOf(req)?.board.deleteIdea(Number(req.params.id))) return res.status(404).json({ error: t("server.notFound") });
  res.json({ ok: true });
});
r.post("/board/ideas/:id/promote", (req: OReq, res) => {
  const o = officeOf(req), b = req.body ?? {};
  const owner = o?.employees.get(String(b.owner ?? ""));
  if (!o || !owner) return res.status(400).json({ error: t("server.board.taskFields") });
  const k = o.board.promoteIdea(Number(req.params.id), owner.cfg.id, "user", { review: !!b.review, commentLabel: t("server.meeting.boss") });
  if (!k) return res.status(404).json({ error: t("server.notFound") });
  res.json({ ...k, launch: b.start ? launch(o, k) : null });
  if (!b.start && modeOf(o) === "auto") nudgeManager(o);
});

r.post("/board/notes", (req: OReq, res) => {
  const o = officeOf(req), b = req.body ?? {};
  const title = clean(b.title, 140), text = clean(b.text, 12000);
  if (!o || !title || !text) return res.status(400).json({ error: t("server.board.noteFields") });
  res.json(o.board.addNote("user", t("server.meeting.boss"), title, text, Array.isArray(b.tags) ? b.tags.map(String) : []));
});
r.put("/board/notes/:id", (req: OReq, res) => {
  const b = req.body ?? {};
  const n = officeOf(req)?.board.updateNote(Number(req.params.id), { title: b.title !== undefined ? clean(b.title, 140) : undefined, text: b.text !== undefined ? clean(b.text, 12000) : undefined, tags: Array.isArray(b.tags) ? b.tags.map(String) : undefined });
  if (!n) return res.status(404).json({ error: t("server.notFound") });
  res.json(n);
});
r.delete("/board/notes/:id", (req: OReq, res) => {
  if (!officeOf(req)?.board.deleteNote(Number(req.params.id))) return res.status(404).json({ error: t("server.notFound") });
  res.json({ ok: true });
});

// Read-only: names of the README / text files at the top of the office's working folder (no contents, no subfolders),
// so the first-task guide knows up front whether there is a README to work from. readme = the README among them, or null.
const DOC_FILE = /\.(?:md|markdown|txt|rst|adoc)$/i;
r.get("/readme", async (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  const entries = await fs.promises.readdir(o.def.cwd, { withFileTypes: true }).catch(() => null);
  if (!entries) return res.json({ files: [], readme: null });
  const files = entries.filter((d) => d.isFile() && DOC_FILE.test(d.name)).map((d) => d.name)
    .sort((a, b) => a.localeCompare(b)).slice(0, 50);
  res.json({ files, readme: files.find((f) => /^readme\./i.test(f)) ?? null });
});

// Past meetings of an office (newest first) and one transcript.
r.get("/meetings", (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  res.json(o.store.listMeetings());
});
r.get("/meetings/:id", (req: OReq, res) => {
  const m = officeOf(req)?.store.loadMeeting(String(req.params.id));
  if (!m) return res.status(404).json({ error: t("server.notFound") });
  res.json(m);
});

r.get("/employees", (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  res.json(roster(o));
});

// Read-only diff of an employee's own worktree against the branch point of the main folder's HEAD.
r.get("/employees/:id/diff", (req: OReq, res) => {
  const e = empOf(req);
  if (!e) return res.status(404).json({ error: t("server.notFound") });
  if (!e.cfg.worktree || !e.cfg.baseCwd || e.cfg.baseCwd === e.cfg.cwd) return res.json({ enabled: false });
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, "--no-pager", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 20_000_000 });
  const MAX = 200_000;
  try {
    const base = git(e.cfg.baseCwd, "rev-parse", "HEAD").trim();
    const mb = git(e.cfg.cwd, "merge-base", base, "HEAD").trim();
    const stat = git(e.cfg.cwd, "diff", "--no-ext-diff", "--stat", mb);
    const untracked = git(e.cfg.cwd, "ls-files", "--others", "--exclude-standard").split("\n").filter(Boolean);
    let patch = git(e.cfg.cwd, "diff", "--no-ext-diff", "--no-color", mb);
    const truncated = patch.length > MAX;
    if (truncated) patch = patch.slice(0, MAX);
    res.json({ enabled: true, branch: `po/${e.cfg.id}`, stat: stat.trim(), untracked, patch, truncated });
  } catch (err) {
    res.status(500).json({ error: ((err as { stderr?: string }).stderr || (err as Error).message).toString().trim().split("\n").pop() });
  }
});

// Older chat lines moved to the archive: ?before=<ts> (default: now) &limit=<1..500> (default 200), oldest first.
// `more` says whether an older page is left.
r.get("/employees/:id/history", (req: OReq, res) => {
  const o = officeOf(req), e = empOf(req);
  if (!o || !e) return res.status(404).json({ error: t("server.notFound") });
  const before = req.query.before === undefined ? Date.now() : Number(req.query.before);
  const limit = req.query.limit === undefined ? 200 : Number(req.query.limit);
  if (!Number.isFinite(before) || !Number.isInteger(limit) || limit < 1 || limit > 500) return res.status(400).json({ error: t("server.historyQuery") });
  res.json(o.store.readArchive(e.cfg.id, before, limit));
});

r.get("/employees/:id/detail", (req: OReq, res) => {
  const o = officeOf(req), e = empOf(req);
  if (!o || !e) return res.status(404).json({ error: t("server.notFound") });
  const userMsgs = e.history.filter((m) => m.role === "user").length;
  res.json({
    ...publicInfo(e),
    officeName: o.def.name,
    cwd: e.cfg.baseCwd ?? e.cfg.cwd,
    workdir: e.cfg.cwd,
    worktree: !!e.cfg.worktree,
    branch: e.cfg.worktree ? `po/${e.cfg.id}` : null,
    officeCwd: o.def.cwd,
    hired: e.cfg.hired ?? null,
    effort: e.cfg.effort ?? null,
    configuredModel: e.cfg.model ?? null,
    permissionMode: e.cfg.permissionMode ?? "default",
    allowedTools: e.cfg.allowedTools ?? [],
    prompt: e.cfg.systemPrompt,
    agentFile: e.cfg.agentFile ?? null,
    memoryFile: e.cfg.memoryFile ?? null,
    memory: readText(e.cfg.memoryFile),
    skills: listSkills(e.cfg.pluginDir),
    projectSkills: listProjectSkills(e.cfg.cwd).map((s) => ({ ...s, dir: displayPath(s.dir) })),
    connectorsOff: e.cfg.connectorsOff ?? [],
    chrome: !!e.cfg.chrome,
    integrations: e.cfg.integrations ?? [],
    skillsDir: e.cfg.pluginDir ? path.join(e.cfg.pluginDir, "skills") : null,
    refreshHours: e.cfg.refreshHours ?? 0,
    autoRefresh: autoRefreshOf(e),
    lastRefresh: o.store.getMeta<number>(e.cfg.id, "lastRefresh") ?? null,
    currentManager: [...o.employees.values()].find((x) => x.cfg.manager && x !== e)?.cfg.name ?? null,
    stats: { messages: e.history.length + o.store.archiveCount(e.cfg.id), tasks: userMsgs, lastActivity: e.lastActivity || null },
    recent: e.history.slice(-30),
  });
});

// claude.ai connectors of the account: every employee gets them unless switched off on their profile.
r.get("/connectors", async (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  res.json(await listConnectors(o.def.cwd, req.query.fresh === "1"));
});
r.put("/employees/:id/connectors", (req: OReq, res) => {
  const e = empOf(req);
  if (!e) return res.status(404).json({ error: t("server.notFound") });
  const off = Array.isArray(req.body?.off) ? [...new Set((req.body.off as unknown[]).map((x) => clean(x, 80).replace(/,/g, "")).filter(Boolean))].slice(0, 100) : [];
  const cfg: EmployeeConfig = { ...e.cfg, connectorsOff: off.length ? off : undefined };
  writeAgentFile(cfg);
  e.setConfigQuietly(cfg);
  res.json({ ok: true, off, applies: e.busy ? "next" : "now" });
});

r.put("/employees/:id/chrome", (req: OReq, res) => {
  const e = empOf(req);
  if (!e) return res.status(404).json({ error: t("server.notFound") });
  const on = req.body?.on === true;
  const cfg0: EmployeeConfig = { ...e.cfg, chrome: on || undefined };
  const cfg: EmployeeConfig = { ...cfg0, capabilities: toolsOf(cfg0).length ? toolsOf(cfg0) : undefined }; // kept in step with the tools
  writeAgentFile(cfg);
  e.setConfigQuietly(cfg);
  res.json({ ok: true, on, applies: e.busy ? "next" : "now" });
});

// Integrations market: the catalogue with what the boss has connected (never any credential), OAuth sign-in, servers of their own,
// and who gets which (the matrix, or the profile → Skills).
app.get("/api/integrations", (_req, res) => res.json({ integrations: listIntegrations(), categories: CATEGORIES() }));
app.post("/api/integrations/custom", async (req, res) => {
  const b = req.body ?? {};
  if (typeof b.name !== "string" || typeof b.url !== "string" || !["none", "token", "oauth"].includes(b.auth)) return res.status(400).json({ error: t("server.integrations.badBody") });
  try {
    const r = await addCustom({ name: b.name, url: b.url, auth: b.auth, header: typeof b.header === "string" ? b.header : undefined, token: typeof b.token === "string" ? b.token : undefined, desc: typeof b.desc === "string" ? b.desc : undefined });
    if (r.error) return res.status(422).json({ error: r.error });
    res.json({ integration: r.view });
  } catch (err) { res.status(500).json({ error: (err as Error).message }); }
});
app.put("/api/oauth-clients/:group", (req, res) => {
  const b = req.body ?? {};
  if (typeof b.clientId !== "string" || (b.clientSecret !== undefined && typeof b.clientSecret !== "string")) return res.status(400).json({ error: t("server.integrations.badBody") });
  if (!setOwnClient(String(req.params.group), b.clientId, b.clientSecret ?? "")) return res.status(404).json({ error: t("server.notFound") });
  res.json({ integrations: listIntegrations() });
});
app.post("/api/integrations/:id/oauth/start", async (req, res) => {
  const id = String(req.params.id);
  if (!entryOf(id)?.oauth) return res.status(404).json({ error: t("server.notFound") });
  try { res.json(await startOAuth(id, `http://${req.headers.host}`)); }
  catch (err) { res.status(502).json({ error: `error:${String((err as Error).message).replace(/\s+/g, " ").slice(0, 160)}` }); }
});
// The browser comes back here from the service's sign-in page (a top-level navigation): tell the office tab and say it can close.
app.get("/api/integrations/oauth/callback", async (req, res) => {
  const q = req.query;
  const r = await finishOAuth(String(q.state ?? ""), typeof q.code === "string" ? q.code : undefined, typeof q.error === "string" ? q.error : undefined);
  const payload = JSON.stringify({ type: "po-oauth", id: r.id ?? null, ok: r.ok, error: r.error ?? null }).replace(/</g, "\\u003c");
  const msg = r.ok ? t("server.integrations.oauthDone") : t("server.integrations.oauthFail", { error: (r.error ?? "").replace(/^[a-z]+:/, "") });
  res.type("html").send(`<!doctype html><meta charset="utf-8"><title>Pixel Office</title><body style="font:16px system-ui;background:#14161c;color:#e8e8ee;display:grid;place-items:center;height:100vh;margin:0"><p style="text-align:center;max-width:26em">${r.ok ? "✅" : "⚠️"}<br>${msg.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!)}</p><script>try{new BroadcastChannel("po-oauth").postMessage(${payload})}catch(e){}try{window.opener&&window.opener.postMessage(${payload},location.origin)}catch(e){}setTimeout(()=>{try{window.close()}catch(e){}},1500)</script>`);
});
app.put("/api/integrations/:id", async (req, res) => {
  const id = String(req.params.id);
  if (!entryOf(id)) return res.status(404).json({ error: t("server.notFound") });
  const b = req.body ?? {};
  if (b.token !== undefined && typeof b.token !== "string") return res.status(400).json({ error: t("server.integrations.badBody") });
  try {
    const r = await saveIntegration(id, { token: b.token, readOnly: typeof b.readOnly === "boolean" ? b.readOnly : undefined, add: typeof b.add === "boolean" ? b.add : undefined });
    // a token the server refused is not kept: the boss sees why
    if (r.probe && !r.probe.ok && b.token) return res.status(422).json({ error: r.probe.error ?? "error", integration: r.view });
    res.json({ integration: r.view });
  } catch (err) { res.status(500).json({ error: (err as Error).message }); }
});
app.post("/api/integrations/:id/check", async (req, res) => {
  if (!entryOf(String(req.params.id))) return res.status(404).json({ error: t("server.notFound") });
  try { res.json({ integration: await checkIntegration(String(req.params.id)) }); } catch (err) { res.status(500).json({ error: (err as Error).message }); }
});
app.delete("/api/integrations/:id", (req, res) => {
  const id = String(req.params.id);
  if (!entryOf(id)) return res.status(404).json({ error: t("server.notFound") });
  const view = removeIntegration(id);
  // nobody keeps what is no longer connected
  for (const o of offices.values()) for (const e of o.employees.values()) {
    if (!e.cfg.integrations?.includes(id)) continue;
    const ids = e.cfg.integrations.filter((x) => x !== id);
    const caps = e.cfg.capabilities?.filter((x) => x !== `integration:${id}`);
    const cfg: EmployeeConfig = { ...e.cfg, integrations: ids.length ? ids : undefined, capabilities: caps?.length ? caps : undefined };
    writeAgentFile(cfg); e.setConfigQuietly(cfg);
  }
  res.json({ integration: view });
});
r.put("/employees/:id/integrations", (req: OReq, res) => {
  const e = empOf(req);
  if (!e) return res.status(404).json({ error: t("server.notFound") });
  const ids = Array.isArray(req.body?.ids) ? [...new Set((req.body.ids as unknown[]).map((x) => String(x)).filter((x) => entryOf(x)))] : [];
  const cfg0: EmployeeConfig = { ...e.cfg, integrations: ids.length ? ids : undefined };
  const cfg: EmployeeConfig = { ...cfg0, capabilities: toolsOf(cfg0).length ? toolsOf(cfg0) : undefined }; // kept in step with the tools
  writeAgentFile(cfg);
  e.setConfigQuietly(cfg);
  res.json({ ok: true, ids, applies: e.busy ? "next" : "now" });
});

r.put("/employees/:id/memory", (req: OReq, res) => {
  const e = empOf(req);
  if (!e?.cfg.memoryFile) return res.status(404).json({ error: t("server.noMemory") });
  const text = typeof req.body?.text === "string" ? req.body.text : null;
  if (text === null) return res.status(400).json({ error: t("server.textRequired") });
  writeFileAtomicSync(e.cfg.memoryFile, text.endsWith("\n") ? text : text + "\n", { backup: false });
  res.json({ ok: true });
});

function startRefresh(o: OfficeRt, e: Employee) {
  if (e.refresh()) o.store.setMeta(e.cfg.id, "lastRefresh", Date.now());
}

r.post("/employees/:id/refresh", (req: OReq, res) => {
  const o = officeOf(req), e = empOf(req);
  if (!o || !e) return res.status(404).json({ error: t("server.notFound") });
  if (e.status === "working" || e.status === "waiting") return res.status(409).json({ error: t("server.busy") });
  startRefresh(o, e);
  res.json({ ok: true });
});

r.post("/employees/:id/reset", async (req: OReq, res) => {
  const e = empOf(req);
  if (!e) return res.status(404).json({ error: t("server.notFound") });
  await e.reset();
  res.json({ ok: true });
});

// ---- HR: hire / update / fire / skills ----
// The founder's proposals, for Ahmed (and the bot). Approving applies one through the office's own hire / edit / fire.
r.get("/org/proposals", (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  const status = String(req.query.status ?? "");
  res.json(loadOrg(o).proposals.filter((x) => !status || x.status === status));
});
r.post("/org/proposals/:id/approve", requireApprovalKey, async (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  const r2 = await approveProposal(o, Number(req.params.id));
  if (!r2.ok) return res.status(r2.status).json({ error: r2.error });
  res.json(r2.p);
});
r.post("/org/proposals/:id/reject", requireApprovalKey, (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  const doc = loadOrg(o);
  const p = doc.proposals.find((x) => x.id === Number(req.params.id));
  if (!p) return res.status(404).json({ error: t("server.notFound") });
  if (p.status !== "pending") return res.status(409).json({ error: t("server.org.alreadyDecided", { id: p.id }) });
  p.status = "rejected";
  p.decided = Date.now();
  p.result = clean(req.body?.note, 2000) || undefined;
  saveOrg(o, doc);
  decided(o, p, p.target ? o.employees.get(p.target)?.cfg.name : undefined);
  noteToProposers(o, [p], p.result);
  res.json(p);
});
// A team: its pending proposals in id order, each checked again; one refused (the cap, a capability gone) stops only itself.
r.post("/org/groups/:group/approve", requireApprovalKey, async (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  const g = Number((req.params as Record<string, string>).group);
  const ids = loadOrg(o).proposals.filter((x) => x.group === g && x.status === "pending").map((x) => x.id).sort((a, b) => a - b);
  if (!ids.length) return res.status(409).json({ error: t("server.org.groupDecided", { group: g }) });
  const applied: number[] = [], refused: Array<{ id: number; error: string }> = [];
  for (const id of ids) { const r2 = await approveProposal(o, id); if (r2.ok) applied.push(id); else refused.push({ id, error: r2.error }); }
  res.json({ applied, refused });
});
r.post("/org/groups/:group/reject", requireApprovalKey, (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  const g = Number((req.params as Record<string, string>).group), doc = loadOrg(o), note = clean(req.body?.note, 2000) || undefined;
  const list = doc.proposals.filter((x) => x.group === g && x.status === "pending");
  if (!list.length) return res.status(409).json({ error: t("server.org.groupDecided", { group: g }) });
  for (const p of list) { p.status = "rejected"; p.decided = Date.now(); p.result = note; }
  saveOrg(o, doc);
  for (const p of list) decided(o, p);
  noteToProposers(o, list, note);
  res.json({ rejected: list.map((p) => p.id) });
});
// The local API otherwise trusts local programs. Approval data and decisions need the selected office's own credential.
function approvalKey(officeId: string): string | undefined {
  try {
    const f = officeSecretFile(R, officeId, "approvals", "key");
    const fd = fs.openSync(f, "r");
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.size > 66 || (process.platform !== "win32" && (st.mode & 0o077))) return;
      const key = fs.readFileSync(fd, "utf8").trim();
      return /^[a-f0-9]{64}$/i.test(key) ? key.toLowerCase() : undefined;
    } finally { fs.closeSync(fd); }
  } catch { return; }
}
function requireApprovalKey(req: OReq, res: express.Response, next: express.NextFunction) {
  const o = officeOf(req);
  if (!o) { res.status(404).json({ error: t("server.notFound") }); return; }
  if (dashboardAuthorized(req)) { res.set("Cache-Control", "no-store"); next(); return; }
  const key = approvalKey(o.def.id);
  const bearer = /^Bearer ([a-f0-9]{64})$/i.exec(req.get("authorization") ?? "")?.[1];
  if (!key || !bearer || !crypto.timingSafeEqual(Buffer.from(key, "hex"), Buffer.from(bearer, "hex")) || settings.offices.some((d) => d.id !== o.def.id && approvalKey(d.id) === key)) {
    res.status(403).json({ error: "This office's approval credential is required." }); return;
  }
  next();
}
r.use("/actions", requireApprovalKey);
r.put("/actions/:id/preview", (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  const doc = loadActions(o), a = doc.actions.find(x => x.id === Number(req.params.id));
  if (!a || a.status !== "pending") return res.status(409).json({ error: t("server.org.alreadyDecided", { id: req.params.id ?? "" }) });
  if (dashboardAuthorized(req) && (req.body?.ref ?? undefined) !== a.approvalRef) return res.status(409).json({ error: "اتقرر خلاص" });
  const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
  if (!text || text.length > 2000) return res.status(400).json({ error: t("server.method.badActionText") });
  const before = a.preview.text;
  let updated = text;
  if (a.kind === "meta.publish") {
    const p = a.payload as PublishPayload;
    a.payload = { ...p, captions: Object.fromEntries(p.platforms.map(platform => [platform, text])) };
    updated = p.platforms.map(platform => `${platform === "instagram" ? "Instagram" : "Facebook"}:\n${text}`).join("\n\n");
  } else if (a.kind === "meta.reply") {
    a.payload = { ...(a.payload as object), text };
    const head = before.lastIndexOf("\n\n→ ");
    updated = head < 0 ? text : `${before.slice(0, head)}\n\n→ ${text}`;
  } else if (a.kind !== "manual") return res.status(409).json({ error: t("server.method.badActionText") });
  if (before !== updated) {
    a.preview.text = updated;
    a.approvalRef = crypto.randomBytes(12).toString("hex");
    saveActions(o, doc);
    o.quality.lesson(o.employees.get(a.by), t("server.method.actionEdited", { before: before.slice(0, 500), after: updated.slice(0, 500) }), o.board.tasks.find(k => k.id === a.task));
  }
  res.json(a);
});
r.get("/actions", (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  const status = String(req.query.status ?? "");
  res.json(loadActions(o).actions.filter((a) => !status || a.status === status));
});
for (const [verb, to] of [["approve", "approved"], ["reject", "rejected"], ["sendback", "sent_back"]] as const) {
  r.post(`/actions/:id/${verb}`, (req: OReq, res) => {
    const o = officeOf(req);
    if (!o) return res.status(404).json({ error: t("server.notFound") });
    const note = clean(req.body?.note, 2000) || undefined;
    if (to === "sent_back" && !note) return res.status(400).json({ error: "a note is required to send a request back" });
    const ref = typeof req.body?.ref === "string" ? req.body.ref : undefined;
    const id = Number(req.params.id);
    if (dashboardAuthorized(req)) {
      const snapshot = loadActions(o).actions.find(a => a.id === id);
      if (snapshot && snapshot.approvalRef !== ref) return res.status(409).json({ error: "اتقرر خلاص" });
    }
    const r2 = decideAction(o, id, to, note, ref);
    if (!r2.ok) return res.status(r2.status).json({ error: r2.error });
    res.json(r2.a);
  });
}
r.get("/actions/:id/image/:n", (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  const a = loadActions(o).actions.find((x) => x.id === Number(req.params.id));
  const file = a?.preview.images[Number((req.params as Record<string, string>).n)];
  const real = a && file ? imageOf(o, o.employees.get(a.by), file) : undefined; // checked again: the file may have moved
  const data = real && fs.statSync(real).size <= IMAGE_MAX ? fs.readFileSync(real) : undefined;
  const ext = data && imageType(data);
  if (!data || !ext) return res.status(404).json({ error: t("server.notFound") }); // only an image, even for a request stored before copies
  res.type(ext).send(data);
});
// What the founder may give an employee (the bot shows them by title on its cards).
r.get("/capabilities", (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  res.json(capabilitiesNow(o).map(c => ({ ...c, holders: [...o.employees.values()].filter(e => toolsOf(e.cfg).includes(c.id)).map(e => e.cfg.id) })));
});
// the Phase 2 addresses, for one release
r.all(/^\/hr\/proposals(.*)$/, (req: OReq, res) => res.redirect(308, req.originalUrl.replace("/hr/proposals", "/org/proposals")));
// The company goal: what the founder builds the team for.
r.get("/company/goal", (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  res.json({ text: readGoal(o) });
});
r.put("/company/goal", (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  const text = clean(req.body?.text, 20000);
  if (!text) return res.status(400).json({ error: t("server.org.goalEmpty") });
  const k = setGoal(o, text);
  res.json({ text, task: k?.id ?? null });
});

// Hire, edit and fire, shared by the boss's own routes and by approved HR proposals (`by` is who the activity log names).
type HireInput = { name: string; role: string; prompt?: string; color?: string; look?: Record<string, unknown>; model?: string; fallbackModel?: string; department?: string; effort?: EmployeeConfig["effort"]; permissionMode?: EmployeeConfig["permissionMode"]; cwd?: string };
function hireEmployee(o: OfficeRt, input: HireInput, by: string): Employee {
  const { name, role } = input;
  const color = input.color ?? "#56b6c2";
  const dir = createEmployeeDir(o.def, {
    name, role, color, prompt: input.prompt || t("server.defaultPrompt", { name, role }),
    look: input.look ?? { skin: "#f1c9a5", hair: "#3b2a20", hairStyle: "short", top: color, bottom: "#2f3548", accessory: "none" },
    model: input.model, fallbackModel: input.fallbackModel, department: input.department, effort: input.effort, permissionMode: input.permissionMode,
    cwd: input.cwd,
  });
  const e = new Employee(loadEmployee(dir, o.employees.size, o.def), o.store, () => settings.manualModel);
  e.setColleagues(colleaguesOf(o));
  o.employees.set(e.cfg.id, e);
  wire(e);
  syncAgents(o);
  logEvent(o, { kind: "hired", emp: e.cfg.id, by, data: {} });
  if (o.layout.ensure([...o.employees.keys()])) broadcast({ type: "layout", office: o.def.id, layout: o.layout.doc }); // a new desk for the new hire
  broadcast({ type: "roster", office: o.def.id, employees: roster(o) });
  return e;
}
// Writes a changed config and puts it into effect (the end of every edit).
async function saveEmployee(o: OfficeRt, e: Employee, cfg: EmployeeConfig) {
  writeAgentFile(cfg);
  await e.applyConfig(cfg);
  syncAgents(o);
  broadcast({ type: "roster", office: o.def.id, employees: roster(o) });
}
async function editEmployee(o: OfficeRt, e: Employee, patch: Change, _by: string): Promise<void> {
  let cfg: EmployeeConfig = { ...e.cfg };
  if (patch.prompt) cfg.systemPrompt = patch.prompt;
  if (patch.clients) cfg.clients = patch.clients;
  if (patch.role) cfg.role = patch.role;
  if (patch.department) cfg.department = patch.department;
  if (patch.model) cfg.model = pickModel(patch.model) ?? cfg.model;
  if (patch.fallbackModel) cfg.fallbackModel = pickModel(patch.fallbackModel) ?? cfg.fallbackModel;
  if (patch.capabilities) cfg = applyCapabilities(cfg, patch.capabilities);
  if (patch.skills) cfg.officeSkills = patch.skills;
  await saveEmployee(o, e, cfg);
  if (patch.skills) o.quality.sync(e);
}
async function fireEmployee(o: OfficeRt, e: Employee, by: string): Promise<{ archived: string | null }> {
  await e.dispose();
  settleRuns(o, e.cfg.id, true);
  logEvent(o, { kind: "fired", emp: e.cfg.id, empName: e.cfg.name, by, data: {} });
  o.store.setMeta(e.cfg.id, "unread", 0);
  // their unfinished tasks stay on the board, flagged so somebody else gets them
  for (const k of o.board.tasks.filter((x) => x.owner === e.cfg.id && x.status !== "done")) o.board.updateTask(k.id, { status: "blocked", note: t("server.board.ownerLeft", { name: e.cfg.name }) }, "system");
  o.employees.delete(e.cfg.id);
  o.store.setSession(e.cfg.id, undefined);
  o.store.deleteHistory(e.cfg.id);
  const archived = e.cfg.dir ? archiveEmployeeDir(e.cfg.dir) : null;
  // their recurring work stops with them (kept, switched off, so it can be handed to someone else)
  const list = loadSchedules(o);
  if (list.some((x) => x.owner === e.cfg.id && x.enabled)) saveSchedules(o, list.map((x) => (x.owner === e.cfg.id ? { ...x, enabled: false } : x)));
  syncAgents(o);
  broadcast({ type: "roster", office: o.def.id, employees: roster(o) });
  return { archived };
}

r.post("/employees", (req: OReq, res) => {
  const o = officeOf(req);
  if (!o) return res.status(404).json({ error: t("server.notFound") });
  const b = req.body ?? {};
  const name = clean(b.name, 40), role = clean(b.role, 60), prompt = clean(b.prompt, 20000);
  if (!name || !role) return res.status(400).json({ error: t("server.nameRoleRequired") });
  const look = typeof b.look === "object" && b.look ? b.look : undefined;
  const color = /^#[0-9a-f]{6}$/i.test(b.color) ? b.color : "#56b6c2";
  const e = hireEmployee(o, {
    name, role, color, prompt, look,
    model: pickModel(b.model), effort: pick(b.effort, EFFORTS), permissionMode: pick(b.permissionMode, PERMS),
    cwd: clean(b.cwd, 500) || undefined,
  }, "user");
  res.json(publicInfo(e));
});

r.put("/employees/:id", async (req: OReq, res) => {
  const o = officeOf(req), e = empOf(req);
  if (!o || !e) return res.status(404).json({ error: t("server.notFound") });
  const b = req.body ?? {};
  const cfg: EmployeeConfig = { ...e.cfg };
  if (b.name !== undefined) cfg.name = clean(b.name, 40) || cfg.name;
  if (b.role !== undefined) cfg.role = clean(b.role, 60) || cfg.role;
  if (b.prompt !== undefined) cfg.systemPrompt = clean(b.prompt, 20000) || cfg.systemPrompt;
  if (b.color !== undefined && /^#[0-9a-f]{6}$/i.test(b.color)) cfg.color = b.color;
  if (b.look && typeof b.look === "object") cfg.look = b.look;
  // unchanged stays as it is: a model missing from today's list (Codex not signed in, a hidden model) must not be wiped by saving other settings
  if (b.model !== undefined) cfg.model = b.model && b.model === e.cfg.model ? e.cfg.model : pickModel(b.model);
  if (b.effort !== undefined) cfg.effort = pick(b.effort, EFFORTS);
  if (b.permissionMode !== undefined) cfg.permissionMode = pick(b.permissionMode, PERMS) ?? "default";
  if (b.refreshHours !== undefined) cfg.refreshHours = Math.max(0, Number(b.refreshHours) || 0);
  if (b.autoRefresh !== undefined) cfg.autoRefresh = b.autoRefresh === true || undefined;
  if (b.cwd !== undefined) { const c = clean(b.cwd, 500); cfg.baseCwd = c ? expandHome(c) : o.def.cwd; }
  if (b.worktree !== undefined) cfg.worktree = !!b.worktree;
  if (b.cwd !== undefined || b.worktree !== undefined) {
    const base = cfg.baseCwd ?? cfg.cwd;
    if (cfg.worktree) {
      const w = ensureWorktree(base, cfg.id);
      if (!w.path) return res.status(400).json({ error: w.error });
      cfg.cwd = w.path;
    } else cfg.cwd = base;
  }
  if (b.manager !== undefined) cfg.manager = !!b.manager;
  // one project manager per office: appointing a new one relieves the previous
  if (cfg.manager && !e.cfg.manager) for (const other of o.employees.values()) if (other !== e && other.cfg.manager) { const oc = { ...other.cfg, manager: false }; writeAgentFile(oc); await other.applyConfig(oc); }
  if (b.department !== undefined) cfg.department = clean(b.department, 40) || undefined;
  if (b.founder !== undefined) cfg.founder = !!b.founder || undefined;
  // one HR employee per office, the same way as the project manager
  if (cfg.founder && !e.cfg.founder) for (const other of o.employees.values()) if (other !== e && other.cfg.founder) { const oc = { ...other.cfg, founder: undefined }; writeAgentFile(oc); await other.applyConfig(oc); }
  await saveEmployee(o, e, cfg);
  res.json(publicInfo(e));
});

r.delete("/employees/:id", async (req: OReq, res) => {
  const o = officeOf(req), e = empOf(req);
  if (!o || !e) return res.status(404).json({ error: t("server.notFound") });
  const { archived } = await fireEmployee(o, e, "user");
  res.json({ ok: true, archived });
});

r.post("/employees/:id/skills", async (req: OReq, res) => {
  const e = empOf(req);
  if (!e?.cfg.pluginDir) return res.status(404).json({ error: t("server.notFound") });
  const name = clean(req.body?.name, 40), description = clean(req.body?.description, 300), body = clean(req.body?.body, 30000);
  if (!name || !description) return res.status(400).json({ error: t("server.skillFields") });
  const id = writeSkill(e.cfg.pluginDir, name, description, body || t("server.skillBody", { name }));
  await e.applyConfig(e.cfg);
  res.json({ ok: true, name: id });
});

// Skill Market: ready-made skills from the catalogue, installed onto the employees the boss picks (see skills.ts).
app.get("/api/skills", (_req, res) => {
  const cat = skillCatalog();
  const installs: Record<string, Array<{ office: string; id: string }>> = {};
  for (const o of offices.values()) for (const e of o.employees.values()) for (const id of installedIds(e.cfg.pluginDir)) (installs[id] ??= []).push({ office: o.def.id, id: e.cfg.id });
  res.json({ categories: cat.categories, skills: cat.skills.map(viewOfSkill), installs });
});
app.get("/api/skills/:id/preview", async (req, res) => {
  if (!skillById(String(req.params.id))) return res.status(404).json({ error: t("server.notFound") });
  try { res.json(await previewSkill(String(req.params.id))); } catch (err) { res.status(502).json({ error: `download:${(err as Error).message}` }); }
});
for (const op of ["install", "uninstall"] as const) {
  app.post(`/api/skills/:id/${op}`, async (req, res) => {
    const id = String(req.params.id);
    if (!skillById(id)) return res.status(404).json({ error: t("server.notFound") });
    const targets = Array.isArray(req.body?.targets) ? (req.body.targets as Array<{ office?: unknown; id?: unknown }>).slice(0, 200) : [];
    const results: Array<{ office: string; id: string; result: string }> = [];
    for (const tg of targets) {
      const e = offices.get(String(tg.office))?.employees.get(String(tg.id));
      if (!e?.cfg.pluginDir) { results.push({ office: String(tg.office), id: String(tg.id), result: "missing" }); continue; }
      try {
        const result = op === "install" ? await installSkill(e.cfg.pluginDir, id) : uninstallSkill(e.cfg.pluginDir, id) ? "removed" : "absent";
        if (result === "installed" || result === "removed") await e.applyConfig(e.cfg); // (the session restarts to see the change)
        results.push({ office: String(tg.office), id: e.cfg.id, result });
      } catch (err) { results.push({ office: String(tg.office), id: e.cfg.id, result: `error:${String((err as Error).message).slice(0, 120)}` }); }
    }
    res.json({ results });
  });
}

r.get("/employees/:id/skills/:skill", (req: OReq, res) => {
  const e = empOf(req);
  const s = e?.cfg.pluginDir ? readSkill(e.cfg.pluginDir, req.params.skill ?? "") : null;
  if (!s) return res.status(404).json({ error: t("server.notFound") });
  res.json(s);
});

r.delete("/employees/:id/skills/:skill", async (req: OReq, res) => {
  const e = empOf(req);
  if (!e?.cfg.pluginDir) return res.status(404).json({ error: t("server.notFound") });
  deleteSkill(e.cfg.pluginDir, req.params.skill ?? "");
  await e.applyConfig(e.cfg);
  res.json({ ok: true });
});

app.use("/api/offices/:office", r);
app.use("/api", r);

// Last stop for a route that threw (Express 5 also brings rejected async handlers here): log it, answer, keep running.
app.use((err: unknown, req: Request, res: express.Response, _next: express.NextFunction) => {
  const status = Number((err as { status?: number; statusCode?: number })?.status ?? (err as { statusCode?: number })?.statusCode);
  if (!(status >= 400 && status < 500)) logError(`${req.method} ${req.originalUrl}`, err);
  if (res.headersSent) return;
  res.status(status >= 400 && status < 600 ? status : 500).json({ error: err instanceof Error ? err.message : String(err) });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, verifyClient: (info, cb) => guard.verifyClient(info, cb) });
wss.on("error", (err) => logError("websocket server", err));

// Keeps only well-formed image blocks of a supported type; at most 10 images and ~20 MB of base64 per message.
function sanitizeImages(raw: unknown): ImageInput[] {
  if (!Array.isArray(raw)) return [];
  const out: ImageInput[] = [];
  let total = 0;
  for (const im of raw.slice(0, 10)) {
    if (!im || typeof im !== "object") continue;
    const { media_type, data } = im as Record<string, unknown>;
    if (typeof data !== "string" || data.length > Math.ceil(CHAT_IMAGE_MAX / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) continue;
    total += data.length;
    if (total > 20 * 1024 * 1024) break;
    const bytes = Buffer.from(data, "base64");
    const type = imageMediaType(bytes);
    if (bytes.length > CHAT_IMAGE_MAX || !type || type !== media_type) continue;
    out.push({ media_type: type, data });
  }
  return out;
}

function broadcast(payload: unknown) {
  const data = JSON.stringify(payload);
  for (const c of wss.clients) if (c.readyState === WebSocket.OPEN) c.send(data);
}

onQuota((quota) => broadcast({ type: "quota", quota }));

function wire(e: Employee) {
  const id = e.cfg.id, office = e.cfg.officeId;
  // a listener that throws must not break the employee's turn loop that emitted the event
  const onE = ((ev: string, fn: (...a: never[]) => unknown) => e.on(ev, safe(`${ev} of ${id}`, fn as (...a: unknown[]) => unknown))) as Employee["on"];
  onE("status", (status, reason) => broadcast({ type: "status", office, id, status, reason, sickUntil: e.sickUntil || undefined }));
  onE("message", (message) => broadcast({ type: "message", office, id, message }));
  // a session that fell over cannot be "doing" anything: its tasks show as blocked instead of looking busy forever
  onE("status", (status) => {
    if (status !== "error") return;
    const o = offices.get(office);
    for (const k of o?.board.tasks.filter((x) => x.owner === id && x.status === "doing") ?? []) o!.board.updateTask(k.id, { status: "blocked", note: t("server.board.sessionError") }, "system");
  });
  onE("chunk", (text) => broadcast({ type: "chunk", office, id, text }));
  // boss messages held until the running turn ends: the chat shows them as queued, with undo and "interrupt"
  onE("queue", (queue) => broadcast({ type: "queue", office, id, queue }));
  onE("message_removed", (msgId) => broadcast({ type: "message_removed", office, id, msgId }));
  onE("compacting", (on) => broadcast({ type: "compacting", office, id, on }));
  onE("chunk_end", () => broadcast({ type: "chunk_end", office, id }));
  onE("ask", (request) => broadcast({ type: "ask", office, id, request }));
  const oOf = () => offices.get(office);
  onE("ask", (request) => { const o = oOf(); if (o) logEvent(o, request.kind === "question"
    ? { kind: "question", emp: id, task: e.currentTask, data: { summary: askSummary(request) } }
    : { kind: "ask", emp: id, task: e.currentTask, data: { tool: request.toolName, summary: askSummary(request) } }); });
  onE("spend", (s) => { const o = oOf(); if (o) recordSpend(o, e, s); });
  onE("message", (m) => { if (m.role === "assistant" && setUnread(e, unreadOf(e) + 1)) broadcast({ type: "unread", office, id, unread: unreadOf(e) }); });
  onE("status", (status) => {
    const o = oOf();
    if (!o) return;
    if (status === "error") logEvent(o, { kind: "emp_error", emp: id, task: e.currentTask, data: { message: [...e.history].reverse().find((m) => m.role === "system")?.text.slice(0, 300) ?? "" } });
    else if (status === "sick") logEvent(o, { kind: "emp_sick", emp: id, data: {} });
    if (status !== "working" && status !== "waiting") settleRuns(o, id);
  });
  onE("retry", (r: { task: number; attempt: number; max: number; delayMs: number; message: string }) => {
    const o = oOf();
    if (o) logEvent(o, { kind: "emp_retry", emp: id, task: r.task, data: { attempt: r.attempt, max: r.max, sec: Math.round(r.delayMs / 1000), message: r.message } });
  });
  onE("result", () => { const o = oOf(); if (o) settleRuns(o, id); });
  onE("ask_done", (requestId) => broadcast({ type: "ask_done", office, id, requestId }));
  onE("result", (res) => broadcast({ type: "result", office, id, ...res, model: e.model }));
  onE("status", () => broadcast({ type: "usage", office, id, context: e.context, task: e.currentTask ?? null }));
  onE("result", () => { const o = offices.get(office); if (o) setImmediate(() => advanceCycle(o, e.cfg.manager ? { managerTurn: true } : { turnEnd: true })); });
  onE("reset", () => {
    broadcast({ type: "history", office, id, messages: [], pending: [] });
    broadcast({ type: "result", office, id, cost: 0, durationMs: 0 });
  });
}
for (const o of offices.values()) { for (const e of o.employees.values()) wire(e); syncAgents(o); }

// What a permission request is about, in one line for the feed.
function askSummary(r: { title: string; description?: string; input: Record<string, unknown> }): string {
  const qs = Array.isArray(r.input.questions) ? (r.input.questions as Array<{ question?: string }>).map((q) => q.question).filter(Boolean).join(" / ") : "";
  return (qs || r.title || r.description || "").replace(/\s+/g, " ").slice(0, 200);
}

function startMeeting(o: OfficeRt, topic: string, ids: string[], interruptBusy: boolean) {
  if (o.meeting?.active) return;
  const people = ids.map((id) => o.employees.get(id)).filter((e): e is Employee => !!e && !e.inMeeting && !e.externalBlocked);
  if (!people.length) return;
  const m = new Meeting(topic, people, o.store, o.def.cwd);
  o.meeting = m;
  const office = o.def.id;
  m.on("state", () => { if (o.meeting === m) broadcast({ type: "meeting", office, meeting: m.state() }); });
  m.on("entry", (entry) => { if (o.meeting === m) broadcast({ type: "meeting_entry", office, meetingId: m.id, entry }); });
  m.on("ended", safe("meeting end log", () => logEvent(o, { kind: "meeting_end", by: "user", data: { topic } })));
  m.on("cost", safe("meeting summary cost", (cost: number, model: string, models: ModelTokens[]) => {
    o.ledger.add({ ts: Date.now(), emp: "_meeting", empName: t("server.events.meetingSummary"), engine: "claude", model, kind: "meeting", cost, models });
    broadcast({ type: "costs", office, ...costsBrief(o) });
    checkCap(o);
  }));
  logEvent(o, { kind: "meeting_start", by: "user", data: { topic, people: people.map((p) => p.cfg.name) } });
  void m.start(interruptBusy);
}

wss.on("connection", (ws) => {
  ws.on("error", (err) => logError("websocket client", err));
  ws.send(JSON.stringify({ type: "init", quota: getQuota(), offices: [...offices.values()].map((o) => ({ ...officeInfo(o), employees: roster(o), meeting: o.meeting?.state() ?? null, board: boardPayload(o), costs: costsBrief(o), progress: o.progress.state(), layout: o.layout.doc, lastSeen: o.store.getMeta<number>("_office", "lastSeen") ?? 0 })) }));
  ws.on("message", async (raw) => {
    let msg: ClientMessage;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (!msg || typeof msg !== "object") return;
    try { await handleClientMessage(ws, msg); }
    catch (err) {
      logError(`websocket message "${String(msg.type)}"`, err);
      try { ws.send(JSON.stringify({ type: "error", office: msg.office, id: msg.id, error: err instanceof Error ? err.message : String(err) })); } catch {}
    }
  });
});

interface ClientMessage {
  type: string; office?: string; id?: string; text?: string; requestId?: string; allow?: boolean; always?: boolean; answers?: Record<string, unknown>; images?: unknown;
  topic?: string; ids?: unknown; to?: unknown; interrupt?: boolean; summary?: boolean; memory?: boolean; msgId?: string; ideaId?: unknown;
}

async function handleClientMessage(ws: WebSocket, msg: ClientMessage) {
    const o = offices.get(msg.office ?? defaultOfficeId());
    if (!o) return;
    const idList = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 50) : []);
    switch (msg.type) {
      case "meeting_start": startMeeting(o, clean(msg.topic, 120), idList(msg.ids), !!msg.interrupt); return;
      case "meeting_say": {
        const images = sanitizeImages(msg.images);
        const text = (msg.text ?? "").trim().slice(0, 8000);
        if (!o.meeting?.active || (!text && !images.length)) return;
        const urls = images.map((im) => `/attachments/${encodeURIComponent(o.def.id)}/_meeting/${o.store.saveAttachment("_meeting", Buffer.from(im.data, "base64"), im.media_type.split("/")[1].replace("jpeg", "jpg"))}`);
        o.meeting.say(text, images, urls, idList(msg.to));
        return;
      }
      case "meeting_grant": if (msg.id) o.meeting?.grant(msg.id); return;
      case "meeting_dismiss": if (msg.id) o.meeting?.dismissHand(msg.id); return;
      case "meeting_end": await o.meeting?.end({ summary: msg.summary !== false, memory: !!msg.memory }); return;
      case "meeting_close": if (o.meeting && !o.meeting.active && !o.meeting.summarizing) { o.meeting = undefined; broadcast({ type: "meeting", office: o.def.id, meeting: null }); } return;
    }
    const e = msg.id ? o.employees.get(msg.id) : undefined;
    if (!e) return;
    switch (msg.type) {
      case "open":
        ws.send(JSON.stringify({ type: "history", office: o.def.id, id: e.cfg.id, messages: e.history, older: o.store.hasArchive(e.cfg.id), pending: e.pendingAsks, queue: e.queue }));
        if (setUnread(e, 0)) broadcast({ type: "roster", office: o.def.id, employees: roster(o) });
        break;
      // the chat is open while answers arrive: they are seen as they come
      case "seen": if (setUnread(e, 0)) broadcast({ type: "roster", office: o.def.id, employees: roster(o) }); break;
      case "send": {
        const images = sanitizeImages(msg.images);
        if (msg.images !== undefined && (!Array.isArray(msg.images) || msg.images.length !== images.length)) {
          ws.send(JSON.stringify({ type: "error", office: o.def.id, id: e.cfg.id, error: t("server.chatImageInvalid") }));
          break;
        }
        // a question about an idea (asked from its card): the idea must exist; the employee gets it as it stands at delivery
        const ideaId = msg.ideaId === undefined || msg.ideaId === null ? undefined : Number(msg.ideaId);
        if (ideaId !== undefined && !o.board.ideas.some((x) => x.id === ideaId)) {
          ws.send(JSON.stringify({ type: "error", office: o.def.id, id: e.cfg.id, error: t("server.ideas.chatMissing", { id: String(msg.ideaId) }) }));
          break;
        }
        if (msg.text?.trim() || images.length) e.send((msg.text ?? "").trim(), false, images, ideaId);
        break;
      }
      case "reply": if (msg.requestId) e.reply(msg.requestId, { allow: !!msg.allow, always: !!msg.always, answers: msg.answers }); break;
      case "interrupt": await e.interrupt(); break; // Stop: the turn ends, a task it ran goes back to "todo"
      // undo a message that is still waiting; if it already went out, the client is told so (it keeps the text out of the input box)
      case "unqueue": if (typeof msg.msgId === "string" && !e.unqueue(msg.msgId)) ws.send(JSON.stringify({ type: "queue_ack", office: o.def.id, id: e.cfg.id, op: "unqueue", ok: false, msgId: msg.msgId })); break;
      // "interrupt": the running turn stops and the waiting messages go out now (not during a meeting: the queue waits for its end)
      case "deliver_now": if (!(await e.deliverNow())) ws.send(JSON.stringify({ type: "queue_ack", office: o.def.id, id: e.cfg.id, op: "deliver_now", ok: false, reason: "meeting" })); break;
      case "cure": e.recover(); break;
      case "reset": await e.reset(); break;
      case "refresh": if (e.status === "idle" || e.status === "error") startRefresh(o, e); break;
    }
}

// Self-refresh: off unless switched on per employee (`autoRefresh: true` on the profile), because it spends tokens nobody
// asked for. When on, an idle employee revisits memory and project docs every `refreshHours` (default: the office setting),
// only if they worked since last time, and never within 30 minutes of the boss writing to them.
const autoRefreshOf = (e: Employee) => e.cfg.autoRefresh === true;
const BOSS_QUIET_MS = 30 * 60e3;
setInterval(() => {
  const now = Date.now();
  for (const o of offices.values()) for (const e of o.employees.values()) safe(`auto refresh of ${e.cfg.id}`, () => {
    if (!autoRefreshOf(e) || e.status !== "idle" || capReached(o)) return;
    // nothing runs, waits or is queued, no task or meeting, and the boss has been quiet for 30 minutes
    if (!e.canAutoRefresh(BOSS_QUIET_MS, now)) return;
    const hours = (e.cfg.refreshHours ?? 0) > 0 ? e.cfg.refreshHours! : settings.refreshHours > 0 ? settings.refreshHours : 24;
    const last = o.store.getMeta<number>(e.cfg.id, "lastRefresh") ?? 0;
    if (now - last < hours * 3600e3 || e.lastActivity <= last) return;
    startRefresh(o, e);
  })();
}, 10 * 60e3);

// Now and then an idle employee catches something and rests on the sofa for a few minutes (config `sickness: false` turns it off;
// the settings panel switches it live, so the check always runs and looks at the setting each time).
const SICK_CHANCE = Number(process.env.PIXEL_OFFICE_SICK_CHANCE ?? 1 / 1000); // per employee per check → roughly once per 8 hours of idling
setInterval(safe("sickness", () => {
  if (!settings.sickness) return;
  for (const o of offices.values()) for (const e of o.employees.values()) {
    if (e.status === "idle" && Math.random() < SICK_CHANCE) e.fallIll(Math.round(3 * 60e3 + Math.random() * 2 * 60e3));
  }
}), 30e3);

server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE") console.error(t("server.portInUse", { port: settings.port }));
  else logError("http server", err);
  if (!listening) process.exit(1); // could not start at all; the lock is released on exit
});

server.listen(settings.port, settings.host, () => {
  listening = true;
  const url = `http://localhost:${settings.port}`;
  console.log(t("server.open", { port: settings.port }));
  if (settings.host !== "127.0.0.1") console.log(t("server.hostWarning", { host: settings.host }));
  console.log(`  ${R.mode === "global" ? "home" : "project"}: ${R.mode === "global" ? R.root : R.base}`);
  for (const o of offices.values()) {
    console.log(`  [${o.def.name}] ${o.def.employeesDir} → ${o.def.cwd}`);
    for (const e of o.employees.values()) console.log(`    - ${e.cfg.name} (${e.cfg.role})`);
  }
  for (const o of offices.values()) safe(`start log of ${o.def.id}`, () => logEvent(o, { kind: "server_start", by: "office", data: {} }))();
  // work the last run left "doing" (or queued in memory) is put right before anything else starts
  for (const o of offices.values()) safe(`stuck tasks of ${o.def.id}`, () => reconcileAtStart(o))();
  setInterval(() => { for (const o of offices.values()) safe(`stuck check of ${o.def.id}`, () => checkStuck(o))(); }, STUCK_CHECK_MS).unref();
  for (const o of offices.values()) safe(`tick of ${o.def.id}`, () => tick(o))();
  setInterval(() => { for (const o of offices.values()) safe(`tick of ${o.def.id}`, () => tick(o))(); }, TICK_MS).unref();
  // boss messages still queued when the office last stopped go out now, instead of waiting for some later event
  for (const o of offices.values()) for (const e of o.employees.values()) if (e.queue.length) safe(`queued messages of ${e.cfg.id}`, () => e.poke())();
  if (process.env.PIXEL_OFFICE_OPEN === "1") {
    const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
    try { spawn(cmd, [url], { stdio: "ignore", detached: true, shell: process.platform === "win32" }).unref(); } catch {}
  }
});

async function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  try { caffeinate?.kill(); } catch {}
  setTimeout(() => { releaseLock(); process.exit(code); }, 10e3).unref(); // an interrupt that hangs must not keep the lock forever
  // "keep": a board task that was running stays "doing" instead of falling back to "todo". At the next start reconcileAtStart finds
  // it with nobody on it: by hand it goes back to "todo" (Start continues it in its own saved session), otherwise its owner
  // continues it in that session right away.
  await Promise.all([...offices.values()].flatMap((o) => [...o.employees.values()].map((e) => e.interrupt({ task: "keep", resume: false }).catch(() => {}))));
  releaseLock();
  process.exit(code);
}
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
