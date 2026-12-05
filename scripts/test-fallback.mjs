// Plan usage limits: which errors are a used-up plan, and whether a task switches to the other model or waits.
// Runs against dist/ (npm run build). Nothing real is called.
import assert from "node:assert/strict";
import path from "node:path";

const dist = path.resolve(import.meta.dirname, "..", "dist", "server");
const { isUsageLimit, decideFallback } = await import(path.join(dist, "fallback.js"));

// usage limit vs other errors
for (const s of ["You've hit your limit · resets 5pm", "You've hit your usage limit. Try again in 3 hours.", "Claude usage limit reached. Your limit will reset at 5pm"])
  assert.equal(isUsageLimit(s), true, s);
for (const s of ["exceeded retry limit, last status: 429 Too Many Requests", "401 Unauthorized", "prompt is too long", undefined])
  assert.equal(isUsageLimit(s), false, String(s));

const now = Date.parse("2026-12-05T10:00:00Z"), H = 3600e3;
const q = (claudePct, claudeReset, codexPct, codexReset) => ({
  claude: { fiveHour: { pct: claudePct, resetsAt: claudeReset }, week: null, updated: now },
  codex: { primary: { pct: codexPct, resetsAt: codexReset }, secondary: null, updated: now } });

// Claude out, Codex free -> switch to the fallback model
assert.deepEqual(decideFallback({ current: "claude-opus-5-5", primary: "claude-opus-5-5", fallback: "gpt-5.5-codex", quota: q(100, now + 2*H, 40, now + 3*H), now, switches: 0 }),
  { kind: "switch", model: "gpt-5.5-codex" });
// running on the fallback and it runs out while Claude has reset -> back to primary
assert.deepEqual(decideFallback({ current: "gpt-5.5-codex", primary: "claude-opus-5-5", fallback: "gpt-5.5-codex", quota: q(10, now - H, 100, now + 3*H), now, switches: 1 }),
  { kind: "switch", model: "claude-opus-5-5" });
// both out -> wait for the earliest future reset
assert.deepEqual(decideFallback({ current: "claude-opus-5-5", primary: "claude-opus-5-5", fallback: "gpt-5.5-codex", quota: q(100, now + 2*H, 100, now + 1*H), now, switches: 0 }),
  { kind: "wait", until: now + 1*H });
// Review Focus 1: both out, no reset known -> fixed 30 min
assert.deepEqual(decideFallback({ current: "claude-opus-5-5", primary: "claude-opus-5-5", fallback: "gpt-5.5-codex", quota: { claude: null, codex: null }, now, switches: 0 }),
  { kind: "switch", model: "gpt-5.5-codex" }); // unknown quota counts as available
assert.deepEqual(decideFallback({ current: "gpt-5.5-codex", primary: "claude-opus-5-5", fallback: "gpt-5.5-codex", quota: { claude: null, codex: null }, now, switches: 1 }).kind, "switch");
assert.deepEqual(decideFallback({ current: "claude-opus-5-5", primary: "claude-opus-5-5", fallback: undefined, quota: { claude: null, codex: null }, now, switches: 0 }),
  { kind: "wait", until: now + 30*60e3 });
// Review Focus 2: switch cap -> wait, never a third switch
assert.equal(decideFallback({ current: "claude-opus-5-5", primary: "claude-opus-5-5", fallback: "gpt-5.5-codex", quota: q(100, now + 2*H, 0, now), now, switches: 2 }).kind, "wait");
console.log("fallback ok");
