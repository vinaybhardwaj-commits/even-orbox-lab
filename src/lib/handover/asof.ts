import type { CasePack, PhysioSample } from "@/lib/case-types";
import { cleanRows } from "@/lib/vitals";
import { recordMark, resolveInputs, type RiskContext } from "@/lib/risk";
import { recordFacts, saidBloodLoss } from "@/lib/note-agent/extras";

// "As of now": every zone reads the pack through these helpers, so nothing later than `now` can reach the screen.

export type Moment = {
  now: number;
  /** Patient on the table, case ms. */
  on: number | null;
  /** Patient left theatre (table empty), case ms. Falls back to the last monitor row. */
  left: number;
  /** now is at or after the patient left. */
  ended: boolean;
  /** now is later than the patient left. */
  after: boolean;
  /** The last time the theatre trends cover: now during the case, the time the patient left after it. */
  until: number;
};

export function momentOf(pack: Pick<CasePack, "milestones" | "physio" | "manifest">, now: number): Moment {
  const on = pack.milestones.find((item) => item.kind === "patient_on_table")?.t_rel_ms ?? null;
  const off = [...pack.milestones].reverse().find((item) => item.kind === "table_empty")?.t_rel_ms;
  const left = off ?? pack.physio[pack.physio.length - 1]?.t ?? pack.manifest.clock.duration_ms;
  return { now, on, left, ended: now >= left, after: now > left, until: Math.min(now, left) };
}

/** A pack that holds only what was known at `now`. At or after the end of the case it is the pack itself. */
export function packAsOf(pack: CasePack, now: number): CasePack {
  const moment = momentOf(pack, now);
  if (moment.ended) return pack;
  const record = pack.meta.record ? { ...pack.meta.record } : null;
  if (record) {
    // The final record facts are written after surgery. The PAC class is known before it.
    delete record.ebl_ml;
    delete record.ebl_source;
    delete record.rbc_units;
    delete record.rbc_source;
    delete record.drain;
    delete record.drain_source;
    delete record.after;
    if (record.asa != null && recordMark(record.asa_source) !== "pac") { delete record.asa; delete record.asa_source; }
  }
  const fill = pack.meta.fill ? { ...pack.meta.fill } : null;
  if (fill) delete fill.ebl_ml;
  return {
    ...pack,
    meta: { ...pack.meta, ebl: null, drain: null, anaesthesia: null, fill, record },
    physio: pack.physio.filter((row) => row.t <= now),
    transcript: pack.transcript ? pack.transcript.filter((line) => line.t_rel_ms <= now) : pack.transcript,
    noteSeed: pack.noteSeed ? { ...pack.noteSeed, items: pack.noteSeed.items.filter((item) => item.t_rel_ms !== null && item.t_rel_ms <= now) } : null,
    events: pack.events.filter((event) => event.t_start <= now),
    alarms: pack.alarms.filter((alarm) => alarm.t_start <= now),
    inops: pack.inops.filter((alarm) => alarm.t_start <= now),
    deviceStates: pack.deviceStates.filter((state) => state.t <= now),
    milestones: pack.milestones.filter((mark) => mark.t_rel_ms <= now),
    phases: pack.phases.filter((phase) => phase.t_start <= now).map((phase) => ({ ...phase, t_end: Math.min(phase.t_end, now) })),
  };
}

/** The blood loss said in the room up to now, as the header words it ("1.2 litres"). */
export const spokenAt = (pack: CasePack): string | null => saidBloodLoss(pack.manifest, pack.noteSeed, pack.transcript, pack.events, recordFacts(pack.manifest, pack.meta))?.value ?? null;

/** The risk context the live block builds for this pack. Saved note and wave index are read by the caller. */
export function riskContextAt(pack: CasePack, extra: Pick<RiskContext, "saved" | "cvp"> = {}): RiskContext {
  return { saved: extra.saved ?? null, cvp: extra.cvp ?? false, spoken: spokenAt(pack) };
}

export const MAP_LIMIT = 65;
const BLOCK_MS = 5 * 60000;

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** One mean pressure per monitor row: arterial rows when the pack has any, else cuff. */
export function mapSeries(physio: PhysioSample[]): { t: number; v: number; kind: "arterial" | "cuff" }[] {
  const rows = cleanRows(physio);
  const art = rows.flatMap((row) => (row.art ? [{ t: row.t, v: row.art.map ?? Math.round((row.art.sys + 2 * row.art.dia) / 3), kind: "arterial" as const }] : []));
  if (art.length) return art;
  return rows.flatMap((row) => (row.cuff ? [{ t: row.t, v: row.cuff.map ?? Math.round((row.cuff.sys + 2 * row.cuff.dia) / 3), kind: "cuff" as const }] : []));
}

/**
 * Minutes with the mean pressure under 65 up to `moment.until`: the 5-minute blocks (from the table-on time, as risk.ts cuts them) whose median is under 65
 * (arterial blocks need 2 readings, cuff blocks 1), each counted for the time it covers inside the patient window. Null when no block has a median.
 */
export function minutesUnder65(pack: CasePack, moment: Moment): number | null {
  const from = moment.on ?? pack.physio[0]?.t ?? 0;
  const series = mapSeries(pack.physio).filter((row) => row.t >= from && row.t <= moment.until);
  if (!series.length) return null;
  const need = series[0].kind === "arterial" ? 2 : 1;
  const blocks = new Map<number, number[]>();
  for (const row of series) {
    const index = Math.floor((row.t - from) / BLOCK_MS);
    blocks.set(index, [...(blocks.get(index) ?? []), row.v]);
  }
  let counted = false;
  let ms = 0;
  for (const [index, values] of blocks) {
    if (values.length < need) continue;
    counted = true;
    if (median(values) < MAP_LIMIT) ms += Math.min(from + (index + 1) * BLOCK_MS, moment.until) - (from + index * BLOCK_MS);
  }
  return counted ? Math.round(ms / 60000) : null;
}

/** Inputs of the scores as of now (blood loss, lowest block medians), read by risk.ts from the as-of pack. */
export function inputsAt(pack: CasePack, now: number, extra: Pick<RiskContext, "saved" | "cvp"> = {}) {
  const view = packAsOf(pack, now);
  return { view, inputs: resolveInputs(view, riskContextAt(view, extra)) };
}
