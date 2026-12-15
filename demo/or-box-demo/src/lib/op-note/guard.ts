import type { OpLine } from "./types";

// The guard of the model's step lines. Pure. A reply that fails any line is refused whole: the caption lines themselves stand.

/** One thing the model may read: a film observation or a processed room sentence, with its case time. */
export type StepInput = { ref: string; t_ms: number; source: "FILM" | "HEARD"; text: string };
/** One line the model wrote: it names the input it is made from (that input gives the line its time and source). */
/** `kind` is set for a room sentence: what kind of speech it was. */
export type StepLine = { ref: string; text: string; kind?: string };
export const KINDS = ["order", "plan", "question", "report", "done", "to_patient"] as const;
export const LEAD: Record<string, string> = { order: "Order: ", plan: "Plan: ", question: "Question: ", report: "Report: ", done: "" };

export type Refusal = "empty" | "no_time" | "foreign_figure" | "foreign_word" | "advice" | "missing_data" | "kind" | "act_from_talk" | "completed_act";
export type Verdict = { ok: true; lines: OpLine[] } | { ok: false; reason: Refusal; detail: string };

const DRUGS = /\b(?:fentanyl|sufentanil|remifentanil|propofol|atracurium|cisatracurium|rocuronium|vecuronium|succinylcholine|suxamethonium|neostigmine|glycopyrrolate|glycopyrronium|ondansetron|dexamethasone|paracetamol|ketamine|midazolam|morphine|tramadol|diclofenac|ketorolac|tranexamic|cefazolin|cefuroxime|ceftriaxone|amoxicillin|clavulanate|metronidazole|gentamicin|vancomycin|adrenaline|epinephrine|noradrenaline|norepinephrine|phenylephrine|ephedrine|vasopressin|dopamine|dobutamine|lignocaine|lidocaine|bupivacaine|ropivacaine|heparin|oxytocin|sevoflurane|isoflurane|desflurane|dexmedetomidine|labetalol|esmolol|atropine|hydrocortisone|mannitol|furosemide|nitroglycerin|[a-z]{3,}(?:caine|curonium|curium|cillin|mycin|azole|flurane))\b/gi;
/** A line that tells someone to do something, or says what should be done. */
const IMPERATIVE = /^(?:please\s+)?(?:check|monitor|give|plan|consider|repeat|ensure|watch|start|stop|order|send|call|review|keep|make sure|look|tell|ask|verify|confirm|assess|continue|maintain|arrange|prepare|treat|transfuse|recheck|measure|observe|note|remember|do|use|take|reassess|avoid)\b/i;
const ADVICE = /\b(?:should|must|needs? to|ought|recommend\w*|advis\w+|suggest\w*|consider|make sure|be sure|ensure|don't forget|i would|we should|plan to|to be done)\b/i;
/** Words that talk about a missing value, about the record or about what cannot be seen. */
const MISSING = /\b(?:none|not available|unavailable|no data|unknown|record|records|recorded|missing|not given|not held|not known|not recorded|n\/a|not visible|not shown|not seen|cannot (?:be )?see|can't see|unclear|not clear|not stated|no information|no mention|not mentioned|not documented)\b/i;

const drugsIn = (text: string) => (text.match(DRUGS) ?? []).map((word) => word.toLowerCase());
const unitOf = (raw: string | undefined) => { const u = (raw ?? "").toLowerCase(); return u.length > 2 ? u.replace(/s$/, "") : u; };
/** Numbers with the unit that stands beside them: "10 mcg" is ["10", "mcg"]. */
const pairsIn = (text: string) => [...text.matchAll(/(\d+(?:[.,]\d+)?)\s*(%|[A-Za-zµ]+)?/g)].map((m) => `${m[1].replace(",", ".")}|${unitOf(m[2])}`);
const NUMBER_WORDS = /\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|half|twice|double|triple|single)\b/gi;
/** Function words and plain verbs a line may use without the input holding them. Every other word of 4 letters or more must be in the input. */
const PLAIN = new Set("with from that this then were been have while into onto over under near also their there which after before during being other both each some more only about again back down away along across through around between until using used uses hold holds held place placed moves moved move made make makes shown shows show seen took take takes taken passed pass pulled pull applied apply brought bring kept keep came come went goes gone gave give given began begin started start continued continue completed complete performed perform done does doing team there here when where what them they than just next first last same such very will would could".split(" "));
const stem = (word: string) => { const w = word.toLowerCase().replace(/'s$/, ""); if (w.endsWith("ies") && w.length > 5) return `${w.slice(0, -3)}y`; for (const suffix of ["ing", "ed", "es", "ly", "s"]) if (w.endsWith(suffix) && w.length - suffix.length >= 3) return w.slice(0, -suffix.length); return w; };
const sameStem = (a: string, b: string) => a === b || (a.length >= 6 && b.length >= 6 && a.slice(0, 5) === b.slice(0, 5));
/** Words of 4 letters or more that the input does not hold (simple stem, case-insensitive), outside the fixed list. */
const foreignWords = (text: string, input: string): string[] => {
  const held = (input.match(/[A-Za-z]+/g) ?? []).map(stem);
  return (text.match(/[A-Za-z]{4,}/g) ?? []).filter((word) => !PLAIN.has(word.toLowerCase()) && !held.some((h) => sameStem(h, stem(word))));
};
const PAST = /\b(?:gave|given|did|done|made|was|were|had|placed|inserted|\w{3,}ed)\b/i;
/** Talk that is an order, a plan or a wish: it is not an act that was done. */
const TALK_CUE = /\b(?:i'll|i will|we'll|we will|will|going to|gonna|let's|let us|want to|wants to|need to|needs to|please|shall|should|can you|could you|would you)\b|^(?:please\s+)?(?:give|start|put|send|call|get|bring|check|do|make|take|keep|stop|open|close|cut|clip|hold|pass|push|inject|repeat|increase|decrease|reduce|switch|turn|change|use|apply|insert|remove|tie|suture)\b/i;

/** Negations of a text, counted by kind: n't counts as "not". */
function negations(text: string): Map<string, number> {
  const out = new Map<string, number>();
  const add = (key: string, n: number) => { if (n > 0) out.set(key, (out.get(key) ?? 0) + n); };
  const t = text.toLowerCase().replace(/\u2019/g, "'");
  const n = (re: RegExp) => (t.match(re) ?? []).length;
  add("no longer", n(/\bno longer\b/g));
  add("free of", n(/\bfree of\b/g));
  add("no", n(/\bno\b/g) - n(/\bno longer\b/g));
  add("not", n(/\bnot\b/g) + n(/\b\w+n't\b/g));
  for (const word of ["never", "without", "nil", "none", "neither", "nor", "absent", "negative", "nothing", "nobody", "nowhere"]) add(word, n(new RegExp(`\\b${word}\\b`, "g")));
  add("non", n(/\bnon[- ]?[a-z]*/g));
  return out;
}
const HEDGE = ["no", "not", "never", "without", "nil", "about", "around", "nearly", "approximately"];
const count = (text: string, word: string) => (text.toLowerCase().match(new RegExp(`\\b${word}\\b`, "g")) ?? []).length;
/** Articles, prepositions and the plain small words a line may use without the input holding them. */
const SHORT = new Set("a an the of in on at to by for with from and or is are was were be been it its as up off out into onto than that this".split(" "));
/** The words of the line (letters only, none of the free list) as stems. */
const wordsOf = (text: string) => (text.match(/[A-Za-z]+/g) ?? []).map((w) => w.toLowerCase());
/** Negation and hedge words, short words, word order and "to be <verb>": the second half of the extractive guard. Null when the line passes. */
function strictFault(text: string, input: string, kind: string): string | null {
  // Negations: each kind occurs in the input at least as often as in the line, and the line holds as many as the input holds (a dropped "isn't", "none", "absent", "non" turns a fact round).
  const inNeg = negations(input);
  const lineNeg = negations(text);
  for (const [word, n] of lineNeg) if (n > (inNeg.get(word) ?? 0)) return `"${word}" is not in the input as often as in the line`;
  const total = (m: Map<string, number>) => [...m.values()].reduce((a, b) => a + b, 0);
  if (total(inNeg) > total(lineNeg)) return `a negation of the input is dropped`;
  for (const word of HEDGE.filter((w) => !["no", "not", "never", "without", "nil"].includes(w))) if (count(text, word) > count(input, word)) return `"${word}" is not in the input as often as in the line`;
  // A hedge before a number in the input stays in the line.
  for (const m of input.matchAll(/\b(about|around|nearly|approximately)\s+(\d+(?:[.,]\d+)?)/gi)) if (new RegExp(`\\b${m[2].replace(".", "\\.")}\\b`).test(text) && !new RegExp(`\\b${m[1]}\\s+${m[2].replace(".", "\\.")}`, "i").test(text)) return `"${m[1]}" before ${m[2]} is dropped`;
  const held = wordsOf(input).map(stem);
  const lineWords = wordsOf(text);
  const small = lineWords.find((w) => w.length <= 3 && !SHORT.has(w) && !HEDGE.includes(w) && !held.some((h) => sameStem(h, stem(w)) || h === w));
  if (small) return `the short word "${small}" is not in the input`;
  // The words that occur in the input stand in the input's order.
  let at = -1;
  for (const w of lineWords) {
    if (SHORT.has(w) || PLAIN.has(w)) continue;
    const st = stem(w);
    const next = held.findIndex((h, i) => i > at && (sameStem(h, st) || h === w));
    if (next >= 0) at = next;
    else if (held.some((h) => sameStem(h, st) || h === w)) return `"${w}" comes in another order than in the input`;
  }
  if (/\bto be\s+\w+/i.test(text) && kind !== "order" && kind !== "plan") return `"to be" written outside an order or a plan`;
  return null;
}

/** A transcript segment that loops: one phrase repeated 3 times or more in a row, or over half of its words repeated. Such a segment is not used. */
export function isLooping(text: string): boolean {
  const tokens = (text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []);
  if (tokens.length < 6) return false;
  for (let n = 1; n <= 8; n += 1) for (let i = 0; i + n * 3 <= tokens.length; i += 1) {
    let run = 1;
    while (i + (run + 1) * n <= tokens.length && tokens.slice(i, i + n).every((t, k) => t === tokens[i + run * n + k])) run += 1;
    if (run >= 3) return true;
  }
  return (tokens.length - new Set(tokens).size) / tokens.length > 0.5;
}

/** The guard of the model's lines. Extractive: a line holds only what its input holds. */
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
    // 2. A room sentence keeps the kind of speech it was; only a clear act is written as an act.
    const kind = input.source === "HEARD" ? String(line.kind ?? "") : "";
    if (input.source === "HEARD" && !(KINDS as readonly string[]).includes(kind)) return { ok: false, reason: "kind", detail: `no kind for "${text.slice(0, 40)}"` };
    // Speech to the patient ("open your eyes") is not a line of the note.
    if (kind === "to_patient") continue;
    if (kind === "done" && TALK_CUE.test(input.text.trim())) return { ok: false, reason: "act_from_talk", detail: `an order or a plan written as done: "${text.slice(0, 40)}"` };
    const talk = kind === "order" || kind === "plan" || kind === "question";
    if (talk && PAST.test(text)) return { ok: false, reason: "completed_act", detail: `"${text.slice(0, 40)}" reads as a done act` };
    // 3. Numbers keep their unit; none is spelled out; a drug name is the input's.
    const heldPairs = new Set(pairsIn(input.text));
    const foreign = pairsIn(text).find((pair) => !heldPairs.has(pair));
    if (foreign) return { ok: false, reason: "foreign_figure", detail: `${foreign.replace("|", " ")} is not in the input of "${text.slice(0, 40)}"` };
    const spelled = (text.match(NUMBER_WORDS) ?? []).find((word) => !new RegExp(`\\b${word}\\b`, "i").test(input.text));
    if (spelled) return { ok: false, reason: "foreign_figure", detail: `number word ${spelled}` };
    const heldDrugs = new Set(drugsIn(input.text));
    const drug = drugsIn(text).find((name) => !heldDrugs.has(name));
    if (drug) return { ok: false, reason: "foreign_figure", detail: `drug ${drug} is not in the input of "${text.slice(0, 40)}"` };
    // 5. No advice and no order (an ordered thing is named, not given); no talk of missing data.
    if (!talk && (IMPERATIVE.test(text) || ADVICE.test(text))) return { ok: false, reason: "advice", detail: `gives advice or an order: "${text.slice(0, 40)}"` };
    const hit = MISSING.exec(text);
    if (hit) return { ok: false, reason: "missing_data", detail: `speaks of missing data ("${hit[0]}")` };
    const strict = strictFault(text, input.text, kind);
    if (strict) return { ok: false, reason: "foreign_word", detail: strict };
    // 4. Every word of 4 letters or more is the input's (side words included).
    const strange = foreignWords(text, input.text)[0];
    if (strange) return { ok: false, reason: "foreign_word", detail: `"${strange}" is not in the input of "${text.slice(0, 40)}"` };
    const body = `${LEAD[kind] ?? ""}${talk || kind === "report" ? text.replace(/^./, (c) => c.toLowerCase()) : text}`;
    out.push({ text: body.replace(/^./, (c) => c.toUpperCase()), source: input.source, t_ms: input.t_ms });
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
