// What a spoken summary may not hold. Pure: the server and the screen both apply it. A summary that fails is refused as a whole and the rule summary stands.

/** Words that talk about a missing value or about the record. */
export const FORBIDDEN = /\b(?:none|not available|unavailable|no data|unknown|record|records|recorded|missing|not given|not held|not known|not recorded|n\/a)\b/i;

/** A sentence that gives an instruction: it opens with a verb in the base form, or tells the reader to do it themselves. */
const IMPERATIVE = /^(?:please\s+)?(?:check|monitor|give|plan|consider|repeat|ensure|watch|start|stop|order|send|call|review|keep|make sure|look|tell|ask|verify|confirm|assess|continue|maintain|arrange|prepare|treat|transfuse|recheck|re-check|measure|observe|note|remember|do|use|take|reassess)\b/i;
const YOURSELF = /\b(?:yourself|you should|you must|you need|make sure|be sure|should|must|needs? to|need to|ought|recommend\w*|advis\w+|suggest\w*|redose|re-dose|remember|don't forget)\b/i;

const plain = (text: string) => text.toLowerCase().replace(/[.!?\s]+$/g, "").replace(/\s+/g, " ").trim();
const sentences = (text: string) => text.split(/(?<=[.!?])\s+/).map((item) => item.trim()).filter(Boolean);

/** The sentences of the warning lines that fire at the cursor: the only instructions a summary may repeat. */
export const firedSentences = (lines: string[]): string[] => lines.flatMap(sentences).map(plain).filter(Boolean);

/** Why a summary is refused, or null. `fired` are the warning lines of the facts (T1 to T4 that fire). */
export function refusal(summary: string[], fired: string[]): string | null {
  const allowed = firedSentences(fired);
  for (const sentence of summary) {
    const hit = FORBIDDEN.exec(sentence);
    if (hit) return `holds "${hit[0]}"`;
    const key = plain(sentence);
    const imperative = IMPERATIVE.test(sentence.trim()) || YOURSELF.test(sentence);
    if (!imperative) continue;
    // The instruction must be one the warning lines gave: the sentence is one of them, or is made of them ("Check haemoglobin and plan a monitored bed, for ICU").
    const parts = key.split(/,\s*|\s+and\s+/).map((part) => part.trim()).filter(Boolean);
    const fromFired = (part: string) => allowed.some((line) => line.includes(part) || part.includes(line));
    if (YOURSELF.test(sentence) || !(allowed.some((line) => key.includes(line)) || parts.filter((part) => IMPERATIVE.test(part)).every(fromFired))) return `gives an instruction that no warning line gave: "${sentence.slice(0, 50)}"`;
  }
  return null;
}
