import type { OpLine } from "./types";

// The guard of the model's step lines. Pure. A reply that fails any line is refused whole: the caption lines themselves stand.

/** One thing the model may read: a film observation or a processed room sentence, with its case time. */
export type StepInput = { ref: string; t_ms: number; source: "FILM" | "HEARD"; text: string };
/** One line the model wrote: it names the input it is made from (that input gives the line its time and source). */
export type StepLine = { ref: string; text: string };

export type Refusal = "empty" | "no_time" | "foreign_figure" | "advice" | "missing_data";
export type Verdict = { ok: true; lines: OpLine[] } | { ok: false; reason: Refusal; detail: string };

const DRUGS = /\b(?:fentanyl|sufentanil|remifentanil|propofol|atracurium|cisatracurium|rocuronium|vecuronium|succinylcholine|suxamethonium|neostigmine|glycopyrrolate|glycopyrronium|ondansetron|dexamethasone|paracetamol|ketamine|midazolam|morphine|tramadol|diclofenac|ketorolac|tranexamic|cefazolin|cefuroxime|ceftriaxone|amoxicillin|clavulanate|metronidazole|gentamicin|vancomycin|adrenaline|epinephrine|noradrenaline|norepinephrine|phenylephrine|ephedrine|vasopressin|dopamine|dobutamine|lignocaine|lidocaine|bupivacaine|ropivacaine|heparin|oxytocin|sevoflurane|isoflurane|desflurane|dexmedetomidine|labetalol|esmolol|atropine|hydrocortisone|mannitol|furosemide|nitroglycerin|[a-z]{3,}(?:caine|curonium|curium|cillin|mycin|azole|flurane))\b/gi;
/** A line that tells someone to do something, or says what should be done. */
const IMPERATIVE = /^(?:please\s+)?(?:check|monitor|give|plan|consider|repeat|ensure|watch|start|stop|order|send|call|review|keep|make sure|look|tell|ask|verify|confirm|assess|continue|maintain|arrange|prepare|treat|transfuse|recheck|measure|observe|note|remember|do|use|take|reassess|avoid)\b/i;
const ADVICE = /\b(?:should|must|needs? to|ought|recommend\w*|advis\w+|suggest\w*|consider|make sure|be sure|ensure|don't forget|i would|we should|plan to|to be done)\b/i;
/** Words that talk about a missing value, about the record or about what cannot be seen. */
const MISSING = /\b(?:none|not available|unavailable|no data|unknown|record|records|recorded|missing|not given|not held|not known|not recorded|n\/a|not visible|not shown|not seen|cannot (?:be )?see|can't see|unclear|not clear|not stated|no information|no mention|not mentioned|not documented)\b/i;

const numbersIn = (text: string) => (text.match(/\d+(?:[.,]\d+)?/g) ?? []).map((n) => n.replace(",", "."));
const drugsIn = (text: string) => (text.match(DRUGS) ?? []).map((word) => word.toLowerCase());

/** The words the model may not write: a line made for the screen holds none of the four things below. */
export function checkSteps(lines: StepLine[], inputs: StepInput[]): Verdict {
  if (!lines.length) return { ok: false, reason: "empty", detail: "no line" };
  const byRef = new Map(inputs.map((input) => [input.ref, input]));
  const out: OpLine[] = [];
  for (const line of lines) {
    const text = typeof line.text === "string" ? line.text.trim() : "";
    if (!text) return { ok: false, reason: "empty", detail: `line ${line.ref} is empty` };
    // 1. Every line carries a time and a source: the input it names gives both.
    const input = typeof line.ref === "string" ? byRef.get(line.ref) : undefined;
    if (!input || !Number.isFinite(input.t_ms)) return { ok: false, reason: "no_time", detail: `no time for "${text.slice(0, 40)}"` };
    // 2. A number or a drug name the line holds must be in its input.
    const heldNumbers = new Set(numbersIn(input.text));
    const foreign = numbersIn(text).find((n) => !heldNumbers.has(n));
    if (foreign) return { ok: false, reason: "foreign_figure", detail: `number ${foreign} is not in the input of "${text.slice(0, 40)}"` };
    const heldDrugs = new Set(drugsIn(input.text));
    const drug = drugsIn(text).find((name) => !heldDrugs.has(name));
    if (drug) return { ok: false, reason: "foreign_figure", detail: `drug ${drug} is not in the input of "${text.slice(0, 40)}"` };
    // 3. No advice and no order.
    if (IMPERATIVE.test(text) || ADVICE.test(text)) return { ok: false, reason: "advice", detail: `gives advice or an order: "${text.slice(0, 40)}"` };
    // 4. No talk of missing data.
    const hit = MISSING.exec(text);
    if (hit) return { ok: false, reason: "missing_data", detail: `speaks of missing data ("${hit[0]}")` };
    out.push({ text, source: input.source, t_ms: input.t_ms });
  }
  return { ok: true, lines: out.sort((a, b) => (a.t_ms ?? 0) - (b.t_ms ?? 0)) };
}

const sentence = (text: string) => { const t = text.trim().replace(/\s+/g, " "); return `${t.charAt(0).toUpperCase()}${t.slice(1)}${/[.!?]$/.test(t) ? "" : "."}`; };

/** The fallback: the input lines themselves, spread over the time they cover, at most `max`. */
export function inputLines(inputs: StepInput[], max = 8): OpLine[] {
  const sorted = [...inputs].sort((a, b) => a.t_ms - b.t_ms);
  const pick = sorted.length <= max ? sorted : Array.from({ length: max }, (_, i) => sorted[Math.round((i * (sorted.length - 1)) / (max - 1))]);
  return pick.filter((item, i, all) => all.indexOf(item) === i).map((item) => ({ text: sentence(item.text), source: item.source, t_ms: item.t_ms }));
}
