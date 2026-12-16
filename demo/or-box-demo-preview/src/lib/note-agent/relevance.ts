// The relevance rules for a line of room speech (spec 3): is it a short statement of fact the note can take, or a plan, a question, an order or a request?
// Pure text rules, no imports (the table test .bc/scratch/relevance-table.mjs loads this file alone). Applied to room speech only, never to what the surgeon types or says to the agent.

export type RoomClass = "plan" | "question" | "order" | "fact" | "short";

/** Past participles of surgical and anaesthetic acts (and the plain ones): "was clipped", "given", "done". A list, not "-ed": need, speed and proceed are not past. */
const PARTICIPLES = [
  "clipped", "divided", "ligated", "sutured", "closed", "removed", "inserted", "placed", "extubated", "intubated", "transfused", "irrigated", "drained", "excised", "incised",
  "retracted", "cauterised", "cauterized", "dissected", "mobilised", "mobilized", "explored", "reduced", "fixed", "repaired", "stapled", "packed", "applied", "injected", "infiltrated",
  "cannulated", "started", "stopped", "achieved", "secured", "controlled", "identified", "confirmed", "sent", "counted", "checked", "extracted", "delivered", "reversed", "positioned",
  "prepped", "draped", "marked", "measured", "cut", "opened", "used", "noted", "seen", "found", "done", "given", "taken", "completed", "tied", "coagulated", "diathermised", "diathermized",
  "ligated", "evacuated", "aspirated", "suctioned", "washed", "cleaned", "cemented", "implanted", "inflated", "deflated", "released", "exposed", "isolated", "transected", "anastomosed",
  "resected", "biopsied", "excised", "debrided", "decompressed", "infused", "administered", "commenced", "finished", "established", "inspected", "tested", "ventilated", "paralysed", "paralyzed",
  "induced", "maintained", "stabilised", "stabilized", "covered", "dressed", "tagged", "labelled", "labeled", "obtained", "held", "kept", "made", "shown", "drawn",
];
const PAST_WORD = new RegExp(`\\b(?:was|were|had|done|given|achieved|completed|${[...new Set(PARTICIPLES)].join("|")})\\b`, "i");

const PLAN_NOW = /\b(?:will|shall|going to|tomorrow)\b|['’]ll\b/i;
const LATER = /\blater\b/i;
const WH = /^(?:what|who|when|where|why|how|which)\b/i;
const AUX = /^(?:is|are|was|were|has|have|had|do|does|did|can|could|shall|should|will|would|may|might)$/i;
const PRONOUN_OR_DETERMINER = /^(?:it|we|you|he|she|they|i|the|a|an|this|that|there|any|all|my|your|his|her|our|their)$/i;
const REQUEST = /^(?:please|kindly|let['’]?s|can you|could you|would you)\b/i;
const IMPERATIVE = /^(?:give|put|keep|take|pass|hold|start|stop|call|bring|get|send|check|remove|apply|do not|don['’]?t)\b/i;
/** The words of a line after the second: "Take down of adhesions done" has "done" there, "Give me 2 units of blood" has none. */
const pastAfterSecond = (words: string[]) => PAST_WORD.test(words.slice(2).join(" "));

/** The text with its spoken lead-in ("okay, so") taken off. */
export const SPEECH_LEAD = /^(?:(?:okay|ok|so|well|right|alright|yes|yeah|and|now|then|um+|uh+|er+m?|hmm+)[\s,.;:!-]+)+/i;

/** True for a question: ends with "?", starts with a question word, or starts with an auxiliary whose next word is a pronoun or a determiner. */
export function isQuestion(text: string): boolean {
  const bare = text.replace(SPEECH_LEAD, "").trim();
  if (/\?[\s"')\]]*$/.test(bare)) return true;
  if (WH.test(bare)) return true;
  const [first, next] = bare.split(/\s+/);
  return Boolean(first && next && AUX.test(first) && PRONOUN_OR_DETERMINER.test(next.replace(/[^A-Za-z']/g, "")));
}

/** Post-operative instructions take plans and orders (their content); a question never goes in. */
export const fitsPostop = (text: string): boolean => classifyRoom(text) !== "question" && !/\?[\s"')\]]*$/.test(text.trim());

/** The class of a line of room speech, by the first rule that holds: plan, question, order (request), else a fact when it has four words or more. */
export function classifyRoom(text: string): RoomClass {
  const bare = text.replace(SPEECH_LEAD, "").trim();
  const words = bare.split(/\s+/).filter(Boolean);
  // 1. A plan: will, shall, going to, 'll, tomorrow; "later" when the line says nothing was done.
  if (PLAN_NOW.test(bare)) return "plan";
  if (LATER.test(bare) && !PAST_WORD.test(bare)) return "plan";
  // 3 (first part). A request is an order whatever follows: "Can you proceed" is not asked of the room, it asks something of it.
  if (REQUEST.test(bare)) return "order";
  // 2. A question.
  if (isQuestion(bare)) return "question";
  // 3. An order: an imperative verb, unless the next word is "of" ("Start of closure") or the line says something was done after its second word.
  if (IMPERATIVE.test(bare) && words[1]?.toLowerCase() !== "of" && !pastAfterSecond(words)) return "order";
  // 4. A fact, with at least four words.
  return words.length >= 4 ? "fact" : "short";
}
