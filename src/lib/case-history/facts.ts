import type { CaseEvent, CasePack, Citation } from "../case-types";
import { patientWindowMs, processKind, roomClock } from "../milestones";
import { bandWords, childWords, eblWords, headerAsa, medianWords, recordDrain, riskFor, SOURCE_NAME, type RiskContext } from "../risk";
import { screeningWords, wandererFor } from "../wanderer";
import { saidBloodLoss, recordFacts } from "../note-agent/extras";
import { englishText, speakerPrefix } from "../transcript";
import { cleanRows } from "../vitals";
import { caseEndMs, caseStartMs, recordV2, type CourseRow as CourseEntry } from "../record-v2";

/** Where an entry comes from: a record entry opens in place, a theatre moment opens the film, a spoken line is a theatre moment too. */
export type EntryKind = "record" | "theatre" | "speech";
export type Group = "before" | "theatre" | "after" | "risk" | "now" | "speech";

export type Entry = {
  id: string;
  kind: EntryKind;
  group: Group;
  /** Short name of the row. */
  label: string;
  /** One fact, at most 20 words. */
  text: string;
  /** The full entry, shown when the row opens in place. */
  detail?: string;
  /** Epoch ms used to order the rows. */
  sort: number;
  /** Epoch ms shown with the row. Absent when the record gives no time. */
  at: number | null;
  cite?: Citation;
};

export type Todo = { text: string; kind: "order" | "result" | "recommendation" };

export type History = {
  /** Every entry the surface knows: the timeline rows, the risk figures, the state now and the spoken lines. */
  entries: Entry[];
  timeline: Entry[];
  todo: Todo[];
  /** Absolute epoch ms of "now". */
  now: number;
};

export type Recommendation = string | { text: string };
export type NowValue = number | string | Date;

export function toMs(now: NowValue): number {
  return now instanceof Date ? now.getTime() : typeof now === "number" ? now : Date.parse(now);
}

/** The risk context the header builds: the blood loss said in the room. The saved OT note and the CVP flag are the orchestrator's to pass. */
export function defaultRiskContext(pack: CasePack): RiskContext {
  return { spoken: saidBloodLoss(pack.manifest, pack.noteSeed, pack.transcript, pack.events, recordFacts(pack.manifest, pack.meta))?.value ?? null };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A time on the room clock; the date is added when it is not the day of the case. */
export function stampOf(pack: Pick<CasePack, "manifest">, abs: number, seconds = false): string {
  const t0 = pack.manifest.clock.t0;
  const start = Date.parse(t0);
  const clock = roomClock(pack, abs - start, seconds);
  if (!clock || !Number.isFinite(start)) return "";
  const zone = /([+-])(\d\d):?(\d\d)$/.exec(t0);
  const offset = zone ? (zone[1] === "-" ? -1 : 1) * (Number(zone[2]) * 60 + Number(zone[3])) * 60000 : 0;
  const day = (ms: number) => { const d = new Date(ms + offset); return `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`; };
  if (day(abs) === day(start)) return clock;
  const there = new Date(abs + offset);
  return `${there.getUTCDate()} ${MONTHS[there.getUTCMonth()]} ${clock}`;
}

const eventCite = (event: CaseEvent): Citation => ({ t_start: event.t_start, t_end: event.t_end, artefact_id: event.id, label: event.label });
const momentCite = (pack: CasePack, id: string, t: number, label: string, after = 10000): Citation => ({ t_start: Math.max(0, t - 5000), t_end: Math.min(pack.manifest.clock.duration_ms, t + after), artefact_id: id, label });
const sentence = (value: string) => (/[.!?]$/.test(value.trim()) ? value.trim() : `${value.trim()}.`);
const sayList = (items: string[]) => items.join(", ");

/** The entries of a course row: the one sentence and the full line. */
function courseEntry(pack: CasePack, row: CourseEntry, index: number): Entry {
  const when = stampOf(pack, row.ms);
  const place = [row.ward, row.bed].filter(Boolean).join(", ");
  const result = row.kind === "lab" || row.kind === "imaging" ? (row.value !== null && row.value !== undefined && row.value !== "" ? `${row.name ?? row.text} ${row.value}${row.unit ? ` ${row.unit}` : ""}${row.flag ? `, ${row.flag}` : ""}` : null) : null;
  let text: string;
  switch (row.kind) {
    case "transfer": text = place ? `Moved to ${place} at ${when}` : row.text; break;
    case "lab":
    case "imaging": text = result ? `${result}, at ${when}` : row.text; break;
    case "discharge": text = `Discharged at ${when}`; break;
    default: text = row.text;
  }
  const label = { transfer: "Transfer", progress_note: "Progress note", lab: "Result", imaging: "Imaging", order: "Order", vitals: "Observations", discharge: "Discharge" }[row.kind];
  const who = [row.author, row.role].filter(Boolean).join(", ");
  return { id: `course-${index + 1}`, kind: "record", group: "after", label, text: sentence(text), detail: `${sentence(row.text)}${result ? ` ${sentence(result)}` : ""}${who ? ` ${who}.` : ""} ${when}.`.trim(), sort: row.ms, at: row.ms };
}

/** Result rows with no value whose name has no later row that carries one. */
function pendingResults(rows: CourseEntry[], now: number): CourseEntry[] {
  const upTo = rows.filter((row) => row.ms <= now);
  return upTo.filter((row) => (row.kind === "lab" || row.kind === "imaging") && (row.value === null || row.value === undefined || row.value === "") && !upTo.some((other) => other.ms > row.ms && other.kind === row.kind && (other.name ?? other.text) === (row.name ?? row.text) && other.value !== null && other.value !== undefined && other.value !== ""));
}

const inWords = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Build everything the surface shows and the chat reads. Figures come from risk.ts and wanderer.ts; the record gives the rest. */
export function buildHistory(pack: CasePack, nowValue: NowValue, context: RiskContext = defaultRiskContext(pack), recommendations: Recommendation[] = []): History {
  const now = toMs(nowValue);
  const start = caseStartMs(pack);
  const end = caseEndMs(pack);
  const record = recordV2(pack);
  const entries: Entry[] = [];
  const add = (entry: Omit<Entry, "id"> & { id?: string }) => { entries.push({ ...entry, id: entry.id ?? `e${entries.length + 1}` }); };
  const risk = riskFor(pack, context);
  const wanderer = wandererFor(pack, context);

  // ---- Before surgery: PAC ------------------------------------------------------------------------------------------
  const pac = record.pac;
  const asa = headerAsa(pack);
  const pacAt = pac?.date ? Date.parse(pac.date) : NaN;
  const pacSort = Number.isFinite(pacAt) ? pacAt : start - 60000;
  const pacTime = Number.isFinite(pacAt) ? pacAt : null;
  const pacWho = pac?.source ? ` ${sentence(pac.source)}` : "";
  if (asa || pac?.anaesthesia_plan || pac?.fasting) {
    const parts = [asa ? `${asa.text}${asa.source ? ` (${SOURCE_NAME[asa.source]})` : ""}` : "", pac?.anaesthesia_plan ? `Plan: ${pac.anaesthesia_plan}` : "", pac?.fasting ?? ""].filter(Boolean);
    add({ kind: "record", group: "before", label: "PAC", text: sentence(parts.join(". ")), detail: `${sentence(parts.join(". "))}${pacWho}`, sort: pacSort, at: pacTime });
  }
  if (pac && (pac.comorbidities.length || pac.medications.length || pac.allergies.length)) {
    const parts = [pac.comorbidities.length ? `Conditions: ${sayList(pac.comorbidities)}` : "", pac.medications.length ? `Long-term medicines: ${sayList(pac.medications)}` : "", pac.allergies.length ? `Allergies: ${sayList(pac.allergies)}` : ""].filter(Boolean);
    add({ kind: "record", group: "before", label: "PAC history", text: sentence(parts.join(". ")), detail: `${sentence(parts.join(". "))}${pacWho}`, sort: pacSort + 1, at: pacTime });
  }
  if (pac && (pac.airway || pac.baseline)) {
    const base = pac.baseline;
    const baseline = base ? [base.sbp !== undefined && base.dbp !== undefined ? `pressure ${base.sbp}/${base.dbp} mmHg` : "", base.hr !== undefined ? `pulse ${base.hr} per minute` : "", base.spo2 !== undefined ? `SpO2 ${base.spo2} %` : "", base.weight_kg !== undefined ? `weight ${base.weight_kg} kg` : ""].filter(Boolean) : [];
    const parts = [pac.airway ? `Airway: ${pac.airway}` : "", baseline.length ? `Baseline ${sayList(baseline)}` : ""].filter(Boolean);
    add({ kind: "record", group: "before", label: "PAC airway and baseline", text: sentence(parts.join(". ")), detail: `${sentence(parts.join(". "))}${pacWho}`, sort: pacSort + 2, at: pacTime });
  }
  if (pac?.investigations.length) add({ kind: "record", group: "before", label: "PAC tests", text: sentence(`Tests before surgery: ${sayList(pac.investigations)}`), detail: `${sentence(`Tests before surgery: ${sayList(pac.investigations)}`)}${pacWho}`, sort: pacSort + 3, at: pacTime });

  // ---- Course rows land in the group their time falls in ------------------------------------------------------------
  record.course.filter((row) => row.ms <= now).forEach((row, index) => {
    const entry = courseEntry(pack, row, index);
    entries.push(row.ms < start ? { ...entry, group: "before" } : row.ms <= end ? { ...entry, group: "theatre" } : entry);
  });
  // The planned or actual transfer the flat record keeps (meta.record.after), when the course has no transfer of its own.
  const after = pack.meta.record?.after;
  const movedAt = Date.parse(after?.icu_transfer_at ?? "");
  const sameMove = record.course.some((row) => row.kind === "transfer" && Math.abs(row.ms - movedAt) < 5 * 60000 && row.ward === after?.ward);
  if (after?.ward && Number.isFinite(movedAt) && movedAt <= now && !sameMove) {
    const place = [after.ward, after.bed?.replace(/\s*\([^)]*\)\s*/g, " ").trim()].filter(Boolean).join(", ");
    add({ id: "course-after", kind: "record", group: "after", label: "Transfer", text: sentence(`Moved to ${place} at ${stampOf(pack, movedAt)}`), detail: `${sentence(`Moved to ${place} at ${stampOf(pack, movedAt)}`)}${after.reason ? ` Reason: ${after.reason}.` : ""}`, sort: movedAt, at: movedAt });
  }

  // ---- Theatre: phases, key events, figures ------------------------------------------------------------------------
  const patientEvents = pack.events.filter((event) => !processKind(event));
  const curated = new Set((pack.role?.what_changed ?? []).map((row) => row.event_id));
  const quiet = /^(physio|device|gap|capture_gap|phase|process)$/i;
  const alarmLabel = /\balarm\b/i;
  const keyEvents = patientEvents.filter((event) => event.label.trim() && !alarmLabel.test(event.label) && !/^(device|gap|capture_gap|phase|process)$/i.test(event.kind) && (curated.has(event.id) || !quiet.test(event.kind))).slice(0, 14);
  for (const event of keyEvents) add({ id: `ev-${event.id}`, kind: "theatre", group: "theatre", label: "", text: sentence(event.label), detail: event.note && event.note !== event.label ? event.note : undefined, sort: start + event.t_start, at: start + event.t_start, cite: eventCite(event) });
  const phases = pack.phases.filter((phase) => phase.t_end - phase.t_start >= 120000).slice(0, 8);
  for (const phase of phases) add({ id: `ph-${phase.id}`, kind: "theatre", group: "theatre", label: "Phase", text: sentence(`${phase.label} from ${stampOf(pack, start + phase.t_start)} to ${stampOf(pack, start + phase.t_end)}`), sort: start + phase.t_start, at: start + phase.t_start, cite: { t_start: phase.t_start, t_end: phase.t_end, artefact_id: phase.id, label: phase.label } });

  const source = (name: string | undefined) => (name ? ` (${name})` : "");
  if (risk.inputs.ebl) add({ id: "ebl", kind: "record", group: "theatre", label: "Blood loss", text: sentence(`Blood loss ${eblWords(risk.inputs.ebl.ml)}${source(SOURCE_NAME[risk.inputs.ebl.source])}`), detail: `Blood loss ${eblWords(risk.inputs.ebl.ml)}. Source: ${SOURCE_NAME[risk.inputs.ebl.source] || "the case record"}.`, sort: end - 2, at: null });
  const given = wanderer?.inputs.filter((item) => item.held) ?? [];
  const red = given.find((item) => item.key === "eryUnits");
  if (red) add({ id: "rbc", kind: "record", group: "theatre", label: "Blood given", text: sentence(Number(red.text) === 0 ? `No red cells given${source(red.source ? SOURCE_NAME[red.source] : undefined)}` : `Red cells given: ${inWords(Number(red.text), "unit", "units")}${source(red.source ? SOURCE_NAME[red.source] : undefined)}`), sort: end - 3, at: null });
  for (const item of given.filter((input) => ["norepinephrine", "epinephrine", "vasopressin"].includes(input.key))) {
    add({ id: `drug-${item.key}`, kind: item.t !== undefined ? "theatre" : "record", group: "theatre", label: "Given", text: sentence(`${item.label.replace(/ given$/, "")} given${item.t !== undefined ? ` at ${stampOf(pack, start + item.t, true)}` : ""}${source(item.source ? SOURCE_NAME[item.source] : undefined)}`), sort: item.t !== undefined ? start + item.t : end - 4, at: item.t !== undefined ? start + item.t : null, cite: item.t !== undefined ? momentCite(pack, `drug-${item.key}`, item.t, `${item.label}`) : undefined });
  }
  const lines = given.filter((item) => (item.key === "arterialLine" || item.key === "centralLine") && item.text === "Yes");
  if (lines.length) add({ id: "lines", kind: "record", group: "theatre", label: "Lines", text: sentence(`${lines.map((item) => (item.key === "arterialLine" ? "Arterial line" : "Central line")).join(" and ")} in place`), sort: end - 5, at: null });
  // The same rows and bounds as the chat's SpO2 route (cleanRows), so the figure agrees.
  const spo2Rows = cleanRows(pack.physio).flatMap((row) => (row.spo2 != null ? [{ t: row.t, value: row.spo2 as number }] : []));
  const lowSpo2 = spo2Rows.length ? spo2Rows.reduce((best, row) => (row.value < best.value ? row : best)) : null;
  if (lowSpo2) add({ id: "spo2-min", kind: "theatre", group: "theatre", label: "SpO2", text: sentence(`Lowest SpO2 ${lowSpo2.value} % at ${stampOf(pack, start + lowSpo2.t, true)}`), sort: start + lowSpo2.t, at: start + lowSpo2.t, cite: momentCite(pack, "physio-spo2-min", lowSpo2.t, `Lowest SpO2 ${lowSpo2.value}%`) });
  const drain = recordDrain(pack) ?? record.otNote?.drains;
  if (drain) add({ id: "drain", kind: "record", group: "after", label: "Drain", text: sentence(`Drain: ${drain}`), sort: end + 2, at: null });

  // ---- OT note ------------------------------------------------------------------------------------------------------
  const note = record.otNote;
  if (note) {
    const who = [note.surgeon ? `Surgeon ${note.surgeon}` : "", note.anaesthetist ? `anaesthetist ${note.anaesthetist}` : ""].filter(Boolean).join(", ");
    const fields: [string, string | null | undefined][] = [["Findings", note.findings], ["Steps", note.steps], ["Specimens", note.specimens], ["Implants", note.implants], ["Complications", note.complications]];
    const held = fields.filter((item): item is [string, string] => Boolean(item[1]));
    if (held.length) add({ id: "ot-note", kind: "record", group: "after", label: "OT note", text: sentence(held.map(([name, value]) => `${name}: ${value}`).slice(0, 3).join(". ")), detail: `${held.map(([name, value]) => sentence(`${name}: ${value}`)).join(" ")}${who ? ` ${sentence(who)}` : ""}${note.source ? ` ${sentence(note.source)}` : ""}`, sort: end + 1, at: null });
    if (note.post_op_orders.length) add({ id: "ot-orders", kind: "record", group: "after", label: "Post-operative orders", text: sentence(`Orders after surgery: ${note.post_op_orders.join("; ")}`), detail: note.post_op_orders.map(sentence).join(" "), sort: end + 3, at: null });
  }

  // ---- Risk figures (one source: risk.ts and wanderer.ts) ------------------------------------------------------------
  const at = (t: number) => stampOf(pack, start + t, true);
  if (risk.childAge !== null) add({ id: "risk-child", kind: "record", group: "risk", label: "Risk", text: childWords(pack, risk), sort: end, at: null });
  else {
    if (risk.inputs.map) add({ id: "risk-map", kind: "theatre", group: "risk", label: "Lowest mean pressure", text: sentence(`Lowest mean pressure ${medianWords(risk.inputs.map.value)} mmHg at ${at(risk.inputs.map.t)} (5-minute median)`), sort: start + risk.inputs.map.t, at: start + risk.inputs.map.t, cite: momentCite(pack, "risk-map", risk.inputs.map.t, `Lowest mean pressure ${medianWords(risk.inputs.map.value)}`, 300000) });
    if (risk.inputs.hr) add({ id: "risk-hr", kind: "theatre", group: "risk", label: "Lowest heart rate", text: sentence(`Lowest heart rate ${medianWords(risk.inputs.hr.value)} per minute at ${at(risk.inputs.hr.t)} (5-minute median)`), sort: start + risk.inputs.hr.t, at: start + risk.inputs.hr.t, cite: momentCite(pack, "risk-hr", risk.inputs.hr.t, `Lowest heart rate ${medianWords(risk.inputs.hr.value)}`, 300000) });
    if (risk.sas) add({ id: "risk-sas", kind: "record", group: "risk", label: "Surgical Apgar Score", text: sentence(`Surgical Apgar Score ${risk.sas.total} of 10: blood loss ${risk.sas.ebl} points, lowest mean pressure ${risk.sas.map} points, lowest heart rate ${risk.sas.hr} points`), sort: end, at: null });
    if (risk.sasa !== null && risk.inputs.asa) add({ id: "risk-sasa", kind: "record", group: "risk", label: "SASA", text: sentence(`SASA ${risk.sasa} of 20 (ASA ${risk.inputs.asa.value})`), sort: end, at: null });
    if (risk.msas !== null && risk.inputs.minutes !== null) add({ id: "risk-msas", kind: "record", group: "risk", label: "Time-adjusted score", text: sentence(`Time-adjusted score ${risk.msas} of 10 over ${risk.inputs.minutes} minutes on the table`), sort: end, at: null });
    if (risk.band) add({ id: "risk-band", kind: "record", group: "risk", label: "Risk band", text: sentence(bandWords(risk.band)), sort: end, at: null });
  }
  if (wanderer && !wanderer.ageMissing) add({ id: "risk-icu", kind: "record", group: "risk", label: "ICU admission", text: sentence(`${wanderer.percent} predicted probability of unplanned ICU admission (Wanderer 2013); ${screeningWords}`), sort: end, at: null });
  if (risk.icuPlanned) add({ id: "risk-icu-planned", kind: "record", group: "risk", label: "ICU admission", text: "ICU admission was planned before surgery.", sort: end, at: null });
  const minutes = patientWindowMs(pack);
  if (minutes !== null && risk.childAge === null && risk.inputs.minutes === null) add({ id: "time-table", kind: "record", group: "risk", label: "Time on the table", text: sentence(`Time on the table ${Math.round(minutes / 60000)} minutes`), sort: end, at: null });

  // ---- State now ----------------------------------------------------------------------------------------------------
  const moves = entries.filter((entry) => entry.id.startsWith("course-") && entry.label === "Transfer" && entry.at !== null).sort((a, b) => (a.at as number) - (b.at as number));
  const lastMove = moves[moves.length - 1] ?? entries.find((entry) => entry.label === "Transfer" && entry.at !== null);
  if (record.dischargedAt !== null && record.dischargedAt <= now) add({ id: "now-discharged", kind: "record", group: "now", label: "Now", text: sentence(`Discharged at ${stampOf(pack, record.dischargedAt)}`), sort: now, at: record.dischargedAt });
  else if (lastMove) add({ id: "now-place", kind: "record", group: "now", label: "Now", text: sentence(lastMove.text.replace(/^Moved to /, "In ").replace(/ at ([^.]*)\.?$/, ` since $1`)), sort: now, at: lastMove.at });
  else if (now > end) add({ id: "now-left", kind: "record", group: "now", label: "Now", text: sentence(`The table was empty at ${stampOf(pack, end)}. The record gives no place after that`), sort: now, at: end });
  const lastVitals = [...record.course].filter((row) => row.kind === "vitals" && row.ms <= now).pop();
  if (lastVitals) add({ id: "now-vitals", kind: "record", group: "now", label: "Last observations", text: sentence(`Last observations at ${stampOf(pack, lastVitals.ms)}: ${lastVitals.text}`), sort: now, at: lastVitals.ms });
  const lastResult = [...record.course].filter((row) => row.kind === "lab" && row.ms <= now && row.value !== null && row.value !== undefined && row.value !== "").pop();
  if (lastResult) add({ id: "now-result", kind: "record", group: "now", label: "Last result", text: sentence(`${lastResult.name ?? lastResult.text} ${lastResult.value}${lastResult.unit ? ` ${lastResult.unit}` : ""}${lastResult.flag ? `, ${lastResult.flag}` : ""} at ${stampOf(pack, lastResult.ms)}`), sort: now, at: lastResult.ms });

  // ---- Spoken lines (chat sources only) -----------------------------------------------------------------------------
  for (const line of pack.transcript ?? []) {
    if (line.kind === "noise" || line.kind === "social") continue;
    const body = englishText(line).trim();
    if (!body) continue;
    add({ id: `line-${line.id}`, kind: "speech", group: "speech", label: `${speakerPrefix(line.role).replace(/:\s*$/, "") || "Spoken"}`, text: `${speakerPrefix(line.role)}${body}`, sort: start + line.t_rel_ms, at: start + line.t_rel_ms, cite: { t_start: Math.max(0, line.t_rel_ms - 5000), t_end: Math.min(pack.manifest.clock.duration_ms, line.t_rel_ms + 10000), artefact_id: line.id, label: `${speakerPrefix(line.role)}${body}` } });
  }
  // Pack lines the routes know: the watch list and the pack's own handoff summary.
  pack.watchlist.slice(0, 6).forEach((item, index) => add({ id: `watch-${index + 1}`, kind: "theatre", group: "speech", label: item.title, text: sentence(`${item.title}: ${item.detail}`), sort: end, at: null }));

  // ---- Do at this check-in ------------------------------------------------------------------------------------------
  const todo: Todo[] = [];
  const orders = note?.post_op_orders.length ? note.post_op_orders : (pack.role?.orders_now ?? []);
  if (record.dischargedAt === null || record.dischargedAt > now) {
    for (const order of orders) todo.push({ text: sentence(order), kind: "order" });
    for (const row of pendingResults(record.course, now)) todo.push({ text: sentence(`Result awaited: ${row.name ?? row.text}, asked at ${stampOf(pack, row.ms)}`), kind: "result" });
    for (const item of recommendations) {
      const body = (typeof item === "string" ? item : item.text).trim();
      if (body) todo.push({ text: sentence(body), kind: "recommendation" });
    }
  }

  // The to-do lines are also sources, so the chat can say what is awaited.
  todo.forEach((item, index) => add({ id: `todo-${index + 1}`, kind: "record", group: "now", label: "To do", text: item.text, sort: now, at: null }));

  const timeline = entries.filter((entry) => entry.group === "before" || entry.group === "theatre" || entry.group === "after").sort((a, b) => a.sort - b.sort);
  return { entries, timeline, todo, now };
}

/** The groups of the timeline in the order they are shown. */
export const TIMELINE_GROUPS: { group: "before" | "theatre" | "after"; title: string }[] = [
  { group: "before", title: "Before surgery" },
  { group: "theatre", title: "In theatre" },
  { group: "after", title: "After theatre" },
];
