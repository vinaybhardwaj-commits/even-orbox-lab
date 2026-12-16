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

/** Wall-clock HH:MM (HH:MM:SS with `seconds`) of case time `ms`, in the offset t0 is written with. Null when t0 cannot be read. */
export function roomClock(pack: Pick<CasePack, "manifest">, ms: number, seconds = false): string | null {
  const t0 = pack.manifest.clock.t0;
  const start = Date.parse(t0);
  if (!Number.isFinite(start)) return null;
  const zone = /([+-])(\d\d):?(\d\d)$/.exec(t0);
  const offset = zone ? (zone[1] === "-" ? -1 : 1) * (Number(zone[2]) * 60 + Number(zone[3])) * 60000 : 0;
  const at = new Date(start + ms + offset);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}${seconds ? `:${pad(at.getUTCSeconds())}` : ""}`;
}

/** The patient window in ms: on the table to table empty. Null when the pack has not both marks (the clock total then falls back to the capture span). */
export function patientWindowMs(pack: Pick<CasePack, "milestones">): number | null {
  const on = pack.milestones.find((item) => item.kind === "patient_on_table");
  const off = [...pack.milestones].reverse().find((item) => item.kind === "table_empty");
  return on && off && off.t_rel_ms > on.t_rel_ms ? off.t_rel_ms - on.t_rel_ms : null;
}

/**
 * The window "last recorded" values come from: the last 5 minutes inside the patient window (on the table to table empty), cut at the
 * start of the window. With no table-empty mark the window ends at the last row.
 */
export function lastValueWindow(pack: Pick<CasePack, "milestones" | "physio">): { start: number; end: number } | null {
  const rows = pack.physio;
  if (!rows.length) return null;
  const on = pack.milestones.find((item) => item.kind === "patient_on_table");
  const off = [...pack.milestones].reverse().find((item) => item.kind === "table_empty");
  const end = off ? off.t_rel_ms : rows[rows.length - 1].t;
  return { start: Math.max(end - 5 * 60000, on && on.t_rel_ms < end ? on.t_rel_ms : -Infinity), end };
}
