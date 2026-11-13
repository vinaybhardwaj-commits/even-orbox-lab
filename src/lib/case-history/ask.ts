import "server-only";
import { ANSWER_SYSTEM, SUMMARY_SYSTEM, listing, parseJson, validateAnswer, validateSummary, type Numbered, type SummaryParts } from "./grounding";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

const storeDir = () => process.env.ORBOX_HISTORY_STORE_DIR?.trim() || join(tmpdir(), "orbox-history-store");

/**
 * The summary from numbered facts, in three parts. Held by the hash of the facts, so the same facts never ask the model twice.
 * Null when the model fails or its text breaks a rule: the surface then builds the same three parts by rule.
 */
export async function summariseFacts(facts: Numbered[]): Promise<SummaryParts | null> {
  const given = clip(facts, 60);
  if (!given.length) return null;
  const file = join(storeDir(), `${createHash("sha256").update(listing(given)).digest("hex").slice(0, 24)}.json`);
  try {
    const held = JSON.parse(await readFile(file, "utf8")) as { parts?: SummaryParts };
    if (held.parts && typeof held.parts === "object") return held.parts;
  } catch { /* not held */ }
  // An empty reply happens now and then; one more try. A text that broke a rule is asked for again with the rule it broke.
  const prompt = `Facts:\n${listing(given)}`;
  let raw = await askText(SUMMARY_SYSTEM, prompt, 3000);
  if (!raw?.trim()) raw = await askText(SUMMARY_SYSTEM, prompt, 3000);
  if (raw === null) return null;
  if (process.env.HISTORY_DEBUG === "1") console.error("history summary raw:", JSON.stringify({ facts: given.map((f) => f.text), raw }).slice(0, 3000));
  let verdict = validateSummary(raw, given);
  if (!verdict.ok) {
    if (process.env.HISTORY_DEBUG === "1") console.error("history summary refused:", verdict.reason);
    const again = await askText(SUMMARY_SYSTEM, `${prompt}\n\nYour last text broke a rule (${verdict.reason}). Write the three lines again. At most two short sentences on each line.`, 3000);
    if (again?.trim()) verdict = validateSummary(again, given);
  }
  if (!verdict.ok) return null;
  try { await mkdir(storeDir(), { recursive: true }); await writeFile(file, JSON.stringify({ parts: verdict.parts })); } catch { /* the summary is still returned */ }
  return verdict.parts;
}
