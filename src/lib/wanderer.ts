import type { CasePack } from "./case-types";
import { ageOf, childAge, lineOrigin, packAge, parseAsa, recordAsa, rankFact, recordRbc, serviceNamed, serviceOf, type RiskContext, type RiskSource } from "./risk";
import { patientWindowMs } from "./milestones";
import { englishText } from "./transcript";
import { cleanRows } from "./vitals";

// Unplanned ICU admission after anaesthesia, Wanderer 2013 (Anesthesiology 119:516-24, doi 10.1097/ALN.0b013e31829ce8fd, Table 3).
// Computed here by rule; no model is called. Definitions and our readings: docs/RISK-SCORES.md.

export const CONSTANT = -7.193;
/** The paper's coefficients (Table 3). */
export const BETA = {
  eryUnits: 0.092,
  norepinephrine: 0.917,
  epinephrine: 2.295,
  vasopressin: 0.845,
  centralLine: 0.718,
  arterialLine: 1.983,
  arterialDelay: 0.183,
  heartRate: 0.018,
  mapEpisodes: 0.018,
  labs: 0.414,
  spo2Fio2: 0.401,
  asa: 0.409,
  emergency: 1.699,
  age: -0.005,
  highRisk: 0.362,
  length: 0.003,
} as const;
/** The paper's screening threshold: predicted probability of 5 %. */
export const THRESHOLD = 0.05;

export type WandererTerms = {
  eryUnits: number; norepinephrine: boolean; epinephrine: boolean; vasopressin: boolean; centralLine: boolean; arterialLine: boolean; arterialDelay: boolean;
  heartRate: number; mapEpisodes: number; labs: boolean; spo2Fio2: boolean; asa: number; emergency: boolean; age: number; highRisk: boolean; length: number;
};

const ZERO: WandererTerms = { eryUnits: 0, norepinephrine: false, epinephrine: false, vasopressin: false, centralLine: false, arterialLine: false, arterialDelay: false, heartRate: 0, mapEpisodes: 0, labs: false, spo2Fio2: false, asa: 0, emergency: false, age: 0, highRisk: false, length: 0 };

/** c + sum(beta x). */
export function logit(terms: Partial<WandererTerms>): number {
  const t = { ...ZERO, ...terms };
  return CONSTANT + (Object.keys(BETA) as (keyof typeof BETA)[]).reduce((sum, key) => sum + BETA[key] * Number(t[key]), 0);
}
export const probability = (value: number) => 1 / (1 + Math.exp(-value));

// ---- Inputs from the rows --------------------------------------------------------------------------------------

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** Blocks of `ms` from `from`: the values of each block, in block order. */
function blocks(rows: { t: number; v: number }[], from: number, ms: number): { start: number; values: number[] }[] {
  const map = new Map<number, number[]>();
  for (const row of rows) { const k = Math.floor((row.t - from) / ms); map.set(k, [...(map.get(k) ?? []), row.v]); }
  return [...map.entries()].sort((a, b) => a[0] - b[0]).map(([k, values]) => ({ start: from + k * ms, values }));
}

/** 6-minute blocks; the median of every MAP value (cuff and invasive) in the block; the number of blocks whose median is under 65. */
export function mapEpisodes(rows: { t: number; v: number }[], from: number): number {
  return blocks(rows, from, 6 * 60000).filter((block) => median(block.values) < 65).length;
}

/** 5-minute blocks; a block needs at least 3 SpO2 and 3 FiO2 values (both in percent); the lowest block ratio, with the block start. */
export function lowestSpo2Fio2(spo2: { t: number; v: number }[], fio2: { t: number; v: number }[], from: number): { ratio: number; t: number } | null {
  const a = new Map(blocks(spo2, from, 5 * 60000).map((block) => [block.start, block.values]));
  let lowest: { ratio: number; t: number } | null = null;
  for (const block of blocks(fio2, from, 5 * 60000)) {
    const s = a.get(block.start);
    if (!s || s.length < 3 || block.values.length < 3) continue;
    const ratio = median(s) / median(block.values);
    if (!lowest || ratio < lowest.ratio) lowest = { ratio, t: block.start };
  }
  return lowest;
}

// ---- Statements: given drugs, blood, labs, a central line ---------------------------------------------------------

const NEGATION = /\b(?:no|not|nil|none|without|never|n't|didn't|dont|don't|wasn't|isn't|aren't|if|in case|incase|might|may|should|maybe|ready|prepare[d]?|stand ?by|plan(?:ned)?|will|shall|need(?:ed)?|want|ask(?:ed)? for|bring|get)\b/i;
const GIVEN = /\b(?:start(?:ed|ing)?|begin|began|commenc\w*|giv(?:en|ing|e)|gave|run(?:ning)?|infus\w*|bolus\w*|push(?:ed)?|added|adding|increas\w*|hung|going|goes|flowing|connect(?:ed|ing)?|continu\w*|still (?:on|running|going))\b/i;
const DRUGS: { key: "norepinephrine" | "epinephrine" | "vasopressin"; name: RegExp }[] = [
  { key: "norepinephrine", name: /\b(?:nor-?adrenaline|norepinephrine|nor ?ad|noradr\w*)\b/i },
  { key: "epinephrine", name: /\b(?:adrenaline|epinephrine)\b/i },
  { key: "vasopressin", name: /\b(?:vasopressin|pitressin)\b/i },
];
/** Adrenaline in a local anaesthetic mix, a pledget or a nasal pack is not a vasopressor given. */
const LOCAL_ADRENALINE = /\b(?:lignocaine|lidocaine|xylocaine|bupivacaine|pledget\w*|patt?ie?s?|topical|soaked|infiltrat\w*|local|cotton|nasal|packing|1\s*(?:in|:|\/)\s*\d{3,})\b/i;
const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, a: 1, single: 1 };
// Blood: the product words (PRBC, PRPC, packed cells, blood) and the container words (bag, unit, pint). A container word alone needs a count,
// a giving word and no other product in the sentence (saline, fluid, heparin ...).
const BLOOD_PRODUCT = /\b(?:prbc|prc|prpc|rbc|packed (?:red )?cells?|red (?:blood )?cells?|blood)\b/i;
const BLOOD_CONTAINER = /\b(?:bags?|units?|pints?)\b/i;
const NOT_BLOOD = /\b(?:saline|fluid|ringer|crystalloid|colloid|albumin|plasma|ffp|platelets?|cryo|heparin|insulin|oxytocin|mannitol|urine|drain|antibiotic|paracetamol|garbage|dustbin|specimen|oxygen|icu|burn)\b/i;
const BLOOD_DEVICE = /\bblood (?:pump|warmer|set|line)\b/i;
const BLOOD_GIVEN = /\b(?:transfus\w*|giv(?:en|ing|e)|gave|start(?:ed|ing)?|running|run|hung|put|received|infus\w*|going(?: in| on)?|gone (?:in|on)|went (?:in|on)|on flow|flowing|on the way in|connect(?:ed|ing)?|continu\w*|still (?:on|running|going))\b/i;
const LAB = /\b(?:abg|apg|blood gas|labs?|hb check|hb|haemoglobin|hemoglobin|lactate|sugar report|electrolytes?|sample sent|blood (?:sample )?cultures?|blood (?:samples? )?sent for cultures?|cultures? of (?:the )?blood)\b/i; // "apg" is how the transcript renders ABG
/** Words that take the drug, blood or lab that follows them out of this patient's record: "except norad", "hold norad", "without blood". Read in the same clause, before the word. */
const EXCLUDE = /\b(?:except|excluding|exclude|other than|apart from|without|not|no|hold|holding|stop|stopped|stopping|off)\b/i;
/** Blood going away from the patient, or never used. */
const BLOOD_AWAY = /\b(?:to the (?:blood )?bank|back to (?:the )?(?:blood )?(?:bank|lab|store|fridge)|(?:send|sending|sent|take|taking|taken)\b[^.;,]{0,20}\bback|return\w*|wasted?|discard\w*|unused)\b/i;
/** A lab report from another day or another place is not an intra-operative lab. */
const OTHER_DAY = /\b(?:yesterday|last (?:week|month|night|time)|day before|previous\w*|earlier (?:admission|report)|pre-?op\w*|pre-?operative|before surgery|old (?:report|result|abg|lab|labs|sample)s?|outside (?:report|lab)|(?:from|in|on|at) (?:the )?(?:ward|home))\b/i;
/** A plan or a future form: not given yet. "going to start", "to be sent", "tomorrow", "in ICU" with a future form. */
const FUTURE = /\b(?:going to (?:start|give|send|do|be|run|put|hang|hung|use|need|take|connect|begin|transfuse)|(?:is|are|am) to (?:start|give|send|do|be|run|put|hang|use|take|connect|begin)|to be (?:started|given|sent|done|run|put|hung|used|transfused|checked|taken|drawn|connected|begun|repeated)|tomorrow|tonight|later|soon|next (?:hour|day|time)|after (?:the )?(?:surgery|case|operation))\b/i;
/** Equipment words: with only a weak giving word ("going", "connected", "hung") the line is about the kit, not the patient. */
const EQUIPMENT = /\b(?:pumps?|syringes?|giving sets?|sets?|vials?|ampoules?|primed|priming|prime|trolley|tray|shelf|driver|cassette|drawn up|diluted|loaded|stand)\b/i;
const WEAK_GIVEN = /^(?:going|goes|connect\w*|hung)$/i;
const LAB_DONE = /\b(?:sent|done|came|come|back|got|result\w*|report\w*|checked|drawn|taken|send|ready)\b/i;
const CENTRAL = /\b(?:central line|central venous|cvc|cvp line|triple lumen|ij(?:v)? line|subclavian line|picc)\b/i;
const CENTRAL_DONE = /\b(?:placed|inserted|cannulated|in situ|secured|already|has|had|there is|present|put in|fixed|cvp)\b/i;

/** `slot`: the slot of the note line or note-seed item the sentence comes from; absent for the anaesthesia note and the speech. */
type Unit = { text: string; source: RiskSource; t: number | null; slot?: string; before?: boolean };
type Found<T> = { value: T; source: RiskSource; t: number | null };

/** Sentences of a text, each judged alone: a negation in one sentence does not cancel a statement in the next. */
const sentencesOf = (text: string) => text.split(/(?<=[.!?;])\s+|\n+/).map((part) => part.trim()).filter(Boolean);

/** Every sentence the pack holds, by source in the order they are read: saved OT note, note seed, anaesthesia note, then speech. */
export function statementUnits(pack: CasePack, context: RiskContext): Unit[] {
  const units: Unit[] = [];
  // In the order of the rank, so the first sentence that states a fact is the highest source that states it: our signed note, the hospital's note, our unsigned draft, then the rest.
  // Signed: the surgeon's statement. Unsigned: each sentence keeps its own line origin (heard, record), as blood loss does.
  const originOf = (source: string | undefined, from?: string): RiskSource => lineOrigin(context.saved?.signed === true, source, from);
  const day = operationDay(pack);
  const before = (text: string) => beforeOperation(text, day);
  const savedUnits = (context.saved?.lines ?? []).flatMap((line) => sentencesOf(line.text).map((text) => ({ text, source: originOf(line.source, line.from), t: null, slot: line.slot, before: before(text) })));
  if (context.saved?.signed) units.push(...savedUnits);
  for (const item of pack.noteSeed?.items ?? []) if (item.source === "ot_note") for (const text of sentencesOf(item.text)) units.push({ text, source: "ot_note", t: item.t_rel_ms, slot: item.slot, before: before(text) });
  if (!context.saved?.signed) units.push(...savedUnits);
  const anaesthesia = pack.meta.anaesthesia;
  if (anaesthesia && typeof anaesthesia === "object") for (const value of Object.values(anaesthesia)) for (const text of Array.isArray(value) ? value.map(String) : typeof value === "string" ? sentencesOf(value) : []) units.push({ text, source: "anaesthesia", t: null });
  for (const line of pack.transcript ?? []) if (line.kind !== "noise" && line.kind !== "social") for (const text of sentencesOf(englishText(line))) units.push({ text, source: "heard", t: line.t_rel_ms });
  return units;
}

// A line of the note or the note seed is read from every slot that states what was done (steps, findings, closure, blood, anaesthesia, plan and the rest),
// through the words of its kind (below). It is not read from the slots whose content is a list of items put there, not a statement: the specimens, the implants
// and the drains. A red cell bag typed in the drain slot, a lab in the implant slot, a pressor in the specimens: these name the item, not what was done.
// The anaesthesia note and the speech carry no slot and are read as before.
const LISTED_SLOTS = new Set(["specimens", "implants", "implant", "drains", "drain"]);
// An order or a plan says what is to be done after the operation, never what was done in theatre; history says what was before it. Neither is an event of this operation.
// Plan and order slots: postop_plan (generic, facial, knee), postop (lap chole), post_op_orders (the form's own key) and the same under other spellings.
// History slots: pre_op_diagnosis (generic), indication_side (knee), indication_wound (facial), diagnosis (lap chole, the pre-operative one), history, indication.
const PLAN_SLOTS = new Set(["postop_plan", "postop", "post_op_orders", "postop_orders", "post_op_plan", "orders", "plan"]);
const HISTORY_SLOTS = new Set(["pre_op_diagnosis", "preop_diagnosis", "indication_side", "indication_wound", "indication", "diagnosis", "history"]);
// A line of the note sets a fact only when the act's own verb is in a done form and governs that act (in the same clause as the drug, the blood, the line or the lab).
// A line that is an order, a plan, advice, a consent or a request sets nothing; neither does a line about the time before the operation. Prefer missing a true act to reading a false one.
const ORDER_VERB = /\b(?:transfuse|give|send|start|continue|check|insert|repeat|keep|monitor|infuse|run|hang|draw|cannulate|place|arrange|order|restart|resume|commence|begin|increase|wean|titrate|prepare|ensure|review|consider|recheck|re-check|organi[sz]e|book|request|ask|advise|reserve|get|bring)\b/i;
const ORDER_WORD = /\b(?:advis\w*|advice|kindly|please|pls|needs?|required?|requires?|requirement|consent\w*|plan(?:s|ned)?|will|shall|should|if|when|once|after|pending|await\w*|to be|recommend\w*|suggest\w*)\b/i;
const ORDER_LEAD = /\b(?:post-?op(?:erative)?|icu|ward|advice|orders?|plan|instructions?)\s*:|\b(?:post-?op(?:erative)?|icu|ward|advice|orders?)\s+[-\u2013\u2014]\s/i;
const TO_NOT_VERB = /\b(?:due|owing|up|according|secondary|related|compared|similar|prior|close|next|back|sent|taken|shifted|moved|transferred|went|gone|goes|going)\s+to\b/gi;
const TO_VERB = /\bto\s+(?:be\s+)?(?!(?:the|a|an|his|her|its|their|this|that|icu|hdu|pacu|ccu|sicu|nicu|ward|lab|laboratory|theatre|recovery|ot|bank|patient|me|us|them|him)\b)[a-z]{3,}/i;
const isOrderText = (text: string) => ORDER_VERB.test(text) || ORDER_WORD.test(text) || ORDER_LEAD.test(text) || TO_VERB.test(text.replace(TO_NOT_VERB, " "));
/** The done form of each kind of act. */
const DONE_BLOOD = /\b(?:transfused|given|gave|received|infused|started|running|went in|gone in)\b/i;
const DONE_DRUG = /\b(?:started|running|infused|given|gave)\b/i;
const DONE_LINE = /\b(?:inserted|placed|cannulated)\b/i;
const DONE_LAB = /\b(?:sent|drawn|done|checked)\b/i;
const BLOOD_NAME = new RegExp(`${BLOOD_PRODUCT.source}|${BLOOD_CONTAINER.source}`, "i");
const DRUG_NAME = new RegExp(DRUGS.map((item) => item.name.source).join("|"), "i");
/** A clause that names the act and holds its done verb (a lab: or a result figure after the lab word). */
function actDone(raw: string, name: RegExp, done: RegExp, result = false): boolean {
  const text = normalize(raw);
  if (result && new RegExp(`(?:${name.source})[^.;]{0,40}\\d`, "i").test(text)) return true;
  return text.split(CLAUSE).some((clause) => name.test(clause) && done.test(clause));
}
const DONE_OF = { blood: [BLOOD_NAME, DONE_BLOOD], drug: [DRUG_NAME, DONE_DRUG], line: [CENTRAL, DONE_LINE], lab: [LAB, DONE_LAB] } as const;
/** Time before the operation: where it happened (casualty, the ward, outside) or when (admission, yesterday, pre-op, a date before the operation day). */
const PRE_OPERATIVE = /\b(?:(?:in|at|from) (?:the )?(?:casualty|er|ed|emergency(?: room| department)?|ward|opd|clinic|home)|(?:at|on|during|since) (?:the )?(?:admission|presentation|arrival)|pre-?op\w*|pre-?operative\w*|before (?:the )?(?:surgery|operation|procedure|induction|theatre)|yesterday|last (?:night|week|month|time)|day before|days? ago|weeks? ago|earlier|previous\w*|outside|referring|referred|old (?:report|result|abg|lab|labs|sample)s?)\b/i;
const MONTH = "jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec";
const DAY_MS = 86400000;
/** Calendar days (UTC day numbers) named in a text: 17/11, 17/11/2026, 17-11-2026, 2026-11-17, 17 Nov, 17 Nov 2026, Nov 17. */
function datesIn(text: string, year: number | null): number[] {
  const out: number[] = [];
  const add = (y: number | null, m: number, d: number) => { if (m >= 1 && m <= 12 && d >= 1 && d <= 31) out.push(Math.floor(Date.UTC(y ?? year ?? 1970, m - 1, d) / DAY_MS)); };
  const mon = (name: string) => MONTH.split("|").indexOf(name.slice(0, 3).toLowerCase()) + 1;
  const full = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));
  for (const m of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) add(Number(m[1]), Number(m[2]), Number(m[3]));
  for (const m of text.matchAll(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})\b/g)) add(full(m[3]), Number(m[2]), Number(m[1]));
  for (const m of text.matchAll(/\b(\d{1,2})\/(\d{1,2})\b(?![/.-]\d)/g)) add(null, Number(m[2]), Number(m[1]));
  for (const m of text.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH})[a-z]*\\.?(?:,?\\s+(\\d{4}))?`, "gi"))) add(m[3] ? Number(m[3]) : null, mon(m[2]), Number(m[1]));
  for (const m of text.matchAll(new RegExp(`\\b(${MONTH})[a-z]*\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`, "gi"))) add(m[3] ? Number(m[3]) : null, mon(m[1]), Number(m[2]));
  return out;
}
/** The operation day of the pack (UTC day number), or null when the pack's date is unreadable. */
function operationDay(pack: CasePack): { day: number; year: number } | null {
  const raw = String(pack.meta.date ?? "");
  const year = /\b(20\d{2})\b/.exec(raw)?.[1];
  const found = datesIn(raw, year ? Number(year) : null)[0];
  if (found !== undefined && year) return { day: found, year: Number(year) };
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? null : { day: Math.floor(parsed / DAY_MS), year: new Date(parsed).getUTCFullYear() };
}
/** Whether a line speaks of the time before the operation. A date other than the operation day counts as before (an unreadable operation day reads every date as before). */
function beforeOperation(text: string, day: { day: number; year: number } | null): boolean {
  if (PRE_OPERATIVE.test(text)) return true;
  return datesIn(text, day?.year ?? null).some((d) => day === null || d < day.day);
}
const refused = (unit: Unit) => unit.slot !== undefined && (LISTED_SLOTS.has(unit.slot) || PLAN_SLOTS.has(unit.slot) || HISTORY_SLOTS.has(unit.slot));
/** A sentence of the note or the note seed is read only when it is a statement of a done act of this operation. The anaesthesia note and the speech carry no slot and are read as before. */
const readable = (units: Unit[], kind: "blood" | "drug" | "line" | "lab") => units.filter((unit) => {
  if (unit.slot === undefined) return true;
  if (refused(unit) || unit.before || isOrderText(unit.text)) return false;
  const [name, done] = DONE_OF[kind];
  return actDone(unit.text, name, done, kind === "lab");
});
/** A specimen for pathology, or pus, tissue, a swab or any material sent for culture, Gram stain or sensitivity, is not a laboratory test sent during the operation. Only a BLOOD culture is a lab. */
const SPECIMEN = /\b(?:histo\w*|patholog\w*|specimens?|biops\w*|cytolog\w*|frozen section|formalin|hpe|cultures?|gram|sensitivit\w*|swabs?|pus|c ?(?:&|\/|and) ?s)\b/i;
const BLOOD_CULTURE = /\bblood (?:sample )?cultures?\b|\bblood (?:samples? )?sent for cultures?\b|\bcultures? of (?:the )?blood\b/gi;
/** The note's own statement that no blood was given. */
const NO_BLOOD = /\b(?:no|nil|zero|none|not any)\b[^.;]{0,30}\b(?:blood|red (?:blood )?cells?|prbc|transfus\w*|units?)\b|\b(?:blood|red (?:blood )?cells?|prbc)\b[^.;]{0,20}\b(?:not|never|nil|none|wasn't|was not)\b[^.;]{0,15}\b(?:given|transfused|needed|required)\b/i;

/** Red cells given, ranked per fact: our signed note, the hospital record (from the case end on), then the sentences of the rest. */
export function rankedBlood(pack: CasePack, units: Unit[], saved: RiskContext["saved"], ended: boolean): Found<number> | null {
  // Our signed note: a positive statement of units given wins; else its own statement that no blood was given counts as zero units and outranks the hospital record.
  const signedZero = saved?.signed && (saved.lines ?? []).some((line) => (line.slot === "blood_given" || line.slot === "transfusion") && sentencesOf(line.text ?? "").some((text) => NO_BLOOD.test(normalize(text)) && !/\?\s*$/.test(text))) ? { value: 0, source: "surgeon_note" as RiskSource, t: null } : null;
  const signed = saved?.signed ? givenBlood(units.filter((unit) => unit.source === "surgeon_note")) ?? signedZero : null;
  const rec = ended ? recordRbc(pack) : null;
  const other = givenBlood(units);
  // The hospital note's own statement "no blood given" is a statement of the fact (zero units): a lower source cannot outrank it. With nothing lower to override, nothing is drawn, as before.
  const none = ended && !rec && pack.meta.record?.ot_note?.blood_given === false && other ? { value: 0, source: "ot_note" as RiskSource, t: null } : null;
  return rankFact<Found<number>>({ signed, hospital: rec ? { value: rec.units, source: rec.source, t: null } : none, other });
}

/** A clear statement (central line): the verb is there, no negation, condition or plan, and it is not a question. */
const positive = (text: string, verb: RegExp) => verb.test(text) && !NEGATION.test(text) && !/\?\s*$/.test(text);

/** A negation word is read in its own clause: "No change, norad continues" is not a denial. Phrases that only look like denials are put in plain words first. */
const normalize = (text: string) => text
  .replace(/\b(?:nothing|none|nobody|no one|no other\w*)\s+(?:except|but|other than|apart from|besides)\b/gi, "only")
  .replace(/(?:\b(?:not|never)|n't)\s+(?:been\s+)?(?:stopped|stopping|switched off|turned off|discontinued|weaned off|removed|disconnected|changed)\b/gi, "still")
  .replace(/\bno\s+(?:change|changes|difference|new)\b/gi, "unchanged")
  .replace(/\bgiving sets?\b/gi, "set");
const CLAUSE = /[,;:]|\bbut\b|\bthen\b|\bhowever\b/i;
const BLOCK = new RegExp(`${NEGATION.source}|${FUTURE.source}`, "i");

/** Whether a name is stated without a word of exclusion before it in its clause, or an "off" after it ("norad stays off"). */
function stated(text: string, name: RegExp): boolean {
  for (const match of text.matchAll(new RegExp(name.source, "gi"))) {
    const head = text.slice(0, match.index).split(/[,:]|\bbut\b|\bthen\b/i).pop() ?? "";
    if (EXCLUDE.test(head)) continue;
    const tail = text.slice((match.index ?? 0) + match[0].length).split(/[,;:]|\bbut\b|\bthen\b/i)[0] ?? "";
    if (/^(?:\W*\w+){0,3}?\W+off\b/i.test(tail)) continue;
    return true;
  }
  return false;
}

/**
 * A clear statement: a giving verb in a clause with no negation, condition, plan or future form, that clause naming the thing (or following the clause
 * that names it, with no other name of its own), and not a question. An equipment word allows only a strong verb. Other day or place: not given.
 */
function giving(raw: string, name: RegExp, verb: RegExp): boolean {
  if (/\?\s*$/.test(raw)) return false;
  const text = normalize(raw);
  if (OTHER_DAY.test(text)) return false;
  const clauses = text.split(CLAUSE).map((part) => part.trim()).filter(Boolean);
  const strongOnly = EQUIPMENT.test(text);
  const hit = (clause: string) => {
    const found = new RegExp(verb.source, "gi");
    for (const m of clause.matchAll(found)) if (!(strongOnly && WEAK_GIVEN.test(m[0]))) return true;
    return false;
  };
  for (let i = 0; i < clauses.length; i += 1) {
    const clause = clauses[i];
    if (!hit(clause) || BLOCK.test(clause)) continue;
    if (stated(clause, name)) return true;
    // The name sits in another clause of the sentence ("We are giving two, sir, ... that is in the blood bank"): that clause must be free of negation too.
    if (clauses.some((other, j) => j !== i && !BLOCK.test(other) && stated(other, name))) return true;
  }
  return false;
}
/** "on norad", "norad is on at 5", "on 5 ml per hour of norad": a bare "on" (a trolley, a table) is not giving. */
const onDrug = (name: RegExp) => new RegExp(String.raw`\bon\s+(?:the\s+)?(?:${name.source})|(?:${name.source})\s+(?:is\s+|was\s+|are\s+)?on\s+at\s+\d|\bon\s+\d+(?:\.\d+)?\s*(?:ml|mcg|mg|mics?|micrograms?|units?|u)?\s*(?:/|per\s+)?\s*(?:h|hr|hrs|hour)?\s*(?:of\s+)?(?:${name.source})`, "i");

/** A vasopressor given: a clear statement that names it with a verb of giving and no negation, condition or plan. */
export function givenDrug(all: Unit[], key: (typeof DRUGS)[number]["key"]): Found<true> | null {
  const units = readable(all, "drug");
  const drug = DRUGS.find((item) => item.key === key)!;
  for (const unit of units) {
    if (!giving(unit.text, drug.name, new RegExp(`${GIVEN.source}|${onDrug(drug.name).source}`, "i"))) continue;
    if (key === "epinephrine" && LOCAL_ADRENALINE.test(unit.text)) continue;
    return { value: true, source: unit.source, t: unit.t };
  }
  return null;
}

/** Units of red cells given: the largest count stated in a clear statement ("2 bags have gone on", "we are giving two"), never the sum of repeats; a statement with no count is one unit. */
export function givenBlood(all: Unit[]): Found<number> | null {
  const units = readable(all, "blood");
  let best: Found<number> | null = null;
  const keep = (n: number, unit: Unit) => { if (!best || n > best.value) best = { value: n, source: unit.source, t: unit.t }; };
  for (const unit of units) {
    const text = unit.text;
    if (/\?\s*$/.test(text)) continue;
    if (BLOOD_AWAY.test(text)) continue; // blood going back to the bank is not blood given
    // A blood pump, warmer or set is equipment: it counts only through a count of units with a giving verb, never by itself.
    const bloodWords = new RegExp(`${BLOOD_PRODUCT.source}|${BLOOD_CONTAINER.source}`, "i");
    if (!stated(normalize(text), bloodWords)) continue;
    const product = BLOOD_PRODUCT.test(text);
    const container = BLOOD_CONTAINER.test(text);
    if ((!product && !container) || !giving(text, bloodWords, BLOOD_GIVEN)) continue;
    if (/\b(?:blood loss|blood pressure|bleed\w*|suction\w*|bloody)\b/i.test(text) && !container && !/\b(?:prbc|prc|prpc|rbc|packed)\b/i.test(text)) continue;
    const word = "(\\d+|one|two|three|four|five|six|seven|eight|nine|ten|a|single)";
    const count = new RegExp(`\\b${word}\\s+(?:more\\s+)?(?:units?|bags?|u\\b|pints?)\\b`, "i").exec(text)
      ?? /\b(?:prbc|prc|prpc|rbc)\s*(?:x|×)?\s*(\d+)\b/i.exec(text)
      ?? new RegExp(`\\b(?:giv(?:en|ing|e)|gave|transfus\\w*|hung|put|received)\\s+(?:the\\s+)?${word}\\b`, "i").exec(text);
    if (BLOOD_DEVICE.test(text) && !count) continue; // equipment named with no count
    if (!product && (!count || NOT_BLOOD.test(text))) continue; // a bag or unit of something else
    if (product && !count && !container && !/\b(?:prbc|prc|prpc|rbc|packed)\b/i.test(text)) continue; // "blood" alone is not a unit given
    const n = count ? (Number(count[1]) || NUMBER_WORDS[count[1].toLowerCase()] || 1) : 1;
    keep(n, unit);
  }
  return best;
}

export function labsSent(all: Unit[]): Found<true> | null {
  for (const unit of readable(all, "lab")) {
    if (!LAB.test(unit.text) || SPECIMEN.test(unit.text.replace(BLOOD_CULTURE, " ")) || OTHER_DAY.test(unit.text) || !stated(normalize(unit.text), LAB)) continue;
    // Sent, back, or read; a request for the result ("Has my ABG report come?") shows the sample was taken.
    const asked = /\?\s*$/.test(unit.text) && /\b(?:report|result\w*|come|came|back|ready|value)\b/i.test(unit.text) && !NEGATION.test(unit.text);
    if (asked || giving(unit.text, LAB, LAB_DONE)) return { value: true, source: unit.source, t: unit.t };
  }
  return null;
}

export function centralLineStated(all: Unit[]): Found<true> | null {
  for (const unit of readable(all, "line")) if (CENTRAL.test(unit.text) && positive(unit.text, CENTRAL_DONE)) return { value: true, source: unit.source, t: unit.t };
  return null;
}

export { ageOf };

// ---- The result ------------------------------------------------------------------------------------------------

export type WandererInput = { key: string; label: string; text: string; source?: RiskSource; t?: number; held: boolean };
/** `ageMissing`: the pack holds no age, so there is no probability (p is NaN) and `percent` reads "Age not in this record". */
export type Wanderer = { logit: number; p: number; percent: string; ageMissing: boolean; terms: WandererTerms; inputs: WandererInput[]; notHeld: string[] };

export const AGE_MISSING = "Age not in this record";
const pct = (p: number) => `${(p * 100).toFixed(1)} %`;

/** The Wanderer 2013 unplanned-ICU probability of the pack. An input that is not held counts 0 and is listed in notHeld. */
export function wandererFor(pack: CasePack, context: RiskContext = {}): Wanderer | null {
  if (!pack.physio.length) return null;
  // The model is for adults (16 and over). A planned ICU stay is still scored (owner decision 12 Nov, amendment); the block adds the planned fact line.
  if (childAge(pack) !== null) return null;
  const on = pack.milestones.find((item) => item.kind === "patient_on_table");
  const window = patientWindowMs(pack);
  const start = window !== null && on ? on.t_rel_ms : pack.physio[0].t;
  const end = window !== null && on ? on.t_rel_ms + window : pack.physio[pack.physio.length - 1].t;
  const rows = cleanRows(pack.physio).filter((row) => row.t >= start && row.t <= end);

  const rates = rows.flatMap((row) => (row.hr != null ? [row.hr] : []));
  const heart = rates.length ? rates : rows.flatMap((row) => (row.pulse != null ? [row.pulse] : []));
  // Every MAP value, cuff and invasive: a row that carries both gives both.
  const everyMap = rows.flatMap((row) => [...(row.art ? [{ t: row.t, v: row.art.map ?? Math.round((row.art.sys + 2 * row.art.dia) / 3) }] : []), ...(row.cuff ? [{ t: row.t, v: row.cuff.map ?? Math.round((row.cuff.sys + 2 * row.cuff.dia) / 3) }] : [])]);
  const arterialRows = rows.filter((row) => row.art);
  const arterialLine = arterialRows.length > 0;
  const arterialDelay = arterialLine && arterialRows[0].t - start >= 90 * 60000;
  const spo2 = rows.flatMap((row) => (row.spo2 != null ? [{ t: row.t, v: row.spo2 }] : []));
  const fio2 = pack.physio.filter((row) => row.t >= start && row.t <= end && row.fio2 != null && row.fio2 >= 15 && row.fio2 <= 100).map((row) => ({ t: row.t, v: row.fio2 as number }));
  const ratio = fio2.length ? lowestSpo2Fio2(spo2, fio2, start) : null;

  const units = statementUnits(pack, context);
  const drugs = { norepinephrine: givenDrug(units, "norepinephrine"), epinephrine: givenDrug(units, "epinephrine"), vasopressin: givenDrug(units, "vasopressin") };
  const blood: Found<number> | null = rankedBlood(pack, units, context.saved, true);
  const labs = labsSent(units);
  const stated = centralLineStated(units);
  const centralLine = context.cvp === true || stated !== null;
  const age = packAge(pack);
  const asa = recordAsa(pack)?.value ?? parseAsa(pack.meta.asa) ?? parseAsa(pack.meta.fill?.asa ?? null);
  const service = serviceNamed(pack.meta.record?.service) ?? serviceOf(pack.meta.procedure || pack.manifest.procedure);
  const emergency = (pack.meta as { emergency?: boolean | string | null }).emergency;
  const emergencyHeld = typeof emergency === "boolean" || (typeof emergency === "string" && /^(?:emergency|elective|true|false|yes|no)$/i.test(emergency.trim()));
  const emergencyOn = emergency === true || (typeof emergency === "string" && /^(?:emergency|true|yes)$/i.test(emergency.trim()));
  const minutes = window === null ? null : Math.round(window / 60000);

  const terms: WandererTerms = {
    eryUnits: blood?.value ?? 0,
    norepinephrine: drugs.norepinephrine !== null,
    epinephrine: drugs.epinephrine !== null,
    vasopressin: drugs.vasopressin !== null,
    centralLine,
    arterialLine,
    arterialDelay,
    heartRate: heart.length ? heart.reduce((a, b) => a + b, 0) / heart.length : 0,
    mapEpisodes: everyMap.length ? mapEpisodes(everyMap, start) : 0,
    labs: labs !== null,
    spo2Fio2: ratio !== null && ratio.ratio < 1,
    asa: asa ?? 0,
    emergency: emergencyOn,
    age: age ?? 0,
    highRisk: service?.highRisk ?? false,
    length: minutes ?? 0,
  };

  const inputs: WandererInput[] = [];
  const add = (key: string, label: string, text: string | null, held: boolean, extra: Partial<WandererInput> = {}) => inputs.push({ key, label, text: text ?? "", held, ...extra });
  add("age", "Age", age !== null ? `${age}` : null, age !== null);
  add("asa", "ASA class", asa !== null ? `${asa}` : null, asa !== null);
  add("emergency", "Emergency case", emergencyHeld ? (emergencyOn ? "Yes" : "No") : null, emergencyHeld);
  add("service", "Surgical service", service ? `${service.service}${service.highRisk ? ", high risk" : ""}` : null, service !== null);
  add("heartRate", "Average heart rate", heart.length ? `${Math.round(terms.heartRate)} per minute` : null, heart.length > 0);
  add("mapEpisodes", "MAP below 65 in 6-minute blocks", everyMap.length ? `${terms.mapEpisodes} ${terms.mapEpisodes === 1 ? "episode" : "episodes"}` : null, everyMap.length > 0);
  add("arterialLine", "Arterial line", rows.length ? (arterialLine ? "Yes" : "No") : null, rows.length > 0);
  if (arterialLine) add("arterialDelay", "Arterial line after 90 minutes", arterialDelay ? "Yes" : "No", true);
  add("length", "Case length", minutes !== null ? `${minutes} min` : null, minutes !== null);
  add("spo2Fio2", "Lowest SpO2/FiO2", ratio ? `${ratio.ratio.toFixed(2)}` : null, ratio !== null, ratio ? { t: ratio.t } : {});
  add("centralLine", "Central line", centralLine ? "Yes" : null, centralLine, context.cvp === true ? {} : stated ? { source: stated.source, ...(stated.t !== null ? { t: stated.t } : {}) } : {});
  const found = <T>(item: Found<T> | null): Partial<WandererInput> => (item ? { source: item.source, ...(item.t !== null ? { t: item.t } : {}) } : {});
  add("norepinephrine", "Norepinephrine given", drugs.norepinephrine ? "Yes" : null, drugs.norepinephrine !== null, found(drugs.norepinephrine));
  add("epinephrine", "Epinephrine given", drugs.epinephrine ? "Yes" : null, drugs.epinephrine !== null, found(drugs.epinephrine));
  add("vasopressin", "Vasopressin given", drugs.vasopressin ? "Yes" : null, drugs.vasopressin !== null, found(drugs.vasopressin));
  add("eryUnits", "Red cell units", blood ? `${blood.value}` : null, blood !== null, found(blood));
  add("labs", "Intra-operative labs", labs ? "Yes" : null, labs !== null, found(labs));

  const value = logit(terms);
  const p = probability(value);
  const ageMissing = age === null;
  return { logit: value, p: ageMissing ? NaN : p, percent: ageMissing ? AGE_MISSING : pct(p), ageMissing, terms, inputs, notHeld: inputs.filter((item) => !item.held).map((item) => item.label) };
}

