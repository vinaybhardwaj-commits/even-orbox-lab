import type { Entry } from "./facts";
import { KIND_NAMES, NEEDS_ORDER_WORDS, kindsAsked, lineIsKind, type DrugKind } from "./drug-kinds";

// Which entries answer a question. Two ways: the questions a covering doctor asks (INTENTS, each with the sources that belong to it), and a word match
// over every entry (retrieve), which gives nothing when the record holds no word the question depends on.

/** Words every question has: they decide nothing. */
const STOP = new Set(["the", "and", "for", "are", "was", "were", "what", "when", "where", "which", "who", "whom", "how", "why", "did", "does", "has", "have", "had", "with", "this", "that", "from", "about", "any", "there", "their", "his", "her", "him", "she", "they", "them", "been", "being", "than", "then", "into", "out", "its", "not", "can", "could", "would", "should", "now", "still", "again", "also", "after", "before", "tell", "give", "please", "take", "taken", "long", "term", "much", "many", "done", "is", "of", "to", "do", "get", "got", "ever", "during", "while", "just", "only", "some", "other", "very", "you", "your", "his", "our", "yet", "own", "one", "two", "on", "in", "at", "by", "or", "if", "it", "be", "an", "as", "no", "so", "up", "me", "my", "we", "am", "ok"]);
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
  // A medicine name may be spelled a little differently: two letters on a word of six or more, one on five.
  const limit = a.length >= 6 ? 2 : a.length >= 5 ? 1 : 0;
  // Spelling differences keep the length within one letter ("religion" is not "region").
  if (!limit || Math.abs(a.length - b.length) > Math.min(limit, 1)) return false;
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
  // A room speech line never answers through this word match: it answers only through a named route or a model citation.
  const scored = entries.map((entry, index) => {
    const hits = base.filter((word) => has(index, word));
    return { entry, hits: hits.length, score: hits.reduce((sum, word) => sum + (idf.get(word) ?? 0), 0) };
  }).filter((item) => item.hits > 0 && item.score / total > 0.5 && (base.length > 2 || item.hits === base.length) && item.entry.kind !== "speech");
  const top = scored.sort((a, b) => b.score - a.score).slice(0, limit);
  // `full`: the entries that hold every word asked. When the model finds no answer in them the record still holds the field, so they are shown as written.
  return Object.assign(top.map((item) => item.entry), { full: top.filter((item) => item.hits === base.length).map((item) => item.entry) });
}

// ---- The questions a covering doctor asks ----------------------------------------------------------------------------------

export type Intent = { id: string; match: RegExp; pick: (entries: Entry[]) => Entry[]; /** Where the progress notes answer when the PAC holds nothing for the field. */ notes?: RegExp };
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
  // The words doctors use for each field of the record: ASA, fasting, home medicines, airway, findings and the rest. Each answers from the record field or the Handover figure.
  { id: "under65", match: /(?:minutes?|time|how long|duration|how many).{0,40}(?:under|below|less than|<)\s*65|(?:under|below|<)\s*65.{0,40}(?:minutes?|time|how long|duration)|hypotens\w*.{0,25}(?:minutes?|how long|duration|time)|(?:minutes?|how long|duration).{0,25}hypotens/i,
    pick: (e) => ids(e, ["under65"]) },
  { id: "asa", match: /^(?!.*(?:apgar|\bsasa?\b)).*(?:\basa\b|physical status|anaesthetic risk class)/i,
    pick: (e) => unique(ids(e, ["f-pac-asa", "pac-main"])) },
  { id: "fasting", match: /\bfast(?:ing|ed)?\b|\bnpo\b|\bnbm\b|nil (?:by|per) mouth|nothing by mouth|last (?:meal|ate|food|oral)|when did .{0,25}\beat\b|\bstop(?:ped)? (?:eating|drinking|food)\b|\bhad (?:his|her|any) (?:last )?(?:meal|food)\b/i,
    pick: (e) => unique(ids(e, ["f-pac-fasting", "pac-main"])), notes: /\bnpo\b|\bnbm\b|nil (?:by|per) mouth|nothing by mouth|\bfasting\b/i },
  { id: "allergies", match: /allerg|reaction to (?:any )?(?:drug|medicine)/i,
    pick: (e) => unique(ids(e, ["f-pac-allergies", "pac-medicines"])), notes: /allerg/i },
  { id: "conditions", match: /co-?morbid\w*|\b(?:does|did|has|have|is|was)\b.{0,30}\b(?:diabet\w*|hypertens\w*|high (?:blood )?pressure|asthma\w*|thyroid|heart disease|kidney disease|epilep\w*)|\b(?:medical|past|health) (?:history|conditions?|problems?)\b|\bconditions?\b|\billnesses\b|\bdiseases\b|\bhistory of\b/i,
    pick: (e) => unique(ids(e, ["f-pac-comorbidities", "pac-conditions", "f-pac-history"])), notes: /co-?morbid|\bk\/c\/o\b|known case|history of|\bh\/o\b|diabet|hypertens|asthma|thyroid/i },
  { id: "age", match: /\bhow old\b|\bage\b|\byears? old\b|\byear-old\b/i,
    pick: (e) => ids(e, ["age"]), notes: /\b\d{1,3}\s*(?:y|yr|yrs|years?|months?|mths?)\b|\bage\b/i },
  { id: "home-medicines", match: /\b(?:home|long.?term|regular|usual|daily|chronic)\b[\w\s-]{0,30}?\b(?:medicines?|medications?|meds|drugs|tablets)\b|(?:home|long.?term|regular|usual|daily|chronic|existing|current|routine|pre-?op\w*)\s+(?:medicines?|medications?|meds|drugs|tablets|treatment)|(?:medicines?|medications?|meds|tablets|drugs)\s+(?:at home|taken at home|long.?term|regularly|usually|before (?:the )?(?:surgery|admission))|\b(?:takes?|taking|taken)\b.{0,25}\b(?:medicines?|medications?|meds|tablets)\b|what (?:medicines?|medications?|meds|tablets|drugs)\b.{0,30}\b(?:take|taking|on)\b/i,
    pick: (e) => unique(ids(e, ["f-pac-medications", "pac-medicines"])) },
  { id: "airway", match: /airway|mallampati|\bmp\s*(?:class|grade|score)?\s*[1-4]\b|difficult (?:intubation|airway)|neck (?:movement|extension)|mouth opening|thyromental|dentition/i,
    pick: (e) => unique(ids(e, ["f-pac-airway", "pac-airway"])) },
  { id: "diagnosis", match: /\bdiagnos\w*|what (?:is|was) wrong|\bindication\b|why (?:was|is|did) .{0,25}(?:surgery|operation|operated)|reason for (?:the )?(?:surgery|operation)/i,
    pick: (e) => unique(ids(e, ["f-pac-diagnosis", "f-pac-history", "f-pac-planned_operation", "operation"])) },
  { id: "anaesthesia", match: /\banaesthesia\b|\banesthesia\b|\banaesthetic\b|\banesthetic\b|type of anaesth|\bspinal\b|\bepidural\b/i,
    pick: (e) => unique(ids(e, ["f-pac-anaesthesia_plan", "anaesthesia-type", "pac-main"])) },
  { id: "plan", match: /^(?!.*(?:post.?op|after surgery|orders?)).*\bplan\b/i,
    pick: (e) => unique(ids(e, ["f-pac-anaesthesia_plan", "f-pac-plan", "anaesthesia-type"])) },
  { id: "findings", match: /\bfindings?\b|what (?:was|were|did\b.{0,25}) (?:found|find|see|seen)\b|what .{0,25}\b(?:found|find)\b/i,
    pick: (e) => unique(ids(e, ["f-ot-findings"])) },
  { id: "steps", match: /\bsteps?\b|how was (?:the )?(?:surgery|operation|procedure) (?:done|performed|carried out)|\btechnique\b/i,
    pick: (e) => unique(ids(e, ["f-ot-steps"])) },
  { id: "drains", match: /\bdrains?\b|\bdrainage\b/i,
    pick: (e) => unique(ids(e, ["drain", "f-ot-drains"])) },
  { id: "implants", match: /\bimplants?\b|\bprosthes\w+|\bscrews?\b|\bplates?\b|\bmesh\b|\bgraft\b|\bstent\b/i,
    pick: (e) => unique(ids(e, ["f-ot-implants"])) },
  { id: "specimens", match: /\bspecimens?\b/i,
    pick: (e) => unique(ids(e, ["f-ot-specimens"])) },
  { id: "complications", match: /complications?|anything go wrong|\badverse\b/i,
    pick: (e) => unique(ids(e, ["f-ot-complications"])) },
  { id: "red-cells", match: /red (?:blood )?cells?|\bprbc\b|\brbc\b|packed (?:red )?cells?|transfus\w+|units? of blood|blood (?:was )?given/i,
    pick: (e) => unique(ids(e, ["rbc", "f-ot-blood_given"])) },
  // When the patient moved to a place and how long: the transfers of the record, then the place now.
  { id: "place-time", match: /\b(?:icu|intensive care|special care|ward|hdu|recovery)\b.{0,40}\b(?:time|when|how long|since|arriv\w*|admitted|admission|shift\w*|moved|transfer\w*)\b|\b(?:when|what time|how long|since when)\b.{0,40}\b(?:icu|intensive care|special care|ward|hdu|recovery|moved|shifted|transferred)\b|\b(?:icu|ward) (?:time|stay)\b/i,
    pick: (e) => unique([...e.filter((entry) => entry.label === "Transfer"), ...ids(e, ["now-place", "now-discharged", "now-left"])]) },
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
  { id: "orders", match: /(?:post.?operative|post.?op|after surgery).{0,20}(?:orders?|plan)|orders? (?:after|post)|what are the orders|(?:current|active|latest|all) orders?/i,
    // Every set of orders the record holds, newest first, each with the time it was written.
    pick: (e) => unique([...ids(e, ["orders-latest", /^orders-\d+$/]), ...ids(e, ["ot-orders"])]).slice(0, 8) },
  { id: "pressure", match: /blood pressure|\bbp\b|hypotens|mean (?:arterial )?pressure|\bmap\b/i,
    pick: (e) => unique([...ids(e, ["risk-map", /^drug-/]), ...e.filter((entry) => entry.label === "Observations" || (entry.kind === "theatre" && entry.verbatim !== true && /pressure|hypotens|vasopress|norepi|noradren/i.test(entry.text)))]).slice(0, 8) },
  { id: "heart", match: /\b(?:heart rate|pulse)\b|brady|tachy/i,
    pick: (e) => unique(ids(e, ["risk-hr"])) },
];

/** The entries an intent gives: its record fields; when the record has none, the progress notes that hold the field (before surgery, when there is no PAC). */
export function pickFor(intent: Intent, entries: Entry[]): Entry[] {
  const chosen = intent.pick(entries);
  if (chosen.length || !intent.notes) return chosen;
  const notes = intent.notes;
  return entries.filter((entry) => entry.kind === "record" && entry.label === "Progress note" && notes.test(entry.text)).slice(0, 3);
}
/** The intents that name a field of the record: when the field is empty, "Not in the record." is a fact. */
const FIELD_INTENTS = new Set(["asa", "fasting", "allergies", "conditions", "age", "home-medicines", "airway", "diagnosis", "anaesthesia", "plan", "findings", "steps", "drains", "implants", "specimens", "complications", "red-cells", "baseline"]);
export const namesField = (intent: Intent | null) => Boolean(intent && FIELD_INTENTS.has(intent.id));

const ORDER_WORDS = /\b(?:after|post|ordered?|orders?|prescribed|written|plan|started|advised|instructions?|now|today|tonight)\b/i;
const KIND_GUARD = /allerg|\b(?:home|long.?term|regular|usual)\b/i;
const orderSetEntries = (entries: Entry[]) => { const sets = entries.filter((entry) => /^orders(?:-latest|-\d+)$/.test(entry.id) && entry.lines?.length); return sets.length ? sets : entries.filter((entry) => entry.id === "ot-orders" && entry.lines?.length); };
/** True when the record holds any order set. */
export const holdsOrders = (entries: Entry[]) => orderSetEntries(entries).length > 0;
/**
 * A question about orders by kind (antibiotic, pain medicine, blood thinner and the rest): the order lines of that kind from every order set, word for word,
 * each under the name and time of its set. Null when the question asks for no kind. A drug that is not in the table is not classed.
 */
export function kindEntries(question: string, entries: Entry[]): Entry[] | null {
  if (KIND_GUARD.test(question)) return null;
  const asked = kindsAsked(question).filter((kind) => !NEEDS_ORDER_WORDS.includes(kind) || ORDER_WORDS.test(question));
  if (!asked.length) return null;
  const out: Entry[] = [];
  for (const set of orderSetEntries(entries)) {
    const lines = (set.lines ?? []).filter((line) => asked.some((kind: DrugKind) => lineIsKind(line, kind)));
    if (lines.length) out.push({ ...set, id: `${set.id}-kind`, text: lines.join("; "), detail: undefined, lines });
  }
  return out;
}
export const kindWords = (question: string) => kindsAsked(question).map((kind) => KIND_NAMES[kind]);

/** How many content words of the question an entry holds. */
export function contentHits(question: string, entry: Entry): number {
  const bag = new Set(`${entry.label} ${entry.text} ${entry.detail ?? ""}`.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(stem));
  return baseTerms(question).filter((word) => [word, ...(SYNONYM[word] ?? []).map(stem)].some((variant) => bag.has(variant) || (variant.length >= 5 && [...bag].some((held) => near(variant, held))))).length;
}

/** The intent a question asks, or null. */
export const intentOf = (question: string): Intent | null => INTENTS.find((item) => item.match.test(question)) ?? null;
/** True when the question asks about the pressure or the rate, not both: used to keep the single-reading sources to those named. */
export const namesMap = (question: string) => WHAT_MAP.test(question);
export const namesRate = (question: string) => WHAT_RATE.test(question);

/**
 * Questions that name a thing the record does not hold, though a nearby field has a similar word: the pressure on day one, the drain output, the antibiotic
 * before surgery. The answer never comes from the nearby field: it is the model's reading of the whole record, or with no model the reply that names no answer.
 */
const DAY_ONE = /\bday[- ]?(?:one|1|two|2)\b|\bfirst day\b|\bnext day\b|\bpost-?op(?:erative)? day\b|\btomorrow\b/i;
const DRAIN_OUTPUT = /\bdrain\w*\b.{0,30}\b(?:output|amount|volume|collected|how much|ml)\b|\b(?:output|amount|volume|how much)\b.{0,30}\bdrain\w*\b/i;
const PRE_OP_KIND = /\bpre-?op\w*\b|\bbefore (?:the )?(?:surgery|operation|incision|induction)\b/i;
export function namesUnheldThing(question: string, intent: Intent | null): boolean {
  if (DAY_ONE.test(question) && (!intent || ["pressure", "heart", "single"].includes(intent.id))) return true;
  if (DRAIN_OUTPUT.test(question)) return true;
  return PRE_OP_KIND.test(question) && kindsAsked(question).length > 0 && /antibiotic/i.test(kindsAsked(question).join(" "));
}
