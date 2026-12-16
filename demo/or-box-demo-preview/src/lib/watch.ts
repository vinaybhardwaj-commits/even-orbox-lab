import type { CasePack } from "./case-types";
import { roomClock } from "./milestones";
import { cleanRows } from "./vitals";

// Derived prose (role.json watch lines) can cite a reading that the probe-off rule (vitals.ts cleanRows) has removed.
// The lines are free prose with no structured reading, so a citation is matched on its text: "SpO2 93 at 17:41:44".

const SPO2_CITE = /\bSpO[2₂]\s+(\d+)\s*%?\s+at\s+(\d\d:\d\d:\d\d)(?:\s*;\s*)?/gi;

/** The watch line with every SpO2 citation the probe-off rule removed taken out (matched on the room-clock time and the value). Other text is untouched. */
export function scrubWatch(pack: Pick<CasePack, "physio" | "manifest">, text: string): string {
  if (!SPO2_CITE.test(text)) return text;
  SPO2_CITE.lastIndex = 0;
  const clean = cleanRows(pack.physio);
  const removed = new Set<string>();
  pack.physio.forEach((row, index) => {
    if (row.spo2 != null && clean[index].spo2 == null) removed.add(`${roomClock(pack, row.t, true)}|${row.spo2}`);
  });
  if (!removed.size) return text;
  return text
    .replace(SPO2_CITE, (all, value: string, time: string) => (removed.has(`${time}|${Number(value)}`) ? "" : all))
    .replace(/\s*;\s*\./g, ".")
    .replace(/:\s*;\s*/g, ": ")
    .replace(/\s{2,}/g, " ")
    .trim();
}
