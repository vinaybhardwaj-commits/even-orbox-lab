import type { CasePack, RecordCourseEntry, RecordCourseKind, RecordOtNote, RecordPac } from "./case-types";

/**
 * The one reader of the hospital record, contract v2 (meta.record.pac, ot_note, course, discharged_at).
 * Every surface (Surgeon note, Handover, Case history) reads the record here and nowhere else. The types are those of case-types.ts.
 * Empty means missing: a field with no value is left out, a list with no entry is [].
 */

export type { RecordCourseEntry, RecordCourseKind, RecordOtNote, RecordPac };

/** The PAC as read: the four lists are always arrays. */
export type PacFacts = Omit<RecordPac, "comorbidities" | "medications" | "allergies" | "investigations"> & { comorbidities: string[]; medications: string[]; allergies: string[]; investigations: string[] };
/** The OT note as read: the orders are always an array. */
export type OtNoteFacts = Omit<RecordOtNote, "post_op_orders"> & { post_op_orders: string[] };
/** One course entry as read: `ms` is its time in epoch ms, `text` is never empty. */
/** `text` is never empty: the text as written, else the name, the value or the place. `body` is the text as written, when the record has any. */
export type CourseRow = Omit<RecordCourseEntry, "text"> & { ms: number; text: string; body?: string };

export type RecordFacts = {
  pac: PacFacts | null;
  otNote: OtNoteFacts | null;
  course: CourseRow[];
  /** Epoch ms, or null while the patient is in hospital. */
  dischargedAt: number | null;
};

const KINDS: RecordCourseKind[] = ["transfer", "progress_note", "lab", "imaging", "order", "vitals", "discharge"];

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

function readPac(value: unknown): PacFacts | null {
  const raw = object(value);
  if (!raw) return null;
  const pac = clean(raw) as RecordPac;
  const lists = { comorbidities: list(raw.comorbidities), medications: list(raw.medications), allergies: list(raw.allergies), investigations: list(raw.investigations) };
  const held = Object.keys(pac).length > 0;
  return held ? { ...pac, ...lists } : null;
}

function readOtNote(value: unknown): OtNoteFacts | null {
  const raw = object(value);
  if (!raw) return null;
  const note = clean(raw) as RecordOtNote;
  const post_op_orders = list(raw.post_op_orders);
  return Object.keys(note).length ? { ...note, post_op_orders } : null;
}

function readCourse(value: unknown): CourseRow[] {
  if (!Array.isArray(value)) return [];
  const rows: CourseRow[] = [];
  for (const item of value) {
    const raw = object(item);
    const at = text(raw?.at);
    const ms = at ? Date.parse(at) : NaN;
    const kind = KINDS.find((candidate) => candidate === raw?.kind);
    if (!raw || !at || !Number.isFinite(ms) || !kind) continue;
    const body = text(raw.text);
    const ward = text(raw.ward);
    const bed = text(raw.bed);
    const name = text(raw.name);
    const given = typeof raw.value === "number" || (typeof raw.value === "string" && raw.value.trim() !== "");
    const unit = text(raw.unit);
    const shown = given ? `${raw.value}${unit ? ` ${unit}` : ""}` : "";
    // A row that holds text, a ward, a bed or a value is kept: the place or the value is its text when it has none.
    const place = [ward, bed].filter(Boolean).join(", ");
    const fallback = place || [name, shown].filter(Boolean).join(": ") || (kind === "discharge" ? "Discharged" : "");
    if (!body && !fallback) continue;
    rows.push({
      at,
      ms,
      kind,
      author: text(raw.author),
      role: text(raw.role),
      text: body ?? fallback,
      ...(body ? { body } : {}),
      ward,
      bed,
      name,
      value: given ? (raw.value as number | string) : null,
      unit,
      flag: raw.flag === "high" || raw.flag === "low" ? raw.flag : null,
    });
  }
  return rows.sort((a, b) => a.ms - b.ms);
}

/** The record held in a meta object. Reads contract v2 fields only; the flat keys stay with risk.ts and read-case.ts. */
export function recordOfMeta(meta: { record?: unknown } | null | undefined): RecordFacts {
  const raw = object(meta?.record);
  const when = Date.parse(text(raw?.discharged_at) ?? "");
  return { pac: readPac(raw?.pac), otNote: readOtNote(raw?.ot_note), course: readCourse(raw?.course), dischargedAt: Number.isFinite(when) ? when : null };
}

/** The record of the pack. */
export const recordV2 = (pack: Pick<CasePack, "meta">): RecordFacts => recordOfMeta(pack.meta);

/** Epoch ms of the case start (the room clock t0). */
export const caseStartMs = (pack: Pick<CasePack, "manifest">): number => Date.parse(pack.manifest.clock.t0);

/** Epoch ms of the end of the theatre record: table empty, else the end of the capture. */
export function caseEndMs(pack: Pick<CasePack, "manifest" | "milestones">): number {
  const off = [...pack.milestones].reverse().find((item) => item.kind === "table_empty");
  return caseStartMs(pack) + (off ? off.t_rel_ms : pack.manifest.clock.duration_ms);
}

/** Case ms of an ISO time. NaN when unreadable. */
export const caseMs = (pack: Pick<CasePack, "manifest">, iso: string | null | undefined): number => Date.parse(iso ?? "") - caseStartMs(pack);

/**
 * The time after theatre: the last course entry, else the discharge, else the end of the theatre record. Case ms.
 * With a discharge time that comes after the last entry, the discharge is the later one.
 */
export function afterTheatreMs(pack: Pick<CasePack, "manifest" | "meta" | "milestones">): number {
  const record = recordV2(pack);
  const start = caseStartMs(pack);
  const last = record.course.length ? record.course[record.course.length - 1].ms : null;
  const times = [last, record.dischargedAt].filter((value): value is number => value !== null);
  return times.length ? Math.max(...times) - start : caseEndMs(pack) - start;
}
