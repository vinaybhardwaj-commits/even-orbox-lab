// Every write to the anaesthesia record, as one pure function: (record, action) -> new record. The store calls it under a lock.

import { activeEntries, cleanEntry, emptyRecord, missingForSign, RecordError, SCORE_KEYS, TIME_KEYS, TOTAL_KEYS, CARDS, type AnaesRecord, type CardKey, type Closeout, type RecEntry } from "./model";
import type { TrayItem } from "./vocab";

export type Action =
  | { action: "add"; entry: unknown; by?: string }
  | { action: "void"; id: string; by?: string }
  | { action: "setup"; card: string; data: unknown; by?: string }
  | { action: "tray_add"; item: unknown }
  | { action: "closeout"; part: string; data: unknown; by?: string }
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

function cleanTray(raw: unknown): TrayItem {
  const item = plain(raw, 1000);
  const name = typeof item.name === "string" ? item.name.trim().slice(0, 60) : "";
  const dose = typeof item.dose === "number" && item.dose > 0 && item.dose <= 100000 ? item.dose : NaN;
  const unit = typeof item.unit === "string" ? item.unit.trim().slice(0, 20) : "";
  if (!name || !Number.isFinite(dose) || !unit) throw new RecordError("A drug needs a name, a dose and a unit.");
  return { name, dose, unit, entry: typeof item.entry === "string" ? item.entry : "other", ...(item.infusion === true ? { infusion: true } : {}) };
}

export function apply(record: AnaesRecord, input: Action, now: Date, newId: () => string): AnaesRecord {
  const stamp = now.toISOString();
  const next: AnaesRecord = { ...record, rev: record.rev + 1, updated_at: stamp };
  const writable = () => { if (record.signed) throw new RecordError(`The record was signed by ${record.signed.name}. Reopen it to change it.`, 409); };
  switch (input.action) {
    case "add": {
      writable();
      if (record.entries.length >= MAX_ENTRIES) throw new RecordError("This record holds as many entries as it can.");
      const clean = cleanEntry(input.entry);
      next.entries = [...record.entries, { ...clean, id: newId(), made_at: stamp, by: label(input.by) }];
      return next;
    }
    case "void": {
      writable();
      const target = record.entries.find((item) => item.id === input.id);
      if (!target || target.voids) throw new RecordError("That entry is not in the record.", 404);
      if (!activeEntries(record).some((item) => item.id === input.id)) throw new RecordError("That entry is already cancelled.", 409);
      const cancel: RecEntry = { id: newId(), t: target.t, group: target.group, entry: target.entry, made_at: stamp, by: label(input.by), voids: target.id };
      next.entries = [...record.entries, cancel];
      return next;
    }
    case "setup": {
      writable();
      if (!(CARDS as readonly string[]).includes(input.card)) throw new RecordError("That card is not known.");
      const card = input.card as CardKey;
      const data = plain(input.data);
      next.setup = { ...record.setup, [card]: { data, confirmed_at: stamp, by: label(input.by) } };
      if (card === "antibiotic") {
        // The antibiotic is an entry (drug, antibiotic) at its time: the entries of an earlier confirmation are cancelled, one is written for each row.
        const rows = Array.isArray(data.rows) ? (data.rows as Record<string, unknown>[]) : [];
        const entries = [...record.entries];
        for (const old of activeEntries(record).filter((item) => item.from?.startsWith("setup:antibiotic:"))) entries.push({ id: newId(), t: old.t, group: old.group, entry: old.entry, made_at: stamp, by: label(input.by), voids: old.id });
        rows.forEach((row, i) => {
          if (typeof row.name !== "string" || !row.name.trim() || typeof row.t !== "string") return;
          const clean = cleanEntry({ group: "drug", entry: "antibiotic", name: row.name, t: row.t, ...(typeof row.dose === "number" && row.dose > 0 && typeof row.unit === "string" ? { dose: row.dose, unit: row.unit } : {}), from: `setup:antibiotic:${i}` });
          entries.push({ ...clean, id: newId(), made_at: stamp, by: label(input.by) });
        });
        next.entries = entries;
      }
      return next;
    }
    case "tray_add": {
      writable();
      const item = cleanTray(input.item);
      next.extra_tray = [...record.extra_tray.filter((held) => !(held.name === item.name && held.unit === item.unit)), item].slice(-40);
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
            totals[key] = stampOf({ value: measured ? value : null, measured, source: String(row.source ?? "").slice(0, 80) }) as never;
          }
        }
        closeout.totals = totals;
      } else if (input.part === "score") {
        const score: NonNullable<Closeout["score"]> = {};
        for (const key of SCORE_KEYS) { const v = data[key]; if (v === 0 || v === 1 || v === 2) score[key] = v; }
        closeout.score = score;
      } else if (input.part === "orders") closeout.orders = data;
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
