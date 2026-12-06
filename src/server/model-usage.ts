import type { ModelUsage, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";

export interface Tokens { input: number; output: number; cached?: number }
export interface ModelTokens { model: string; tokens: Tokens }
export type ModelUsageSnapshot = Record<string, Tokens>;

// Cache reads and writes are part of input. Cached is a subset of input, so it is never added to the total again.
export function usageSnapshot(usage: Record<string, ModelUsage> | undefined): ModelUsageSnapshot {
  return Object.fromEntries(Object.entries(usage ?? {}).map(([model, u]) => [model, {
    input: (u.inputTokens || 0) + (u.cacheReadInputTokens || 0) + (u.cacheCreationInputTokens || 0),
    output: u.outputTokens || 0,
    cached: u.cacheReadInputTokens || 0,
  }]));
}

export function modelUsageDelta(after: ModelUsageSnapshot, before?: ModelUsageSnapshot): ModelTokens[] {
  const result: ModelTokens[] = [];
  for (const [model, current] of Object.entries(after)) {
    const prior = before && Object.hasOwn(before, model) ? before[model] : undefined;
    const reset = !prior || current.input < prior.input || current.output < prior.output;
    const tokens = reset ? current : {
      input: current.input - prior.input, output: current.output - prior.output,
      cached: Math.max(0, (current.cached ?? 0) - (prior.cached ?? 0)),
    };
    if (tokens.input || tokens.output) result.push({ model, tokens });
  }
  return result;
}

// Older resumed conversations have no baseline for their cumulative totals. The SDK also exposes the current main turn.
export function mainModelUsage(model: string, usage: SDKResultMessage["usage"]): ModelTokens[] {
  if (!usage) return [];
  const cached = usage.cache_read_input_tokens ?? 0;
  const input = (usage.input_tokens ?? 0) + cached + (usage.cache_creation_input_tokens ?? 0);
  const output = usage.output_tokens ?? 0;
  return input || output ? [{ model, tokens: { input, output, cached } }] : [];
}
