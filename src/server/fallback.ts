import type { Quota, Window } from "./quota.js";
import { engineOf, type Engine } from "./providers.js";
import { isTransient } from "./retry.js";

// When a board task's engine says the plan's usage limit is used up, the task either moves to the employee's other model
// (Claude ↔ Codex by default) or waits for the earliest reset. Pure: the caller brings the quota and the clock.

export const MAX_SWITCHES = 2; // per task; after that the task waits instead of ping-ponging between engines
export const UNKNOWN_RESET_WAIT_MS = 30 * 60e3; // both out and no reset time known

export type FallbackDecision = { kind: "switch"; model: string } | { kind: "wait"; until: number };

const USAGE_LIMIT = /hit your (usage )?limit|usage limit|limit will reset|(hour|weekly|session|opus|sonnet) limit reached/i;

export function isUsageLimit(detail: string | undefined): boolean {
  if (!detail || isTransient(detail)) return false;
  return USAGE_LIMIT.test(detail);
}

// The fallback of an employee that names none: the first active model of the other engine (Claude ↔ Codex).
export function defaultFallback(primary: string, models: Array<{ id: string; provider: string }>): string | undefined {
  const engine = engineOf(primary);
  const other = engine === "claude" ? "codex" : engine === "codex" ? "claude" : undefined;
  return other ? models.find((m) => m.provider === other)?.id : undefined;
}

const windowsOf = (engine: Engine, quota: Quota): Array<Window | null> =>
  engine === "claude" ? [quota.claude?.fiveHour ?? null, quota.claude?.week ?? null]
  : engine === "codex" ? [quota.codex?.primary ?? null, quota.codex?.secondary ?? null]
  : [];

const full = (w: Window | null, now: number): w is Window => !!w && w.pct >= 100 && w.resetsAt > now;

export function engineExhausted(engine: Engine, quota: Quota, now: number): boolean {
  return windowsOf(engine, quota).some((w) => full(w, now));
}

// When an exhausted engine is usable again (the latest reset of its full windows); undefined when it is not exhausted.
function freeAt(engine: Engine, quota: Quota, now: number): number | undefined {
  const resets = windowsOf(engine, quota).filter((w) => full(w, now)).map((w) => w.resetsAt);
  return resets.length ? Math.max(...resets) : undefined;
}

export function decideFallback(i: { current: string; primary: string; fallback?: string; quota: Quota; now: number; switches: number }): FallbackDecision {
  const other = i.current === i.primary ? i.fallback : i.primary;
  if (i.switches < MAX_SWITCHES && other && !engineExhausted(engineOf(other), i.quota, i.now)) return { kind: "switch", model: other };
  // an engine is usable again once all its full windows reset; wait for the first of the task's engines that gets there
  const frees = [...new Set([i.current, other].filter((m): m is string => m !== undefined).map((m) => engineOf(m)))]
    .map((e) => freeAt(e, i.quota, i.now)).filter((x): x is number => x !== undefined);
  return { kind: "wait", until: frees.length ? Math.min(...frees) : i.now + UNKNOWN_RESET_WAIT_MS };
}
