// Every write to the anaesthesia record, as one pure function: (record, action) -> new record. The store calls it under a lock.

import { activeEntries, cleanEntry, emptyRecord, missingForSign, RecordError, SCORE_KEYS, TIME_KEYS, TOTAL_KEYS, CARDS, type AnaesRecord, type CardKey, type Closeout, type RecEntry } from "./model";
import { saneTray, type TrayItem } from "./vocab";
import { DERMATOMES, HEIGHT_METHODS, isDermatome } from "./technique";

export type Action =
  | { action: "add"; entry?: unknown; entries?: unknown; by?: string }
  | { action: "void"; id?: unknown; ids?: unknown; by?: string }
  | { action: "setup"; card: string; data: unknown; by?: string }
  | { action: "tray_add"; item: unknown }
  | { action: "closeout"; part: string; data: unknown; by?: string; /** Set by the route from the case manifest, never taken from a client: the times (ms) the last sensory check may fall in. */ window?: { from: number; to: number } }
  | { action: "sign"; name: string }
  | { action: "reopen" }
  | { action: "startover" };

const MAX_ENTRIES = 3000;
const label = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim().slice(0, 40) : "Unknown device");
const json = (value: unknown, max: number) => { if (JSON.stringify(value ?? null).length > max) throw new RecordError("That is too long to keep."); };

/** A plain object with only scalars, short lists and one level of nested rows (a card of the set-up, the orders). */
function plain(value: unknown, max = 8000): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new RecordError("That card is empty.");
  json(value, max);
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

/** Plausible ranges of the numbers of the Before card: [low, high, words]. A value outside them is refused with one plain line. */
const BEFORE_NUMBERS: Record<string, [number, number, string]> = {
  weight: [0.5, 300, "Weight must be 0.5 to 300 kg."], sbp: [40, 300, "Systolic pressure must be 40 to 300."], dbp: [20, 200, "Diastolic pressure must be 20 to 200."],
  pulse: [20, 300, "Pulse must be 20 to 300."], spo2: [50, 100, "SpO₂ must be 50 to 100 %."],
};
const BEFORE_TEXT = new Set(["npo", "allergy", "premed"]);

/** The Before card as stored is checked: ASA 1 to 6, Mallampati I to IV, numbers in plausible ranges, text fields strings under 200 characters. Empty is allowed (a cleared field). */
function checkBefore(data: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(data)) {
    if (value === null || value === undefined || value === "") continue;
    if (key === "asa") {
      const n = Number(value);
      if ((typeof value !== "string" && typeof value !== "number") || !Number.isInteger(n) || n < 1 || n > 6) throw new RecordError("ASA must be 1 to 6.");
    } else if (key === "mallampati") {
      if (typeof value !== "string" || !/^(?:IV|III|II|I)$/i.test(value.trim())) throw new RecordError("Mallampati must be I, II, III or IV.");
    } else if (BEFORE_NUMBERS[key]) {
      const [low, high, words] = BEFORE_NUMBERS[key];
      const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
      if (!Number.isFinite(n) || n < low || n > high) throw new RecordError(words);
    } else if (BEFORE_TEXT.has(key)) {
      if (typeof value !== "string" || value.length >= 200) throw new RecordError("Text on the Before card must be under 200 characters.");
    } else if (typeof value === "object") throw new RecordError("That card holds a value that is not allowed.");
  }
}

/** The airway card: the oxygen flow, when given, is a number from 0 to 60 L/min. */
function checkAirway(data: Record<string, unknown>): void {
  const flow = data.flow;
  if (flow === undefined || flow === null || flow === "") return;
  const n = typeof flow === "number" ? flow : typeof flow === "string" && flow.trim() ? Number(flow) : NaN;
  if (!Number.isFinite(n) || n < 0 || n > 60) throw new RecordError("The oxygen flow must be 0 to 60 L/min.");
}

const ISO_WITH_OFFSET = /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d{1,3})?)?(Z|[+-]\d\d:\d\d)$/;

/** The block at handover: each value is optional, and checked when it is given. A bad value is a plain 400. */
function cleanCloseBlock(data: Record<string, unknown>, window?: { from: number; to: number }): NonNullable<Closeout["block"]> {
  const out: NonNullable<Closeout["block"]> = {};
  const given = (key: string) => data[key] !== undefined && data[key] !== null && data[key] !== "";
  for (const side of ["left", "right"] as const) {
    if (!given(side)) continue;
    const level = typeof data[side] === "string" ? (data[side] as string).trim().toUpperCase() : "";
    if (!isDermatome(level)) throw new RecordError(`The ${side} level must be a dermatome from ${DERMATOMES[0]} to ${DERMATOMES[DERMATOMES.length - 1]}.`);
    out[side] = level;
  }
  if ((out.left === undefined) !== (out.right === undefined)) throw new RecordError("A block height needs both sides, left and right.");
  if (given("method")) {
    const method = typeof data.method === "string" ? data.method.trim().toLowerCase() : "";
    if (!(HEIGHT_METHODS as readonly string[]).includes(method)) throw new RecordError("The method of the block height is cold or pinprick.");
    out.method = method;
  }
  if (given("bromage")) {
    if (typeof data.bromage !== "number" || !Number.isInteger(data.bromage) || data.bromage < 0 || data.bromage > 3) throw new RecordError("The Bromage score is 0, 1, 2 or 3.");
    out.bromage = data.bromage;
  }
  if (given("sensory_t")) {
    // An ISO time with an offset ("2026-11-14T19:10:00+05:30" or "...Z"), inside the case window: the case start less an hour to the case end plus twelve hours.
    const at = typeof data.sensory_t === "string" && data.sensory_t.length <= 40 && ISO_WITH_OFFSET.test(data.sensory_t) ? Date.parse(data.sensory_t) : NaN;
    if (!Number.isFinite(at)) throw new RecordError("The time of the last sensory check needs a date and clock time with its offset, like 2026-11-14T19:10:00+05:30.");
    if (!window || at < window.from || at > window.to) throw new RecordError("The time of the last sensory check must fall within the case, from an hour before it to twelve hours after it.");
    out.sensory_t = data.sensory_t as string;
  }
  if (given("urine")) {
    if (data.urine !== "passed" && data.urine !== "catheter") throw new RecordError("Urine is passed or catheter.");
    out.urine = data.urine;
  }
  return out;
}

function cleanTray(raw: unknown): TrayItem {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new RecordError("A drug needs a name, a dose and a unit.");
  const item = plain(raw, 1000);
  const name = typeof item.name === "string" ? item.name.trim().slice(0, 60) : "";
  const dose = typeof item.dose === "number" && item.dose > 0 && item.dose <= 100000 ? item.dose : NaN;
  const unit = typeof item.unit === "string" ? item.unit.trim().slice(0, 20) : "";
  if (!name || !Number.isFinite(dose) || !unit) throw new RecordError("A drug needs a name, a dose and a unit.");
  return { name, dose, unit, entry: typeof item.entry === "string" ? item.entry : "other", ...(item.infusion === true ? { infusion: true } : {}) };
}

/** A tray card item: a drug with name, dose and unit, and an optional second drug given with it (`also`), checked the same way. Anything else is refused. */
function cleanTrayCardItem(raw: unknown): TrayItem {
  const item = cleanTray(raw);
  const also = (raw as { also?: unknown } | null)?.also;
  return also === undefined || also === null ? item : { ...item, also: cleanTray(also) };
}

/** The entries one tap writes: one entry, or `entries` (a pair of drugs), all or none. */
function listOf(input: { entry?: unknown; entries?: unknown }): unknown[] {
  if (input.entries !== undefined) {
    if (!Array.isArray(input.entries) || input.entries.length < 1 || input.entries.length > 10) throw new RecordError("Give the entries as a short list.");
    return input.entries;
  }
  return [input.entry];
}

/** What the record holds at `next.entries` beyond `record.entries`: the ids this write created, in order. */
export const createdIds = (before: AnaesRecord, after: AnaesRecord): string[] => after.entries.slice(before.entries.length).map((item) => item.id);

const sameDrug = (a: { name?: string; dose?: number; unit?: string; t: string }, b: { name?: string; dose?: number; unit?: string; t: string }) =>
  (a.name ?? "").toLowerCase() === (b.name ?? "").toLowerCase() && a.dose === b.dose && (a.unit ?? "") === (b.unit ?? "") && Date.parse(a.t) === Date.parse(b.t);

/** The entry a stored antibiotic row stands for, or null when the row names no drug. */
const abxEntry = (row: unknown, i: number) => {
  if (!row || typeof row !== "object" || Array.isArray(row)) return null;
  const r = row as Record<string, unknown>;
  if (typeof r.name !== "string" || !r.name.trim() || typeof r.t !== "string" || !Number.isFinite(Date.parse(r.t))) return null;
  try { return cleanEntry({ group: "drug", entry: "antibiotic", name: r.name, t: r.t, ...(typeof r.dose === "number" && r.dose > 0 && typeof r.unit === "string" ? { dose: r.dose, unit: r.unit } : {}), from: `setup:antibiotic:${i}` }); } catch { return null; }
};

/** For each row of the stored antibiotic card: "cancelled" when its entry was cancelled in the list, else "standing" (or "none" for a row that wrote no entry). */
export function antibioticStates(record: AnaesRecord): ("standing" | "cancelled" | "none")[] {
  const rows = record.setup.antibiotic?.data.rows;
  if (!Array.isArray(rows)) return [];
  const standing = activeEntries(record);
  return rows.map((row, i) => {
    const entry = abxEntry(row, i);
    if (!entry) return "none";
    if (standing.some((item) => item.from?.startsWith("setup:antibiotic:") && sameDrug(item, entry))) return "standing";
    return record.entries.some((item) => !item.voids && item.from?.startsWith("setup:antibiotic:") && sameDrug(item, entry)) ? "cancelled" : "none";
  });
}

export function apply(record: AnaesRecord, input: Action, now: Date, newId: () => string): AnaesRecord {
  const stamp = now.toISOString();
  const next: AnaesRecord = { ...record, rev: record.rev + 1, updated_at: stamp };
  const writable = () => { if (record.signed) throw new RecordError(`The record was signed by ${record.signed.name}. Reopen it to change it.`, 409); };
  switch (input.action) {
    case "add": {
      writable();
      if (record.entries.length >= MAX_ENTRIES) throw new RecordError("This record holds as many entries as it can.");
      const cleaned = listOf(input).map((raw) => cleanEntry(raw));
      if (record.entries.length + cleaned.length > MAX_ENTRIES) throw new RecordError("This record holds as many entries as it can.");
      next.entries = [...record.entries, ...cleaned.map((clean) => ({ ...clean, id: newId(), made_at: stamp, by: label(input.by) }))];
      return next;
    }
    case "void": {
      writable();
      const ids = input.ids !== undefined ? input.ids : [input.id];
      if (!Array.isArray(ids) || ids.length < 1 || ids.length > 10 || ids.some((id) => typeof id !== "string") || new Set(ids).size !== ids.length) throw new RecordError("Give the entry to cancel.");
      const standing = activeEntries(record);
      const cancels: RecEntry[] = [];
      for (const id of ids as string[]) {
        const target = record.entries.find((item) => item.id === id);
        if (!target || target.voids) throw new RecordError("That entry is not in the record.", 404);
        if (!standing.some((item) => item.id === id)) throw new RecordError("That entry is already cancelled.", 409);
        cancels.push({ id: newId(), t: target.t, group: target.group, entry: target.entry, made_at: stamp, by: label(input.by), voids: target.id });
      }
      next.entries = [...record.entries, ...cancels];
      return next;
    }
    case "setup": {
      writable();
      if (typeof input.card !== "string" || !(CARDS as readonly string[]).includes(input.card)) throw new RecordError("That card is not known.");
      const card = input.card as CardKey;
      const data = plain(input.data);
      if (card === "before") checkBefore(data);
      if (card === "airway") checkAirway(data);
      if (card === "tray") {
        if (!Array.isArray(data.items) || data.items.length > 60) throw new RecordError("The tray must be a list of drugs.");
        data.items = data.items.map(cleanTrayCardItem);
      }
      next.setup = { ...record.setup, [card]: { data, confirmed_at: stamp, by: label(input.by) } };
      if (card === "antibiotic") {
        // The antibiotic is an entry (drug, antibiotic) at its clock time, one for each row. A row whose drug, dose and time did not change keeps its entry; an entry whose row
        // changed or went is cancelled, and only a new or changed row is written.
        if (data.rows !== undefined && (!Array.isArray(data.rows) || data.rows.some((row) => !row || typeof row !== "object" || Array.isArray(row)))) throw new RecordError("The antibiotics must be a list of rows.");
        for (const row of (Array.isArray(data.rows) ? data.rows : []) as Record<string, unknown>[]) {
          if (typeof row.name !== "string" || (row.dose !== undefined && (typeof row.dose !== "number" || !Number.isFinite(row.dose))) || (row.unit !== undefined && typeof row.unit !== "string") || (row.t !== undefined && typeof row.t !== "string") || (row.when !== undefined && typeof row.when !== "string")) throw new RecordError("Each antibiotic needs a name (text), a dose (number), a unit (text) and a time (text).");
        }
        const rows = (Array.isArray(data.rows) ? data.rows : []) as Record<string, unknown>[];
        const wanted = rows.flatMap((row, i) => {
          if (typeof row.name !== "string" || !row.name.trim()) return [];
          if (typeof row.t !== "string" || !Number.isFinite(Date.parse(row.t))) throw new RecordError("Each antibiotic needs a time.");
          return [cleanEntry({ group: "drug", entry: "antibiotic", name: row.name, t: row.t, ...(typeof row.dose === "number" && row.dose > 0 && typeof row.unit === "string" ? { dose: row.dose, unit: row.unit } : {}), from: `setup:antibiotic:${i}` })];
        });
        const entries = [...record.entries];
        const held = activeEntries(record).filter((item) => item.from?.startsWith("setup:antibiotic:"));
        const kept = new Set<string>();
        // A row that is unchanged from the stored card and whose entry was cancelled in the list stays cancelled: it is not written again unless the user edits it.
        const was = antibioticStates(record);
        const stored = Array.isArray(record.setup.antibiotic?.data.rows) ? (record.setup.antibiotic?.data.rows as unknown[]) : [];
        const cancelledRows = stored.flatMap((row, i) => (was[i] === "cancelled" ? abxEntry(row, i) ?? [] : []));
        const fresh = wanted.filter((entry) => { const match = held.find((old) => !kept.has(old.id) && sameDrug(old, entry)); if (match) { kept.add(match.id); return false; } return !cancelledRows.some((old) => sameDrug(old, entry)); });
        for (const old of held) if (!kept.has(old.id)) entries.push({ id: newId(), t: old.t, group: old.group, entry: old.entry, made_at: stamp, by: label(input.by), voids: old.id });
        for (const entry of fresh) entries.push({ ...entry, id: newId(), made_at: stamp, by: label(input.by) });
        next.entries = entries;
      }
      return next;
    }
    case "tray_add": {
      writable();
      const item = cleanTray(input.item);
      next.extra_tray = [...saneTray(record.extra_tray).filter((held) => !(held.name === item.name && held.unit === item.unit)), item].slice(-40);
      return next;
    }
    case "closeout": {
      writable();
      const data = plain(input.data);
      const closeout: Closeout = { ...record.closeout };
      const stampOf = (value: Record<string, unknown>) => ({ ...value, confirmed_at: stamp });
      if (input.part === "times") {
        const times: NonNullable<Closeout["times"]> = { ...closeout.times };
        for (const key of TIME_KEYS) {
          const v = data[key];
          if (v === null) delete times[key];
          else if (v && typeof v === "object") {
            const row = v as Record<string, unknown>;
            if (typeof row.t !== "string" || !Number.isFinite(Date.parse(row.t))) throw new RecordError("A time needs a clock time.");
            times[key] = stampOf({ t: row.t, source: String(row.source ?? "").slice(0, 80) }) as never;
          }
        }
        closeout.times = times;
      } else if (input.part === "totals") {
        const totals: NonNullable<Closeout["totals"]> = { ...closeout.totals };
        for (const key of TOTAL_KEYS) {
          const v = data[key];
          if (v === null) delete totals[key];
          else if (v && typeof v === "object") {
            const row = v as Record<string, unknown>;
            const measured = row.measured !== false;
            const value = typeof row.value === "number" && Number.isFinite(row.value) && row.value >= 0 && row.value <= 50000 ? row.value : null;
            if (measured && value === null) throw new RecordError("A total needs a figure, or Not measured.");
            // `t` is the case clock time at which the total was confirmed (the page's cursor); `confirmed_at` stays the wall-clock time of the write.
            const caseTime = typeof row.t === "string" && Number.isFinite(Date.parse(row.t)) && row.t.length <= 40 ? row.t : undefined;
            totals[key] = stampOf({ value: measured ? value : null, measured, source: String(row.source ?? "").slice(0, 80), ...(caseTime ? { t: caseTime } : {}) }) as never;
          }
        }
        closeout.totals = totals;
      } else if (input.part === "score") {
        const score: NonNullable<Closeout["score"]> = {};
        for (const key of SCORE_KEYS) { const v = data[key]; if (v === 0 || v === 1 || v === 2) score[key] = v; }
        closeout.score = score;
      } else if (input.part === "orders") {
        // Orders hold text and numbers; a list holds text or numbers only, never nulls or objects.
        const bad = (value: unknown): boolean => value === null || (Array.isArray(value) ? value.some((item) => typeof item !== "string" && !(typeof item === "number" && Number.isFinite(item))) : typeof value === "object" ? Object.values(value as object).some(bad) : !["string", "number", "boolean"].includes(typeof value));
        if (Object.values(data).some(bad)) throw new RecordError("The orders must hold text and numbers only.");
        closeout.orders = data;
      }
      else if (input.part === "block") {
        closeout.block = cleanCloseBlock(data, input.window);
      }
      else if (input.part === "transfer") {
        const to = data.to === "ICU" ? "ICU" : data.to === "Recovery" ? "Recovery" : null;
        if (!to || typeof data.t !== "string" || !Number.isFinite(Date.parse(data.t))) throw new RecordError("The transfer needs Recovery or ICU and a time.");
        closeout.transfer = { to, t: data.t, confirmed_at: stamp };
      } else throw new RecordError("That part of the close-out is not known.");
      next.closeout = closeout;
      return next;
    }
    case "sign": {
      writable();
      const name = typeof input.name === "string" ? input.name.trim().slice(0, 60) : "";
      if (!name) throw new RecordError("Type the name of the anaesthetist to sign.");
      const missing = missingForSign(record);
      if (missing.length) throw new RecordError(`The record cannot be signed yet: ${missing.join("; ")}.`, 422, missing);
      next.signed = { name, at: stamp };
      return next;
    }
    case "reopen": {
      if (!record.signed) throw new RecordError("The record is not signed.", 409);
      next.reopened = [...record.reopened, { at: stamp, was: record.signed.name }];
      next.signed = null;
      return next;
    }
    case "startover": {
      writable();
      return { ...emptyRecord(record.caseId), rev: record.rev + 1, updated_at: stamp };
    }
    default:
      throw new RecordError("That action is not known.");
  }
}
