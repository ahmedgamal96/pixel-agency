// A real office server for tests: a scratch home, employees on a fake `codex` (nothing real is called), and helpers to call the
// REST API and an employee's office tools over MCP (the fake codex writes the office-tools address it was given into its cwd).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// employees: { id: "extra frontmatter lines" }; files: { "relative/path": content } written into the home before start
export async function startOffice({ employees, config = {}, files = {}, env = {} }) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "po-office-"));
  const bin = path.join(home, "bin"), cwd = path.join(home, "office");
  fs.mkdirSync(bin); fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(bin, "codex"), `#!/usr/bin/env node
if (process.argv[2] === "--version") { console.log("codex-cli test"); process.exit(0); }
if (process.argv[2] === "login") { console.log("Logged in for test"); process.exit(0); }
if (process.argv[2] === "debug") {
  console.log(JSON.stringify({ models: ["gpt-5", "gpt-5-mini"].map(slug => ({ slug, visibility: "list" })) }));
  process.exit(0);
}
const a = process.argv.slice(2), i = a.findIndex((x) => x.startsWith("mcp_servers.office.url="));
if (i >= 0) require("fs").writeFileSync(require("path").join(process.cwd(), "mcp.url"), JSON.parse(a[i].slice("mcp_servers.office.url=".length)));
process.stdin.resume(); process.stdin.on("end", () => {
  for (const l of [{ type: "thread.started", thread_id: "th-1" }, { type: "item.completed", item: { type: "agent_message", text: "ok" } }, { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }]) console.log(JSON.stringify(l));
});
`, { mode: 0o755 });
  const work = {};
  for (const [id, extra] of Object.entries(employees)) {
    work[id] = path.join(home, "work", id);
    fs.mkdirSync(work[id], { recursive: true });
    fs.mkdirSync(path.join(home, "employees", id), { recursive: true });
    fs.writeFileSync(path.join(home, "employees", id, "agent.md"), `---\nname: ${id.toUpperCase()}\nrole: r-${id}\ncolor: #fff\nmodel: gpt-5\ncwd: ${work[id]}\n${extra}---\nTest.\n`);
  }
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ cwd, ...config }));
  const approvalKey = randomBytes(32).toString("hex");
  for (const [rel, body] of Object.entries({ "approvals/main.key": approvalKey, ...files })) { fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true }); fs.writeFileSync(path.join(home, rel), body, { mode: 0o600 }); }

  const port = 4900 + Math.floor(Math.random() * 90);
  const child = spawn(process.execPath, [path.resolve(import.meta.dirname, "..", "bin", "pixel-office.js"), "--global", "--no-open", "--port", String(port)], {
    env: { ...process.env, PIXEL_OFFICE_HOME: home, PIXEL_OFFICE_SAMPLES: "0", CODEX_HOME: path.join(home, ".codex"), PATH: `${bin}${path.delimiter}${process.env.PATH}`, ...env },
    stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stdout.on("data", (x) => { log += x; }); child.stderr.on("data", (x) => { log += x; });
  const api = `http://127.0.0.1:${port}/api`;
  let up = false;
  for (let i = 0; i < 40 && !up; i++) { await sleep(300); try { up = (await fetch(`${api}/options`)).ok; } catch {} }
  if (!up) { child.kill(); throw new Error("server did not answer\n" + log); }
  const office = (await (await fetch(`${api}/options`)).json()).offices[0].id;
  const O = `${api}/offices/${office}`;
  const approvalHeaders = { authorization: `Bearer ${approvalKey}` };
  const req = (method) => (p, body) => fetch(O + p, { method, headers: { "content-type": "application/json", ...(p.startsWith("/actions") || (method === "POST" && p.startsWith("/org/")) ? approvalHeaders : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const get = async (p) => (await req("GET")(p)).json();
  // a board task started for the employee gives it a turn, and so its office-tools address
  const urls = {};
  const urlOf = async (id) => {
    if (urls[id]) return urls[id];
    const k = await (await req("POST")("/board/tasks", { owner: id, title: `warm up ${id}` })).json();
    await req("POST")(`/board/tasks/${k.id}/start`);
    for (let i = 0; i < 50; i++) { const f = path.join(work[id], "mcp.url");
      if (fs.existsSync(f)) return (urls[id] = fs.readFileSync(f, "utf8"));
      const confined = path.join(home, "data", "client-work", id);
      for (const dir of fs.existsSync(confined) ? fs.readdirSync(confined) : []) {
        const candidate = path.join(confined, dir, "mcp.url");
        if (fs.existsSync(candidate)) return (urls[id] = fs.readFileSync(candidate, "utf8"));
      }
      await sleep(100); }
    throw new Error("no office-tools address\n" + log);
  };
  let rpc = 0;
  const call = async (id, name, args) => {
    const r = await fetch(await urlOf(id), { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++rpc, method: "tools/call", params: { name, arguments: args } }) });
    const raw = await r.text();
    const msg = raw.trim().startsWith("{") ? JSON.parse(raw) : JSON.parse(raw.split("\n").filter((l) => l.startsWith("data:")).pop().slice(5));
    if (msg.error) throw new Error(JSON.stringify(msg.error));
    return { isError: !!msg.result.isError, text: msg.result.content.map((c) => c.text).join("\n") };
  };
  const stop = async () => { try { await fetch(`${api}/shutdown`, { method: "POST" }); await sleep(1500); } catch {} child.kill(); fs.rmSync(home, { recursive: true, force: true }); };
  return { home, cwd, O, api, get, post: req("POST"), put: req("PUT"), approvalHeaders, call, urlOf, stop, log: () => log, kill: () => child.kill() };
}
