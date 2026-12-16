import type { CasePack, PhysioSample } from "@/lib/case-types";
import { cleanRows } from "@/lib/vitals";
import { lowestBlock, recordMark, resolveInputs, type Reading, type RiskContext } from "@/lib/risk";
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
    // Everything the hospital wrote after surgery: the OT note, the course after now, the discharge. The PAC is kept.
    delete record.ot_note;
    delete record.procedure_from_note;
    delete record.raw;
    record.course = (record.course ?? []).filter((entry) => Date.parse(entry.at) - Date.parse(pack.manifest.clock.t0) <= now);
    record.discharged_at = null;
    if (record.asa != null && recordMark(record.asa_source) !== "pac") { delete record.asa; delete record.asa_source; }
  }
  const fill = pack.meta.fill ? { ...pack.meta.fill } : null;
  if (fill) delete fill.ebl_ml;
  return {
    ...pack,
    meta: { ...pack.meta, ebl: null, drain: null, anaesthesia: null, fill, record },
    // The close-out total is written after the case: it is not known before it ends.
    anaesthesiaRecord: null,
    physio: pack.physio.filter((row) => row.t <= now),
    transcript: pack.transcript ? pack.transcript.filter((line) => line.t_rel_ms <= now) : pack.transcript,
    // A seed line from the OT note is written after surgery: it never reaches a view before the case ends.
    noteSeed: pack.noteSeed ? { ...pack.noteSeed, items: pack.noteSeed.items.filter((item) => item.source !== "ot_note" && item.t_rel_ms !== null && item.t_rel_ms <= now) } : null,
    events: pack.events.filter((event) => event.t_start <= now),
    alarms: pack.alarms.filter((alarm) => alarm.t_start <= now),
    inops: pack.inops.filter((alarm) => alarm.t_start <= now),
    deviceStates: pack.deviceStates.filter((state) => state.t <= now),
    // Items of the hospital record other than the PAC (the OT note: blood loss, red cells) are written after surgery: they are not known before the case ends.
    interventions: pack.interventions?.filter((item) => item.t_rel_ms <= now && !(item.source === "record" && !/^pac\./.test(item.ref ?? ""))),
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
/** A cuff reading counts until the next reading, at most this long. */
const CUFF_COUNT_MS = 5 * 60000;
/** A gap between two arterial readings counts at most this long (a dropout is not measured time). */
const ARTERIAL_GAP_MS = 5 * 60000;

/** One mean pressure per monitor row: arterial rows when the pack has any, else cuff. */
export function mapSeries(physio: PhysioSample[]): { t: number; v: number; kind: "arterial" | "cuff" }[] {
  const rows = cleanRows(physio);
  const art = rows.flatMap((row) => (row.art ? [{ t: row.t, v: row.art.map ?? Math.round((row.art.sys + 2 * row.art.dia) / 3), kind: "arterial" as const }] : []));
  if (art.length) return art;
  return rows.flatMap((row) => (row.cuff ? [{ t: row.t, v: row.cuff.map ?? Math.round((row.cuff.sys + 2 * row.cuff.dia) / 3), kind: "cuff" as const }] : []));
}

/**
 * Minutes of measured time with the mean pressure under 65, up to `moment.until`, from the table-on time. It never falls: a later reading only adds.
 * Arterial readings: the sum of the gaps between readings while the first of the two is under 65. Cuff readings: each reading under 65 counts until the next
 * reading, at most 5 minutes. Cuff readings before the first arterial reading count as cuff; from the first arterial reading on, the arterial line is the source.
 * Null when no pressure was read.
 */
export function minutesUnder65Exact(pack: CasePack, moment: Moment): number | null {
  const from = moment.on ?? pack.physio[0]?.t ?? 0;
  const rows = cleanRows(pack.physio.filter((row) => row.t >= from && row.t <= moment.until));
  const mapOf = (value: { map?: number | null; sys: number; dia: number }) => value.map ?? Math.round((value.sys + 2 * value.dia) / 3);
  const firstArterial = rows.find((row) => row.art)?.t ?? Infinity;
  const cuff = rows.flatMap((row) => (row.cuff && row.t < firstArterial ? [{ t: row.t, v: mapOf(row.cuff) }] : []));
  const arterial = rows.flatMap((row) => (row.art ? [{ t: row.t, v: mapOf(row.art) }] : []));
  if (!cuff.length && !arterial.length) return null;
  let ms = 0;
  cuff.forEach((reading, i) => {
    if (reading.v >= MAP_LIMIT) return;
    const next = cuff[i + 1]?.t ?? Math.min(firstArterial, moment.until);
    ms += Math.min(CUFF_COUNT_MS, Math.max(0, next - reading.t));
  });
  arterial.forEach((reading, i) => {
    const next = arterial[i + 1];
    if (reading.v < MAP_LIMIT && next) ms += Math.min(ARTERIAL_GAP_MS, next.t - reading.t);
  });
  return ms / 60000;
}

/** The same minutes, rounded for the screen. Comparisons use `minutesUnder65Exact`. */
export function minutesUnder65(pack: CasePack, moment: Moment): number | null {
  const exact = minutesUnder65Exact(pack, moment);
  return exact === null ? null : Math.round(exact);
}

/**
 * The lowest 5-minute median of the mean pressure and of the heart rate, over closed blocks only (cut from the table-on time), one step for each block end.
 * Each step is the lowest of what risk.ts reads at each block boundary up to that end, so it never rises when a source changes (cuff to arterial line, pulse to ECG rate).
 * At the end of the case risk.ts reads the whole case and this function is not used.
 */
function lowestSteps(view: CasePack, on: number, closedEnd: number): { end: number; map: Reading | null; hr: Reading | null }[] {
  const rows = cleanRows(view.physio.filter((row) => row.t >= on && row.t < closedEnd));
  const mapOf = (value: { map?: number | null; sys: number; dia: number }) => value.map ?? Math.round((value.sys + 2 * value.dia) / 3);
  const arterial = rows.flatMap((row) => (row.art ? [{ t: row.t, v: mapOf(row.art) }] : []));
  const cuff = rows.flatMap((row) => (row.cuff ? [{ t: row.t, v: mapOf(row.cuff) }] : []));
  const heart = rows.flatMap((row) => (row.hr != null ? [{ t: row.t, v: row.hr }] : []));
  const pulse = rows.flatMap((row) => (row.pulse != null ? [{ t: row.t, v: row.pulse }] : []));
  let map: Reading | null = null;
  let hr: Reading | null = null;
  const steps: { end: number; map: Reading | null; hr: Reading | null }[] = [];
  const lower = (held: Reading | null, next: Reading | null) => (next && (!held || next.value < held.value || (next.value === held.value && next.t < held.t)) ? next : held);
  for (let end = on + BLOCK_MS; end <= closedEnd; end += BLOCK_MS) {
    const upTo = <T extends { t: number }>(list: T[]) => list.filter((item) => item.t < end);
    const art = upTo(arterial);
    const artLow = lowestBlock(art, on, 2);
    const cuffLow = art.length ? null : lowestBlock(upTo(cuff), on, 1);
    map = lower(map, artLow ? { ...artLow, kind: "arterial" } : cuffLow ? { ...cuffLow, kind: "cuff" } : null);
    const beats = upTo(heart);
    const rate = lowestBlock(beats.length ? beats : upTo(pulse), on, 2);
    hr = lower(hr, rate ? { ...rate } : null);
    steps.push({ end, map, hr });
  }
  return steps;
}

/** The steps of the whole pack, built once: the running lowest values at any `now` during the case are one of them (rows before a block end are the same in every as-of view). */
const stepsHeld = new WeakMap<CasePack, { on: number; steps: ReturnType<typeof lowestSteps> }>();
function lowestRunning(pack: CasePack, on: number, closedEnd: number): { map: Reading | null; hr: Reading | null } {
  let held = stepsHeld.get(pack);
  if (!held || held.on !== on) {
    const lastRow = pack.physio.length ? pack.physio[pack.physio.length - 1].t : on;
    const end = on + Math.floor(Math.max(0, lastRow - on) / BLOCK_MS) * BLOCK_MS;
    held = { on, steps: lowestSteps(pack, on, end) };
    stepsHeld.set(pack, held);
  }
  // Past the last whole block of monitor rows (the last minutes of the case) the lowest values stay: they never leave.
  const step = held.steps[Math.min(held.steps.length, Math.round((closedEnd - on) / BLOCK_MS)) - 1];
  return step ? { map: step.map, hr: step.hr } : { map: null, hr: null };
}

/**
 * The inputs of the scores as of now (blood loss, lowest 5-minute block medians), read by risk.ts from the as-of pack.
 * During the case only closed 5-minute blocks give the lowest pressure and rate, so a lowest value never rises.
 */
export function inputsAt(pack: CasePack, now: number, extra: Pick<RiskContext, "saved" | "cvp"> = {}) {
  // The same moment is asked for several times while one screen is built (the facts and each warning line): it is worked out once.
  let held = inputsHeld.get(pack);
  if (!held) { held = new Map(); inputsHeld.set(pack, held); }
  const key = `${now}|${extra.cvp ? 1 : 0}|${extra.saved ? JSON.stringify(extra.saved) : ""}`;
  const found = held.get(key);
  if (found) return found;
  const made = inputsAtRaw(pack, now, extra);
  if (held.size >= 48) held.delete(held.keys().next().value as string);
  held.set(key, made);
  return made;
}

const inputsHeld = new WeakMap<CasePack, Map<string, ReturnType<typeof inputsAtRaw>>>();

function inputsAtRaw(pack: CasePack, now: number, extra: Pick<RiskContext, "saved" | "cvp">) {
  const view = packAsOf(pack, now);
  const moment = momentOf(pack, now);
  // The saved note is written after surgery: before the case ends it is not a source.
  const known = moment.ended ? extra : { ...extra, saved: null };
  const inputs = resolveInputs(view, riskContextAt(view, known));
  if (moment.ended) return { view, inputs };
  if (moment.on === null) return { view, inputs: { ...inputs, map: null, hr: null } };
  const closedEnd = moment.on + Math.floor(Math.max(0, moment.until - moment.on) / BLOCK_MS) * BLOCK_MS;
  if (closedEnd <= moment.on) return { view, inputs: { ...inputs, map: null, hr: null } };
  const lowest = lowestRunning(pack, moment.on, closedEnd);
  return { view, inputs: { ...inputs, map: lowest.map, hr: lowest.hr } };
}
