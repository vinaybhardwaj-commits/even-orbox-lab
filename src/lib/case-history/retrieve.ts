import type { Entry } from "./facts";

// Which entries answer a question. Two ways: the questions a covering doctor asks (INTENTS, each with the sources that belong to it), and a word match
// over every entry (retrieve), which gives nothing when the record holds no word the question depends on.

/** Words every question has: they decide nothing. */
const STOP = new Set(["the", "and", "for", "are", "was", "were", "what", "when", "where", "which", "who", "whom", "how", "why", "did", "does", "has", "have", "had", "with", "this", "that", "from", "about", "any", "there", "their", "his", "her", "him", "she", "they", "them", "been", "being", "than", "then", "into", "out", "its", "not", "can", "could", "would", "should", "now", "still", "again", "also", "after", "before", "tell", "give", "please", "take", "taken", "long", "term", "much", "many", "done", "is", "of", "to", "do", "get", "got", "ever", "during", "while", "just", "only", "some", "other", "very", "you", "your", "his", "our", "yet", "own", "one", "two"]);
/** Words that name the setting, not the thing asked: they match when they can and never count against an entry. */
const WEAK = new Set(["patient", "patients", "case", "record", "surgery", "surgical", "operation", "operative", "procedure", "theatre", "hospital", "doctor", "wrote", "write", "written", "note", "notes", "ot", "post", "pre", "know", "known", "assessment", "details", "information", "given", "measured", "used", "recorded", "reported", "documented", "noted"]);
const SYNONYM: Record<string, string[]> = {
  bp: ["pressure", "map"], hb: ["haemoglobin", "hemoglobin"], haemoglobin: ["hb"], hemoglobin: ["haemoglobin", "hb"], icu: ["intensive", "special"],
  meds: ["medicine", "medication"], medicine: ["medication", "drug"], medicines: ["medication", "medications"], medication: ["medicine", "medicines"], drug: ["medication", "medicine"], tablets: ["medicine", "medication"],
  allergic: ["allergy", "allergies"], allergy: ["allergies"], bleed: ["blood", "loss"], blood: ["red", "cells", "loss"], ward: ["bed", "moved", "transfer"], moved: ["transfer", "shifted"], shifted: ["moved", "transfer"],
  pending: ["awaited", "sent"], result: ["results", "awaited"], tube: ["airway", "intubated"], intubation: ["airway"],
  author: ["surgeon", "anaesthetist", "source", "written"], who: ["surgeon", "anaesthetist"],
  fasting: ["nil", "npo"], fasted: ["fasting", "nil", "npo"], fast: ["fasting", "nil", "npo"], specimen: ["specimens"], implant: ["implants"], drain: ["drains"],
  weigh: ["baseline", "weight"], weight: ["baseline"], conditions: ["comorbidities", "history"], condition: ["comorbidities", "history"], comorbidities: ["conditions", "history"], diseases: ["conditions", "comorbidities", "history"], illnesses: ["conditions", "history"],
  assistant: ["assistants"], assistants: ["assistant"], plan: ["plan"], anaesthetic: ["anaesthesia"], anesthesia: ["anaesthesia"], anesthetic: ["anaesthesia"], diagnosis: ["diagnosis", "indication"],
};

const stem = (word: string) => word.replace(/(?:ing|ed|es|s)$/i, "").toLowerCase();
const PLACE = ["moved", "transfer", "ward", "bed", "icu", "recovery", "discharged"];

/** The content words of a question, stemmed. */
export function baseTerms(question: string): string[] {
  const words = question.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 1 && !STOP.has(word) && !WEAK.has(word));
  return [...new Set(words.map(stem))].filter((word) => word.length > 1);
}

/** The words a question matches, with the synonyms that count as the same word. */
export function terms(question: string): string[] {
  const where = /\bwhere\b/i.test(question) ? PLACE : [];
  const wide = [...question.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 1 && !STOP.has(word)), ...where].flatMap((word) => [word, ...(SYNONYM[word] ?? [])]);
  return [...new Set(wide.map(stem))].filter((word) => word.length > 1);
}

const near = (a: string, b: string) => {
  const limit = a.length >= 9 ? 2 : a.length >= 5 ? 1 : 0;
  if (!limit || Math.abs(a.length - b.length) > limit) return false;
  let row = Array.from({ length: b.length + 1 }, (_v, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length] <= limit;
};

/**
 * The entries that answer a question, best first. Every content word of the question counts, a rare one more than a common one; a word the whole record
 * never uses counts against every entry. An entry is kept when the words it holds weigh more than half of all the words asked. A question about a thing
 * the record does not hold ("the pain score") therefore finds nothing, and the reply is "Not in the record."
 */
export function retrieve(question: string, entries: Entry[], limit = 8): Entry[] & { full: Entry[] } {
  const base = baseTerms(question);
  if (!base.length) return Object.assign([] as Entry[], { full: [] as Entry[] });
  const bags = entries.map((entry) => new Set(`${entry.label} ${entry.text} ${entry.detail ?? ""}`.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(stem)));
  const variants = (word: string) => [word, ...(SYNONYM[word] ?? []).map(stem)];
  const has = (index: number, word: string) => variants(word).some((variant) => bags[index].has(variant) || (variant.length >= 5 && [...bags[index]].some((held) => near(variant, held))));
  const df = new Map(base.map((word) => [word, entries.reduce((count, _entry, index) => count + (has(index, word) ? 1 : 0), 0)]));
  const idf = new Map(base.map((word) => [word, Math.log(1 + entries.length / (1 + (df.get(word) ?? 0)))]));
  const total = base.reduce((sum, word) => sum + (idf.get(word) ?? 0), 0);
  const scored = entries.map((entry, index) => {
    const hits = base.filter((word) => has(index, word));
    return { entry, hits: hits.length, score: hits.reduce((sum, word) => sum + (idf.get(word) ?? 0), 0) };
  }).filter((item) => item.hits > 0 && item.score / total > 0.5 && (base.length > 2 || item.hits === base.length));
  const top = scored.sort((a, b) => b.score - a.score).slice(0, limit);
  // `full`: the entries that hold every word asked. When the model finds no answer in them the record still holds the field, so they are shown as written.
  return Object.assign(top.map((item) => item.entry), { full: top.filter((item) => item.hits === base.length).map((item) => item.entry) });
}

// ---- The questions a covering doctor asks ----------------------------------------------------------------------------------

export type Intent = { id: string; match: RegExp; pick: (entries: Entry[]) => Entry[] };
const ids = (entries: Entry[], list: (string | RegExp)[]) => list.flatMap((want) => entries.filter((entry) => (typeof want === "string" ? entry.id === want : want.test(entry.id))));
const unique = (entries: Entry[]) => [...new Set(entries)];
const WHAT_MAP = /\b(?:map|mean (?:arterial )?pressure|blood pressure|\bbp\b|pressure)\b/i;
const WHAT_RATE = /\b(?:heart rate|pulse|rate)\b/i;

export const INTENTS: Intent[] = [
  // The lowest single reading: only when the question asks for it, named as such.
  { id: "single", match: /\b(?:single|lowest (?:ever |actual |recorded )?reading|raw|instantaneous|one reading|lowest value|minimum reading)\b/i,
    pick: (e) => ids(e, ["single-map", "single-hr"]) },
  { id: "apgar", match: /apgar|\bsasa?\b|\bsas score\b|risk score|how sick/i,
    pick: (e) => ids(e, ["risk-sas", "risk-sasa", "risk-msas", "risk-band", "risk-child"]) },
  { id: "icu-chance", match: /unplanned icu|chance of .{0,30}\bicu\b|\bicu\b.{0,20}(?:risk|chance|probability)|probability of .{0,20}icu/i,
    pick: (e) => ids(e, ["risk-icu", "risk-icu-planned", "risk-child"]) },
  { id: "author", match: /\bwho (?:wrote|authored|signed|completed|filled)\b|\bwho (?:was|were) the (?:surgeon|anaesthetist|assistants?|operating)|\bauthor\b/i,
    pick: (e) => ids(e, ["f-ot-surgeon", "f-ot-anaesthetist", "f-ot-assistants", "f-ot-source"]) },
  { id: "baseline", match: /(?:baseline|usual|normal|pre-?op\w*|pre-?anaes\w*|before (?:the )?(?:surgery|operation)|admission|\bpac\b|at rest).{0,40}(?:pressure|\bbp\b|pulse|heart rate|weigh\w*|saturation|spo2)|(?:pressure|\bbp\b|pulse|heart rate|weigh\w*).{0,40}(?:baseline|usual|before (?:the )?(?:surgery|operation)|pre-?op\w*|\bpac\b|at rest)|\bweigh\b|\bweight\b/i,
    pick: (e) => unique(ids(e, ["f-pac-baseline"])) },
  { id: "done", match: /\bwhat (?:was|has been|did they|have they) done\b|\bwhat (?:was )?the (?:operation|surgery|procedure)\b|\bwhat operation\b|\bwhat (?:happened|did they do) (?:in|during) (?:the )?(?:surgery|operation|theatre)\b/i,
    pick: (e) => unique(ids(e, ["operation", "operation-name", "f-ot-steps", "f-ot-findings", "f-ot-implants", "f-ot-specimens", "f-ot-side", "f-ot-position", "f-ot-incision", "f-ot-complications", "f-ot-drains"])).slice(0, 8) },
  { id: "blood", match: /blood.*(?:lost|loss).*(?:given|transfus)|how much blood|blood (?:lost|loss) and|(?:given|transfus\w*).*blood.*(?:lost|loss)/i,
    pick: (e) => unique([...ids(e, ["ebl", "f-ot-ebl", "rbc", "f-ot-blood_given", "f-ot-complications"]), ...e.filter((entry) => entry.group === "after" && /\b(?:haemoglobin|hb)\b/i.test(`${entry.label} ${entry.text}`))]).slice(0, 8) },
  { id: "ebl", match: /^(?!.*\b(?:said|say|heard|mention\w*|told)\b).*(?:blood.?loss|\bebl\b|how much blood|how much did .{0,20}bleed)/i,
    pick: (e) => unique(ids(e, ["ebl", "f-ot-ebl"])).slice(0, 2) },
  { id: "watch", match: /watch for|look out for|keep an eye|what should i (?:watch|look)|what to (?:watch|look)|what (?:should|do) i (?:do|need to do)/i,
    pick: (e) => unique([...e.filter((entry) => entry.id.startsWith("todo-")), ...ids(e, ["orders-latest", "risk-sas", "risk-band", "risk-icu", "risk-icu-planned", "risk-child", "f-ot-complications", "now-result", "now-vitals", "now-place"])]).slice(0, 10) },
  { id: "where", match: /where is (?:the patient|he|she|this patient)|where (?:is|was) the patient|which (?:ward|bed|unit)|what (?:ward|bed)|where (?:has|was) (?:the patient|he|she) (?:been )?(?:moved|shifted|sent)/i,
    // The state now comes first and alone: older moves would only be read as a second place.
    pick: (e) => { const now = ids(e, ["now-discharged", "now-place", "now-left"]); return now.length ? now : e.filter((entry) => entry.label === "Transfer").slice(-1); } },
  { id: "orders", match: /(?:post.?operative|post.?op|after surgery).{0,20}orders?|orders? (?:after|post)|what are the orders|(?:current|active|latest) orders?/i,
    pick: (e) => unique([...ids(e, ["orders-latest"]), ...ids(e, ["ot-orders"])]).slice(0, 4) },
  { id: "pressure", match: /blood pressure|\bbp\b|hypotens|mean (?:arterial )?pressure|\bmap\b/i,
    pick: (e) => unique([...ids(e, ["risk-map", /^drug-/]), ...e.filter((entry) => entry.label === "Observations" || (entry.kind === "theatre" && entry.verbatim !== true && /pressure|hypotens|vasopress|norepi|noradren/i.test(entry.text)))]).slice(0, 8) },
  { id: "heart", match: /\b(?:heart rate|pulse)\b|brady|tachy/i,
    pick: (e) => unique(ids(e, ["risk-hr"])) },
];

/** The intent a question asks, or null. */
export const intentOf = (question: string): Intent | null => INTENTS.find((item) => item.match.test(question)) ?? null;
/** True when the question asks about the pressure or the rate, not both: used to keep the single-reading sources to those named. */
export const namesMap = (question: string) => WHAT_MAP.test(question);
export const namesRate = (question: string) => WHAT_RATE.test(question);
