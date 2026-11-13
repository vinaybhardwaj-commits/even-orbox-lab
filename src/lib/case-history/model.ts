import "server-only";
import { modelRoute } from "../note-agent/answer";

// The model call of the case history. It uses the same route as src/lib/note-agent/answer.ts (modelRoute: LLM_POOL_URL and its token file, else the AI gateway).
// answer.ts does not export its call (askModel); this is the same request in text mode. Request: export askModel there and delete this file's body.

let token: Promise<string> | null = null;
async function key() {
  token ??= (async () => {
    const direct = process.env.LLM_POOL_TOKEN?.trim();
    if (direct) return direct;
    const { readFile } = await import("node:fs/promises");
    return (await readFile(process.env.LLM_POOL_TOKEN_FILE!.trim(), "utf8")).trim();
  })();
  return token;
}

export const historyUse = { calls: 0, inTokens: 0, outTokens: 0, failures: 0 };
export const modelAvailable = () => modelRoute() !== null;

/** One call, 40 s at most. Null when the route is absent, slow or refused. */
export async function askText(system: string, prompt: string, maxTokens = 600): Promise<string | null> {
  const route = modelRoute();
  if (!route) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 40000);
  try {
    if (route === "pool") {
      const base = process.env.LLM_POOL_URL!.trim().replace(/\/+$/, "");
      const response = await fetch(`${base}/chat/completions`, {
        method: "POST",
        signal: controller.signal,
        headers: { "content-type": "application/json", authorization: `Bearer ${await key()}`, "x-llm-pool-caller": "orbox-case-history" },
        body: JSON.stringify({ model: process.env.NOTE_ANSWER_MODEL?.trim() || "sonnet", max_tokens: maxTokens, messages: [{ role: "system", content: system }, { role: "user", content: prompt }] }),
      });
      if (!response.ok) throw new Error(`model route ${response.status}`);
      const data = (await response.json()) as { choices?: { message?: { content?: string } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
      historyUse.calls += 1;
      historyUse.inTokens += data.usage?.prompt_tokens ?? 0;
      historyUse.outTokens += data.usage?.completion_tokens ?? 0;
      return data.choices?.[0]?.message?.content ?? null;
    }
    const { generateText } = await import("ai");
    const result = await generateText({ model: process.env.NOTE_ANSWER_MODEL?.trim() || "openai/gpt-5.6-sol-fast", system, prompt, abortSignal: controller.signal, maxOutputTokens: maxTokens });
    historyUse.calls += 1;
    return result.text;
  } catch {
    historyUse.failures += 1;
    return null;
  } finally {
    clearTimeout(timer);
  }
}
