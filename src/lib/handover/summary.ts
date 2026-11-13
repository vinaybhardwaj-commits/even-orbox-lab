import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as answer from "@/lib/note-agent/answer";

// The role summary: at most five sentences, written by the model from the zone facts. Every figure in it must be a figure of the facts.

export type Reader = "anaesthetist" | "intensivist";
export const READERS: Reader[] = ["anaesthetist", "intensivist"];
export const MAX_SENTENCES = 5;

export const storeDir = () => process.env.ORBOX_HANDOVER_STORE_DIR?.trim() || join(tmpdir(), "orbox-handover-store");

const SAFE = /^[A-Za-z0-9._-]{1,80}$/;
/** The summary is held by the hash of the facts it is written from: the same facts give the same text, other facts never reuse it. */
export const factsDigest = (facts: unknown) => createHash("sha256").update(JSON.stringify(facts)).digest("hex").slice(0, 24);
export const cacheKey = (caseId: string, reader: Reader, facts: unknown) => `${caseId}.${reader}.${factsDigest(facts)}`;

const HEDGE = /\b(?:may|might|possibly|consider|appears?|suggests?|likely|probably|perhaps)\b/i;

/** Numbers in a text, as plain tokens ("1,200" is 1200). */
const numbersOf = (value: string) => (value.match(/\d+(?:[.,]\d+)?/g) ?? []).map((item) => item.replace(/,(?=\d{3}\b)/g, "").replace(/\.0+$/, ""));

/** The sentences of the model text that pass: at most five, no hedge word, and every number is one of the facts' numbers. */
export function checkSummary(raw: string, facts: unknown): string[] {
  const allowed = new Set(numbersOf(JSON.stringify(facts)));
  const sentences = raw.replace(/[*_`#>]/g, "").split(/(?<=[.!?])\s+/).map((item) => item.trim()).filter(Boolean);
  return sentences.filter((sentence) => !HEDGE.test(sentence) && numbersOf(sentence).every((token) => allowed.has(token))).slice(0, MAX_SENTENCES);
}

const SYSTEM = [
  "You write a handover summary for one doctor from a JSON of facts about one operation, as of one moment.",
  "Write at most five sentences, plain words, active voice, at most 20 words each. One fact per sentence.",
  "Use only facts in the JSON. State every figure with its unit and time exactly as the JSON gives it. Never add a figure, a name or a diagnosis.",
  "Never write: may, might, possibly, consider, appears, suggests. Skip a fact the JSON does not hold. Never write zero for a missing value.",
  "Reader anaesthetist: lead with airway, ventilation, pressure and what was given. Reader intensivist: lead with what the patient needs in the ICU in the first hour.",
  "When the facts hold order_of_sentences, write in that order and state no ventilator value.",
  "Output the sentences only.",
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
    const held = JSON.parse(await readFile(file, "utf8")) as { sentences?: string[] };
    if (Array.isArray(held.sentences)) return held.sentences;
  } catch { /* not cached */ }
  if (!answer.modelRoute()) return [];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    const raw = await ask(`Reader: ${reader}\nFacts:\n${JSON.stringify(facts)}`, controller.signal);
    if (!raw) return [];
    const sentences = checkSummary(raw, facts);
    if (process.env.HANDOVER_DEBUG === "1") (await import("node:fs")).appendFileSync(join(tmpdir(), "handover-debug.log"), JSON.stringify({ raw, kept: sentences.length }) + "\n");
    if (sentences.length) {
      await mkdir(dir, { recursive: true });
      await writeFile(file, JSON.stringify({ case: caseId, reader, digest: factsDigest(facts), sentences }));
    }
    return sentences;
  } catch (error) {
    if (process.env.HANDOVER_DEBUG === "1") console.error("handover summary:", error);
    return [];
  } finally {
    clearTimeout(timer);
  }
}
