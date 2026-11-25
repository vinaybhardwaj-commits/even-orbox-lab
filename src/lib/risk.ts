import type { CasePack, CaseRecord, NoteSeedSource } from "./case-types";
import { patientWindowMs, roomClock } from "./milestones";
import { cleanRows } from "./vitals";
import { bloodLossOf, bloodRangeOf, rangeWords, detailLines, type BloodEntry, type BloodRange } from "./blood-loss";

// Post-operative risk from the pack. Every number is computed here by rule; no model is called. Formulas and citations: docs/RISK-SCORES.md.

/** Where an input came from. "ot_note" is the note of the hospital record; "surgeon_note" is the SIGNED note saved in this viewer; "surgeon_draft" is a line the surgeon typed or edited in an unsigned draft. "fill" carries no mark on screen. */
export type RiskSource = Extract<NoteSeedSource, "ot_note" | "heard" | "film" | "monitor"> | "surgeon_note" | "surgeon_draft" | "anaesthesia" | "pac" | "case_notes" | "fill";
/** The origin of one line of our saved note. Signed: the surgeon's note, whatever the line first came from. Unsigned: the line keeps its own origin (heard, film, monitor, hospital note); only a line the surgeon typed or edited is "surgeon_draft". */
export function lineOrigin(signed: boolean | undefined, source: string | undefined): RiskSource {
  if (signed) return "surgeon_note";
  return source === "heard" || source === "film" || source === "monitor" || source === "ot_note" ? source : "surgeon_draft";
}

/** One saved note sentence of the Blood loss slot, as the note store holds it. */
export type SavedNote = { lines: { slot: string; text: string; value?: string; source?: string }[]; picks?: Record<string, number>; /** Our surgeon signed the note. An unsigned draft ranks below the hospital's note. */ signed?: boolean } | null;

/** What the pack file does not hold: the saved note (note store) and the blood loss said in the room (saidBloodLoss, "1.2 litres"). */
export type RiskContext = {
  saved?: SavedNote;
  spoken?: string | null;
  /** The pack has a CVP wave channel with data (central line, Wanderer model). Read from the wave index. */
  cvp?: boolean;
};

/**
 * Service of the operation, from the procedure text, and whether the source hospital of the Wanderer model counted it high risk
 * (vascular, thoracic, transplant, radiology, neurosurgery, general surgery). First row that matches wins. One table; add rows here.
 */
export const SERVICES: { service: string; match: RegExp; highRisk: boolean }[] = [
  { service: "neurosurgery", match: /craniotom|craniectom|neurosurg|burr hole|laminectom|ventricul|aneurysm|tumou?r resection/i, highRisk: true },
  { service: "vascular", match: /vascular|aneurysm repair|endarterectom|bypass graft|fistula/i, highRisk: true },
  { service: "thoracic", match: /thoracic|thoracotom|lobectom|pneumonectom|oesophagectom|esophagectom/i, highRisk: true },
  { service: "transplant", match: /transplant/i, highRisk: true },
  { service: "radiology", match: /radiolog|embolis|emboliz/i, highRisk: true },
  { service: "general surgery", match: /cholecystectom|hernia|appendic|laparotom|colectom|gastrectom|hepatectom|whipple|mastectom/i, highRisk: true },
  { service: "ENT", match: /\bfess\b|sinus|septoplast|tonsillectom|tympano|mastoid|laryng|thyroid/i, highRisk: false },
  { service: "orthopaedics", match: /knee|hip|arthroplast|osteotom|fracture|ligament|shoulder|tibia|femur/i, highRisk: false },
  { service: "maxillofacial", match: /facial|maxillo|mandib|cheek|oral commissure|orbital|zygom/i, highRisk: false },
];

/** The service a procedure belongs to, or null when the table has no row for it. */
export function serviceOf(procedure: string | null | undefined): { service: string; highRisk: boolean } | null {
  const row = SERVICES.find((item) => item.match.test(procedure ?? ""));
  return row ? { service: row.service, highRisk: row.highRisk } : null;
}

/** The service named in the record (meta.record.service), by the name the SERVICES table uses. */
export function serviceNamed(name: string | null | undefined): { service: string; highRisk: boolean } | null {
  const row = SERVICES.find((item) => item.service.toLowerCase() === name?.trim().toLowerCase());
  return row ? { service: row.service, highRisk: row.highRisk } : null;
}

// ---- The hospital record (meta.record) ---------------------------------------------------------------------------
// Written by scripts/apply-record.mjs. Rules (docs/RISK-SCORES.md): the record is the second tier after the saved OT note;
// a case with icu_planned is not scored by the Wanderer model; a patient under 16 gets no adult score.

/** Age below which the adult scores are not applied (the SASA study excluded 16 and under; the Wanderer model is 16 and over). */
export const ADULT_AGE = 16;

/** Age in years from the patient field when it reads like "34 M" or "78 y F". */
export function ageOf(patient: string | null | undefined): number | null {
  const match = /(?:^|\s)(\d{1,3})\s*(?:y(?:rs?|ears?)?\.?)?\s*[\/,]?\s*(?:m|f|male|female)\b/i.exec(patient ?? "");
  const age = match ? Number(match[1]) : NaN;
  return Number.isFinite(age) && age > 0 && age < 120 ? age : null;
}

const recordOf = (pack: Pick<CasePack, "meta">): CaseRecord | null => pack.meta.record ?? null;

/** Age: the pack's patient field when it has one, else meta.record.age_years. */
export function packAge(pack: Pick<CasePack, "meta">): number | null {
  const own = ageOf(pack.meta.patient);
  if (own !== null) return own;
  const years = recordOf(pack)?.age_years;
  return typeof years === "number" && Number.isFinite(years) && years >= 0 && years < 120 ? years : null;
}

/** The age when the patient is under 16, else null. */
export const childAge = (pack: Pick<CasePack, "meta">): number | null => {
  const age = packAge(pack);
  return age !== null && age < ADULT_AGE ? age : null;
};

/** The ICU stay was planned before surgery (meta.record.icu_planned). */
export const icuPlanned = (pack: Pick<CasePack, "meta">): boolean => recordOf(pack)?.icu_planned === true;

/** The mark of a record fact from the words of its *_source: "PAC, ..." is PAC, anything else is the OT note. */
export const recordMark = (source: string | null | undefined): "pac" | "ot_note" => (/^\s*pac\b/i.test(source ?? "") ? "pac" : "ot_note");

/** Blood loss in the record, with its mark. */
export function recordEbl(pack: Pick<CasePack, "meta">): { ml: number; source: "pac" | "ot_note" } | null {
  const record = recordOf(pack);
  return record && typeof record.ebl_ml === "number" && Number.isFinite(record.ebl_ml) && record.ebl_ml >= 0 ? { ml: Math.round(record.ebl_ml), source: recordMark(record.ebl_source) } : null;
}

/** ASA class in the record, with its mark. */
export function recordAsa(pack: Pick<CasePack, "meta">): { value: number; source: "pac" | "ot_note" } | null {
  const record = recordOf(pack);
  const value = parseAsa(record?.asa ?? null);
  return value !== null ? { value, source: recordMark(record?.asa_source) } : null;
}

/** Red cell units in the record (0 is a held answer). */
export function recordRbc(pack: Pick<CasePack, "meta">): { units: number; source: "pac" | "ot_note" } | null {
  const record = recordOf(pack);
  return record && typeof record.rbc_units === "number" && Number.isFinite(record.rbc_units) && record.rbc_units >= 0 ? { units: record.rbc_units, source: recordMark(record.rbc_source) } : null;
}

/** The ASA the header tile shows: the record's class with its mark, else the pack's own text. One resolver for the tile and the Case history answer. */
export function headerAsa(pack: Pick<CasePack, "meta">): { text: string; source: "pac" | "ot_note" | null } | null {
  const record = recordAsa(pack);
  if (record) return { text: `ASA ${record.value}`, source: record.source };
  const own = pack.meta.asa?.trim();
  return own && !/^(?:not in this (?:pack|record)|none in pack)\.?$/i.test(own) ? { text: own, source: null } : null;
}

/** The drain in the record, as the OT note words it. */
export function recordDrain(pack: Pick<CasePack, "meta">): string | null {
  const drain = recordOf(pack)?.drain?.trim();
  return drain ? drain.replace(/\.$/, "") : null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Where the patient went after surgery: "ICU, Bed 2 from 22:59" (room clock; the date is added when it is not the case date). Null when the record has no transfer. */
export function afterLine(pack: Pick<CasePack, "manifest" | "meta">): string | null {
  const after = recordOf(pack)?.after;
  const ward = after?.ward?.trim();
  if (!after || !ward) return null;
  const bed = after.bed?.replace(/\s*\([^)]*\)\s*/g, " ").trim();
  const place = [ward, bed].filter(Boolean).join(", ");
  const t0 = pack.manifest.clock.t0;
  const start = Date.parse(t0);
  const moved = Date.parse(after.icu_transfer_at ?? "");
  if (!after.icu_transfer_at || !Number.isFinite(moved) || !Number.isFinite(start)) return place;
  const zone = /([+-])(\d\d):?(\d\d)$/.exec(t0);
  const offset = zone ? (zone[1] === "-" ? -1 : 1) * (Number(zone[2]) * 60 + Number(zone[3])) * 60000 : 0;
  const local = (ms: number) => new Date(ms + offset);
  const day = (date: Date) => `${date.getUTCFullYear()}-${date.getUTCMonth()}-${date.getUTCDate()}`;
  const clock = roomClock(pack, moved - start);
  if (!clock) return place;
  const there = local(moved);
  const date = day(there) === day(local(start)) ? "" : `${there.getUTCDate()} ${MONTHS[there.getUTCMonth()]} `;
  return `${place} from ${date}${clock}`;
}

const BLOCK_MS = 5 * 60000;
/** An estimate made beforehand is not a blood loss (same words the header uses). */
const EXPECTED = /\b(?:expected|anticipated|predicted|likely|planned|allowable)\b/i;
// A number may carry a thousands separator ("1,200", "1 200") or a decimal comma ("1,2 L"); the unit follows.
const amountOf = (digits: string) => Number(/^\d{1,3}(?:[ ,]\d{3})+$/.test(digits) ? digits.replace(/[ ,]/g, "") : digits.replace(",", "."));

// Blood loss text is read clause by clause (split at ; . and comma-space). The quantity attached to the blood-loss words wins; a quantity in a clause
// about another fluid (urine, drain, saline ...) or a forecast ("expected", "allowable") is not a blood loss. A range such as "400 to 500 ml" gives its
// upper bound (both ends sit in the same clause, so both belong to the same words). Decision recorded in docs/RISK-SCORES.md.
const NUM = String.raw`(\d{1,3}(?:[ ,]\d{3})+|\d+,\d{1,2}(?!\d)|\d+(?:\.\d+)?)`;
const UNIT = String.raw`(ml|mls|cc|ccs|l|ltr|litre|litres|liter|liters)`;
const AMOUNT = new RegExp(String.raw`${NUM}(?:\s*${UNIT}\b)?\s*(?:to|-|–|—)\s*${NUM}\s*${UNIT}\b|${NUM}\s*${UNIT}\b`, "gi");
const LOSS_WORDS = /\b(?:blood loss|ebl|bleeding|bled|loss|lost)\b/i;
const OTHER_FLUID = /\b(?:urine|uop|drain\w*|saline|fluids?|ringer\w*|crystalloid|colloid|irrigation|intake|output|ascites|aspirate|pus)\b/i;
/** "More than expected" states what happened; a bare forecast word does not. */
const COMPARED = /\b(?:more|less|higher|lower|greater|worse|bigger|smaller|than|exceed\w*|beyond|over)\b/i;
const CLAUSE_BREAK = /;|\n+|[()]|\bbut\b|(?<!\b(?:approx|appx|est|ca|abt))\.(?=\s|$)|,\s+/i;
/** A comparison right before the forecast word ("less than expected at 400 mL", "as expected"): the number after it is what happened. */
const COMPARES_FORECAST = /\b(?:more|less|higher|lower|greater|worse|bigger|smaller|than|as|exceed\w*|beyond|over|under|below|above)\s+(?:the\s+|what\s+was\s+)?$/i;
const isLitres = (unit: string | undefined) => (unit ? /^l/i.test(unit) && !/^ml/i.test(unit) : false);

/** The quantities of a clause in mL, each with where it starts. */
function amountsIn(clause: string): { ml: number; at: number; end: number }[] {
  return [...clause.matchAll(AMOUNT)].map((m) => {
    if (m[3] !== undefined) {
      const ml = (digits: string, unit: string | undefined) => amountOf(digits) * (isLitres(unit) ? 1000 : 1);
      return { ml: Math.max(ml(m[1], m[2] ?? m[4]), ml(m[3], m[4])), at: m.index ?? 0, end: (m.index ?? 0) + m[0].length };
    }
    return { ml: amountOf(m[5]) * (isLitres(m[6]) ? 1000 : 1), at: m.index ?? 0, end: (m.index ?? 0) + m[0].length };
  });
}

/** Millilitres of blood loss in a text such as "500 mL", "1.2 litres", "150cc", "Blood loss 300 mL; urine 200 mL" (300). A bare number is millilitres. Null when none. */
export function parseEblMl(text: string | null | undefined): number | null {
  const value = text?.trim();
  if (!value) return null;
  if (/^\d+(?:\.\d+)?$/.test(value)) return Math.round(Number(value));
  let attached: number | null = null;
  let loose: number | null = null;
  let pending = false;
  for (const clause of value.split(CLAUSE_BREAK).map((part) => part.trim()).filter(Boolean)) {
    // A forecast word drops only the number it directly qualifies: the quantity after it, or one right before it ("500 mL expected").
    // After a comparison ("less than expected at 400 mL") it is no forecast: the number is what happened.
    const fm = EXPECTED.exec(clause);
    const forecast = fm !== null && !COMPARES_FORECAST.test(clause.slice(0, fm.index));
    const qualifies = (item: { at: number; end: number }) => forecast && fm !== null && (item.at >= fm.index || /^\s*(?:is\s+|was\s+)?$/.test(clause.slice(item.end, fm.index)));
    const amounts = amountsIn(clause).filter((item) => !qualifies(item));
    // No unit: a number the words point at ("approx 500", "~500", "blood loss 300").
    const bareHit = amountsIn(clause).length ? null : /(?:approx\w*\.?|about|around|~|\bebl\b|blood loss|loss)\s*:?\s*(\d+(?:\.\d+)?)\s*\.?\s*$/i.exec(clause);
    const bare = bareHit && !(forecast && fm !== null && bareHit.index + bareHit[0].length > fm.index) ? bareHit : null;
    const loss = LOSS_WORDS.exec(clause);
    const wasPending = pending;
    pending = forecast && !COMPARED.test(clause) && !amounts.length && !bare;
    if (forecast && !amounts.length && !bare) continue; // nothing left in a forecast clause
    if (amounts.length) {
      if (loss) attached = (amounts.find((item) => item.at >= loss.index) ?? amounts[amounts.length - 1]).ml;
      else if (!OTHER_FLUID.test(clause) && !wasPending) loose = amounts[amounts.length - 1].ml;
    } else if (bare) {
      if (loss) attached = Number(bare[1]);
      else if (!wasPending) loose = Number(bare[1]);
    }
  }
  const result = attached ?? loose;
  return result === null ? null : Math.round(result);
}

/** ASA class 1-5 from "ASA 2", "ASA II", "II", "3E", 2. Null for anything else (ASA 6, text, nothing). */
export function parseAsa(value: string | number | null | undefined): number | null {
  if (typeof value === "number") return Number.isInteger(value) && value >= 1 && value <= 5 ? value : null;
  const text = value?.trim();
  if (!text) return null;
  const match = /^(?:asa\s*)?(?:class\s*|grade\s*|physical status\s*)?(IV|V|III|II|I|[1-5])\s*-?\s*e?$/i.exec(text);
  if (!match) return null;
  const token = match[1].toUpperCase();
  const roman: Record<string, number> = { I: 1, II: 2, III: 3, IV: 4, V: 5 };
  return roman[token] ?? Number(token);
}

// ---- The scores --------------------------------------------------------------------------------------------------

/** Gawande 2007 points for blood loss (mL). */
export const eblPoints = (ml: number) => (ml > 1000 ? 0 : ml > 600 ? 1 : ml > 100 ? 2 : 3);
/** Gawande 2007 points for the lowest mean arterial pressure (mmHg). */
export const mapPoints = (map: number) => (map < 40 ? 0 : map < 55 ? 1 : map < 70 ? 2 : 3);
/** Gawande 2007 points for the lowest heart rate (per minute). */
export const hrPoints = (hr: number) => (hr > 85 ? 0 : hr > 75 ? 1 : hr > 65 ? 2 : hr > 55 ? 3 : 4);

export type SasParts = { ebl: number; map: number; hr: number; total: number };

/** Surgical Apgar Score, 0-10. */
export function sas(eblMl: number, lowestMap: number, lowestHr: number): SasParts {
  const ebl = eblPoints(eblMl);
  const map = mapPoints(lowestMap);
  const hr = hrPoints(lowestHr);
  return { ebl, map, hr, total: ebl + map + hr };
}

/** SASA (Kinoshita 2017): SAS + (6 - ASA) x 2, 0-20. Null outside ASA 1-5. */
export function sasa(sasTotal: number, asa: number | null): number | null {
  return asa !== null && Number.isInteger(asa) && asa >= 1 && asa <= 5 ? sasTotal + (6 - asa) * 2 : null;
}

/** Duration points of the time-adjusted score (Yakar 2023), minutes on the table. */
export const durationPoints = (minutes: number) => (minutes > 480 ? 4 : minutes > 420 ? 3 : minutes > 300 ? 2 : minutes > 180 ? 1 : 0);

/** Time-adjusted SAS: SAS minus the duration points, never below 0. */
export const msas = (sasTotal: number, minutes: number) => Math.max(0, sasTotal - durationPoints(minutes));

export type Band = {
  range: "9-10" | "7-8" | "5-6" | "0-4";
  /** Major complication or death within 30 days, the published percentage of the band (Gawande 2007). */
  complication?: { percent: number; cite: string };
  /** ICU admission odds against SAS 7-8 (Sobol 2013), for the SAS group the score falls in. */
  icu?: { odds: number; group: string; cite: string };
};

/** Complication and ICU band of a SAS. Only the published figures are carried. */
export function band(sasTotal: number): Band {
  if (sasTotal >= 9) return { range: "9-10", complication: { percent: 3.6, cite: "Gawande 2007" } };
  if (sasTotal >= 7) return { range: "7-8" };
  if (sasTotal >= 5) return { range: "5-6", icu: { odds: 2.6, group: "5-6", cite: "Sobol 2013" } };
  return {
    range: "0-4",
    complication: { percent: 58.6, cite: "Gawande 2007" },
    icu: sasTotal >= 3 ? { odds: 4.4, group: "3-4", cite: "Sobol 2013" } : { odds: 14.4, group: "0-2", cite: "Sobol 2013" },
  };
}

// ---- The inputs --------------------------------------------------------------------------------------------------

export type Reading = { value: number; /** Start of the 5-minute block, case ms. */ t: number; /** Which pressure: arterial rows, else cuff. */ kind?: "arterial" | "cuff"; name?: string };

export type RiskInputs = {
  ebl: { ml: number; text: string; source: RiskSource } | null;
  /** The surgeon's words on blood loss when the line holds no figure ("Blood loss minimal."), with their origin. Shown on the screens; the score uses `ebl`, the next source with a figure. */
  eblSaid?: { text: string; source: RiskSource } | null;
  /** The four sources of blood loss, kept apart (surgeon, anaesthetist, heard, case notes), and the range of their figures. The scores are worked out at both ends. */
  eblEntries?: BloodEntry[];
  eblRange?: BloodRange | null;
  map: Reading | null;
  hr: Reading | null;
  /** Time on the table, minutes (patient window). */
  minutes: number | null;
  asa: { value: number; source: "record" | "fill"; /** Set when the class comes from meta.record. */ mark?: "pac" | "ot_note" } | null;
};

export type Risk = {
  inputs: RiskInputs;
  /** Age in years when the patient is under 16: no adult score is computed. */
  childAge: number | null;
  /** The ICU stay was planned before surgery. */
  icuPlanned: boolean;
  /** "ICU, Bed 2 from 22:59", when the record holds the transfer. */
  after: string | null;
  sas: (SasParts & { eblText: string }) | null;
  sasa: number | null;
  msas: number | null;
  durationPoints: number | null;
  band: Band | null;
  /** The scores at the low and at the high end of the blood-loss range, when the range holds two different figures. Null otherwise (the fields above are then the whole answer). */
  ends: { low: EndScores; high: EndScores; lowMl: number; highMl: number } | null;
};

/** The scores of one blood-loss figure. */
export type EndScores = { sas: SasParts & { eblText: string }; sasa: number | null; msas: number | null; band: Band };

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/**
 * Lowest 5-minute block median. Blocks start at `from` (the start of the patient window) and run 5 minutes.
 * A block with fewer than `minReadings` readings is skipped. The median is kept unrounded and compared with the cut-offs as it is (54.5 is under 55; 85.5 is over 85).
 */
export function lowestBlock(readings: { t: number; v: number }[], from: number, minReadings: number): { value: number; t: number } | null {
  const blocks = new Map<number, number[]>();
  for (const reading of readings) {
    const index = Math.floor((reading.t - from) / BLOCK_MS);
    blocks.set(index, [...(blocks.get(index) ?? []), reading.v]);
  }
  let lowest: { value: number; t: number } | null = null;
  for (const [index, values] of blocks) {
    if (values.length < minReadings) continue;
    const value = median(values);
    if (!lowest || value < lowest.value || (value === lowest.value && from + index * BLOCK_MS < lowest.t)) lowest = { value, t: from + index * BLOCK_MS };
  }
  return lowest;
}

const held = (value: string | null | undefined): value is string => Boolean(value?.trim()) && !/^(?:not in this (?:pack|record)|none in pack)\.?$/i.test(value!.trim());

/** The patient window in case ms (on the table to table empty), or null when the pack has not both marks. */
function windowOf(pack: Pick<CasePack, "milestones" | "physio">): { start: number; end: number } | null {
  const on = pack.milestones.find((item) => item.kind === "patient_on_table");
  const off = [...pack.milestones].reverse().find((item) => item.kind === "table_empty");
  if (on && off && off.t_rel_ms > on.t_rel_ms) return { start: on.t_rel_ms, end: off.t_rel_ms };
  return null;
}

/**
 * The one rank of a fact, per fact and not per note: (a) our surgeon's signed note if it states the fact, else (b) the hospital's OT note if it states it,
 * else (c) our surgeon's unsigned draft if it states it, else (d) other sources. A note that does not state a fact does not block a lower source.
 */
export function rankFact<T>(fact: { signed?: T | null; hospital?: T | null; draft?: T | null; other?: T | null }): T | null {
  return fact.signed ?? fact.hospital ?? fact.draft ?? fact.other ?? null;
}

const STATES_DRAIN = /\b(?:drains?|romovac|redivac|corrugated)\b/i;
const DRAIN_SLOTS = new Set(["drain", "drains", "packing_drain"]);
/** The drain the saved note states: its last drain line. */
export function savedDrain(saved: SavedNote | undefined): string | null {
  // A drain value comes only from a line that states a drain (or says there is none): a packing line is never the drain.
  const rows = (saved?.lines ?? []).filter((line) => DRAIN_SLOTS.has(line.slot) && line.text?.trim() && STATES_DRAIN.test(line.text));
  return rows.length ? rows[rows.length - 1].text.trim() : null;
}
/** The drain on the screens: ranked per fact (our signed note, the hospital's note, our unsigned draft). */
export function rankedDrain(saved: SavedNote | undefined, hospital: string | null | undefined): string | null {
  // The row adds its own "Drain:" label: a leading one in the line is dropped, so it is not said twice.
  const bare = (text: string | null) => (text ? text.replace(/^\s*drain\s*:\s*/i, "").trim() || text : text);
  return bare(rankFact({ signed: saved?.signed ? savedDrain(saved) : null, hospital: hospital || null, draft: saved && !saved.signed ? savedDrain(saved) : null }));
}

/** Blood loss in the saved note: the picked sentence, else the last one with a quantity. */
export function savedEbl(saved: SavedNote | undefined): { ml: number; text: string; lineSource?: string } | null {
  if (!saved) return null;
  const rows = saved.lines.map((line, index) => ({ line, index })).filter(({ line }) => line.slot === "blood_loss");
  const picked = saved.picks?.blood_loss;
  const ordered = [...rows.filter(({ index }) => index === picked), ...[...rows].reverse().filter(({ index }) => index !== picked)];
  for (const { line } of ordered) {
    // The text the surgeon saved is the statement; a proposal's `value` is read only when the text holds no figure and the line was not edited (an old note may hold a value that disagrees with its text).
    for (const text of line.source === "surgeon" ? [line.text] : [line.text, line.value]) {
      const ml = parseEblMl(text);
      if (ml !== null) return { ml, text: (text as string).trim(), lineSource: line.source };
    }
  }
  return null;
}

/** The words of the saved note's blood-loss line that holds no figure (picked line first, else the last one), without its final full stop. */
export function savedEblWords(saved: SavedNote | undefined): { text: string; lineSource?: string } | null {
  if (!saved) return null;
  const rows = saved.lines.map((line, index) => ({ line, index })).filter(({ line }) => line.slot === "blood_loss" && line.text?.trim());
  const picked = saved.picks?.blood_loss;
  const ordered = [...rows.filter(({ index }) => index === picked), ...[...rows].reverse().filter(({ index }) => index !== picked)];
  const found = ordered[0];
  return found ? { text: found.line.text.trim().replace(/[.\s]+$/, ""), lineSource: found.line.source } : null;
}

/** What the screens say about blood loss: the surgeon's words with their origin when the line has no figure, else the figure. */
export function eblStatement(inputs: Pick<RiskInputs, "ebl" | "eblSaid">): string | null {
  if (inputs.eblSaid) return `${inputs.eblSaid.text} (${SOURCE_NAME[inputs.eblSaid.source]})`;
  return inputs.ebl ? eblWords(inputs.ebl.ml) : null;
}

/**
 * Every input of the score with its source. Blood loss: OT note (saved note, else the pack's note seed, else meta.ebl), then the
 * anaesthesia note (meta.anaesthesia.ebl), then speech, then the pack's fill value. Lowest MAP and lowest HR: the 5-minute block
 * medians of the rows inside the patient window after the bounds and the artefact rule.
 */
export function resolveInputs(pack: CasePack, context: RiskContext = {}): RiskInputs {
  const { spoken, saved } = context;
  type Ebl = NonNullable<RiskInputs["ebl"]>;
  const parsed = (text: string | null | undefined, source: RiskSource): Ebl | null => { const ml = parseEblMl(text); return ml !== null ? { ml, text: text!.trim(), source } : null; };
  // The saved note: a figure of our signed note is the surgeon's statement whatever the line first came from; an unsigned draft keeps the origin of its line.
  const fromSaved = savedEbl(saved);
  const savedAs = (signed: boolean): Ebl | null => (fromSaved ? { ml: fromSaved.ml, text: eblWords(fromSaved.ml), source: lineOrigin(signed, fromSaved.lineSource) } : null);
  const recEbl = recordEbl(pack);
  const seedEbl = (pack.noteSeed?.items ?? []).filter((item) => item.slot === "blood_loss" && item.source === "ot_note").map((item) => parsed(item.value ?? item.text, "ot_note")).find(Boolean) ?? null;
  const anaesthesia = pack.meta.anaesthesia?.ebl;
  const hospitalEbl = (recEbl?.source === "ot_note" ? { ml: recEbl.ml, text: eblWords(recEbl.ml), source: "ot_note" as RiskSource } : null) ?? seedEbl ?? (held(pack.meta.ebl) ? parsed(pack.meta.ebl, "ot_note") : null);
  // A line with no figure still states the fact in words: our signed note's words win; an unsigned draft's words come after the hospital's note. Only the screens say them: the score takes the next source with a figure.
  const words = saved && !fromSaved ? savedEblWords(saved) : null;
  const eblSaid = words && (saved?.signed || !hospitalEbl) ? { text: words.text, source: lineOrigin(saved?.signed, words.lineSource) } : null;
  let ebl: RiskInputs["ebl"] = rankFact<Ebl>({
    signed: saved?.signed ? savedAs(true) : null,
    hospital: hospitalEbl,
    draft: saved && !saved.signed ? savedAs(false) : null,
    other: (recEbl && recEbl.source !== "ot_note" ? { ml: recEbl.ml, text: eblWords(recEbl.ml), source: recEbl.source as RiskSource } : null) ?? (held(anaesthesia) ? parsed(anaesthesia, "anaesthesia") : null) ?? parsed(spoken, "heard"),
  });
  const fillMl = pack.meta.fill?.ebl_ml;
  // A fill value is never shown for a patient under 16.
  if (ebl === null && childAge(pack) === null && typeof fillMl === "number" && Number.isFinite(fillMl) && fillMl >= 0) ebl = { ml: fillMl, text: `${fillMl} mL`, source: "fill" };

  const range = windowOf(pack);
  const from = range?.start ?? pack.physio[0]?.t ?? 0;
  const rows = cleanRows(pack.physio).filter((row) => (range ? row.t >= range.start && row.t <= range.end : true));
  const arterial = rows.flatMap((row) => (row.art ? [{ t: row.t, v: row.art.map ?? Math.round((row.art.sys + 2 * row.art.dia) / 3) }] : []));
  const cuff = rows.flatMap((row) => (row.cuff ? [{ t: row.t, v: row.cuff.map ?? Math.round((row.cuff.sys + 2 * row.cuff.dia) / 3) }] : []));
  const arterialLow = lowestBlock(arterial, from, 2);
  const cuffLow = arterial.length ? null : lowestBlock(cuff, from, 1);
  const map: Reading | null = arterialLow ? { ...arterialLow, kind: "arterial" } : cuffLow ? { ...cuffLow, kind: "cuff" } : null;
  const heartRows = rows.flatMap((row) => (row.hr != null ? [{ t: row.t, v: row.hr }] : []));
  const rateRows = heartRows.length ? heartRows : rows.flatMap((row) => (row.pulse != null ? [{ t: row.t, v: row.pulse }] : []));
  const hrLow = lowestBlock(rateRows, from, 2);

  const window = patientWindowMs(pack);
  const asaRecord = held(pack.meta.asa) ? parseAsa(pack.meta.asa) : null;
  const asaFill = parseAsa(pack.meta.fill?.asa ?? null);
  const asaFromRecord = recordAsa(pack);
  const eblEntries = bloodLossOf(pack, context);
  const eblRange = bloodRangeOf(eblEntries);
  // A figure the four sources hold that the single pick missed (the anaesthesia record's running total) stands in for a missing or fill figure.
  if (eblRange && (ebl === null || ebl.source === "fill" || !eblRange.entries.some((entry) => entry.ml === ebl!.ml))) {
    const first = eblRange.entries[0];
    ebl = { ml: first.ml as number, text: eblWords(first.ml as number), source: first.source === "anaesthetist" ? "anaesthesia" : first.source === "heard" ? "heard" : first.source === "notes" ? "case_notes" : "ot_note" };
  }
  return {
    ebl,
    ...(eblSaid ? { eblSaid } : {}),
    eblEntries,
    eblRange,
    map,
    hr: hrLow ? { ...hrLow } : null,
    minutes: window === null ? null : Math.round(window / 60000),
    asa: asaFromRecord ? { value: asaFromRecord.value, source: "record", mark: asaFromRecord.source } : asaRecord !== null ? { value: asaRecord, source: "record" } : asaFill !== null ? { value: asaFill, source: "fill" } : null,
  };
}

/** Everything the block and the answers show. */
export function riskFor(pack: CasePack, context: RiskContext = {}): Risk {
  const inputs = resolveInputs(pack, context);
  const child = childAge(pack);
  const parts = child === null && inputs.ebl && inputs.map && inputs.hr ? { ...sas(inputs.ebl.ml, inputs.map.value, inputs.hr.value), eblText: inputs.ebl.text } : null;
  // The range of blood loss (V's ruling, 25 Nov): each score is worked out at the low and at the high figure; the other inputs are unchanged.
  const range = inputs.eblRange;
  const at = (ml: number): EndScores | null => {
    if (child !== null || !inputs.map || !inputs.hr) return null;
    const own = sas(ml, inputs.map.value, inputs.hr.value);
    return { sas: { ...own, eblText: eblWords(ml) }, sasa: sasa(own.total, inputs.asa?.value ?? null), msas: inputs.minutes !== null ? msas(own.total, inputs.minutes) : null, band: band(own.total) };
  };
  const low = range && range.low !== range.high ? at(range.low) : null;
  const high = range && range.low !== range.high ? at(range.high) : null;
  return {
    inputs,
    childAge: child,
    icuPlanned: icuPlanned(pack),
    after: afterLine(pack),
    sas: parts,
    sasa: parts ? sasa(parts.total, inputs.asa?.value ?? null) : null,
    msas: parts && inputs.minutes !== null ? msas(parts.total, inputs.minutes) : null,
    durationPoints: child === null && inputs.minutes !== null ? durationPoints(inputs.minutes) : null,
    band: parts ? band(parts.total) : null,
    ends: range && low && high ? { low, high, lowMl: range.low, highMl: range.high } : null,
  };
}

/** The range as the Handover and Case history say it ("150–400 mL"): only when the four sources hold two different figures, else null (the single figure reads as it did). */
export function eblRangeStatement(inputs: Pick<RiskInputs, "eblRange">): string | null {
  return inputs.eblRange && inputs.eblRange.low !== inputs.eblRange.high ? rangeWords(inputs.eblRange.low, inputs.eblRange.high) : null;
}

/** Two ends of a score in words, smaller number first ("4–7"), one value when equal. `lowEnd` is the figure at the low blood loss, `highEnd` the figure at the high blood loss. */
export const pairWords = (lowEnd: string | number, highEnd: string | number): string => {
  if (String(lowEnd) === String(highEnd)) return String(lowEnd);
  const [a, b] = [Number(lowEnd), Number(highEnd)];
  return Number.isFinite(a) && Number.isFinite(b) && a > b ? `${highEnd}–${lowEnd}` : `${lowEnd}–${highEnd}`;
};

/** The blood-loss input of the scores in words: the range and the sources behind it ("150–400 mL (Surgeon 400 mL, Heard in the room 150 mL)"). Null with no range. */
export function eblRangeWords(inputs: Pick<RiskInputs, "eblRange">): string | null {
  const range = inputs.eblRange;
  if (!range) return null;
  const named = range.entries.map((entry) => `${entry.source === "surgeon" ? "Surgeon" : entry.source === "anaesthetist" ? "Anaesthetist" : entry.source === "heard" ? "Heard in the room" : "Case notes"} ${eblWords(entry.ml as number)}`);
  return `${rangeWords(range.low, range.high)}${range.low !== range.high ? ` (${named.join(", ")})` : ""}`;
}

export { detailLines };

// ---- Words -------------------------------------------------------------------------------------------------------

export const SOURCE_NAME: Record<RiskSource, string> = { ot_note: "Hospital OT note", surgeon_note: "Surgeon note", surgeon_draft: "Surgeon draft, not signed", film: "Film", monitor: "Monitor", anaesthesia: "Anaesthesia note", pac: "PAC", case_notes: "Case notes", heard: "Heard in the room", fill: "" };

export const eblWords = (ml: number) => `${ml} mL`;
/** A block median in words: whole numbers as they are, 64.5 with its decimal. */
export const medianWords = (value: number) => (Number.isInteger(value) ? String(value) : value.toFixed(1));
const at = (pack: Pick<CasePack, "manifest">, t: number) => roomClock(pack, t, true) ?? `T+${Math.floor(t / 60000)} min`;

/** The band line: the range and the published complication figure. Empty when the band holds no figure. */
export function bandWords(value: Band): string {
  return value.complication ? `Surgical Apgar Score ${value.range}: major complication or death within 30 days ${value.complication.percent} %` : "";
}

/** The SAS of a risk as a span: the lower and the higher total with the band of each. One total (lo = hi) when the blood loss is one figure or both ends agree. Null with no SAS. */
export function scoreSpan(risk: Risk): { lo: number; hi: number; loBand: Band; hiBand: Band } | null {
  if (!risk.sas) return null;
  if (!risk.ends) return { lo: risk.sas.total, hi: risk.sas.total, loBand: band(risk.sas.total), hiBand: band(risk.sas.total) };
  const [a, b] = [risk.ends.low, risk.ends.high].sort((x, y) => x.sas.total - y.sas.total);
  return { lo: a.sas.total, hi: b.sas.total, loBand: a.band, hiBand: b.band };
}

/** The major-complication figures at the two ends of a score span, lower figure first, and the words for them. `shared` is true when both ends sit in one band (one sentence says it). */
export function outcomeSpan(risk: Risk): { lo: number; hi: number; shared: boolean; low: number | null; high: number | null; percents: number[] } | null {
  const span = scoreSpan(risk);
  if (!span) return null;
  const low = span.loBand.complication?.percent ?? null;
  const high = span.hiBand.complication?.percent ?? null;
  return { lo: span.lo, hi: span.hi, shared: span.loBand.range === span.hiBand.range, low, high, percents: [low, high].filter((value): value is number => value !== null).sort((x, y) => x - y) };
}

/** "12.5–58.6" or "58.6": the figures of an outcome span. */
export const percentSpan = (percents: number[]): string => (percents.length > 1 && percents[0] !== percents[percents.length - 1] ? `${percents[0]}–${percents[percents.length - 1]}` : String(percents[0]));

/** The band line of a risk: today's one line when the score is one value or both ends sit in one band; else the score range and the outcome figure at each end, lower figure first. */
export function bandAnswer(risk: Risk): string {
  if (!risk.band) return "";
  const out = outcomeSpan(risk);
  if (!risk.ends || !out || out.shared) return bandWords(risk.band);
  if (!out.percents.length) return "";
  // One end has a figure in our table (the 0–4 band or the 9–10 band), the other does not: the sentence names that band. band() takes a 7–8 figure when one is added.
  if (out.percents.length === 1) return `Surgical Apgar Score ${out.lo}–${out.hi}: major complication or death occurred in ${percentSpan(out.percents)} % of patients with a score of ${out.low !== null ? "4 or less" : "9 or more"}.`;
  return `Surgical Apgar Score ${out.lo}–${out.hi}: major complication or death within 30 days ${percentSpan(out.percents)} %`;
}

/** Under 16: the inputs the pack holds, in words, and the line that says no adult score is applied. */
export function childWords(pack: Pick<CasePack, "manifest">, risk: Risk): string {
  const { inputs } = risk;
  const held: string[] = [];
  if (inputs.map) held.push(`lowest MAP (5-minute median) ${medianWords(inputs.map.value)} mmHg at ${at(pack, inputs.map.t)}`);
  if (inputs.hr) held.push(`lowest heart rate (5-minute median) ${medianWords(inputs.hr.value)} per minute at ${at(pack, inputs.hr.t)}`);
  if (inputs.minutes !== null) held.push(`${inputs.minutes} minutes on the table`);
  if (inputs.eblRange && inputs.eblRange.low !== inputs.eblRange.high) held.push(`blood loss ${eblRangeWords(inputs)}`);
  else if (inputs.ebl) held.push(`blood loss ${eblWords(inputs.ebl.ml)}${SOURCE_NAME[inputs.ebl.source] ? ` (${SOURCE_NAME[inputs.ebl.source]})` : ""}`);
  const line = `Patient aged ${risk.childAge}. Adult scores not applied.`;
  return held.length ? `${line} ${held[0][0].toUpperCase()}${held[0].slice(1)}${held.length > 1 ? `, ${held.slice(1).join(", ")}` : ""}.` : line;
}

/** The whole block as one answer for the Case history questions. Null when nothing can be said. "icu" is the ICU question: a planned ICU stay leads. */
export function riskAnswer(pack: CasePack, risk: Risk, kind: "all" | "reoperation" | "icu" = "all", between = ""): string | null {
  if (risk.childAge !== null) return childWords(pack, risk);
  const planned = risk.icuPlanned ? ["ICU admission was planned before surgery.", ...(risk.after ? [`${risk.after}.`] : [])] : [];
  if (!risk.sas) return planned.length || between ? [...planned, between].filter(Boolean).join(" ") : null;
  const { inputs } = risk;
  const source = inputs.ebl && SOURCE_NAME[inputs.ebl.source] ? ` (${SOURCE_NAME[inputs.ebl.source]})` : "";
  const ends = risk.ends;
  const lossWords = ends ? eblRangeWords(inputs) : `${eblWords(inputs.ebl!.ml)}${source}`;
  const lossPoints = ends ? pairWords(ends.low.sas.ebl, ends.high.sas.ebl) : String(risk.sas.ebl);
  const sasText = `Surgical Apgar Score ${ends ? pairWords(ends.low.sas.total, ends.high.sas.total) : risk.sas.total} of 10: blood loss ${lossWords} ${lossPoints}, lowest MAP (5-minute median) ${medianWords(inputs.map!.value)} mmHg at ${at(pack, inputs.map!.t)} ${risk.sas.map}, lowest heart rate (5-minute median) ${medianWords(inputs.hr!.value)} per minute at ${at(pack, inputs.hr!.t)} ${risk.sas.hr}.`;
  const sasaText = risk.sasa !== null ? `Surgical Apgar Score with ASA ${ends && ends.low.sasa !== null && ends.high.sasa !== null ? pairWords(ends.low.sasa, ends.high.sasa) : risk.sasa} of 20 (ASA ${inputs.asa!.value}).` : "Surgical Apgar Score with ASA: not in the record.";
  const timeText = risk.msas !== null ? `Surgical Apgar Score, time-adjusted, ${ends && ends.low.msas !== null && ends.high.msas !== null ? pairWords(ends.low.msas, ends.high.msas) : risk.msas} of 10 over ${inputs.minutes} minutes on the table.` : "Surgical Apgar Score, time-adjusted: not in the record.";
  if (kind === "reoperation") return `${timeText} Reoperation: AUC 0.68 for this score in one 308-patient study (Yakar 2023).`;
  if (kind === "icu" && planned.length) return [...planned, between, sasText, sasaText].filter(Boolean).join(" ");
  return [...planned, between, sasText, sasaText, timeText, bandAnswer(risk) ? `${bandAnswer(risk)}.` : ""].filter(Boolean).join(" ");
}
