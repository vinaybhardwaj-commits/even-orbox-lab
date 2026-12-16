import type { CasePack } from "../case-types";
import { caseEndMs, caseStartMs, recordV2 } from "../record-v2";
import { pacOf } from "../pac";

// The hospital record is read by src/lib/record-v2.ts. This file only holds the /dev sample overlay.

const num = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const object = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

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
  if (!pacOf(pack) && pac) record.pac = { ...strip(pac), date: iso(pac) };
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
