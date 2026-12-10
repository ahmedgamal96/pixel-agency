import { createSdkMcpServer, tool, type SdkMcpToolDefinition } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { Employee } from "./employee.js";
import { TASK_STATUSES, type Board, type Task } from "./board.js";
import { slug } from "./agents.js";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import type { ClientOffice } from "./clients.js";
import { checkClientPath, readClientBytes } from "./client-guard.js";
import { writeFileAtomicSync } from "./fsutil.js";
import { t } from "./runtime.js";
import type { Proposal, teamStats } from "./org.js";
import { canStaffOffice, type Capability } from "./capabilities.js";
import type { Action } from "./approvals.js";
import { lastCustomerId, windowOpen, type Thread } from "./inbox.js";
import type { InsightsReport } from "./meta.js";
import type { QualityOffice } from "./quality-office.js";
import type { SkillScout, Need } from "./skill-scout.js";
import type { ExamCase } from "./exams.js";
import { canManageQuality } from "./capabilities.js";

export interface Colleagues {
  list(): Employee[];
  board(): Board;
  quality?: QualityOffice;
  clients?: ClientOffice;
  clientContext?(id: string): string;
  clientProblem?(task: Task, employee: Employee): string | undefined;
  qualityCwd?(): string;
  scout?: SkillScout;
  skillNeeds?(): Need[];
  proposeImport?(by: Employee, input: { source: string; path: string; sha: string; adapted: string; assign: string[]; exam?: Array<Omit<ExamCase, "skill">>; reason: string }): Promise<Proposed>;
  proposeUpdate?(by: Employee, input: { name: string; sha: string; adapted: string; reason: string }): Promise<Proposed>;
  // Hands a task to its owner: "waiting" = prerequisites still open (it starts by itself once they are done), "queued" = the owner is busy.
  launch(task: Task, from: Employee): "started" | "queued" | "waiting";
  // Why a discovery task / a move without the boss is not allowed right now (round limit, budget), or undefined when it is.
  discoveryBlock(): string | undefined;
  autoMoveBlock(): string | undefined;
  countDiscovery(): void;
  capBlock(): string | undefined; // past the office's daily cap: nothing is started by anyone but the boss
  gatewayUrl(self: Employee, id: string): string; // where an employee's session reaches an integration (the gateway adds the credentials)
  mcpUrl(self: Employee): string; // where an engine that is a separate program reaches this employee's office tools
  // the founder (org.ts): proposals for Ahmed to decide (validated and stored by the office; a team is one group), the proposals
  // so far, the team's numbers, the company goal and the capability catalogue
  propose(by: Employee, p: unknown): Proposed;
  proposeTeam(by: Employee, hires: unknown[]): Proposed;
  goal(): string;
  capabilities(): Capability[];
  proposals(status?: Proposal["status"]): Proposal[];
  stats(days: number): ReturnType<typeof teamStats>;
  // the approval gate: anything that acts outside the office becomes a request Ahmed decides; the office runs it and reports back
  request(self: Employee, r: RequestIn): { ok: true; id: number } | { ok: false; error: string };
  myRequests(self: Employee, status?: Action["status"]): Action[];
  inbox(): Thread[];
  insights(days: number): Promise<InsightsReport>;
}

export interface RequestIn { capability: string; kind: string; summary: string; preview: { text: string; images: string[] }; payload: unknown; at?: number }

export type Proposed = { ok: true; ids: number[]; group?: number } | { ok: false; error: string };

export const OFFICE_TOOLS = ["remember", "propose_idea", "list_ideas", "promote_idea", "review_idea", "edit_idea", "list_colleagues", "message_colleague", "raise_hand", "share_note", "read_notes", "edit_note", "delete_note", "list_tasks", "update_task", "assign_task", "start_task", "colleague_activity", "read_goal", "list_capabilities", "team_stats", "propose_team", "propose_hire", "propose_change", "propose_retire", "propose_manager", "list_proposals", "request_approval", "list_my_requests", "meta_publish", "meta_threads", "meta_reply", "meta_insights", "task_brief", "task_plan", "task_output", "task_self_check", "list_office_skills", "read_office_skill", "propose_skill", "propose_exam", "propose_retraining", "quality_stats", "list_lessons", "skill_needs", "scout_skills", "read_remote_skill", "propose_skill_import", "propose_skill_source", "propose_skill_update", "list_clients", "scan_client_folder", "read_client_file", "save_client_delivery", "propose_client", "propose_client_prefs"].map((n) => `mcp__office__${n}`);

const text = (s: string, isError = false) => ({ content: [{ type: "text" as const, text: s }], ...(isError ? { isError: true } : {}) });

// In-process MCP server giving one employee a view of, and a line to, the colleagues in the same office (Claude engine).
export function officeServer(self: Employee, colleagues: Colleagues) {
  return createSdkMcpServer({
    name: "office",
    version: "1.0.0",
    instructions: t("server.office.instructions"),
    alwaysLoad: true, // a dozen small tools: loading them up front is cheaper than a tool-search round trip on first use
    tools: officeToolDefs(self, colleagues),
  });
}

// The office tools of one employee. Served in-process to Claude, and over HTTP (mcp-http.ts) to engines that are separate programs.
const clientToolsAllowed = new Set(["list_clients", "scan_client_folder", "read_client_file", "save_client_delivery", "task_brief", "task_plan", "task_output", "task_self_check", "update_task", "list_tasks", "read_office_skill", "list_office_skills", "request_approval", "list_my_requests"]);

export function officeToolDefs(self: Employee, colleagues: Colleagues): SdkMcpToolDefinition<any>[] {
  const others = () => colleagues.list().filter((e) => e !== self);
  const find = (to: string) => {
    const key = slug(to);
    return others().find((e) => e.cfg.id === key || slug(e.cfg.name) === key || e.cfg.name.toLowerCase() === to.trim().toLowerCase());
  };
  const board = () => colleagues.board();
  const nameOf = (id: string) => (id === "user" ? t("server.meeting.boss") : colleagues.list().find((e) => e.cfg.id === id)?.cfg.name ?? id);
  const started = (k: Task, target: Employee) => {
    const cap = colleagues.capBlock();
    if (cap) return cap;
    const r = colleagues.launch(k, self);
    return t(r === "started" ? "server.board.started" : r === "queued" ? "server.board.queued" : "server.board.waitingDeps", { id: k.id, name: target.cfg.name, deps: board().waitingOn(k).map((d) => "#" + d).join(", ") });
  };
  const taskLine = (k: Task) => `#${k.id} [${k.status}] ${k.title} — ${nameOf(k.owner)}${k.after?.length ? ` (${t("server.board.afterTag")} ${k.after.map((d) => "#" + d).join(", ")})` : ""}${k.notes.length ? ` (${t("server.board.lastNote")}: ${k.notes[k.notes.length - 1].text.slice(0, 160)})` : ""}`;
  const notManager = () => text(t("server.board.managerOnly"), true);
  const notFounder = () => text(t("server.org.founderOnly"), true);
  const notStaffing = () => text(t("server.org.staffingOnly"), true);
  const proposed = (r: Proposed) => (r.ok ? text(r.group !== undefined ? t("server.org.proposedTeam", { ids: r.ids.map((x) => "#" + x).join(", "), group: r.group }) : t("server.org.proposed", { id: r.ids[0] })) : text(r.error, true));
  const who = (name: string) => { const key = slug(name); return colleagues.list().find((e) => e.cfg.id === key || slug(e.cfg.name) === key)?.cfg.id ?? name; };
  const proposalLine = (p: Proposal) => `#${p.id}${p.group !== undefined ? ` (team ${p.group})` : ""} [${p.status}] ${p.kind} — ${p.hire ? `${p.hire.name} (${p.hire.role}, ${p.hire.department})` : nameOf(p.target ?? "")} — ${p.reason.replace(/\s+/g, " ").slice(0, 200)}${p.result ? ` → ${p.result}` : ""}`;
  const scheduleSchema = z.object({ when: z.string().describe(t("server.org.whenDesc")), title: z.string(), detail: z.string(), review: z.boolean().describe(t("server.org.reviewDesc")) });
  const hireShape = {
    name: z.string(), role: z.string(), department: z.string(),
    prompt: z.string().describe(t("server.org.promptDesc")),
    model: z.string().optional(), fallback_model: z.string().optional(),
    permission_mode: z.enum(["default", "plan", "acceptEdits"]).optional(),
    capabilities: z.array(z.string()).optional().describe(t("server.org.capsDesc")),
    schedules: z.array(scheduleSchema).optional(), skills: z.array(z.string()).max(30).optional(),
  };
  type HireIn = { name: string; role: string; department: string; prompt: string; model?: string; fallback_model?: string; permission_mode?: string; capabilities?: string[]; schedules?: unknown[]; skills?: string[] };
  const hireOf = (h: HireIn) => ({ name: h.name, role: h.role, department: h.department, prompt: h.prompt, model: h.model, fallbackModel: h.fallback_model, permissionMode: h.permission_mode, capabilities: h.capabilities, schedules: h.schedules, skills: h.skills });
  const requested = (r: ReturnType<Colleagues["request"]>) => (r.ok ? text(t("server.actions.requested", { id: r.id })) : text(r.error, true));
  const actionLine = (a: Action) => `#${a.id} [${a.status}] ${a.kind} — ${a.summary.replace(/\s+/g, " ").slice(0, 160)}${a.note ? ` — ${t("server.actions.noteTag")}: ${a.note}` : ""}${a.result ? ` → ${a.result.text}${a.result.links.length ? ` ${a.result.links.join(" ")}` : ""}` : ""}${a.error ? ` → ${a.error}` : ""}`;
  const testTools = process.env.PIXEL_OFFICE_TEST_HANDLERS === "1" ? [
    tool("test_echo", "test only", { text: z.string() }, async ({ text: s }) =>
      requested(colleagues.request(self, { capability: "test", kind: "test.echo", summary: `echo ${s}`, preview: { text: s, images: [] }, payload: { text: s } }))),
  ] : [];
  const holds = (c: string) => !!self.cfg.capabilities?.includes(c);
  const externalBlocked = () => text(t("server.method.externalBlocked"), true);
  const quality = colleagues.quality;
  const json = (obj: unknown) => text(JSON.stringify(obj));
  const method = async (fn: () => unknown) => {
    try { return json(await fn()); } catch (err) { return text((err as Error).message, true); }
  };
  const clientOffice = colleagues.clients;
  const clientRoot = (folder?: string) => {
    if (!clientOffice || self.examActive) throw Error("ملفات العملاء مش متاحة في الجلسة دي.");
    if (self.clientTask) {
      if (!self.cfg.clients?.includes(self.clientTask) || folder) throw Error("مسموح بمجلد العميل الحالي بس.");
      return clientOffice.base(self.clientTask);
    }
    // Onboarding access belongs to the founder during a dedicated discovery task.
    const task = board().tasks.find(k => k.id === self.currentTask && k.createdBy === "client-discovery");
    if (!self.cfg.founder || !folder || !task || task.title !== `عميل جديد: ${folder} — اعمل ملفه`) throw Error("الملف متاح أثناء مهمة العميل أو مهمة تجهيز مجلده.");
    return clientOffice.folder(folder);
  };
  const convertPdf = (data: Buffer) => new Promise<string>((resolve, reject) => {
    const proc = spawn("pdftotext", ["-f", "1", "-l", "12", "-", "-"], { stdio: ["pipe", "pipe", "ignore"] });
    let received = "";
    const timer = setTimeout(() => { proc.kill("SIGKILL"); reject(Error("استخراج نص الـPDF خَد وقت أطول.")); }, 8000);
    proc.stdin.on("error", () => {});
    proc.stdout.on("data", chunk => { received += chunk.toString(); if (received.length > 240_000) proc.kill(); });
    proc.on("error", () => { clearTimeout(timer); reject(Error("PDF text extraction needs pdftotext")); });
    proc.on("close", code => { clearTimeout(timer); if (code === 0) resolve(received.slice(0, 60_000)); else reject(Error("تعذّر استخراج نص PDF")); });
    proc.stdin.end(data);
  });
  const clientTools = clientOffice ? [
    tool("list_clients", "List the clients assigned to you, or the onboarding list if you are the founder.", {}, async () =>
      self.examActive ? externalBlocked() : json(clientOffice.list().filter(c => self.clientTask ? c.id === self.clientTask : self.cfg.founder || self.cfg.clients?.includes(c.id)))),
    tool("scan_client_folder", "List files in the current client folder. The founder can pass the folder named in the onboarding task.", {
      folder: z.string().optional(), depth: z.number().int().min(1).max(2).optional(),
    }, async ({ folder, depth }) => method(() => {
      const base = clientRoot(folder);
      const list: { path: string; bytes: number; modified: number }[] = [];
      function visit(dir: string, prefix: string, left: number) {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          if (list.length >= 200 || entry.name.startsWith(".")) continue;
          const rel = prefix + entry.name;
          let file: string;
          try { file = checkClientPath(base, rel); } catch { continue; }
          const info = fs.lstatSync(file);
          list.push({ path: rel + (entry.isDirectory() ? "/" : ""), bytes: info.size, modified: info.mtimeMs });
          if (entry.isDirectory() && left > 1) visit(file, rel + "/", left - 1);
        }
      }
      visit(base, "", depth ?? 2);
      return list;
    })),
    tool("read_client_file", "Read a text, PDF or image file in the current client folder.", {
      folder: z.string().optional(), path: z.string().max(600),
    }, async ({ folder, path: file }) => {
      try {
        const bytes = await readClientBytes(clientRoot(folder), file);
        const ext = path.extname(file).toLowerCase();
        const types: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif" };
        if (types[ext]) return { content: [{ type: "image" as const, mimeType: types[ext], data: bytes.toString("base64") }] };
        if (ext === ".pdf") return text(await convertPdf(bytes));
        const utf = bytes.toString("utf8");
        if (utf.includes("\0") || utf.includes("\ufffd")) return text("الملف مش نص أو PDF أو صورة مدعومة.", true);
        return text(utf.slice(0, 60_000));
      } catch (error) {
        const detail = (error as Error).message;
        if (self.clientTask && self.currentTask !== undefined && detail.startsWith("ملف مش متاح أوفلاين")) {
          board().updateTask(self.currentTask, { status: "blocked", note: detail }, "system");
        }
        return text(detail, true);
      }
    }),
    tool("save_client_delivery", "Save a new deliverable via the current client's delivery map. Use content for UTF-8 text or base64 for an output file.", {
      name: z.string().max(180), kind: z.enum(["designs", "reports", "copy", "other"]), content: z.string().max(8_000_000), encoding: z.enum(["text", "base64"]).optional(),
    }, async ({ name, kind, content, encoding }) => method(() => {
      if (!self.clientTask || self.currentTask === undefined) throw Error("ابدأ مهمة عميل الأول.");
      if (encoding === "base64" && !/^[A-Za-z0-9+/]*={0,2}$/.test(content)) throw Error("Invalid base64");
      return quality?.deliver(self, self.currentTask, kind, name, Buffer.from(content, encoding === "base64" ? "base64" : "utf8"));
    })),
    tool("propose_client", "Propose onboarding the folder in your founder onboarding task. Use relative paths in the client map.", {
      folder: z.string(), name: z.string(), kind: z.enum(["client", "leads"]), services: z.array(z.string()), kpis: z.array(z.string()),
      accounts: z.array(z.string()), map: z.record(z.string(), z.unknown()), summary: z.string(), reason: z.string(),
      team: z.union([z.array(z.object({ employee: z.string(), role: z.string() })), z.object({ hire: z.array(z.record(z.string(), z.unknown())) })]),
    }, async ({ reason, ...client }) => {
      if (!self.cfg.founder || self.externalBlocked || self.clientTask) return notFounder();
      try { clientRoot(client.folder); }
      catch (err) { return text((err as Error).message, true); }
      return proposed(colleagues.propose(self, { kind: "client", reason, client }));
    }),
    tool("propose_client_prefs", "Propose a standing preference for owner approval.", { id: z.string(), text: z.string().max(4000), reason: z.string() },
      async ({ id, text: preference, reason }) => !self.cfg.founder || self.externalBlocked || self.clientTask ? notFounder() :
        proposed(colleagues.propose(self, { kind: "client_prefs", reason, clientPrefs: { id, text: preference } }))),
  ] : [];
  const scout = colleagues.scout;
  const scoutOnly = async (fn: () => unknown) => !canManageQuality(self.cfg) ? notFounder() : self.externalBlocked ? externalBlocked() : method(fn);
  const examDraft = z.object({ id: z.string(), title: z.string(), brief: z.string(), required: z.array(z.string()) });
  const scoutTools = scout ? [
    tool("skill_needs", t("server.scout.tools.needs"), {}, async () => scoutOnly(() => colleagues.skillNeeds?.() ?? [])),
    tool("scout_skills", t("server.scout.tools.scout"), { query: z.string().max(500).optional() }, async ({ query }) =>
      scoutOnly(async () => {
        const needs = colleagues.skillNeeds?.() ?? [];
        if (query?.trim()) needs.unshift({ text: query.trim(), weight: 5, from: "ahmed" });
        return scout.scan(needs);
      })),
    tool("read_remote_skill", t("server.scout.tools.read"), { source: z.string().max(140), path: z.string().max(299), sha: z.string().length(40).optional() }, async ({ source, path, sha }) =>
      scoutOnly(async () => {
        const pinned = scout.picked(source, path, sha);
        if (!pinned) throw Error(t("server.scout.unavailable"));
        const checked = await scout.read(pinned);
        return { source: pinned.source, repo: pinned.repo, sha: pinned.sha, path: pinned.path, license: pinned.license,
          skillMd: checked.files.get("SKILL.md")!.toString("utf8").slice(0, 120_000), files: pinned.files, flags: checked.flags, scripts: checked.scripts };
      })),
    tool("propose_skill_import", t("server.scout.tools.import"), {
      source: z.string().max(140), path: z.string().max(299), sha: z.string().length(40),
      adapted: z.string().max(60_000), assign: z.array(z.string()).max(30), exam: z.array(examDraft).min(1).max(12).optional(), reason: z.string().max(2000),
    }, async (input) => !canManageQuality(self.cfg) ? notFounder() : self.externalBlocked ? externalBlocked() :
      proposed(await colleagues.proposeImport!(self, input))),
    tool("propose_skill_source", t("server.scout.tools.source"), {
      repo: z.string().max(140), path: z.string().max(299).optional(), note: z.string().max(500).optional(), reason: z.string().max(2000),
    }, async ({ reason, ...skillSource }) => !canManageQuality(self.cfg) ? notFounder() : self.externalBlocked ? externalBlocked() :
      proposed(colleagues.propose(self, { kind: "skill_source", reason, skillSource }))),
    tool("propose_skill_update", t("server.scout.tools.update"), {
      name: z.string().max(64), sha: z.string().length(40), adapted: z.string().max(60_000), reason: z.string().max(2000),
    }, async (input) => !canManageQuality(self.cfg) ? notFounder() : self.externalBlocked ? externalBlocked() :
      proposed(await colleagues.proposeUpdate!(self, input))),
  ] : [];
  const qualityTools = quality ? [
    tool("task_brief", t("server.method.tools.brief"), { task: z.number().int(), understood: z.string().max(4000), questions: z.array(z.string().max(500)).max(10) }, async ({ task, understood, questions }) => method(() => quality.brief(self, task, understood, questions))),
    tool("task_plan", t("server.method.tools.plan"), { task: z.number().int(), steps: z.array(z.string().max(500)).min(1).max(20) }, async ({ task, steps }) => method(() => quality.plan(self, task, steps))),
    tool("task_output", t("server.method.tools.output"), { task: z.number().int(), path: z.string().max(1000) }, async ({ task, path }) => method(() => quality.output(self, task, path))),
    tool("task_self_check", t("server.method.tools.check"), { task: z.number().int() }, async ({ task }) => method(() => quality.check(self, task))),
    tool("list_office_skills", t("server.method.tools.list"), {}, async () => self.examActive ? externalBlocked() : json(quality.catalogue())),
    tool("read_office_skill", t("server.method.tools.read"), { name: z.string() }, async ({ name }) => self.examActive ? externalBlocked() : text(quality.readSkill(name) ?? t("server.method.badSkill"))),
    tool("propose_skill", t("server.method.tools.skill"), { name: z.string(), content: z.string().max(60_000), reason: z.string(), absorbs: z.array(z.object({ employee: z.string(), ts: z.number().int() })).max(100).optional() }, async ({ name, content, reason, absorbs }) => !canManageQuality(self.cfg) ? notFounder() : self.examActive ? externalBlocked() : proposed(colleagues.propose(self, { kind: "skill", reason, skill: { name, content, absorbs } }))),
    tool("propose_exam", t("server.method.tools.exam"), { skill: z.string(), reason: z.string(), cases: z.array(z.object({ id: z.string(), title: z.string(), brief: z.string(), required: z.array(z.string()) })).min(1).max(12) }, async ({ skill, reason, cases }) => !canManageQuality(self.cfg) ? notFounder() : self.examActive ? externalBlocked() : proposed(colleagues.propose(self, { kind: "exam", reason, exam: { skill, cases } }))),
    tool("propose_retraining", t("server.method.tools.retrain"), { employee: z.string(), skill: z.string(), reason: z.string() }, async ({ employee, skill, reason }) => !canManageQuality(self.cfg) ? notFounder() : self.examActive ? externalBlocked() : proposed(colleagues.propose(self, { kind: "retrain", reason, target: who(employee), retrain: { skill } }))),
    tool("quality_stats", t("server.method.tools.stats"), { days: z.number().int().min(1).max(90).optional() }, async ({ days }) => !canStaffOffice(self.cfg) ? notStaffing() : self.examActive ? externalBlocked() : json(quality.stats(days ?? 7))),
    tool("list_lessons", t("server.method.tools.lessons"), { skill: z.string().optional() }, async ({ skill }) => !canManageQuality(self.cfg) ? notFounder() : self.examActive ? externalBlocked() : json(quality.listLessons(skill))),
  ] : [];
  // "YYYY-MM-DD HH:MM" in the Mac's local time → ms; undefined for no time; NaN for a bad one
  const localTime = (v?: string) => {
    if (!v?.trim()) return undefined;
    const m = /^\s*(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})\s*$/.exec(v);
    if (!m) return NaN;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
    return d.getMonth() === Number(m[2]) - 1 && Number(m[4]) < 24 && Number(m[5]) < 60 ? d.getTime() : NaN;
  };
  // ---- Meta tools: listed only for an employee holding the capability; the office checks it again on every request ----
  const metaTools = [
    ...(holds("meta.publish") ? [tool("meta_publish", t("server.meta.publishDesc"), {
      platforms: z.array(z.enum(["facebook", "instagram"])).min(1),
      caption: z.string().describe(t("server.meta.captionDesc")),
      captions: z.object({ facebook: z.string().optional(), instagram: z.string().optional() }).optional().describe(t("server.meta.captionsDesc")),
      images: z.array(z.string()).optional().describe(t("server.meta.imagesDesc")),
      at: z.string().optional().describe(t("server.meta.atDesc")),
    }, async ({ platforms, caption, captions, images, at }) => {
      const list = [...new Set(platforms)], files = images ?? [];
      const cap = { facebook: captions?.facebook ?? caption, instagram: captions?.instagram ?? caption };
      if (list.includes("instagram") && !files.length) return text(t("server.meta.igNeedsImage"), true);
      if (files.length > 10) return text(t("server.meta.tooManyImages"), true);
      if (list.includes("instagram") && cap.instagram.length > 2200) return text(t("server.meta.igCaptionLong"), true);
      if (!list.some((p) => cap[p].trim()) && !files.length) return text(t("server.meta.empty"), true);
      const when = localTime(at);
      if (Number.isNaN(when)) return text(t("server.meta.badTime"), true);
      const preview = list.map((p) => `${p === "facebook" ? "Facebook" : "Instagram"}:\n${cap[p]}`).join("\n\n");
      const first = (cap.facebook || cap.instagram).replace(/\s+/g, " ").slice(0, 80);
      return requested(colleagues.request(self, {
        capability: "meta.publish", kind: "meta.publish", summary: t("server.meta.publishSummary", { platforms: list.map((p) => (p === "facebook" ? "Facebook" : "Instagram")).join(" + "), text: first }),
        preview: { text: preview, images: files }, payload: { platforms: list, captions: Object.fromEntries(list.map((p) => [p, cap[p]])) }, ...(when !== undefined ? { at: when } : {}),
      }));
    })] : []),
    ...(holds("meta.inbox") ? [
      tool("meta_threads", t("server.meta.threadsDesc"), { status: z.enum(["open", "answered", "closed", "all"]).optional() }, async ({ status }) => {
        if (self.externalBlocked) return externalBlocked();
        const now = Date.now();
        const list = colleagues.inbox().filter((x) => (status === "all" ? true : status ? x.status === status : x.status !== "closed")).sort((a, b) => b.updated - a.updated).slice(0, 30);
        if (!list.length) return text(t("server.meta.noThreads"));
        return text(list.map((x) => {
          const left = x.channel === "messenger" || x.channel === "instagram_dm" ? (windowOpen(x, now) ? t("server.meta.windowLeft", { h: Math.max(0, Math.floor((x.lastCustomerAt + 24 * 3600e3 - now) / 3600e3)) }) : t("server.meta.windowClosed")) : "";
          const msgs = x.messages.slice(-10).map((m) => `  ${m.from === "customer" ? x.customer.name : "Page"} (${new Date(m.at).toISOString().slice(0, 16).replace("T", " ")}): ${m.text.replace(/\s+/g, " ").slice(0, 500)}`);
          return [`${x.id} [${x.status}] ${x.channel} — ${x.customer.name}${left ? ` — ${left}` : ""}`, ...msgs].join("\n");
        }).join("\n\n"));
      }),
      tool("meta_reply", t("server.meta.replyDesc"), { thread: z.string().describe(t("server.meta.threadDesc")), text: z.string() }, async ({ thread, text: reply }) => {
        if (self.externalBlocked) return externalBlocked();
        const th = colleagues.inbox().find((x) => x.id === thread.trim());
        if (!th) return text(t("server.meta.noThread", { thread }), true);
        if (!reply.trim()) return text(t("server.meta.empty"), true);
        const last = th.messages.slice(-5).map((m) => `${m.from === "customer" ? th.customer.name : "Page"}: ${m.text}`).join("\n");
        return requested(colleagues.request(self, {
          capability: "meta.inbox", kind: "meta.reply", summary: t("server.meta.replySummary", { name: th.customer.name, channel: th.channel }),
          preview: { text: `${last}\n\n→ ${reply.trim()}`, images: [] }, payload: { thread: th.id, text: reply.trim(), basedOn: lastCustomerId(th) },
        }));
      }),
    ] : []),
    ...(holds("meta.insights") ? [tool("meta_insights", t("server.meta.insightsDesc"), { days: z.number().optional().describe(t("server.meta.daysDesc")) }, async ({ days }) => {
      if (self.externalBlocked) return externalBlocked();
      let r: InsightsReport;
      try { r = await colleagues.insights(Math.min(30, Math.max(1, Math.round(days ?? 7)))); } catch (err) { return text((err as Error).message, true); }
      const lines = r.posts.map((p) => `${p.date} [${p.platforms.join("+")}] "${p.caption}" — reach ${p.reach}, engagement ${p.engagement}, rate ${p.rate}%`);
      return text([t("server.meta.insightsHead", { days: r.days }), ...(lines.length ? lines : [t("server.meta.noPosts")]), t("server.meta.followers", { facebook: r.followers.facebook, instagram: r.followers.instagram ?? "-" })].join("\n"));
    })] : []),
  ];
  const definitions = [
      ...testTools,
      ...metaTools,
      ...qualityTools,
    ...scoutTools,
    ...clientTools,
      // ---- the approval gate (everyone) ----
      tool("request_approval", t("server.actions.requestDesc"), {
        summary: z.string().describe(t("server.actions.summaryDesc")), details: z.string().describe(t("server.actions.detailsDesc")),
        images: z.array(z.string()).optional().describe(t("server.actions.imagesDesc")),
      }, async ({ summary, details, images }) =>
        requested(colleagues.request(self, { capability: "manual", kind: "manual", summary, preview: { text: details, images: images ?? [] }, payload: {} }))),
      tool("list_my_requests", t("server.actions.listDesc"), { status: z.enum(["pending", "approved", "rejected", "sent_back", "running", "done", "failed"]).optional() }, async ({ status }) => {
        const list = colleagues.myRequests(self, status);
        return text(list.length ? list.slice(-30).map(actionLine).join("\n") : t("server.actions.none"));
      }),
      // ---- staffing: the founder can delegate review and hiring proposals to HR ----
      tool("read_goal", t("server.org.goalDesc"), {}, async () => {
        if (!canStaffOffice(self.cfg)) return notStaffing();
        return text(colleagues.goal() || t("server.org.noGoal"));
      }),
      tool("list_capabilities", t("server.org.listCapsDesc"), {}, async () => {
        if (!canStaffOffice(self.cfg)) return notStaffing();
        return text(colleagues.capabilities().map((c) => `- ${c.id} — ${c.title}${c.external ? " [external]" : ""}${c.available ? "" : ` [NOT available: ${c.why ?? "not set up"}]`}: ${c.description}`).join("\n"));
      }),
      tool("team_stats", t("server.org.statsDesc"), { days: z.number().optional().describe(t("server.org.daysDesc")) }, async ({ days }) => {
        if (!canStaffOffice(self.cfg)) return notStaffing();
        const st = colleagues.stats(Math.min(90, Math.max(1, Math.round(days ?? 7))));
        return text(JSON.stringify({ ...st, members: st.members.map((m) => ({ ...m, lastActive: m.lastActive ? new Date(m.lastActive).toISOString().slice(0, 16) : null })) }, null, 1));
      }),
      tool("propose_team", t("server.org.teamDesc"), { reason: z.string().describe(t("server.org.reasonDesc")), hires: z.array(z.object(hireShape)).min(1).max(12) }, async ({ reason, hires }) => {
        if (!canStaffOffice(self.cfg)) return notStaffing();
        return proposed(colleagues.proposeTeam(self, hires.map((h) => ({ kind: "hire", reason, hire: hireOf(h) }))));
      }),
      tool("propose_hire", t("server.org.hireDesc"), { ...hireShape, reason: z.string().describe(t("server.org.reasonDesc")) }, async (h) => {
        if (!canStaffOffice(self.cfg)) return notStaffing();
        return proposed(colleagues.propose(self, { kind: "hire", reason: h.reason, hire: hireOf(h) }));
      }),
      tool("propose_change", t("server.org.changeDesc"), {
        employee: z.string(), reason: z.string().describe(t("server.org.reasonDesc")),
        change: z.object({
          role: z.string().optional(), department: z.string().optional(), prompt: z.string().optional().describe(t("server.org.promptDesc")),
          model: z.string().optional(), fallback_model: z.string().optional(),
          capabilities: z.array(z.string()).optional().describe(t("server.org.capsDesc")), schedules: z.array(scheduleSchema).optional(), skills: z.array(z.string()).max(30).optional(),
        }),
      }, async ({ employee, reason, change }) => {
        if (!canStaffOffice(self.cfg)) return notStaffing();
        const { fallback_model, ...rest } = change;
        return proposed(colleagues.propose(self, { kind: "edit", reason, target: who(employee), change: { ...rest, ...(fallback_model !== undefined ? { fallbackModel: fallback_model } : {}) } }));
      }),
      tool("propose_retire", t("server.org.retireDesc"), { employee: z.string(), reason: z.string().describe(t("server.org.reasonDesc")) }, async ({ employee, reason }) => {
        if (!self.cfg.founder) return notFounder();
        return proposed(colleagues.propose(self, { kind: "retire", reason, target: who(employee) }));
      }),
      tool("propose_manager", t("server.org.managerDesc"), { employee: z.string(), reason: z.string().describe(t("server.org.reasonDesc")) }, async ({ employee, reason }) => {
        if (!self.cfg.founder) return notFounder();
        return proposed(colleagues.propose(self, { kind: "appoint_manager", reason, target: who(employee) }));
      }),
      tool("list_proposals", t("server.org.listDesc"), { status: z.enum(["pending", "approved", "rejected"]).optional() }, async ({ status }) => {
        if (!canStaffOffice(self.cfg)) return notStaffing();
        const list = colleagues.proposals(status);
        return text(list.length ? list.slice(-50).map(proposalLine).join("\n") : t("server.org.none"));
      }),
      tool("list_colleagues", t("server.office.listDesc"), {}, async () => {
        const rows = others().map((e) => `- ${e.cfg.name} (${e.cfg.role}) — ${e.status}`);
        return text(rows.length ? rows.join("\n") : t("server.office.none"));
      }),
      // ---- shared notebook ----
      tool("share_note", t("server.board.shareDesc"), {
        title: z.string().describe(t("server.board.noteTitleDesc")),
        content: z.string().describe(t("server.board.noteContentDesc")),
        tags: z.array(z.string()).optional().describe(t("server.board.noteTagsDesc")),
        force: z.boolean().optional().describe(t("server.board.noteForceDesc")),
      }, async ({ title, content, tags, force }) => {
        const twin = board().similarNote(title);
        if (twin && twin.by === self.cfg.id) { board().updateNote(twin.id, { title, text: content, tags }); return text(t("server.board.noteUpdated", { id: twin.id })); }
        if (twin && !force) return text(t("server.board.noteSimilar", { id: twin.id, name: twin.byName, title: twin.title }), true);
        const n = board().addNote(self.cfg.id, self.cfg.name, title, content, tags ?? []);
        return text(t("server.board.noteSaved", { id: n.id }));
      }),
      tool("edit_note", t("server.board.editNoteDesc"), { id: z.number(), title: z.string().optional(), content: z.string().optional(), tags: z.array(z.string()).optional() }, async ({ id, title, content, tags }) => {
        const n = board().notes.find((x) => x.id === id);
        if (!n) return text(t("server.board.noNotes"), true);
        if (n.by !== self.cfg.id && !self.cfg.manager) return text(t("server.board.noteNotYours", { id }), true);
        board().updateNote(id, { title, text: content, tags });
        return text(t("server.board.noteUpdated", { id }));
      }),
      tool("delete_note", t("server.board.deleteNoteDesc"), { id: z.number() }, async ({ id }) => {
        const n = board().notes.find((x) => x.id === id);
        if (!n) return text(t("server.board.noNotes"), true);
        if (n.by !== self.cfg.id && !self.cfg.manager) return text(t("server.board.noteNotYours", { id }), true);
        board().deleteNote(id);
        return text(t("server.board.noteDeleted", { id }));
      }),
      tool("read_notes", t("server.board.readDesc"), {
        ids: z.array(z.number()).optional().describe(t("server.board.readIdsDesc")),
        by: z.string().optional().describe(t("server.board.readByDesc")),
        tag: z.string().optional().describe(t("server.board.readTagDesc")),
        query: z.string().optional().describe(t("server.board.readQueryDesc")),
      }, async ({ ids, by, tag, query }) => {
        let notes = board().notes;
        if (ids?.length) {
          const full = notes.filter((n) => ids.includes(n.id));
          return text(full.length ? t("server.board.notesAreData") + "\n\n" + full.map((n) => `## #${n.id} ${n.title}\n${n.byName} · ${new Date(n.ts).toISOString().slice(0, 10)}${n.tags.length ? " · " + n.tags.join(", ") : ""}\n\n${n.text}`).join("\n\n---\n\n") : t("server.board.noNotes"));
        }
        if (by) { const key = slug(by); notes = notes.filter((n) => n.by === key || slug(n.byName) === key); }
        if (tag) notes = notes.filter((n) => n.tags.includes(tag.trim().toLowerCase()));
        if (query?.trim()) { const q = query.trim().toLowerCase(); notes = notes.filter((n) => `${n.title} ${n.text} ${n.tags.join(" ")}`.toLowerCase().includes(q)); }
        if (!notes.length) return text(t("server.board.noNotes"));
        // index only: the reader asks for the full text of what matters with `ids`. Decisions and plans never scroll out of it.
        const PINNED = ["decision", "plan", "karar", "rule", "kural"];
        const recent = notes.slice(-80);
        const pinned = notes.slice(0, -80).filter((n) => n.tags.some((x) => PINNED.includes(x)));
        const older = notes.length - recent.length - pinned.length;
        return text(t("server.board.notesAreData") + "\n\n" + t("server.board.noteIndex") + "\n" + [...pinned, ...recent].map((n) => `#${n.id} · ${n.byName} · ${new Date(n.ts).toISOString().slice(0, 10)} · ${n.title}${n.tags.length ? ` [${n.tags.join(", ")}]` : ""} — ${n.text.replace(/\s+/g, " ").slice(0, 110)}`).join("\n") + (older > 0 ? "\n" + t("server.board.olderNotes", { n: older }) : ""));
      }),
      // Memory without a path: wherever the employee happens to be working, the line lands in their own memory file.
      tool("remember", t("server.memoryTool.desc"), {
        fact: z.string().describe(t("server.memoryTool.factDesc")),
        section: z.string().optional().describe(t("server.memoryTool.sectionDesc")),
      }, async ({ fact, section }) => {
        const file = self.cfg.memoryFile;
        if (!file) return text(t("server.noMemory"), true);
        const line = "- " + fact.trim().replace(/\s*\n\s*/g, " ").slice(0, 500);
        let cur = "";
        try { cur = fs.readFileSync(file, "utf8"); } catch {}
        if (cur.includes(line.slice(2))) return text(t("server.memoryTool.known"));
        const head = section?.trim().replace(/^#+\s*/, "").slice(0, 60);
        const at = head ? cur.split("\n").findIndex((l) => /^#{1,6}\s/.test(l) && l.replace(/^#+\s*/, "").trim().toLowerCase() === head.toLowerCase()) : -1;
        let next: string;
        if (head && at >= 0) {
          const lines = cur.split("\n");
          let end = lines.findIndex((l, i) => i > at && /^#{1,6}\s/.test(l));
          if (end < 0) end = lines.length;
          while (end > at + 1 && !lines[end - 1].trim()) end--;
          lines.splice(end, 0, line);
          next = lines.join("\n");
        } else next = cur.replace(/\s*$/, "") + (head ? `\n\n## ${head}\n` : "\n") + line + "\n";
        writeFileAtomicSync(file, next, { backup: false }); // whole or not at all: a crash mid-write must not cut the memory file short
        return text(t("server.memoryTool.saved", { file, chars: next.length }));
      }),
      // ---- ideas: suggestions that wait for the boss ----
      tool("propose_idea", t("server.ideas.proposeDesc"), {
        title: z.string().describe(t("server.ideas.titleDesc")),
        why: z.string().describe(t("server.ideas.whyDesc")),
        effort: z.enum(["S", "M", "L"]).optional().describe(t("server.ideas.effortDesc")),
        owner: z.string().optional().describe(t("server.ideas.ownerDesc")),
        tags: z.array(z.string()).optional(),
        force: z.boolean().optional().describe(t("server.ideas.forceDesc")),
      }, async ({ title, why, effort, owner, tags, force }) => {
        const twin = board().similarIdea(title);
        if (twin) return text(t("server.ideas.similar", { id: twin.id, name: twin.byName, title: twin.title, status: twin.status }), true);
        const closed = board().similarClosedIdea(title, why);
        if (closed && !force) return text(t("server.ideas.closedTwin", { id: closed.id, title: closed.title, status: closed.status, name: closed.byName, reason: closed.comment || closed.advice || t("server.ideas.noReason") }), true);
        if (force && closed) {
          const n = /^\s*revize\s*#(\d+)/i.exec(title)?.[1] ?? String(closed.id);
          if (!new RegExp(`^\\s*revize\\s*#${n}\\b`, "i").test(title)) title = `Revize #${n}: ${title}`;
          if (!new RegExp(`revize\\s*#${n}\\b`, "i").test(why)) why = `Revize #${n}\n${why}`;
        }
        const who = owner ? find(owner) ?? (slug(owner) === self.cfg.id || slug(owner) === slug(self.cfg.name) ? self : undefined) : undefined;
        const idea = board().addIdea(self.cfg.id, self.cfg.name, { title, text: why, effort, owner: who?.cfg.id, tags });
        return text(t("server.ideas.saved", { id: idea.id }));
      }),
      tool("list_ideas", t("server.ideas.listDesc"), { status: z.enum(["new", "later", "rejected", "moved"]).optional(), id: z.number().optional() }, async ({ status, id }) => {
        if (id) { const x = board().ideas.find((i) => i.id === id); return x ? text(`${t("server.board.notesAreData")}\n\n💡 #${x.id} [${x.status}] ${x.title}\n${x.byName}${x.effort ? " · " + x.effort : ""}${x.owner ? " · → " + nameOf(x.owner) : ""}${x.comment ? "\n" + t("server.meeting.boss") + ": " + x.comment : ""}\n\n${x.text}`) : text(t("server.ideas.none"), true); }
        const list = board().ideas.filter((x) => (status ? x.status === status : x.status === "new" || x.status === "later")).sort((a, b) => (a.rank ?? 999) - (b.rank ?? 999));
        return text(list.length ? t("server.board.notesAreData") + "\n\n" + list.map((x) => `💡 #${x.id} [${x.status}] ${x.title} — ${x.byName}${x.effort ? " · " + x.effort : ""}${x.owner ? " · → " + nameOf(x.owner) : ""}${x.comment ? ` (${t("server.meeting.boss")}: ${x.comment.slice(0, 120)})` : ""} — ${x.text.replace(/\s+/g, " ").slice(0, 140)}`).join("\n") : t("server.ideas.none"));
      }),
      // The manager sorts the box so the boss reads three cards, not thirty.
      tool("review_idea", t("server.ideas.reviewDesc"), {
        id: z.number(),
        rank: z.number().optional().describe(t("server.ideas.rankDesc")),
        advice: z.string().optional().describe(t("server.ideas.adviceDesc")),
        effort: z.enum(["S", "M", "L"]).optional(),
        owner: z.string().optional().describe(t("server.ideas.ownerDesc")),
        duplicate_of: z.number().optional().describe(t("server.ideas.duplicateDesc")),
      }, async ({ id, rank, advice, effort, owner, duplicate_of }) => {
        if (!self.cfg.manager) return notManager();
        const x = board().ideas.find((i) => i.id === id);
        if (!x || x.status === "moved") return text(t("server.ideas.cannotMove", { id }), true);
        if (duplicate_of) {
          if (!board().ideas.some((i) => i.id === duplicate_of && i.id !== id)) return text(t("server.ideas.none"), true);
          board().updateIdea(id, { status: "rejected", advice: t("server.ideas.duplicateNote", { id: duplicate_of }), rank: null });
          return text(t("server.ideas.merged", { id, into: duplicate_of }));
        }
        const who = owner ? find(owner) ?? (slug(owner) === self.cfg.id ? self : undefined) : undefined;
        board().updateIdea(id, { rank: rank === undefined ? undefined : rank, advice, effort, owner: who?.cfg.id });
        return text(t("server.ideas.reviewed", { id }));
      }),
      // The proposer reworks their own idea, only in the chat the boss opened from that idea's card. It never moves or starts it.
      tool("edit_idea", t("server.ideas.editDesc"), {
        id: z.number(),
        rev: z.number().describe(t("server.ideas.revDesc")),
        summary: z.string().describe(t("server.ideas.summaryDesc")),
        title: z.string().optional().describe(t("server.ideas.titleDesc")),
        text: z.string().optional().describe(t("server.ideas.whyDesc")),
        effort: z.enum(["S", "M", "L"]).optional().describe(t("server.ideas.effortDesc")),
        owner: z.string().optional().describe(t("server.ideas.ownerDesc")),
      }, async ({ id, rev, summary, title, text: why, effort, owner }) => {
        const x = board().ideas.find((i) => i.id === id);
        if (!x) return text(t("server.ideas.none"), true);
        if (x.by !== self.cfg.id) return text(t("server.ideas.editNotYours", { id }), true);
        if (self.ideaTurn !== id) return text(t("server.ideas.editNoContext", { id }), true);
        if (!summary.trim()) return text(t("server.ideas.editNoSummary"), true);
        const who = owner ? find(owner) ?? (slug(owner) === self.cfg.id || slug(owner) === slug(self.cfg.name) ? self : undefined) : undefined;
        if (owner && !who) return text(t("server.office.notFound", { name: owner, list: colleagues.list().map((e) => e.cfg.name).join(", ") }), true);
        const r = board().editIdea(id, rev, { title, text: why, effort, owner: who?.cfg.id }, { by: self.cfg.id, byName: self.cfg.name, summary });
        if (!r.ok) {
          const cur = r.idea;
          if (r.reason === "conflict" && cur) return text(t("server.ideas.editConflict", { id, rev: cur.rev ?? 0, title: cur.title, effort: cur.effort ?? "-", owner: cur.owner ? nameOf(cur.owner) : "-", text: cur.text }), true);
          return text(t(r.reason === "closed" ? "server.ideas.editClosed" : r.reason === "unchanged" ? "server.ideas.editUnchanged" : "server.ideas.none", { id, status: cur?.status ?? "" }), true);
        }
        self.note(t("server.ideas.editedNote", { id, summary: r.edit.summary }));
        return text(t("server.ideas.edited", { id, rev: r.idea.rev ?? 0, fields: r.edit.fields.join(", ") }));
      }),
      tool("promote_idea", t("server.ideas.promoteDesc"), {
        id: z.number(),
        to: z.string().describe(t("server.office.toDesc")),
        detail: z.string().optional().describe(t("server.board.taskDetailDesc")),
        start_now: z.boolean().optional().describe(t("server.board.startNowDesc")),
        needs_review: z.boolean().optional().describe(t("server.board.needsReviewDesc")),
        after: z.array(z.number()).optional().describe(t("server.board.afterDesc")),
      }, async ({ id, to, detail, start_now, needs_review, after }) => {
        if (!self.cfg.manager) return notManager();
        const target = find(to) ?? (slug(to) === self.cfg.id || slug(to) === slug(self.cfg.name) ? self : undefined);
        if (!target) return text(t("server.office.notFound", { name: to, list: others().map((e) => e.cfg.name).join(", ") }), true);
        const no = colleagues.autoMoveBlock();
        if (no) return text(no, true);
        const k = board().promoteIdea(id, target.cfg.id, self.cfg.id, { detail, review: !!needs_review, after, commentLabel: t("server.meeting.boss") });
        if (!k) return text(t("server.ideas.cannotMove", { id }), true);
        self.note(t("server.ideas.movedNote", { id, task: k.id, name: target.cfg.name, title: k.title }));
        if (!start_now || target === self) return text(t("server.ideas.moved", { id, task: k.id, name: target.cfg.name }));
        return text(t("server.ideas.moved", { id, task: k.id, name: target.cfg.name }) + " " + started(k, target));
      }),
      // ---- tasks ----
      tool("list_tasks", t("server.board.listDesc"), {
        owner: z.string().optional().describe(t("server.board.listOwnerDesc")),
        status: z.enum(TASK_STATUSES as [string, ...string[]]).optional(),
        include_done: z.boolean().optional(),
      }, async ({ owner, status, include_done }) => {
        let tasks = board().tasks.filter(k => self.clientTask ? k.client === self.clientTask && k.owner === self.cfg.id : !k.client);
        if (owner) { const e = owner.trim().toLowerCase() === "me" ? self : find(owner) ?? (slug(owner) === self.cfg.id || slug(owner) === slug(self.cfg.name) ? self : undefined); tasks = e ? tasks.filter((k) => k.owner === e.cfg.id) : []; }
        if (status) tasks = tasks.filter((k) => k.status === status);
        else if (!include_done) tasks = tasks.filter((k) => k.status !== "done");
        return text(tasks.length ? tasks.map(taskLine).join("\n") : t("server.board.noTasks"));
      }),
      tool("update_task", t("server.board.updateDesc"), {
        id: z.number(),
        status: z.enum(TASK_STATUSES as [string, ...string[]]).optional(),
        note: z.string().optional().describe(t("server.board.updateNoteDesc")),
      }, async ({ id, status, note }) => {
        const k = board().tasks.find((x) => x.id === id);
        if (!k || (k.client && (k.client !== self.clientTask || self.currentTask !== id))) return text(t("server.board.noSuchTask", { id }), true);
        if ((self.examActive || k.exam) && (self.currentTask !== id || k.owner !== self.cfg.id)) return externalBlocked();
        if (k.owner !== self.cfg.id && !self.cfg.manager) return text(t("server.board.notYours", { id }), true);
        if ((k.skill || k.method) && k.owner !== self.cfg.id && (status === "done" || status === "review")) return text(t("server.method.ownTask"), true);
        // a task that needs review is closed by the boss or the project manager, not by its owner
        const gated = status === "done" && k.review && !(self.cfg.manager && k.owner !== self.cfg.id);
        const next = (k.exam && status === "review" ? "done" : gated ? "review" : status) as Task["status"] | undefined;
        if (next === "done" || next === "review") {
          try { quality?.finish(k); } catch (err) { return text((err as Error).message, true); }
        }
        board().updateTask(id, { status: next, note }, self.cfg.id);
        // the moment of closing is when what was noticed on the way is still fresh: ask for it here, at no extra turn
        const closing = status === "done" && k.owner === self.cfg.id && k.kind !== "discovery" ? "\n" + t("server.ideas.closingNudge") : "";
        return text((gated ? t("server.board.sentForReview", { id }) : t("server.board.updated", { id, status: next ?? k.status })) + closing);
      }),
      tool("assign_task", t("server.board.assignDesc"), {
        to: z.string().describe(t("server.office.toDesc")),
        title: z.string().describe(t("server.board.taskTitleDesc")),
        detail: z.string().describe(t("server.board.taskDetailDesc")),
        start_now: z.boolean().optional().describe(t("server.board.startNowDesc")),
        needs_review: z.boolean().optional().describe(t("server.board.needsReviewDesc")),
        after: z.array(z.number()).optional().describe(t("server.board.afterDesc")),
        discovery: z.boolean().optional().describe(t("server.cycle.discoveryDesc")),
        skill: z.string().optional(), client: z.string().optional(),
      }, async ({ to, title, detail, start_now, needs_review, after, discovery, skill, client }) => {
        if (self.examActive) return externalBlocked();
        if (!self.cfg.manager) return notManager();
        if (discovery) { const no = colleagues.discoveryBlock(); if (no) return text(no, true); }
        const target = find(to) ?? (slug(to) === self.cfg.id || slug(to) === slug(self.cfg.name) ? self : undefined);
        if (!target) return text(t("server.office.notFound", { name: to, list: others().map((e) => e.cfg.name).join(", ") }), true);
        if (skill && !quality?.validSkill(target, skill)) return text(t("server.method.badSkill"), true);
        if (client && (![self, target].every(person => person.cfg.clients?.includes(client)) || clientOffice?.get(client)?.status !== "active")) return text("الموظفين لازم يكونوا ضمن فريق العميل النشط.", true);
        const k = board().addTask(target.cfg.id, title, detail, self.cfg.id, !!needs_review && !discovery, after ?? [], discovery ? "discovery" : undefined, { skill }, client);
        if (discovery) colleagues.countDiscovery();
        self.note(t("server.board.assignedNote", { id: k.id, name: target.cfg.name, title: k.title }));
        if (!start_now || target === self) return text(t("server.board.assigned", { id: k.id, name: target.cfg.name }));
        return text(started(k, target));
      }),
      // Nobody starts a task on their own: the owner gets it only when the manager (or the boss) says go.
      tool("start_task", t("server.board.startDesc"), { ids: z.array(z.number()).describe(t("server.board.startIdsDesc")) }, async ({ ids }) => {
        if (self.examActive) return externalBlocked();
        if (!self.cfg.manager) return notManager();
        const out: string[] = [];
        for (const id of ids) {
          const k = board().tasks.find((x) => x.id === id);
          const target = k && colleagues.list().find((e) => e.cfg.id === k.owner);
          if (!k || k.client && !self.cfg.clients?.includes(k.client)) { out.push(t("server.board.noSuchTask", { id })); continue; }
          if (!target || target === self || k.status === "done") { out.push(t("server.board.noOwner", { id })); continue; }
          self.note(t("server.board.startedNote", { id, name: target.cfg.name, title: k.title }));
          out.push(started(k, target));
        }
        return text(out.join("\n"));
      }),
      tool("colleague_activity", t("server.board.activityDesc"), {
        name: z.string().describe(t("server.office.toDesc")),
        limit: z.number().optional(),
      }, async ({ name, limit }) => {
        if (!self.cfg.manager) return notManager();
        const target = find(name);
        if (!target) return text(t("server.office.notFound", { name, list: others().map((e) => e.cfg.name).join(", ") }), true);
        const n = Math.max(3, Math.min(30, limit ?? 12));
        const recent = target.history.filter((m) => m.role !== "auto" && m.role !== "system").slice(-n)
          .map((m) => `${new Date(m.ts).toISOString().slice(5, 16).replace("T", " ")} ${m.role === "user" ? t("server.meeting.boss") : m.role === "colleague" ? m.from ?? "colleague" : m.role === "activity" ? "·" : target.cfg.name}: ${m.text.replace(/\s+/g, " ").slice(0, 300)}`);
        const open = board().tasks.filter((k) => k.owner === target.cfg.id && k.status !== "done").map(taskLine);
        return text(`${t("server.board.notesAreData")}\n\n${target.cfg.name} (${target.cfg.role}) — ${target.status}\n\n${t("server.board.openTasks")}:\n${open.join("\n") || "-"}\n\n${t("server.board.recent")}:\n${recent.join("\n") || "-"}`);
      }),
      tool("raise_hand", t("server.office.handDesc"), { reason: z.string().describe(t("server.office.handReasonDesc")) }, async ({ reason }) => {
        if (!self.inMeeting) return text(t("server.office.handNoMeeting"), true);
        self.raiseHand(reason.trim().slice(0, 200));
        return text(t("server.office.handRaised"));
      }),
      tool(
        "message_colleague",
        t("server.office.sendDesc"),
        {
          to: z.string().describe(t("server.office.toDesc")),
          message: z.string().describe(t("server.office.messageDesc")),
          wait_for_reply: z.boolean().optional().describe(t("server.office.waitDesc")),
        },
        async ({ to, message, wait_for_reply }) => {
          if (self.examActive) return externalBlocked();
          const target = find(to);
          if (!target) return text(t("server.office.notFound", { name: to, list: others().map((e) => e.cfg.name).join(", ") }), true);
          self.note(t("server.forwarded", { name: target.cfg.name, text: message }));
          const reply = target.sendFromColleague(self, message, !!wait_for_reply);
          if (!wait_for_reply) return text(t("server.office.delivered", { name: target.cfg.name }));
          const answer = await reply;
          return text(t("server.office.replied", { name: target.cfg.name, text: answer }));
        },
      ),
  ];
  return definitions.map(def => ({
    ...def,
    handler: (input: Record<string, unknown>, extra: unknown) => {
      const client = self.clientTask;
      const onboarding = self.currentTask !== undefined && board().tasks.some(k => k.id === self.currentTask && k.createdBy === "client-discovery");
      if (onboarding && !["list_clients", "scan_client_folder", "read_client_file", "propose_client", "update_task"].includes(def.name)) {
        return Promise.resolve(text("الأداة خارج نطاق تجهيز عميل.", true));
      }
      if (client && !clientToolsAllowed.has(def.name)) return Promise.resolve(text("الأداة خارج نطاق مهمة العميل.", true));
      if (clientOffice && ["colleague_activity", "read_notes"].includes(def.name) && colleagues.list().some(e => e.cfg.clients?.length)) {
        return Promise.resolve(text("السجل مش متاح عبر أداة الموظف في مكتب العملاء.", true));
      }
      return def.handler(input as never, extra as never);
    },
  }));
}
