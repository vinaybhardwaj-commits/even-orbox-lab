import type { CasePack, PhysioSample } from "@/lib/case-types";
import { hasVentilator, modeAt, modeRuns, type ModeRun } from "@/lib/vent";
import { latestVital } from "@/lib/physio";
import { isMilestoneEcho, roomClock } from "@/lib/milestones";
import { cleanRows } from "@/lib/vitals";
import { afterLine, bandWords, eblWords, headerAsa, icuPlanned, medianWords, packAge, riskFor, recordRbc, type Risk, type RiskContext } from "@/lib/risk";
import { centralLineStated, givenBlood, givenDrug, labsSent, statementUnits, wandererFor, type Wanderer } from "@/lib/wanderer";
import { recordV2, type RecordCourseEntry } from "../record-v2";
import { courseOf, dischargedMs } from "./record";
import { inputsAt, mapSeries, minutesUnder65, momentOf, packAsOf, riskContextAt, type Moment } from "./asof";
import { firedTriggers } from "./triggers";
import type { LiveExtras } from "./feed";

/** Everything the eight zones show, as of `now`. One pure function of (pack, now, context): the screen only lays it out. */

export type Mark = { t: number; label: string };
export type Z7Scores = { sas: string | null; sasa: string | null; msas: string | null; band: string | null; icu: string | null; planned: boolean; after: string | null; aged: string | null };

export type HandoverFacts = {
  now: number;
  moment: Moment;
  caseId: string;
  z1: { patient: string | null; age: number | null; sex: string | null; operation: string; stage: string; minutes: number | null; discharge: string | null };
  z2: { asa: string | null; plan: string | null; comorbidities: string[]; medications: string[]; allergies: string[]; airway: string | null; baseline: string | null; fasting: string | null };
  z3: { tiles: { label: string; value: string }[]; runs: ModeRun[]; marks: Mark[]; from: number; to: number } | null;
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
  z5: { drugs: { text: string; t: number | null }[]; fluids: string[]; blood: string | null; bloodLoss: string | null; urine: string | null; labs: { t: number | null } | null };
  z6: { t: number; text: string }[];
  z7: { ended: boolean; parts: { label: string; value: string; t?: number }[]; scores: Z7Scores | null; lines: { id: string; line: string; basis: string }[] };
  z8: { destination: string | null; pending: string[]; analgesia: string[]; orders: string[] };
  course: { t: number; text: string }[];
};

const ANALGESIA = /analges|paracetamol|acetaminophen|tramadol|fentanyl|morphine|diclofenac|ketorolac|ibuprofen|nsaid|opioid|\bpca\b|nerve block|epidural|pain/i;
/** `step`: the smallest difference that is a change of the set value (readings of FiO₂ and volume drift by less). */
const SET_KEYS = [
  { key: "vent_rate", label: "Rate", unit: "/min", step: 1 },
  { key: "peep", label: "PEEP", unit: "cmH₂O", step: 1 },
  { key: "fio2", label: "FiO₂", unit: "%", step: 3 },
  { key: "vt_insp", label: "Vt", unit: "mL", step: 20 },
] as const;
export const SET_CHANGE_MIN_MS = 60000;
const MERGE_MS = 30000;

/** Changes of a set value: a value held for at least a minute that differs from the value held before it. Manual and Standby frames are not read. */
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
      if (before === null || Math.abs(group.value - before) >= step) before = group.value;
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

export type FactsContext = RiskContext & { extras?: LiveExtras | null; draft?: boolean };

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
  const stage = moment.after ? "After theatre" : moment.ended ? "Table empty" : moment.on === null || now < moment.on ? "Before the patient is on the table" : phase?.label ?? "On the table";
  const minutes = moment.on !== null && moment.until >= moment.on ? Math.round((moment.until - moment.on) / 60000) : null;
  const patientName = text(pack.meta.patient);
  const z1: HandoverFacts["z1"] = {
    patient: patientName || null,
    age,
    sex,
    operation: text(pack.meta.procedure),
    stage,
    minutes,
    discharge: discharged !== null && now > discharged ? clock(discharged) : null,
  };

  // Z2
  const pac = record.pac ?? null;
  const rolePac = pack.role?.pac;
  const asaTile = headerAsa(pack);
  const base = pac?.baseline;
  const baseline = base ? [base.sbp != null && base.dbp != null ? `BP ${base.sbp}/${base.dbp}` : "", base.hr != null ? `HR ${base.hr}` : "", base.spo2 != null ? `SpO₂ ${base.spo2}%` : "", base.weight_kg != null ? `${base.weight_kg} kg` : ""].filter(Boolean).join(", ") : "";
  const keep = (value: string | null | undefined) => (value && !NONE_WORDS.test(value.trim()) ? value.trim() : null);
  const z2: HandoverFacts["z2"] = {
    asa: asaTile?.text ?? keep(text(pac?.asa) ? `ASA ${text(pac?.asa)}` : text(rolePac?.asa)),
    plan: keep(text(pac?.anaesthesia_plan)),
    comorbidities: pac ? list(pac.comorbidities) : list(keep(rolePac?.comorbidities)),
    medications: pac ? list(pac.medications) : list(pack.meta.medications?.filter((item) => keep(item))),
    allergies: pac ? list(pac.allergies) : list(keep(rolePac?.allergies)),
    airway: keep(text(pac?.airway) || text(rolePac?.airway)),
    baseline: baseline || null,
    fasting: keep(text(pac?.fasting)),
  };

  // Z3 and Z4 read the theatre rows up to `until`.
  const theatre = pack.physio.filter((row) => row.t <= moment.until);
  const vent = hasVentilator(theatre);
  let z3: HandoverFacts["z3"] = null;
  if (vent) {
    const tiles: { label: string; value: string }[] = [];
    const runs = modeRuns(theatre);
    const running = [...runs].reverse().find((run) => run.mode !== "Standby");
    const mode = moment.ended ? running?.mode ?? null : modeAt(theatre, moment.until);
    if (mode) tiles.push({ label: "Mode", value: mode });
    const add = (label: string, key: Parameters<typeof lastOf>[2], unit: string) => {
      const value = lastOf(theatre, moment.until, key, moment.ended);
      // A ventilator that is not breathing writes 0: that is no reading. Only PEEP can be 0.
      if (value !== null && (value !== 0 || key === "peep")) tiles.push({ label, value: `${value} ${unit}` });
    };
    add("Ppeak", "ppeak", "cmH₂O");
    add("Pplat", "pplat", "cmH₂O");
    add("PEEP", "peep", "cmH₂O");
    add("Vt", "vt_exp", "mL");
    add("MV", "mv", "L/min");
    add("Rate", "vent_rate", "/min");
    add("FiO₂", "fio2", "%");
    add("EtCO₂", "etco2", "mmHg");
    const agent = extras?.agent?.filter((item) => item.t <= moment.until).sort((a, b) => b.t - a.t)[0];
    if (agent?.name) tiles.push({ label: "Agent", value: agent.name });
    if (agent?.mac != null) tiles.push({ label: "MAC", value: String(agent.mac) });
    z3 = { tiles, runs, marks: ventMarks(theatre), from: moment.on ?? theatre[0]?.t ?? 0, to: moment.until };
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
    const central = context.cvp === true || centralLineStated(statementUnits(view, riskContext).filter((unit) => moment.ended || (unit.t !== null && unit.t <= now))) !== null;
    if (central) lines.push("Central line");
    z4 = {
      series,
      marks,
      from: moment.on ?? series[0]?.t ?? 0,
      to: moment.until,
      lowestMap: inputs.map ? { value: medianWords(inputs.map.value), t: inputs.map.t, cuff: inputs.map.kind === "cuff" } : null,
      lowestHr: inputs.hr ? { value: medianWords(inputs.hr.value), t: inputs.hr.t } : null,
      minutesUnder65: minutesUnder65(view, moment),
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
  const recBlood = moment.ended ? recordRbc(pack) : null;
  const bloodUnits = recBlood ? recBlood.units : givenBlood(units)?.value ?? null;
  const labs = labsSent(units);
  const fluidEvents = pack.events.filter((event) => event.kind === "drugs/fluids" && event.t_start <= now).sort((a, b) => b.t_start - a.t_start).slice(0, 3);
  const z5: HandoverFacts["z5"] = {
    drugs: [...drugs, ...fluidEvents.map((event) => ({ text: event.label, t: event.t_start }))].slice(0, 5),
    fluids: extras?.fluids?.filter((item) => item.t <= now).map((item) => `${item.text}`) ?? [],
    blood: bloodUnits !== null ? `${bloodUnits} ${bloodUnits === 1 ? "unit" : "units"} red cells` : null,
    bloodLoss: inputs.ebl ? eblWords(inputs.ebl.ml) : null,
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
  if (inputs.map) parts.push({ label: inputs.map.kind === "cuff" ? "Lowest cuff MAP" : "Lowest MAP", value: `${medianWords(inputs.map.value)} mmHg`, t: inputs.map.t });
  if (inputs.hr) parts.push({ label: "Lowest heart rate", value: `${medianWords(inputs.hr.value)} per minute`, t: inputs.hr.t });
  if (inputs.ebl) parts.push({ label: "Blood loss", value: eblWords(inputs.ebl.ml) });
  if (minutes !== null) parts.push({ label: "Minutes on the table", value: `${minutes} min` });
  let scores: Z7Scores | null = null;
  if (moment.ended) {
    const fullContext = { ...riskContextAt(pack, { saved: context.saved, cvp: context.cvp }) };
    const risk: Risk = riskFor(pack, fullContext);
    const icu: Wanderer | null = wandererFor(pack, fullContext);
    scores = {
      sas: risk.sas ? `${risk.sas.total} / 10` : null,
      sasa: risk.sasa !== null ? `${risk.sasa} / 20` : null,
      msas: risk.msas !== null ? `${risk.msas} / 10` : null,
      band: risk.band ? bandWords(risk.band) : null,
      icu: icu ? icu.percent : null,
      planned: risk.icuPlanned && risk.childAge === null,
      after: movedLine(pack, now),
      aged: risk.childAge !== null ? `Patient aged ${risk.childAge}. Adult scores not applied.` : null,
    };
  }
  const z7: HandoverFacts["z7"] = { ended: moment.ended, parts, scores, lines: firedTriggers(pack, now, { saved: context.saved, cvp: context.cvp }, context.draft === true) };

  // Z8
  const course = courseOf(pack).filter((entry) => entry.t <= now);
  const lastTransfer = [...course].reverse().find((entry) => entry.kind === "transfer" && entry.ward);
  const destination = movedLine(pack, now)
    ? movedLine(pack, now)
    : lastTransfer
      ? [lastTransfer.ward, lastTransfer.bed].filter(Boolean).join(", ")
      : icuPlanned(pack) ? "ICU, planned before surgery" : null;
  const orders = moment.ended ? list(record.otNote?.post_op_orders) : [];
  const pending = course.filter((entry) => (entry.kind === "lab" || entry.kind === "imaging") && (entry.value === null || entry.value === undefined || entry.value === "")).map((entry) => `${text(entry.name || entry.text)} (${clock(entry.t)})`);
  const z8: HandoverFacts["z8"] = {
    destination: destination || null,
    pending,
    analgesia: orders.filter((order) => ANALGESIA.test(order)),
    orders: orders.filter((order) => !ANALGESIA.test(order)),
  };

  const courseRows = moment.after ? [...course].filter((entry) => entry.t > moment.left).reverse().map((entry) => ({ t: entry.t, text: courseText(entry) })) : [];

  return { now, moment, caseId: pack.manifest.case_id, z1, z2, z3, z4, z5, z6, z7, z8, course: courseRows };
}

/** One course entry in a line. */
export function courseText(entry: RecordCourseEntry): string {
  const where = [entry.ward, entry.bed].filter(Boolean).join(", ");
  const value = entry.value !== null && entry.value !== undefined && entry.value !== "" ? `${entry.value}${entry.unit ? ` ${entry.unit}` : ""}${entry.flag ? `, ${entry.flag}` : ""}` : "";
  switch (entry.kind) {
    case "transfer": return `Moved to ${where || text(entry.text)}`;
    case "lab":
    case "imaging": return [text(entry.name), value].filter(Boolean).join(": ") || text(entry.text);
    case "vitals": return text(entry.text) || [text(entry.name), value].filter(Boolean).join(": ");
    case "discharge": return text(entry.text) || "Discharged";
    default: return text(entry.text);
  }
}
