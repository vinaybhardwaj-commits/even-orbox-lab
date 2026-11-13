import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as answer from "@/lib/note-agent/answer";

// The role summary: at most five sentences, written by the model from the zone facts. Every figure in it must be a figure of the facts.

export type Reader = "anaesthetist" | "intensivist";
export const READERS: Reader[] = ["anaesthetist", "intensivist"];
export const BUCKET_MS = 5 * 60000;
export const MAX_SENTENCES = 5;

export const storeDir = () => process.env.ORBOX_HANDOVER_STORE_DIR?.trim() || join(tmpdir(), "orbox-handover-store");

const SAFE = /^[A-Za-z0-9._-]{1,80}$/;
export const cacheKey = (caseId: string, reader: Reader, now: number) => `${caseId}.${reader}.${Math.floor(now / BUCKET_MS)}`;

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
  "Output the sentences only.",
].join(" ");

async function ask(prompt: string, signal: AbortSignal): Promise<string | null> {
  // The call of src/lib/note-agent/answer.ts, when that file exports it. Until then the same pool route, with the same settings.
  const shared = (answer as unknown as Record<string, unknown>).askModel;
  if (typeof shared === "function") return String(await (shared as (system: string, prompt: string, signal: AbortSignal) => Promise<string>)(SYSTEM, prompt, signal));
  if (answer.modelRoute() !== "pool") return null;
  const base = process.env.LLM_POOL_URL!.trim().replace(/\/+$/, "");
  const token = process.env.LLM_POOL_TOKEN?.trim() || (await readFile(process.env.LLM_POOL_TOKEN_FILE!.trim(), "utf8")).trim();
  const response = await fetch(`${base}/chat/completions`, {
    method: "POST",
    signal,
    headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-llm-pool-caller": "orbox-handover-summary" },
    body: JSON.stringify({ model: process.env.NOTE_ANSWER_MODEL?.trim() || "sonnet", max_tokens: 2500, messages: [{ role: "system", content: SYSTEM }, { role: "user", content: prompt }] }),
  });
  if (!response.ok) { await response.arrayBuffer(); if (process.env.HANDOVER_DEBUG === "1") console.error("handover summary: model route", response.status); return null; }
  const data = (await response.json()) as { choices?: { message?: { content?: string } }[] };
  return data.choices?.[0]?.message?.content ?? null;
}

/** The summary sentences for (case, reader, 5-minute bucket): from the folder when held, else from the model. Empty when there is no model or it fails. */
export async function summaryFor(caseId: string, reader: Reader, now: number, facts: unknown): Promise<string[]> {
  if (!SAFE.test(caseId)) return [];
  const dir = storeDir();
  const key = cacheKey(caseId, reader, now);
  const digest = createHash("sha256").update(JSON.stringify(facts)).digest("hex").slice(0, 12);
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
      await writeFile(file, JSON.stringify({ case: caseId, reader, bucket: Math.floor(now / BUCKET_MS), digest, sentences }));
    }
    return sentences;
  } catch (error) {
    if (process.env.HANDOVER_DEBUG === "1") console.error("handover summary:", error);
    return [];
  } finally {
    clearTimeout(timer);
  }
}
