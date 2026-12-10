import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import type { Task } from "./board.js";
import { CHAT_IMAGE_MAX, imageMediaType } from "./chat-images.js";
import { runCodexTurn } from "./codex.js";
import { runGeminiTurn } from "./gemini.js";
import { scoreCheck, type SelfCheck } from "./method.js";
import { AUTH_ERROR, engineOf, geminiKey, openrouterCostOf, openrouterEnv, openrouterSlug } from "./providers.js";
import { t } from "./runtime.js";
import type { OfficeSkill } from "./skills-lib.js";
import { costOf } from "./prices.js";
import { modelUsageDelta, usageSnapshot, type ModelTokens, type Tokens } from "./model-usage.js";

interface Artifact { bytes: Buffer; rel: string; hash: string; text?: string }
class CheckUnavailable extends Error {}

function checkAuth(message: string | undefined, model: string) {
  if (message && (AUTH_ERROR.test(message) || /not logged in|please run \/login/i.test(message))) throw new CheckUnavailable(t("server.method.checkAuth", { model }));
}

function results(text: string): SelfCheck["results"] | undefined {
  try {
    const rows = JSON.parse(text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1"));
    if (!Array.isArray(rows) || rows.length > 250 || !rows.every(x => x && Number.isSafeInteger(x.n) && typeof x.pass === "boolean" && typeof x.note === "string")) return;
    return rows.map(x => ({ n: x.n, pass: x.pass, note: x.note.slice(0, 350) }));
  } catch { return; }
}

export async function selfCheck(task: Task, skill: OfficeSkill, artifact: Artifact, model: string | undefined, instructions: string, spend?: (cost: number, tokens?: Tokens, models?: ModelTokens[]) => void): Promise<SelfCheck> {
  const image = artifact.bytes.length <= CHAT_IMAGE_MAX ? imageMediaType(artifact.bytes) : undefined;
  const prompt = `${t("server.method.checkPrompt")}\n${JSON.stringify({ brief: task.detail, clarifications: task.method?.brief, criteria: skill.criteria, deliverable: artifact.text })}`;
  const engine = engineOf(model), system = `${instructions}\n\n${t("server.method.checkPrompt")}`;
  const modelName = model || engine;
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pixel-self-check-"));
  let parsed: SelfCheck["results"] | undefined;
  try {
    let images: string[] | undefined;
    if (image) {
      const file = path.join(cwd, `deliverable.${image.split("/")[1]}`);
      fs.writeFileSync(file, artifact.bytes, { mode: 0o600 });
      images = [file];
    }
    if (image || (artifact.text !== undefined && artifact.text.length <= 120_000)) for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 75_000);
      let answer = "";
      try {
        if (engine === "codex") {
          const run = runCodexTurn({ cwd, prompt, model: model!, instructions: system, sandbox: "read-only", offlineTools: true, textOnly: true, images, persist: false }, {
            onThread() {}, onItemStarted() {}, onItem(item) { if (item.type === "agent_message") answer += item.text; },
          });
          controller.signal.addEventListener("abort", run.kill, { once: true });
          const result = await run.done;
          const tokens = { input: result.inputTokens, output: result.outputTokens, cached: result.cachedTokens };
          if (tokens.input || tokens.output) spend?.(costOf("codex", model!, tokens), tokens);
          if (!result.ok) { checkAuth(result.error, modelName); continue; }
        } else if (engine === "gemini") {
          const apiKey = geminiKey();
          if (!apiKey) throw new CheckUnavailable(t("server.method.checkAuth", { model: modelName }));
          const run = runGeminiTurn({ cwd, prompt: `${system}\n\n${prompt}`, model: model!, apiKey, approval: "plan", images, offlineTools: "none", settingsFile: path.join(cwd, "settings.json") }, {
            onSession() {}, onText(chunk) { answer += chunk; }, onTool() {}, onWarning() {},
          });
          controller.signal.addEventListener("abort", run.kill, { once: true });
          const result = await run.done;
          const tokens = { input: result.inputTokens, output: result.outputTokens, cached: result.cachedTokens };
          if (tokens.input || tokens.output) spend?.(costOf("gemini", model!, tokens), tokens);
          if (!result.ok) { checkAuth(result.error, modelName); continue; }
        } else {
          const messages = async function* (): AsyncIterable<SDKUserMessage> {
            yield { type: "user", parent_tool_use_id: null, message: { role: "user", content: image ? [
              { type: "image", source: { type: "base64", media_type: image, data: artifact.bytes.toString("base64") } }, { type: "text", text: prompt },
            ] : prompt } };
          };
          const routed = engine === "openrouter";
          for await (const m of query({ prompt: messages(), options: { cwd, systemPrompt: system, model: routed ? openrouterSlug(model!) : model,
            ...(routed ? { env: { ...process.env, ...openrouterEnv(model!) } } : {}), abortController: controller, settingSources: [], strictMcpConfig: true,
            tools: [], maxTurns: 1, persistSession: false,
          } })) if (m.type === "result") {
            const models = modelUsageDelta(usageSnapshot(m.modelUsage));
            const cost = routed ? openrouterCostOf(m.modelUsage, openrouterSlug(model!)) : m.total_cost_usd;
            if (routed) for (const entry of models) if (!entry.model.startsWith("openrouter:")) entry.model = `openrouter:${entry.model}`;
            if (cost > 0 || models.length) spend?.(cost, undefined, models);
            if (m.subtype === "success" && !m.is_error) answer = m.result;
            else checkAuth(m.subtype === "success" ? m.result : m.errors.join(" "), modelName);
          }
        }
        parsed = results(answer);
      } catch (err) {
        if (err instanceof CheckUnavailable) throw err;
        checkAuth((err as Error).message, modelName);
      }
      finally { clearTimeout(timer); }
    }
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
  const checked = parsed ?? skill.criteria.map(c => ({ n: c.n, pass: false, note: t("server.method.unreadable") }));
  const scored = scoreCheck(skill.criteria, checked, skill.pass);
  return { ts: Date.now(), results: checked, score: scored.score, passed: scored.passed, missing: scored.missing, outputHash: artifact.hash, skillHash: skill.hash };
}
