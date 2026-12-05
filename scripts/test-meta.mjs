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
console.log("meta ok");
