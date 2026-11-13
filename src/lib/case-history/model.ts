import "server-only";
import { askModel, modelRoute } from "../note-agent/answer";

// The model call of the case history: the shared call of src/lib/note-agent/answer.ts (askModel), 40 s at most.

export const historyUse = { calls: 0, failures: 0 };
export const modelAvailable = () => modelRoute() !== null;

/** One call. Null when the route is absent, slow or refused. */
export async function askText(system: string, prompt: string, maxTokens = 600): Promise<string | null> {
  if (!modelRoute()) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 40000);
  try {
    const text = await askModel(system, prompt, controller.signal, { maxTokens, caller: "orbox-case-history" });
    historyUse.calls += 1;
    return text || null;
  } catch {
    historyUse.failures += 1;
    return null;
  } finally {
    clearTimeout(timer);
  }
}
