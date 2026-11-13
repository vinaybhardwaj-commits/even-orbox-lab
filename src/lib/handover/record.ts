import type { CasePack } from "../case-types";
import { caseStartMs, recordV2, type CourseRow } from "../record-v2";

// Handover reads the hospital record through src/lib/record-v2.ts. Here the course is on the case clock (`t` = ms from the case start).

/** The course in time order (oldest first), each with its case ms `t`. */
export function courseOf(pack: Pick<CasePack, "manifest" | "meta">): (CourseRow & { t: number })[] {
  const start = caseStartMs(pack);
  return recordV2(pack).course.map((entry) => ({ ...entry, t: entry.ms - start }));
}

/** Case ms of the discharge; null while the patient is in hospital. */
export const dischargedMs = (pack: Pick<CasePack, "manifest" | "meta">): number | null => {
  const at = recordV2(pack).dischargedAt;
  return at === null ? null : at - caseStartMs(pack);
};
