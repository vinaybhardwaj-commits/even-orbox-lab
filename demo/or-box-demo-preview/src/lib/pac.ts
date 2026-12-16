import type { CaseMeta, RecordPac } from "./case-types";

/**
 * The one reader of the pre-anaesthesia check (PAC). Every part of the Handover module reads the PAC here and nowhere else: the zones, the Set-up card,
 * the close-out, the risk scores (ASA), the assistant and chat context, the timeline. The PAC is made before admission and carried through the whole case.
 * A field the PAC does not hold is null; nothing is invented. `kind` says whether a fact came from the hospital record or was made for the pack
 * (read from PROVENANCE.json by the pack loader); it is never shown.
 */

export type PacKind = "record" | "generated";

/** The PAC as the record holds it: the four lists are always arrays, empty text and empty lists are left out. */
export type PacFacts = Omit<RecordPac, "comorbidities" | "medications" | "allergies" | "investigations"> & { comorbidities: string[]; medications: string[]; allergies: string[]; investigations: string[] };

export type PacId = "asa" | "airway" | "weight" | "height" | "baseline" | "fasting" | "allergies" | "comorbidities" | "medications" | "investigations" | "plan" | "remarks" | "diagnosis" | "planned_operation" | "history" | "examination" | "premedication";

/** One field of the PAC: its words, its parts when it is a list, and where it came from ("PAC, 11 Nov 2026"). */
export type PacItem = { id: PacId; label: string; text: string; items: string[]; source: string; kind: PacKind };

export type Pac = {
  facts: PacFacts;
  /** ISO time of the PAC, when it has one. */
  date: string | null;
  /** "11 Nov 2026". */
  dateWords: string | null;
  /** "PAC, 11 Nov 2026". */
  source: string;
  kind: PacKind;
  /** Every field, null when the PAC does not hold it. */
  items: Record<PacId, PacItem | null>;
  /** ASA class 1 to 5 as the PAC states it, else null. */
  asa: number | null;
  /** Mallampati class in words ("II"), from its own field or from the airway text. */
  mallampati: string | null;
  weightKg: number | null;
};

const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);
const list = (value: unknown): string[] => (Array.isArray(value) ? value.map(text).filter((item): item is string => Boolean(item)) : []);
const object = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/** A record object cleaned: text trimmed, empty text, null and empty lists left out, numbers and booleans kept. */
function clean(value: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") { const t = text(item); if (t !== undefined) out[key] = t; }
    else if (typeof item === "number") { if (Number.isFinite(item)) out[key] = item; }
    else if (typeof item === "boolean") out[key] = item;
    else if (Array.isArray(item)) { const l = list(item); if (l.length) out[key] = l; }
    else { const o = object(item); if (o) { const c = clean(o); if (Object.keys(c).length) out[key] = c; } }
  }
  return out;
}

const TEXT_KEYS = ["anaesthesia_plan", "airway", "diagnosis", "planned_operation", "history", "cardiac", "lungs", "examination", "plan", "fasting", "premedication", "mallampati", "date", "source"] as const;
/** A list field as the record may hold it: a list, or a lone string taken as a one-item list. Anything else is nothing. */
const listOf = (value: unknown): string[] => (typeof value === "string" ? list([value]) : list(value));

/**
 * The PAC held in the raw `record.pac` value of a meta object, or null when it holds nothing. The only place that opens `meta.record.pac`.
 * A damaged field never reaches a reader: a text field is kept only when it is a string, ASA only as a number, the baseline only as an object.
 */
export function pacFactsOf(meta: { record?: unknown } | null | undefined): PacFacts | null {
  const record = object(meta?.record);
  const raw = object(record?.pac);
  if (!raw) return null;
  const pac: Record<string, unknown> = {};
  for (const key of TEXT_KEYS) { const t = text(raw[key]); if (t !== undefined) pac[key] = t; }
  if (typeof raw.asa === "number" && Number.isFinite(raw.asa)) pac.asa = raw.asa;
  const baseline = object(raw.baseline);
  if (baseline) { const c = clean(baseline); if (Object.keys(c).length) pac.baseline = c; }
  const lists = { comorbidities: listOf(raw.comorbidities), medications: listOf(raw.medications), allergies: listOf(raw.allergies), investigations: listOf(raw.investigations) };
  return Object.keys(pac).length > 0 || Object.values(lists).some((items) => items.length) ? ({ ...pac, ...lists } as PacFacts) : null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "11 Nov 2026" from an ISO time, in the offset the text itself carries. */
export function dateWordsOf(iso: string | null | undefined): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  if (!m) return null;
  const month = Number(m[2]);
  return month >= 1 && month <= 12 ? `${Number(m[3])} ${MONTHS[month - 1]} ${m[1]}` : null;
}

/** The kind of the PAC fields from the PROVENANCE rows of the pack (field -> kind), for the loader. */
export function kindsFromProvenance(prov: unknown): Record<string, PacKind> | null {
  const rows = object(prov)?.records;
  if (!Array.isArray(rows)) return null;
  const out: Record<string, PacKind> = {};
  for (const row of rows) {
    const r = object(row);
    if (r && typeof r.field === "string" && r.field.startsWith("record.pac")) out[r.field] = r.kind === "generated" ? "generated" : "record";
  }
  return Object.keys(out).length ? out : null;
}

const ROMAN = /^(IV|III|II|I)$/i;
/** Mallampati class as a roman numeral from its words ("Mallampati class 2", "MP 3", "Mallampati IV"), else null. */
export function mallampatiOf(value: string | null | undefined): string | null {
  const m = /(?:mallampati(?:\s*(?:class|grade|score))?|\bMP|\bMPC)\s*[:=-]?\s*(IV|III|II|I|[1-4])\b/i.exec(value ?? "");
  if (!m) return null;
  const token = m[1].toUpperCase();
  return ROMAN.test(token) ? token : ["I", "II", "III", "IV"][Number(token) - 1] ?? null;
}

const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null);

const LABEL: Record<PacId, string> = {
  asa: "ASA", airway: "Airway", weight: "Weight", height: "Height", baseline: "Baseline", fasting: "Fasting", allergies: "Allergies", comorbidities: "Comorbidities", medications: "Medication",
  investigations: "Investigations", plan: "Anaesthesia plan", remarks: "Remarks", diagnosis: "Diagnosis", planned_operation: "Planned operation", history: "History", examination: "Examination", premedication: "Premedication",
};

/** The PAC of a pack (or of a meta object), or null when the case has none. */
export function pacOf(pack: { meta: Pick<CaseMeta, "record" | "record_kinds"> }): Pac | null {
  const facts = pacFactsOf(pack.meta);
  if (!facts) return null;
  const date = facts.date ?? null;
  const dateWords = dateWordsOf(date);
  const source = dateWords ? `PAC, ${dateWords}` : "PAC";
  const kinds = pack.meta.record_kinds ?? {};
  const kindOf = (key: string): PacKind => kinds[`record.pac.${key}`] ?? kinds["record.pac.asa"] ?? Object.values(kinds)[0] ?? "record";
  const item = (id: PacId, key: string, value: string | string[] | null | undefined): PacItem | null => {
    const items = Array.isArray(value) ? value : value ? [value] : [];
    return items.length ? { id, label: LABEL[id], text: items.join(", "), items, source, kind: kindOf(key) } : null;
  };
  const base = facts.baseline ?? null;
  const weight = num(base?.weight_kg);
  const height = num(base?.height_cm);
  const vitals = base ? [
    num(base.sbp) !== null && num(base.dbp) !== null ? `Blood pressure ${base.sbp}/${base.dbp}` : "",
    num(base.hr) !== null ? `Heart rate ${base.hr}` : "",
    num(base.spo2) !== null ? `SpO₂ ${base.spo2}%` : "",
    num(base.rr) !== null ? `Respiratory rate ${base.rr}` : "",
    num(base.temp) !== null ? `Temperature ${base.temp}${base.temp_unit ? ` ${base.temp_unit}` : ""}` : "",
  ].filter(Boolean) : [];
  const asa = typeof facts.asa === "number" && Number.isInteger(facts.asa) && facts.asa >= 1 && facts.asa <= 5 ? facts.asa : null;
  const exam = [facts.cardiac ? `Heart: ${facts.cardiac}` : "", facts.lungs ? `Chest: ${facts.lungs}` : "", facts.examination ? `Other: ${facts.examination}` : ""].filter(Boolean);
  return {
    facts,
    date,
    dateWords,
    source,
    kind: kindOf("asa"),
    items: {
      asa: asa !== null ? item("asa", "asa", String(asa)) : null,
      airway: item("airway", "airway", facts.airway),
      weight: weight !== null ? item("weight", "baseline", `${weight} kg`) : null,
      height: height !== null ? item("height", "baseline", `${height} cm`) : null,
      baseline: vitals.length ? item("baseline", "baseline", vitals) : null,
      fasting: item("fasting", "fasting", facts.fasting),
      allergies: item("allergies", "allergies", facts.allergies),
      comorbidities: item("comorbidities", "comorbidities", facts.comorbidities),
      medications: item("medications", "medications", facts.medications),
      investigations: item("investigations", "investigations", facts.investigations),
      plan: item("plan", "anaesthesia_plan", facts.anaesthesia_plan),
      remarks: item("remarks", "plan", facts.plan),
      diagnosis: item("diagnosis", "diagnosis", facts.diagnosis),
      planned_operation: item("planned_operation", "planned_operation", facts.planned_operation),
      history: item("history", "history", facts.history),
      examination: item("examination", "examination", exam),
      premedication: item("premedication", "premedication", facts.premedication),
    },
    asa,
    mallampati: facts.mallampati ? mallampatiOf(`Mallampati ${facts.mallampati}`) ?? facts.mallampati : mallampatiOf(facts.airway),
    weightKg: weight,
  };
}

/**
 * The meta without the PAC fields that were made for the pack (kind "generated"). The Surgeon note, its AI draft and the hospital-note GET read through this, so a made value never reads as
 * clinician-written; the Handover and Case history readers keep it (V, 25 Nov). A field's kind is read as pacOf reads it. The same object comes back when nothing is generated.
 */
export function metaWithoutGeneratedPac<T extends { record?: unknown; record_kinds?: Record<string, PacKind> | null }>(meta: T): T {
  const record = object(meta?.record);
  const raw = object(record?.pac);
  const kinds = meta?.record_kinds;
  if (!record || !raw || !kinds) return meta;
  const kindOf = (key: string): PacKind => kinds[`record.pac.${key}`] ?? kinds["record.pac.asa"] ?? Object.values(kinds)[0] ?? "record";
  const kept = Object.fromEntries(Object.entries(raw).filter(([key]) => kindOf(key) !== "generated"));
  if (Object.keys(kept).length === Object.keys(raw).length) return meta;
  const { pac: _pac, ...rest } = record;
  void _pac;
  return { ...meta, record: Object.keys(kept).length ? { ...rest, pac: kept } : rest };
}

/** The record's own PAC when it holds one, else `sample` (the /dev preview fills what a pack lacks). */
export function pacOrSample(meta: { record?: unknown } | null | undefined, sample: RecordPac | null | undefined): RecordPac | null | undefined {
  return pacFactsOf(meta) ? (object(meta?.record)?.pac as RecordPac) : sample;
}

/** One value of the PAC for the Set-up card: its words and where it came from. */
export type PacFill = { value: string; mark: "PAC" | "Monitor" };
