import type { CasePack, MilestoneKind, CaseEvent } from "./case-types";

/** Process events and milestones within this many ms of each other, of the same kind, are one mark. */
export const MILESTONE_WINDOW_MS = 60_000;

const KIND_BY_TEXT: [MilestoneKind, RegExp][] = [
  ["patient_on_table", /on the table|table[- ]on|patient[- ]on[- ]table/i],
  ["draped", /drap/i],
  ["table_empty", /table[- ]empty|empty table/i],
];

/** The milestone kind a process event stands for, or null. */
export function processKind(event: Pick<CaseEvent, "id" | "kind" | "label">): MilestoneKind | null {
  if (event.kind !== "process") return null;
  return KIND_BY_TEXT.find(([, pattern]) => pattern.test(`${event.id} ${event.label}`))?.[0] ?? null;
}

/** True when milestones.json already draws this process event (same kind, within 60 s). */
export function isMilestoneEcho(pack: Pick<CasePack, "milestones">, event: Pick<CaseEvent, "id" | "kind" | "label" | "t_start">): boolean {
  const kind = processKind(event);
  return Boolean(kind) && pack.milestones.some((mark) => mark.kind === kind && Math.abs(mark.t_rel_ms - event.t_start) <= MILESTONE_WINDOW_MS);
}
