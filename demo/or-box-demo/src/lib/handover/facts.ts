import type { CasePack, PhysioSample } from "@/lib/case-types";
import { hasVentilator, modeAt, modeRuns, type ModeRun } from "@/lib/vent";
import { latestVital } from "@/lib/physio";
import { isMilestoneEcho, roomClock } from "@/lib/milestones";
import { cleanRows } from "@/lib/vitals";
import { afterLine, bandAnswer, eblRangeStatement, eblRangeWords, eblStatement, eblWords, headerAsa, icuPlanned, medianWords, packAge, pairWords, riskFor, SOURCE_NAME, type Risk, type RiskContext } from "@/lib/risk";
import { centralLineStated, givenDrug, rankedBlood, labsSent, statementUnits, wandererFor, type Wanderer } from "@/lib/wanderer";
import { recordV2, type RecordCourseEntry } from "../record-v2";
import { pacOf, type Pac } from "../pac";
import { courseOf, dischargedMs } from "./record";
import { orderSets } from "../order-sets";
import { inputsAt, mapSeries, minutesUnder65, momentOf, packAsOf, riskContextAt, type Moment } from "./asof";
import { firedTriggers } from "./triggers";
import type { LiveExtras } from "./feed";

/** Everything the eight zones show, as of `now`. One pure function of (pack, now, context): the screen only lays it out. */

export type Mark = { t: number; label: string };
export type Z7Scores = { sas: string | null; sasa: string | null; msas: string | null; band: string | null; icu: string | null; planned: boolean; after: string | null; aged: string | null; /** Set only when the surgeon's words state blood loss without a figure: the figure the score used and where it came from. */ eblUsed?: string | null };

export type HandoverFacts = {
  now: number;
  moment: Moment;
  caseId: string;
  z1: { patient: string | null; age: number | null; sex: string | null; operation: string; stage: string; /** Before the first monitor row (or the table-on time). */ before: boolean; minutes: number | null; /** A pack with no table-on time: minutes from its first monitor row. */ monitorMinutes: number | null; discharge: string | null; where: string | null; whereSince: string | null; nowAt: string | null };
  z2: { asa: string | null; plan: string | null; diagnosis: string | null; plannedOperation: string | null; history: string | null; comorbidities: string[]; medications: string[]; allergies: string[]; airway: string | null; baseline: string | null; fasting: string | null; /** The whole PAC, for the PAC block; null when the case has none. */ pac: Pac | null };
  z3: { tiles: { label: string; value: string }[]; off: OffVentilator | null; runs: ModeRun[]; marks: Mark[]; from: number; to: number } | null;
  z4: {
    series: { t: number; map: number | null; hr: number | null; spo2: number | null }[];
    marks: Mark[];
    from: number;
    to: number;
    lowestMap: { value: string; t: number; cuff: boolean } | null;
    lowestHr: { value: string; t: number } | null;
    minutesUnder65: number | null;
    lines: string[];
  } | null;
  z5: { drugs: { text: string; t: number | null }[]; fluids: string[]; blood: string | null; bloodLoss: string | null; /** The range of the four sources ("150–400 mL"), only when they hold two different figures. `bloodLoss` stays the single figure the Surgeon note reads. */ bloodRange: string | null; urine: string | null; labs: { t: number | null } | null };
  z6: { t: number; text: string }[];
  z7: { ended: boolean; parts: { label: string; value: string; t?: number }[]; scores: Z7Scores | null; lines: { id: string; line: string; basis: string }[] };
  z8: { destination: string | null; destinationLabel: string; pending: string[]; /** Every post-operative order set of the record, newest first, each under the time it was written. */ orders: { at: number | null; written: string | null; source: string; lines: string[] }[] };
  course: CourseLine[];
};

/** The patient is off the machine: since when (case ms) and the last values measured while ventilated, with their time. */
export type OffVentilator = { since: number; sinceClock: string; lastAt: number; lastClock: string; tiles: { label: string; value: string }[] };
/** One course entry on the course zone: date and time, kind, the whole text. */
export type CourseLine = { t: number; at: string; kind: string; by: string | null; text: string };

/** `step`: the smallest difference that is a change of the set value (readings of FiO₂ and volume drift by less). */
const SET_KEYS = [
  { key: "vent_rate", label: "Ventilator rate", unit: "/min", step: 1 },
  { key: "peep", label: "PEEP", unit: "cmH₂O", step: 1 },
  { key: "vt_insp", label: "Vt", unit: "mL", step: 20 },
] as const;
export const SET_CHANGE_MIN_MS = 60000;
/** FiO₂: a plateau is a value held within this many points for 60 s; two successive plateaus that differ by the step or more are a change. */
export const FIO2_BAND = 2;
export const FIO2_STEP = 5;

const middle = (values: number[]) => { const sorted = [...values].sort((a, b) => a - b); const n = sorted.length; return n % 2 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2; };

/**
 * Changes of the inspired oxygen between plateaus. A plateau is a run of readings within 2 points of each other that lasts 60 s.
 * A fall or a rise that takes minutes is one change, marked where the new plateau starts. A short blip is no plateau, and a slow drift
 * moves less than 5 points from one plateau to the next, so it gets no mark. The gas monitor reads in every mode but Standby.
 */
export function fio2Changes(physio: PhysioSample[]): Mark[] {
  const rows = physio.filter((row) => row.fio2 != null && row.vent_mode !== "Standby" && row.vent_state?.toLowerCase() !== "standby") as (PhysioSample & { fio2: number })[];
  if (!rows.length) return [];
  const gaps = rows.slice(1).map((row, i) => row.t - rows[i].t).filter((gap) => gap > 0);
  const spacing = Math.max(1000, Math.min(...gaps, 10000));
  const plateaus: { start: number; value: number }[] = [];
  for (let i = 0; i < rows.length;) {
    let lo = rows[i].fio2;
    let hi = lo;
    let j = i + 1;
    while (j < rows.length && Math.max(hi, rows[j].fio2) - Math.min(lo, rows[j].fio2) <= FIO2_BAND) { hi = Math.max(hi, rows[j].fio2); lo = Math.min(lo, rows[j].fio2); j += 1; }
    if (rows[j - 1].t - rows[i].t + spacing >= SET_CHANGE_MIN_MS) plateaus.push({ start: rows[i].t, value: middle(rows.slice(i, j).map((row) => row.fio2)) });
    i = j;
  }
  const marks: Mark[] = [];
  plateaus.forEach((plateau, i) => {
    const before = plateaus[i - 1];
    if (before && Math.abs(plateau.value - before.value) >= FIO2_STEP) marks.push({ t: plateau.start, label: `FiO₂ ${Math.round(before.value)} to ${Math.round(plateau.value)} %` });
  });
  return marks;
}
const MERGE_MS = 30000;

/**
 * Changes of a set value: a value held for at least a minute that differs, by the step or more, from the value held just before it.
 * Both values are held. A reading that drifts a little at a time is no change and gets no mark. Manual and Standby frames are not read.
 */
export function setChanges(physio: PhysioSample[]): Mark[] {
  const marks: Mark[] = [];
  const frames = physio.filter((row) => row.vent_mode && row.vent_mode !== "Manual" && row.vent_state?.toLowerCase() !== "standby");
  for (const { key, label, unit, step } of SET_KEYS) {
    const groups: { value: number; start: number; last: number }[] = [];
    for (const row of frames) {
      const value = row[key];
      if (value == null) continue;
      const group = groups[groups.length - 1];
      if (group && group.value === value) group.last = row.t;
      else groups.push({ value, start: row.t, last: row.t });
    }
    const spacing = frames.length > 1 ? Math.max(1000, Math.min(...frames.slice(1).map((row, i) => row.t - frames[i].t).filter((gap) => gap > 0), 10000)) : 10000;
    const held = groups.filter((group) => group.last - group.start + spacing >= SET_CHANGE_MIN_MS);
    let before: number | null = null;
    for (const group of held) {
      if (before !== null && Math.abs(group.value - before) >= step) marks.push({ t: group.start, label: `${label} ${Math.round(before)} to ${Math.round(group.value)} ${unit}` });
      before = group.value;
    }
  }
  return marks;
}

/** One mark per change of mode or of a set value; changes within 30 s are one mark. */
export function ventMarks(physio: PhysioSample[]): Mark[] {
  const runs = modeRuns(physio);
  const raw: Mark[] = [
    ...runs.slice(1).map((run, i) => ({ t: run.t_start, label: `${runs[i].mode} to ${run.mode}` })),
    ...setChanges(physio),
    ...fio2Changes(physio),
  ].sort((a, b) => a.t - b.t);
  const merged: Mark[] = [];
  for (const mark of raw) {
    const last = merged[merged.length - 1];
    if (last && mark.t - last.t <= MERGE_MS) last.label = `${last.label}; ${mark.label}`;
    else merged.push({ ...mark });
  }
  return merged;
}

/** The ICU or ward move once it has happened: "ICU, Bed 2 from 22:59", never before the move. */
function movedLine(pack: CasePack, now: number): string | null {
  const moved = Date.parse(pack.meta.record?.after?.icu_transfer_at ?? "");
  const t0 = Date.parse(pack.manifest.clock.t0);
  return Number.isFinite(moved) && Number.isFinite(t0) && moved - t0 <= now ? afterLine(pack) : null;
}

const text = (value: string | number | null | undefined) => (value === null || value === undefined ? "" : String(value).trim());
const list = (value: string[] | string | null | undefined): string[] => (Array.isArray(value) ? value : value ? [value] : []).map(text).filter(Boolean);
const NONE_WORDS = /^(?:not in this (?:pack|record)|none in pack|nil|none|-|—)\.?$/i;

/** The last value of one ventilator or monitor number at `t`. During the case no older than 30 s; after it, the last value in the final 5 minutes. */
function lastOf(physio: PhysioSample[], t: number, key: Exclude<keyof PhysioSample, "t" | "ie" | "vent_mode" | "vent_state">, ended: boolean): number | null {
  if (!ended) return latestVital(physio, t, key);
  for (let i = physio.length - 1; i >= 0; i -= 1) {
    if (physio[i].t > t) continue;
    if (t - physio[i].t > 5 * 60000) return null;
    if (physio[i][key] != null) return physio[i][key] as number;
  }
  return null;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Date and time of case ms `t` on the room clock: "12 Nov 18:57", with the year when `year` is set. Null when t0 cannot be read. */
export function stampOf(pack: Pick<CasePack, "manifest">, t: number, year = false): string | null {
  const t0 = pack.manifest.clock.t0;
  const start = Date.parse(t0);
  const time = roomClock(pack, t);
  if (!Number.isFinite(start) || time === null) return null;
  const zone = /([+-])(\d\d):?(\d\d)$/.exec(t0);
  const offset = zone ? (zone[1] === "-" ? -1 : 1) * (Number(zone[2]) * 60 + Number(zone[3])) * 60000 : 0;
  const at = new Date(start + t + offset);
  return `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()]}${year ? ` ${at.getUTCFullYear()}` : ""} ${time}`;
}

/** A frame of the ventilator running in a machine mode: not Manual (the bag), not Standby. */
export const isMachineRow = (row: PhysioSample) => Boolean(row.vent_mode) && row.vent_mode !== "Manual" && row.vent_mode !== "Standby" && row.vent_state?.toLowerCase() !== "standby";
/** The last values while ventilated are read from this much time before the last machine frame. */
export const LAST_MACHINE_MS = 60000;

/** A breath is measured when the EtCO₂ reads 10 mmHg or more. */
export const BREATH_MMHG = 10;
/** No breath measured for this long (or the machine in Standby) is "off the ventilator". */
export const OFF_VENTILATOR_MS = 60000;

/** One figure on every surface: the 5-minute median of risk.ts, named as what it is. */
export const LOWEST_MAP = "Lowest MAP (5-minute median)";
export const LOWEST_HR = "Lowest heart rate (5-minute median)";

const KIND_WORDS: Record<RecordCourseEntry["kind"], string> = { transfer: "Move", progress_note: "Progress note", lab: "Result", imaging: "Imaging", order: "Order", vitals: "Vitals", discharge: "Discharge" };

/** `cvpAt`: the time (case ms) of the first reading of the CVP trace, null when there is none. The central line shows from then. */
export type FactsContext = RiskContext & { extras?: LiveExtras | null; draft?: boolean; cvpAt?: number | null };

export function handoverFacts(pack: CasePack, now: number, context: FactsContext = {}): HandoverFacts {
  const moment = momentOf(pack, now);
  const view = packAsOf(pack, now);
  const riskContext = riskContextAt(view, { saved: moment.ended ? context.saved : null, cvp: context.cvp });
  const clock = (t: number) => roomClock(pack, t) ?? `${Math.floor(t / 60000)} min`;
  const { inputs } = inputsAt(pack, now, { saved: moment.ended ? context.saved : null, cvp: context.cvp });
  const record = recordV2(pack);
  const extras = context.extras ?? null;

  // Z1
  const age = packAge(pack);
  const sex = text(pack.meta.record?.sex) || null;
  const phase = pack.phases.find((item) => now >= item.t_start && now < item.t_end);
  const discharged = dischargedMs(pack);
  // A pack with no table-on time is in theatre from its first monitor row.
  const startAt = moment.on ?? pack.physio[0]?.t ?? null;
  const before = !moment.ended && (startAt === null || now < startAt);
  const stage = moment.after ? "After theatre" : moment.ended ? "Table empty" : before ? "Before the patient is on the table" : phase?.label ?? "On the table";
  const monitorMinutes = moment.on === null && startAt !== null && moment.until >= startAt ? Math.round((moment.until - startAt) / 60000) : null;
  const minutes = moment.on !== null && moment.until >= moment.on ? Math.round((moment.until - moment.on) / 60000) : null;
  const patientName = text(pack.meta.patient);
  // Where the patient is now: the latest transfer of the record up to now (a pack with no transfer entry: the move the flat keys state).
  const courseNow = courseOf(pack).filter((entry) => entry.t <= now);
  const lastMove = [...courseNow].reverse().find((entry) => entry.kind === "transfer" && (entry.ward || entry.bed));
  const whereNow = lastMove ? [lastMove.ward, lastMove.bed].filter(Boolean).join(", ") : movedLine(pack, now);
  const z1: HandoverFacts["z1"] = {
    patient: patientName || null,
    age,
    sex,
    operation: text(pack.meta.procedure),
    stage,
    before,
    minutes,
    monitorMinutes,
    discharge: discharged !== null && now > discharged ? clock(discharged) : null,
    where: moment.after ? whereNow || null : null,
    whereSince: moment.after && lastMove ? stampOf(pack, lastMove.t) : null,
    nowAt: stampOf(pack, now),
  };

  // Z2
  const pacHeld = pacOf(pack);
  const pac = pacHeld?.facts ?? null;
  const rolePac = pack.role?.pac;
  const asaTile = headerAsa(view);
  const base = pac?.baseline;
  const baseline = base ? [base.sbp != null && base.dbp != null ? `Blood pressure ${base.sbp}/${base.dbp}` : "", base.hr != null ? `Heart rate ${base.hr}` : "", base.spo2 != null ? `SpO₂ ${base.spo2}%` : "", base.weight_kg != null ? `${base.weight_kg} kg` : ""].filter(Boolean).join(", ") : "";
  const keep = (value: string | null | undefined) => (value && !NONE_WORDS.test(value.trim()) ? value.trim() : null);
  const z2: HandoverFacts["z2"] = {
    asa: asaTile?.text ?? keep(text(pac?.asa) ? `ASA ${text(pac?.asa)}` : text(rolePac?.asa)),
    plan: keep(text(pac?.anaesthesia_plan)),
    diagnosis: keep(text(pac?.diagnosis)),
    plannedOperation: keep(text(pac?.planned_operation)),
    history: keep(text(pac?.history)),
    comorbidities: pac ? list(pac.comorbidities) : list(keep(rolePac?.comorbidities)),
    // The pack's own case medication (meta.medications) stays the Handover's medication whenever the PAC was made for the pack; the PAC's current medication is its own row in the PAC block.
    medications: pac && pacHeld?.kind !== "generated" ? list(pac.medications) : list(pack.meta.medications?.filter((item) => keep(item))),
    allergies: pac ? list(pac.allergies) : list(keep(rolePac?.allergies)),
    airway: keep(text(pac?.airway) || text(rolePac?.airway)),
    baseline: baseline || null,
    fasting: keep(text(pac?.fasting)),
    pac: pacHeld,
  };

  // Z3 and Z4 read the theatre rows up to `until`.
  const theatre = pack.physio.filter((row) => row.t <= moment.until);
  const vent = hasVentilator(theatre);
  let z3: HandoverFacts["z3"] = null;
  if (vent) {
    const agent = extras?.agent?.filter((item) => item.t <= moment.until).sort((a, b) => b.t - a.t)[0];
    const tilesAt = (rows: PhysioSample[], at: number, ended: boolean, mode: string | null) => {
      const tiles: { label: string; value: string }[] = [];
      if (mode) tiles.push({ label: "Mode", value: mode });
      const add = (label: string, key: Parameters<typeof lastOf>[2], unit: string) => {
        const value = lastOf(rows, at, key, ended);
        // A ventilator that is not breathing writes 0: that is no reading. Only PEEP can be 0.
        if (value !== null && (value !== 0 || key === "peep")) tiles.push({ label, value: `${value} ${unit}` });
      };
      add("Ppeak", "ppeak", "cmH₂O");
      add("Pplat", "pplat", "cmH₂O");
      add("PEEP", "peep", "cmH₂O");
      add("Vt", "vt_exp", "mL");
      add("MV", "mv", "L/min");
      add("Ventilator rate", "vent_rate", "/min");
      add("FiO₂", "fio2", "%");
      add("EtCO₂", "etco2", "mmHg");
      return tiles;
    };
    const runs = modeRuns(theatre);
    const running = [...runs].reverse().find((run) => run.mode !== "Standby");
    const mode = moment.ended ? running?.mode ?? null : modeAt(theatre, moment.until);
    // Off the ventilator: the machine is in Standby, or no breath was measured for 60 s (no EtCO₂, or under 10 mmHg).
    const lastBreath = [...theatre].reverse().find((row) => row.etco2 != null && row.etco2 >= BREATH_MMHG);
    const recent = theatre.filter((row) => row.t > moment.until - OFF_VENTILATOR_MS);
    const standby = modeAt(theatre, moment.until) === "Standby";
    const isOff = standby || (recent.length > 0 && !recent.some((row) => row.etco2 != null && row.etco2 >= BREATH_MMHG));
    let off: OffVentilator | null = null;
    if (isOff && lastBreath) {
      const next = theatre.find((row) => row.t > lastBreath.t);
      const since = next ? next.t : moment.until;
      // The last values come from the last minute the machine ventilated (a machine mode, not Manual, not Standby), with that time.
      const machine = [...theatre].reverse().find((row) => row.t <= moment.until && isMachineRow(row));
      const window = machine ? theatre.filter((row) => row.t <= machine.t && row.t > machine.t - LAST_MACHINE_MS && isMachineRow(row)) : [];
      off = { since, sinceClock: clock(since), lastAt: machine?.t ?? lastBreath.t, lastClock: clock(machine?.t ?? lastBreath.t), tiles: machine ? tilesAt(window, machine.t, true, machine.vent_mode ?? null) : [] };
    }
    const tiles = off ? [] : tilesAt(theatre, moment.until, moment.ended, mode);
    if (!off && agent?.name) tiles.push({ label: "Agent", value: agent.name });
    if (!off && agent?.mac != null) tiles.push({ label: "MAC", value: String(agent.mac) });
    z3 = { tiles, off, runs, marks: ventMarks(theatre), from: moment.on ?? theatre[0]?.t ?? 0, to: moment.until };
  }

  // Z4
  let z4: HandoverFacts["z4"] = null;
  if (theatre.length) {
    const rows = cleanRows(theatre);
    const maps = new Map(mapSeries(theatre).map((row) => [row.t, row.v]));
    const series = rows.map((row) => ({ t: row.t, map: maps.get(row.t) ?? null, hr: row.hr ?? row.pulse, spo2: row.spo2 })).filter((row) => row.map !== null || row.hr !== null || row.spo2 !== null);
    const kinds = new Set(["anaesthesia", "drugs/fluids", "haemostasis/blood loss", "patient status"]);
    const marks = pack.events.filter((event) => kinds.has(event.kind) && event.t_start <= moment.until).map((event) => ({ t: event.t_start, label: event.label }));
    const lines: string[] = [];
    if (rows.some((row) => row.art)) lines.push("Arterial line");
    // A line shows from the first reading of its trace (arterial pressure, CVP), or from the time the room said it was in.
    const stated = centralLineStated(statementUnits(view, riskContext).filter((unit) => unit.t !== null && unit.t <= moment.until)) !== null;
    const traced = typeof context.cvpAt === "number" && context.cvpAt <= moment.until;
    if (traced || stated) lines.push("Central line");
    z4 = {
      series,
      marks,
      from: moment.on ?? series[0]?.t ?? 0,
      to: moment.until,
      lowestMap: inputs.map ? { value: medianWords(inputs.map.value), t: inputs.map.t, cuff: inputs.map.kind === "cuff" } : null,
      lowestHr: inputs.hr ? { value: medianWords(inputs.hr.value), t: inputs.hr.t } : null,
      // The 65 mmHg limit is an adult limit: under 16 years no minutes under 65 are counted or shown.
      minutesUnder65: age !== null && age < 16 ? null : minutesUnder65(view, moment),
      lines,
    };
  }

  // Z5
  const units = statementUnits(view, riskContext).filter((unit) => moment.ended || (unit.t !== null && unit.t <= now));
  const drugs = (["norepinephrine", "epinephrine", "vasopressin"] as const).flatMap((key) => {
    const found = givenDrug(units, key);
    const name = key === "norepinephrine" ? "Norepinephrine" : key === "epinephrine" ? "Epinephrine" : "Vasopressin";
    return found ? [{ text: name, t: found.t }] : [];
  });
  const bloodUnits = rankedBlood(pack, units, riskContext.saved, moment.ended)?.value ?? null;
  const labs = labsSent(units);
  const fluidEvents = pack.events.filter((event) => event.kind === "drugs/fluids" && event.t_start <= now).sort((a, b) => b.t_start - a.t_start);
  const z5: HandoverFacts["z5"] = {
    drugs: [...drugs, ...fluidEvents.map((event) => ({ text: event.label, t: event.t_start }))],
    fluids: extras?.fluids?.filter((item) => item.t <= now).map((item) => `${item.text}`) ?? [],
    blood: bloodUnits !== null ? `${bloodUnits} ${bloodUnits === 1 ? "unit" : "units"}` : null,
    bloodLoss: eblStatement(inputs),
    bloodRange: eblRangeStatement(inputs),
    urine: extras?.urine_ml != null ? `${extras.urine_ml} mL` : null,
    labs: labs ? { t: labs.t } : null,
  };

  // Z6
  const shown = pack.events.filter((event) => event.t_start <= now && event.kind !== "physio" && event.kind !== "field" && !isMilestoneEcho(pack, event) && !/^Ventilator (?:mode|in use)/i.test(event.label));
  const z6 = [
    ...pack.phases.filter((item) => item.t_start <= now).map((item) => ({ t: item.t_start, text: item.label })),
    ...shown.map((event) => ({ t: event.t_start, text: event.label })),
  ].sort((a, b) => b.t - a.t);

  // Z7
  const parts: HandoverFacts["z7"]["parts"] = [];
  if (inputs.map) parts.push({ label: LOWEST_MAP, value: `${medianWords(inputs.map.value)} mmHg`, t: inputs.map.t });
  if (inputs.hr) parts.push({ label: LOWEST_HR, value: `${medianWords(inputs.hr.value)} per minute`, t: inputs.hr.t });
  if (eblRangeStatement(inputs)) parts.push({ label: "Blood loss", value: eblRangeStatement(inputs) as string });
  else if (inputs.ebl) parts.push({ label: "Blood loss", value: `${eblWords(inputs.ebl.ml)}${inputs.eblSaid ? ` (${SOURCE_NAME[inputs.ebl.source] || "the case record"})` : ""}` });
  if (minutes !== null) parts.push({ label: "Minutes on the table", value: `${minutes} min` });
  let scores: Z7Scores | null = null;
  if (moment.ended) {
    const fullContext = { ...riskContextAt(pack, { saved: context.saved, cvp: context.cvp }) };
    const risk: Risk = riskFor(pack, fullContext);
    const icu: Wanderer | null = wandererFor(pack, fullContext);
    scores = {
      // Blood loss as a range: each score at the low and the high figure, the low-risk end first; one value when both ends agree.
      sas: risk.sas ? `${risk.ends ? pairWords(risk.ends.low.sas.total, risk.ends.high.sas.total) : risk.sas.total} / 10` : null,
      sasa: risk.sasa !== null ? `${risk.ends && risk.ends.low.sasa !== null && risk.ends.high.sasa !== null ? pairWords(risk.ends.low.sasa, risk.ends.high.sasa) : risk.sasa} / 20` : null,
      msas: risk.msas !== null ? `${risk.ends && risk.ends.low.msas !== null && risk.ends.high.msas !== null ? pairWords(risk.ends.low.msas, risk.ends.high.msas) : risk.msas} / 10` : null,
      band: risk.band ? bandAnswer(risk) : null,
      icu: icu ? icu.percent : null,
      planned: risk.icuPlanned && risk.childAge === null,
      // The record's own transfers say where the patient is (Z1 and Z8); the flat key states only the first move.
      after: courseOf(pack).some((entry) => entry.kind === "transfer") ? null : movedLine(pack, now),
      aged: risk.childAge !== null ? `Patient aged ${risk.childAge}. Adult scores not applied.` : null,
      eblUsed: risk.sas && risk.ends ? `Blood loss for the scores: ${eblRangeWords(risk.inputs)}` : risk.sas && risk.inputs.eblSaid && risk.inputs.ebl ? `Blood loss for the score: ${eblWords(risk.inputs.ebl.ml)} (${SOURCE_NAME[risk.inputs.ebl.source] || "the case record"})` : null,
    };
  }
  const lines = firedTriggers(pack, now, { saved: moment.ended ? context.saved : null, cvp: context.cvp }, context.draft === true);
  // T1 states the outcome of the score: the reference line would state it twice.
  if (scores && lines.some((item) => item.id === "T1")) scores.band = null;
  const z7: HandoverFacts["z7"] = { ended: moment.ended, parts, scores, lines };

  // Z8
  const course = courseNow;
  const destination = whereNow || (icuPlanned(pack) ? "ICU, planned before surgery" : null);
  const startMs = Date.parse(pack.manifest.clock.t0);
  const orders = moment.ended ? orderSets(record, startMs + now).map((set) => ({ ...set, written: set.at !== null ? stampOf(pack, set.at - startMs) : null })) : [];
  const pending = course.filter((entry) => (entry.kind === "lab" || entry.kind === "imaging") && (entry.value === null || entry.value === undefined || entry.value === "")).map((entry) => `${text(entry.name || entry.text)} (${clock(entry.t)})`);
  const z8: HandoverFacts["z8"] = {
    destination: destination || null,
    destinationLabel: whereNow && moment.after ? "Now in" : "Destination",
    pending,
    orders,
  };

  // The course after theatre, newest first, the whole text of each entry.
  const courseRows: CourseLine[] = moment.after
    ? [...course].filter((entry) => entry.t > moment.left).reverse().map((entry) => ({ t: entry.t, at: stampOf(pack, entry.t) ?? clock(entry.t), kind: KIND_WORDS[entry.kind], by: [text(entry.author), text(entry.role)].filter(Boolean).join(", ") || null, text: courseText(entry) }))
    : [];

  return { now, moment, caseId: pack.manifest.case_id, z1, z2, z3, z4, z5, z6, z7, z8, course: courseRows };
}

/** One course entry in a line. */
export function courseText(entry: RecordCourseEntry): string {
  const where = [entry.ward, entry.bed].filter(Boolean).join(", ");
  const value = entry.value !== null && entry.value !== undefined && entry.value !== "" ? `${entry.value}${entry.unit ? ` ${entry.unit}` : ""}${entry.flag ? `, ${entry.flag}` : ""}` : "";
  switch (entry.kind) {
    case "transfer": return `Moved to ${where || text(entry.text)}${text(entry.text) && text(entry.text) !== where ? `. ${text(entry.text)}` : ""}`;
    case "lab":
    case "imaging": return [text(entry.name), value].filter(Boolean).join(": ") || text(entry.text);
    case "vitals": return text(entry.text) || [text(entry.name), value].filter(Boolean).join(": ");
    case "discharge": return text(entry.text) || "Discharged";
    default: return text(entry.text);
  }
}
