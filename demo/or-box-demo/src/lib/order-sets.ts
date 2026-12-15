import type { RecordFacts } from "./record-v2";

/**
 * Every post-operative order the record holds, newest first, each under the time it was written, word for word. No judgement on open or closed.
 * Sources: the Hospital OT note's orders; every later order entry of the course; every later progress note that starts "POSTOPERATIVE ORDER".
 */
export type OrderSet = {
  /** Epoch ms it was written; null when the record gives no time. */
  at: number | null;
  source: "Hospital OT note" | "Order" | "Progress note";
  lines: string[];
};

const ISO = /\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:?\d\d)?/;
const NOTE_ORDER = /^\s*post-?\s?operative orders?\b/i;

/** When the OT note was written: the time its source gives, else the time the operation ended. Null when neither is given. */
export function otNoteWrittenAt(note: { source?: string | null; to?: string | null } | null | undefined): number | null {
  const at = Date.parse(ISO.exec(note?.source ?? "")?.[0] ?? note?.to ?? "");
  return Number.isFinite(at) ? at : null;
}

/** The order sets up to `now` (epoch ms), newest first. */
export function orderSets(record: Pick<RecordFacts, "otNote" | "course">, now: number): OrderSet[] {
  const sets: OrderSet[] = [];
  const noteAt = otNoteWrittenAt(record.otNote);
  // An order shows from the time it was written, never before.
  if (record.otNote?.post_op_orders.length && (noteAt === null || noteAt <= now)) sets.push({ at: noteAt, source: "Hospital OT note", lines: record.otNote.post_op_orders });
  const later = (ms: number) => ms <= now && (noteAt === null || ms >= noteAt);
  const byTime = new Map<number, { source: OrderSet["source"]; lines: string[] }>();
  for (const row of record.course) {
    const isOrder = row.kind === "order";
    const isNote = row.kind === "progress_note" && NOTE_ORDER.test(row.text);
    if ((!isOrder && !isNote) || !later(row.ms)) continue;
    const held = byTime.get(row.ms) ?? { source: isOrder ? "Order" as const : "Progress note" as const, lines: [] };
    held.lines.push(row.text);
    byTime.set(row.ms, held);
  }
  for (const [at, held] of byTime) sets.push({ at, ...held });
  return sets.sort((a, b) => (b.at ?? -Infinity) - (a.at ?? -Infinity));
}
