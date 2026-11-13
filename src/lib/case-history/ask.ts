import "server-only";
import { ANSWER_SYSTEM, SUMMARY_SYSTEM, listing, parseJson, validateAnswer, validateSummary, type Numbered } from "./grounding";
import { askText } from "./model";

export type HistoryAnswer = { status: "answer"; answer: string; sources: number[] } | { status: "none" } | { status: "unavailable" };

const clip = (items: Numbered[], max: number) => items.slice(0, max).map((item) => ({ n: Number(item.n), text: String(item.text).slice(0, 600) }));

/** A question no route answered: the model reads the numbered sources. Unavailable when the model fails or its answer breaks a rule. */
export async function answerFromSources(question: string, sources: Numbered[]): Promise<HistoryAnswer> {
  const given = clip(sources, 16);
  if (!given.length) return { status: "none" };
  const raw = await askText(ANSWER_SYSTEM, `Question: ${question.slice(0, 500)}\n\nSources:\n${listing(given)}`, 1000);
  if (raw === null) return { status: "unavailable" };
  const verdict = validateAnswer(parseJson(raw), given);
  if (!verdict.ok && process.env.HISTORY_DEBUG === "1") console.error("history answer refused:", verdict.reason);
  if (verdict.ok) return { status: "answer", answer: verdict.answer, sources: verdict.cited };
  return verdict.none ? { status: "none" } : { status: "unavailable" };
}

/** The summary from numbered facts. Null when the model fails or its text breaks a rule: the facts then show alone. */
export async function summariseFacts(facts: Numbered[]): Promise<string | null> {
  const given = clip(facts, 60);
  if (!given.length) return null;
  // An empty reply happens now and then; one more try.
  let raw = await askText(SUMMARY_SYSTEM, `Facts:\n${listing(given)}`, 3000);
  if (!raw?.trim()) raw = await askText(SUMMARY_SYSTEM, `Facts:\n${listing(given)}`, 3000);
  if (raw === null) return null;
  const verdict = validateSummary(raw, given);
  if (!verdict.ok && process.env.HISTORY_DEBUG === "1") console.error("history summary refused:", verdict.reason);
  return verdict.ok ? verdict.text : null;
}
