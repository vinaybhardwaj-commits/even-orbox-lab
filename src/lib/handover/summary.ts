import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as answer from "@/lib/note-agent/answer";
import { checkedSentences, isSummaryText, SUMMARY_CODE, SUMMARY_RULES } from "@/lib/summary-rules";

// The role summary: at most five sentences, written by the model from the zone facts. Every figure in it must be a figure of the facts.

export type Reader = "anaesthetist" | "intensivist";
export const READERS: Reader[] = ["anaesthetist", "intensivist"];
export const MAX_SENTENCES = 5;

/** The default store is per build: another version of the code or of the rules never reads it. */
export const storeDir = () => process.env.ORBOX_HANDOVER_STORE_DIR?.trim() || join(tmpdir(), `orbox-handover-store-${SUMMARY_CODE}-r${SUMMARY_RULES}`);

const SAFE = /^[A-Za-z0-9._-]{1,80}$/;
/** The summary is held by the hash of the facts it is written from: the same facts give the same text, other facts never reuse it. */
export const factsDigest = (facts: unknown) => createHash("sha256").update(JSON.stringify(facts)).digest("hex").slice(0, 24);
export const cacheKey = (caseId: string, reader: Reader, facts: unknown) => `${caseId}.${reader}.${factsDigest(facts)}`;

/** The sentences of the model text that pass: one to five, words only, short, active, no hedge word, every figure one of the facts' figures, no zero. */
export const checkSummary = (raw: string, facts: unknown): string[] => checkedSentences(raw, JSON.stringify(facts), MAX_SENTENCES);

const SYSTEM = [
  "You write a handover summary for one doctor from a JSON of facts about one operation, as of one moment.",
  "Write at most five sentences, plain words, active voice (the doer is the subject), at most 20 words each. One fact per sentence.",
  "Use only facts in the JSON. State every figure with its unit and time exactly as the JSON gives it. Times are clock times such as 19:22, written as given. Never add a figure, a name or a diagnosis, and never write zero.",
  "Write the lowest pressure as: Lowest MAP (5-minute median) 64.5 mmHg at 19:22. Write the chance of unplanned ICU admission in its own sentence, never in a sentence with the Surgical Apgar Score.",
  "Write Ventilator rate and heart rate in full, never rate alone and never HR. Write a drug dose exactly as the facts give it: add no unit and drop none. Call the ventilator values after the patient left the machine Last machine ventilation.",
  "Never write: may, might, possibly, consider, appears, suggests. Skip a fact the JSON does not hold. Never write zero for a missing value.",
  "Reader anaesthetist: lead with airway, ventilation, pressure and what was given. Reader intensivist: lead with what the patient needs in the ICU in the first hour.",
  "When the facts hold order_of_sentences, write in that order and state no ventilator value.",
  "Output the sentences only, as plain text.",
].join(" ");

async function ask(prompt: string, signal: AbortSignal): Promise<string | null> {
  if (answer.modelRoute() === null) return null;
  try {
    return await answer.askModel(SYSTEM, prompt, signal, { maxTokens: 2500, caller: "orbox-handover-summary" });
  } catch (error) {
    if (process.env.HANDOVER_DEBUG === "1") console.error("handover summary: model call failed", String(error));
    return null;
  }
}

/** The summary sentences for (case, reader, facts): from the folder when held, else from the model. Empty when there is no model or it fails. */
export async function summaryFor(caseId: string, reader: Reader, facts: unknown): Promise<string[]> {
  if (!SAFE.test(caseId)) return [];
  const dir = storeDir();
  const key = cacheKey(caseId, reader, facts);
  const file = join(dir, `${key}.json`);
  try {
    const held = JSON.parse(await readFile(file, "utf8")) as { sentences?: unknown; code?: unknown; rules?: unknown };
    // A stored summary counts only when this code and these rules wrote it, and it is words.
    if (held.code === SUMMARY_CODE && held.rules === SUMMARY_RULES && isSummaryText(held.sentences)) return held.sentences;
  } catch { /* not cached */ }
  if (!answer.modelRoute()) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    const raw = await ask(`Reader: ${reader}\nFacts:\n${JSON.stringify(facts)}`, controller.signal);
    if (!raw) return [];
    const sentences = checkSummary(raw, facts);
    if (process.env.HANDOVER_DEBUG === "1") (await import("node:fs")).appendFileSync(join(tmpdir(), "handover-debug.log"), JSON.stringify({ raw, kept: sentences.length }) + "\n");
    if (isSummaryText(sentences)) {
      await mkdir(dir, { recursive: true });
      await writeFile(file, JSON.stringify({ case: caseId, reader, digest: factsDigest(facts), code: SUMMARY_CODE, rules: SUMMARY_RULES, sentences }));
    }
    return sentences;
  } catch (error) {
    if (process.env.HANDOVER_DEBUG === "1") console.error("handover summary:", error);
    return [];
  } finally {
    clearTimeout(timer);
  }
}
