import type { CasePack } from "../case-types";

// Narrow accessor for record contract v2 (meta.record.pac, ot_note, course, discharged_at). case-types.ts belongs to another lane, so the fields are read here.

export type RecordPac = {
  asa?: string | number | null;
  anaesthesia_plan?: string | null;
  comorbidities?: string[] | null;
  medications?: string[] | null;
  allergies?: string[] | null;
  airway?: string | null;
  baseline?: { sbp?: number | null; dbp?: number | null; hr?: number | null; spo2?: number | null; weight_kg?: number | null } | null;
  fasting?: string | null;
  investigations?: string[] | null;
  date?: string | null;
};
export type RecordOtNote = { post_op_orders?: string[] | null; drains?: string | null; complications?: string | null };
export type CourseKind = "transfer" | "progress_note" | "lab" | "imaging" | "order" | "vitals" | "discharge";
export type CourseEntry = {
  at: string;
  kind: CourseKind;
  author?: string | null;
  role?: string | null;
  text?: string | null;
  ward?: string | null;
  bed?: string | null;
  name?: string | null;
  value?: string | number | null;
  unit?: string | null;
  flag?: "high" | "low" | null;
};
export type RecordV2 = { pac?: RecordPac | null; ot_note?: RecordOtNote | null; course?: CourseEntry[] | null; discharged_at?: string | null };

export const recordV2 = (pack: Pick<CasePack, "meta">): RecordV2 => (pack.meta.record ?? {}) as RecordV2;

/** ISO time to case ms. NaN when unreadable. */
export const caseMs = (pack: Pick<CasePack, "manifest">, iso: string | null | undefined): number => Date.parse(iso ?? "") - Date.parse(pack.manifest.clock.t0);

/** The course in time order (oldest first), each with its case ms; entries with no readable time are dropped. */
export function courseOf(pack: Pick<CasePack, "manifest" | "meta">): (CourseEntry & { t: number })[] {
  return (recordV2(pack).course ?? [])
    .map((entry) => ({ ...entry, t: caseMs(pack, entry.at) }))
    .filter((entry) => Number.isFinite(entry.t))
    .sort((a, b) => a.t - b.t);
}

export const dischargedMs = (pack: Pick<CasePack, "manifest" | "meta">): number | null => {
  const t = caseMs(pack, recordV2(pack).discharged_at);
  return Number.isFinite(t) ? t : null;
};
