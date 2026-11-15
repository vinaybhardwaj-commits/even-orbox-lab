import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as answer from "@/lib/note-agent/answer";
import { checkedSentences, isSummaryText, sentencesOf, SUMMARY_CODE, SUMMARY_RULES } from "@/lib/summary-rules";
import { refusal } from "./summary-guard";

// The role summary: at most four sentences, written by the model from the zone facts. Every figure in it must be a figure of the facts.

export type Reader = "anaesthetist" | "intensivist";
export const READERS: Reader[] = ["anaesthetist", "intensivist"];
export const MAX_SENTENCES = 4;

/** The default store is per build: another version of the code or of the rules never reads it. */
export const storeDir = () => process.env.ORBOX_HANDOVER_STORE_DIR?.trim() || join(tmpdir(), `orbox-handover-store-${SUMMARY_CODE}-r${SUMMARY_RULES}`);

const SAFE = /^[A-Za-z0-9._-]{1,80}$/;
/** The summary is held by the hash of the facts it is written from: the same facts give the same text, other facts never reuse it. */
export const factsDigest = (facts: unknown) => createHash("sha256").update(JSON.stringify(facts)).digest("hex").slice(0, 24);
export const cacheKey = (caseId: string, reader: Reader, facts: unknown) => `${caseId}.${reader}.${factsDigest(facts)}`;

/** A sentence with a semicolon is cut at it when every piece is a sentence of 4 words or more, else it is dropped: the spoken handover has no semicolon. */
const noSemicolon = (sentence: string): string[] => {
  if (!sentence.includes(";")) return [sentence];
  const pieces = sentence.replace(/[.!?]+$/, "").split(/\s*;\s*/).map((piece) => piece.trim()).filter(Boolean);
  const cut = pieces.map((piece) => `${piece.charAt(0).toUpperCase()}${piece.slice(1)}.`);
  return cut.length > 1 && cut.every((piece) => piece.split(/\s+/).length >= 4) ? cut : [];
};

/** The sentences of the model text that pass: one to four, words only, short, active, no hedge word, no semicolon, every figure one of the facts' figures, no zero. */
export const checkSummary = (raw: string, facts: unknown): string[] => {
  const text = raw.trim();
  // A reply that was cut, has more than four sentences or a semicolon is refused whole.
  if (!/[.!?]$/.test(text) || text.includes(";")) return [];
  const asked = sentencesOf(text);
  const kept = checkedSentences(text, JSON.stringify(facts), 12).flatMap(noSemicolon);
  // Every sentence must pass: one that fails the rules (a figure not in the facts, a hedge, a passive, a zero) refuses the whole reply.
  if (!kept.length || kept.length < asked.length || kept.length > MAX_SENTENCES) return [];
  const record = facts as { watch_and_plan?: { warning_lines?: unknown }; patient_and_operation?: { age_years?: unknown; operation?: unknown } } | null;
  // The summary opens with the patient and the operation.
  const age = record?.patient_and_operation?.age_years;
  const operation = typeof record?.patient_and_operation?.operation === "string" ? record.patient_and_operation.operation.toLowerCase().split(/\W+/).filter((word) => word.length > 3)[0] : null;
  const opens = (typeof age === "number" && new RegExp(`\\b${age}\\b`).test(kept[0])) || (operation !== null && kept[0].toLowerCase().includes(operation));
  if (!opens) return [];
  const fired = record?.watch_and_plan?.warning_lines;
  // Talk of a missing value or the record, and an instruction no fired warning line gave, refuse the whole reply: the screen then reads the rule summary.
  return refusal(kept, Array.isArray(fired) ? fired.filter((line): line is string => typeof line === "string") : []) === null ? kept : [];
};

const SYSTEM = [
  "You speak a handover from one anaesthetist to the next doctor, from a JSON of facts about one operation, as of one moment.",
  "Speak as a doctor speaks to the next doctor: four sentences at most, in this order, numbers only where they matter, no list of settings.",
  "In theatre: 1 '<age>-year-old <man or woman>, <operation>, <N> minutes on the table.' 2 'On the ventilator, <mode>, FiO₂ <n> %, EtCO₂ <n>.' 3 'MAP <now> now, lowest <n> at <HH:MM>, blood loss <n> mL, <n> units of red cells given.' 4 '<what to watch>, for <destination>.'",
  "After theatre: 1 '<age>-year-old <man or woman>, <operation> on <date>, now in <ward and bed>.' 2 'Off the ventilator since <HH:MM>.' 3 'Lowest MAP <n> at <HH:MM>, blood loss <n> mL, <n> units of red cells.' 4 '<what to watch>.' State no ventilator value after theatre.",
  "Leave out every part the facts do not hold, with its words. Do not copy the pattern when a fact is missing; do not invent one. Never say that a value is missing, none, unknown or not available, and never mention the record. Give no instruction and no advice except the sentences of warning_lines, word for word; when warning_lines is not in the facts, give none.",
  "Plain words, active voice (the doer is the subject), at most 20 words each. One fact per sentence. No semicolon.",
  "Use only facts in the JSON. State every figure with its unit and time exactly as the JSON gives it. Times are clock times such as 19:22, written as given. Never add a figure, a name or a diagnosis, and never write zero.",
  "Write the lowest pressure as: Lowest MAP (5-minute median) 64.5 mmHg at 19:22. Write the chance of unplanned ICU admission in its own sentence, never in a sentence with the Surgical Apgar Score.",
  "Write Ventilator rate and heart rate in full, never rate alone and never HR. Write a drug dose exactly as the facts give it: add no unit and drop none. Call the ventilator values after the patient left the machine Last machine ventilation.",
  "Speak about the patient only. Never write about the record, the data, the export, the pack or what is missing.",
  "Never write: may, might, possibly, consider, appears, suggests. Skip a fact the JSON does not hold, and skip its sentence. Never write zero for a missing value.",
  "Reader anaesthetist: lead each part with what the next anaesthetist must do. Reader intensivist: lead each part with what the patient needs in the ICU in the first hour.",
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
    if (held.code === SUMMARY_CODE && held.rules === SUMMARY_RULES && isSummaryText(held.sentences) && checkSummary(held.sentences.join(" "), facts).length === held.sentences.length) return held.sentences;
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
