import { QUESTIONS } from "./wording";
import type { GivenCategory } from "./types";

// The TypeSafe Jev API, as src/lib/note-agent/answer.ts calls it: POST {state, model, questions} with a Bearer key from the server's environment.
// Server only. The key is read here and never leaves.

const ENDPOINT = "https://api.typesafe.ai/v1/systemone";

export type JevAnswer = { p: number; count?: { choice: string; p: number } };
/** The transport is swapped by checks; production uses fetch. */
export type JevTransport = (sentence: string, category: GivenCategory, signal: AbortSignal) => Promise<JevAnswer>;

/** Spend counters. */
export const givenUse = { calls: 0, failures: 0 };

export const jevConfigured = () => Boolean(process.env.JEV_API_KEY?.trim());

const fetchTransport: JevTransport = async (sentence, category, signal) => {
  const key = process.env.JEV_API_KEY?.trim();
  if (!key) throw new Error("no key");
  const response = await fetch(ENDPOINT, {
    method: "POST",
    signal,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ state: { sentence }, model: "jev-latest", questions: QUESTIONS[category] }),
  });
  if (!response.ok) throw new Error(`jev ${response.status}`);
  const data = (await response.json()) as { answers?: Record<string, { type?: string; noul?: number; choice?: string; probabilities?: Record<string, number>; confidence?: number }> };
  const given = data.answers?.given;
  if (given?.type !== "noul" || typeof given.noul !== "number" || !Number.isFinite(given.noul)) throw new Error("jev shape");
  const out: JevAnswer = { p: given.noul };
  const count = data.answers?.count;
  if (count?.type === "choice" && typeof count.choice === "string") out.count = { choice: count.choice, p: count.probabilities?.[count.choice] ?? count.confidence ?? 0 };
  return out;
};

let transport: JevTransport | null = null;
/** For checks: replace the network call. Null restores it. */
export function setJevTransport(next: JevTransport | null) {
  transport = next;
}
/** Whether a Jev route exists: a stub, or the key. */
export const jevAvailable = () => transport !== null || jevConfigured();

export async function jevAsk(sentence: string, category: GivenCategory, signal: AbortSignal): Promise<JevAnswer> {
  givenUse.calls += 1;
  try {
    return await (transport ?? fetchTransport)(sentence, category, signal);
  } catch (error) {
    givenUse.failures += 1;
    throw error;
  }
}

const COUNT_OF: Record<string, number | undefined> = { one: 1, two: 2, three: 3, four: 4 };
/** Jev's choice as a unit count: one to four. "five_or_more" and "not_stated" carry no number (the rules read it). */
export const countOfChoice = (choice: string): number | undefined => COUNT_OF[choice];
