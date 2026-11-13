import type { CasePack } from "../case-types";

// A narrow reader of the hospital record, contract v2 (meta.record). Every field is optional. The types of case-types.ts belong to another lane, so this file reads the record as unknown.

export type CourseKind = "transfer" | "progress_note" | "lab" | "imaging" | "order" | "vitals" | "discharge";
const KINDS: CourseKind[] = ["transfer", "progress_note", "lab", "imaging", "order", "vitals", "discharge"];

export type CourseEntry = {
  /** ISO time. */
  at: string;
  /** Epoch ms of `at`. */
  ms: number;
  kind: CourseKind;
  author?: string;
  role?: string;
  text: string;
  ward?: string;
  bed?: string;
  name?: string;
  value?: number | string | null;
  unit?: string;
  flag?: "high" | "low" | null;
};

export type PacV2 = {
  asa?: number | string;
  anaesthesia_plan?: string;
  comorbidities: string[];
  medications: string[];
  allergies: string[];
  airway?: string;
  baseline?: { sbp?: number; dbp?: number; hr?: number; spo2?: number; weight_kg?: number };
  fasting?: string;
  investigations: string[];
  date?: string;
  source?: string;
};

export type OtNoteV2 = {
  procedure?: string;
  surgeon?: string;
  anaesthetist?: string;
  findings?: string;
  steps?: string;
  drains?: string;
  specimens?: string;
  implants?: string;
  complications?: string;
  post_op_orders: string[];
  source?: string;
};

export type RecordV2 = {
  pac: PacV2 | null;
  otNote: OtNoteV2 | null;
  course: CourseEntry[];
  dischargedAt: number | null;
};

const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);
const list = (value: unknown): string[] => (Array.isArray(value) ? value.map(text).filter((item): item is string => Boolean(item)) : []);
const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const object = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

function readPac(value: unknown): PacV2 | null {
  const raw = object(value);
  if (!raw) return null;
  const base = object(raw.baseline);
  const pac: PacV2 = {
    asa: typeof raw.asa === "number" || typeof raw.asa === "string" ? raw.asa : undefined,
    anaesthesia_plan: text(raw.anaesthesia_plan),
    comorbidities: list(raw.comorbidities),
    medications: list(raw.medications),
    allergies: list(raw.allergies),
    airway: text(raw.airway),
    baseline: base ? { sbp: num(base.sbp), dbp: num(base.dbp), hr: num(base.hr), spo2: num(base.spo2), weight_kg: num(base.weight_kg) } : undefined,
    fasting: text(raw.fasting),
    investigations: list(raw.investigations),
    date: text(raw.date),
    source: text(raw.source),
  };
  const empty = pac.asa === undefined && !pac.anaesthesia_plan && !pac.airway && !pac.fasting && !pac.baseline && ![pac.comorbidities, pac.medications, pac.allergies, pac.investigations].some((item) => item.length);
  return empty ? null : pac;
}

function readOtNote(value: unknown): OtNoteV2 | null {
  const raw = object(value);
  if (!raw) return null;
  const note: OtNoteV2 = {
    procedure: text(raw.procedure),
    surgeon: text(raw.surgeon),
    anaesthetist: text(raw.anaesthetist),
    findings: text(raw.findings),
    steps: text(raw.steps),
    drains: text(raw.drains),
    specimens: text(raw.specimens),
    implants: text(raw.implants),
    complications: text(raw.complications),
    post_op_orders: list(raw.post_op_orders),
    source: text(raw.source),
  };
  const { post_op_orders: orders, ...rest } = note;
  return orders.length || Object.values(rest).some(Boolean) ? note : null;
}

function readCourse(value: unknown): CourseEntry[] {
  if (!Array.isArray(value)) return [];
  const rows: CourseEntry[] = [];
  for (const item of value) {
    const raw = object(item);
    const at = text(raw?.at);
    const ms = at ? Date.parse(at) : NaN;
    const kind = KINDS.find((candidate) => candidate === raw?.kind);
    const body = text(raw?.text);
    if (!raw || !at || !Number.isFinite(ms) || !kind || (!body && !text(raw.name))) continue;
    rows.push({
      at,
      ms,
      kind,
      author: text(raw.author),
      role: text(raw.role),
      text: body ?? (text(raw.name) as string),
      ward: text(raw.ward),
      bed: text(raw.bed),
      name: text(raw.name),
      value: typeof raw.value === "number" || typeof raw.value === "string" ? raw.value : null,
      unit: text(raw.unit),
      flag: raw.flag === "high" || raw.flag === "low" ? raw.flag : null,
    });
  }
  return rows.sort((a, b) => a.ms - b.ms);
}

/** The record of the pack, contract v2 fields only. */
export function recordV2(pack: Pick<CasePack, "meta">): RecordV2 {
  const raw = object(pack.meta.record);
  const discharged = text(raw?.discharged_at);
  const when = discharged ? Date.parse(discharged) : NaN;
  return { pac: readPac(raw?.pac), otNote: readOtNote(raw?.ot_note), course: readCourse(raw?.course), dischargedAt: Number.isFinite(when) ? when : null };
}

/** Epoch ms of the case start (the room clock t0). */
export const caseStartMs = (pack: Pick<CasePack, "manifest">): number => Date.parse(pack.manifest.clock.t0);

/** Epoch ms of the end of the theatre record: table empty, else the end of the capture. */
export function caseEndMs(pack: Pick<CasePack, "manifest" | "milestones">): number {
  const off = [...pack.milestones].reverse().find((item) => item.kind === "table_empty");
  return caseStartMs(pack) + (off ? off.t_rel_ms : pack.manifest.clock.duration_ms);
}

/**
 * The /dev preview only: fill the record fields the pack lacks from the sample file. A field the pack holds is never replaced.
 * The sample gives times as minutes from the case start (rel_start_min) or from table empty (rel_end_min).
 */
export function withSampleRecord(pack: CasePack, sample: Record<string, unknown>): CasePack {
  const held = recordV2(pack);
  const start = caseStartMs(pack);
  const end = caseEndMs(pack);
  const iso = (item: Record<string, unknown>) => {
    const fromEnd = num(item.rel_end_min);
    const fromStart = num(item.rel_start_min);
    const ms = fromEnd !== undefined ? end + fromEnd * 60000 : fromStart !== undefined ? start + fromStart * 60000 : NaN;
    return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
  };
  const DROP = ["rel_end_min", "rel_start_min", "only_without_after"];
  const strip = (item: Record<string, unknown>) => Object.fromEntries(Object.entries(item).filter(([key]) => !DROP.includes(key)));
  const record: Record<string, unknown> = { ...(object(pack.meta.record) ?? {}) };
  const pac = object(sample.pac);
  const note = object(sample.ot_note);
  if (!held.pac && pac) record.pac = { ...strip(pac), date: iso(pac) };
  if (!held.otNote && note) record.ot_note = strip(note);
  if (!held.course.length && Array.isArray(sample.course)) {
    const hasAfter = Boolean(pack.meta.record?.after?.ward);
    record.course = sample.course.flatMap((entry) => {
      const item = object(entry);
      if (!item || (item.only_without_after === true && hasAfter)) return [];
      return [{ ...strip(item), at: iso(item) }];
    });
  }
  if (record.discharged_at === undefined && sample.discharged_at !== undefined) record.discharged_at = sample.discharged_at;
  for (const key of ["uhid", "encounter_id"]) if (record[key] === undefined && typeof sample[key] === "string") record[key] = sample[key];
  return { ...pack, meta: { ...pack.meta, record: record as CasePack["meta"]["record"] } };
}
