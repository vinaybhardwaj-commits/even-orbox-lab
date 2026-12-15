import type { CaseEvent, CasePack, Citation } from "../case-types";
import { patientWindowMs, processKind, roomClock } from "../milestones";
import { withHeardDetails } from "../blood-loss-heard";
import { bandAnswer, childWords, detailLines, eblRangeStatement, eblRangeWords, eblStatement, eblWords, headerAsa, medianWords, packAge, pairWords, rankedDrain, recordDrain, riskFor, SOURCE_NAME, type RiskContext } from "../risk";
import { wandererFor } from "../wanderer";
import { saidBloodLoss, recordFacts } from "../note-agent/extras";
import { englishText, speakerPrefix } from "../transcript";
import { cleanRows } from "../vitals";
import { caseEndMs, caseStartMs, recordV2, type CourseRow as CourseEntry } from "../record-v2";
import { pacOf } from "../pac";
import { calm, nameCase } from "./calm";
import { orderSets } from "../order-sets";
import { minutesUnder65, momentOf } from "../handover/asof";

/** Where an entry comes from: a record entry opens in place, a theatre moment opens the film, a spoken line is a theatre moment too. */
export type EntryKind = "record" | "theatre" | "speech";
/** "fields": one entry for each field of the hospital record, for the chat only. */
export type Group = "before" | "theatre" | "after" | "risk" | "now" | "speech" | "fields";

export type Entry = {
  id: string;
  kind: EntryKind;
  group: Group;
  /** Short name of the row; for text taken from the record it names the source. */
  label: string;
  /** One fact. For text taken from the hospital record or from speech: as written, word for word. */
  text: string;
  /** The full entry, shown when the row opens in place. */
  detail?: string;
  /** Epoch ms used to order the rows. */
  sort: number;
  /** Epoch ms shown with the row. Absent when the record gives no time. */
  at: number | null;
  cite?: Citation;
  /** Text as written in the hospital record or in the room: shown word for word, never part of the summary. */
  verbatim?: boolean;
  /** The order lines of an order set, one by one. */
  lines?: string[];
  /** Our own sentence from structured fields: the only entries the summary reads. */
  own?: boolean;
};

export type Todo = { text: string; kind: "result" | "recommendation" };
/** One set of post-operative orders with the time it was written, as the screen words it ("11 Nov 21:51"; null when the record gives none). */
export type OrderSet = { at: number | null; written: string | null; lines: string[]; source: string };

export type History = {
  /** Every entry the surface knows: the timeline rows, the risk figures, the state now and the spoken lines. */
  entries: Entry[];
  timeline: Entry[];
  todo: Todo[];
  /** Every post-operative order set of the record, newest first. */
  orders: OrderSet[];
  /** True when the case and its record cover more than one calendar day: every time then carries its day. */
  multiDay: boolean;
  /** Absolute epoch ms of "now". */
  now: number;
  /** Absolute epoch ms of the end of the theatre record. */
  end: number;
};

export type Recommendation = string | { text: string };
export type NowValue = number | string | Date;

export function toMs(now: NowValue): number {
  return now instanceof Date ? now.getTime() : typeof now === "number" ? now : Date.parse(now);
}

/** The risk context the header builds: the blood loss said in the room. The saved Surgeon note and the CVP flag are the orchestrator's to pass. */
export function defaultRiskContext(pack: CasePack): RiskContext {
  return { spoken: saidBloodLoss(pack.manifest, pack.noteSeed, pack.transcript, pack.events, recordFacts(pack.manifest, pack.meta))?.value ?? null };
}

/** An ISO time inside a text. */
export const ISO_STAMP = /\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?/g;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const zoneOffset = (t0: string) => {
  const zone = /([+-])(\d\d):?(\d\d)$/.exec(t0);
  return zone ? (zone[1] === "-" ? -1 : 1) * (Number(zone[2]) * 60 + Number(zone[3])) * 60000 : 0;
};

/** A time on the room clock. The day ("12 Nov") is added when `always` is set, or when it is not the day of the case. */
export function stampOf(pack: Pick<CasePack, "manifest">, abs: number, _seconds = false, always = false): string {
  void _seconds; // never seconds
  const t0 = pack.manifest.clock.t0;
  const start = Date.parse(t0);
  // One format on every surface: "11 Nov 12:08", or "12:08" inside one day. Never seconds.
  const clock = roomClock(pack, abs - start, false);
  if (!clock || !Number.isFinite(start)) return "";
  const offset = zoneOffset(t0);
  const day = (ms: number) => { const d = new Date(ms + offset); return `${d.getUTCFullYear()}-${d.getUTCMonth()}-${d.getUTCDate()}`; };
  if (!always && day(abs) === day(start)) return clock;
  const there = new Date(abs + offset);
  return `${there.getUTCDate()} ${MONTHS[there.getUTCMonth()]} ${clock}`;
}

const eventCite = (event: CaseEvent): Citation => ({ t_start: event.t_start, t_end: event.t_end, artefact_id: event.id, label: event.label });
const momentCite = (pack: CasePack, id: string, t: number, label: string, after = 10000): Citation => ({ t_start: Math.max(0, t - 5000), t_end: Math.min(pack.manifest.clock.duration_ms, t + after), artefact_id: id, label });
/** Our own sentence: sentence case, closed with a full stop. */
const sentence = (value: string) => { const text = calm(value.trim()); return /[.!?]$/.test(text) ? text : `${text}.`; };
const sayList = (items: string[]) => items.join(", ");
const inWords = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const held = (value: unknown) => value !== null && value !== undefined && value !== "";

/** The entries of a course row. Text written in the record is kept word for word; where, when and the value are ours. */
function courseEntry(pack: CasePack, row: CourseEntry, index: number, stamp: (abs: number) => string): Entry {
  const when = stamp(row.ms);
  const place = [row.ward, row.bed].filter(Boolean).join(", ");
  const value = held(row.value) ? `${row.value}${row.unit ? ` ${row.unit}` : ""}${row.flag ? `, ${row.flag}` : ""}` : null;
  const name = row.name ?? row.body ?? null;
  const who = [row.author, row.role].filter(Boolean).join(", ");
  const base = { id: `course-${index + 1}`, kind: "record" as const, group: "after" as const, sort: row.ms, at: row.ms };
  const written = `${who ? `${who}. ` : ""}${when}.`;
  switch (row.kind) {
    case "transfer": return { ...base, label: "Transfer", text: place ? `Moved to ${place} at ${when}` : `Moved at ${when}`, detail: `${place ? `Moved to ${place} at ${when}.` : `Moved at ${when}.`}${row.body && row.body !== place ? ` ${row.body}` : ""}${who ? ` ${who}.` : ""}`, own: true };
    case "lab":
    case "imaging": {
      const label = row.kind === "lab" ? "Result" : "Imaging";
      if (value) return { ...base, label, text: `${name ?? "Result"} ${value}, at ${when}`, detail: `${name ?? "Result"} ${value}, at ${when}.${row.body && row.body !== name ? ` ${row.body}` : ""}${who ? ` ${who}.` : ""}`, own: true };
      return { ...base, label, text: `${name ?? "Result"}, asked at ${when}`, detail: `${row.body ?? name ?? "Result"}. ${written}`, own: true };
    }
    case "discharge": return { ...base, label: "Discharge", text: `Discharged at ${when}`, detail: `${row.body ? `${row.body} ` : ""}${written}`.trim(), own: true };
    case "vitals": return { ...base, label: "Observations", text: row.body ?? `${name ?? "Observation"}: ${value ?? ""}`.trim(), detail: `${row.body ?? ""}${value && row.body ? ` ${name ?? ""} ${value}` : ""} ${written}`.trim(), verbatim: Boolean(row.body), own: !row.body };
    case "order": return { ...base, label: "Order", text: row.text, detail: `${row.text} ${written}`, verbatim: true };
    default: return { ...base, label: "Progress note", text: row.text, detail: `${row.text} ${written}`, verbatim: true };
  }
}

/** A result row holds its result: a value, or a written report (an imaging row whose text states what was seen, not that it was asked for). */
const holdsResult = (row: CourseEntry) => held(row.value) || (typeof row.text === "string" && row.text.trim().length > 0 && !/\b(?:ordered|order|requested|request|sent|awaited|pending|advised|asked|to be done|please|repeat)\b/i.test(row.text));

/** Result rows with no result whose name has no later row that carries one. */
function pendingResults(rows: CourseEntry[], now: number): CourseEntry[] {
  const upTo = rows.filter((row) => row.ms <= now);
  return upTo.filter((row) => (row.kind === "lab" || row.kind === "imaging") && !holdsResult(row) && !upTo.some((other) => other.ms > row.ms && other.kind === row.kind && (other.name ?? other.text) === (row.name ?? row.text) && holdsResult(other)));
}

/** Build everything the surface shows and the chat reads. Figures come from risk.ts and wanderer.ts; the record gives the rest. Reads record v2 only. */
export function buildHistory(pack: CasePack, nowValue: NowValue, context: RiskContext = defaultRiskContext(pack), recommendations: Recommendation[] = []): History {
  const now = toMs(nowValue);
  const start = caseStartMs(pack);
  const end = caseEndMs(pack);
  const record = recordV2(pack);
  const offset = zoneOffset(pack.manifest.clock.t0);
  const dayOf = (ms: number) => Math.floor((ms + offset) / 86400000);
  const lastKnown = Math.max(end, now, ...record.course.map((row) => row.ms), record.dischargedAt ?? 0);
  const multiDay = dayOf(lastKnown) !== dayOf(start);
  const stamp = (abs: number, seconds = false) => stampOf(pack, abs, seconds, multiDay);
  // A time written in the record as an ISO stamp shows as "11 Nov 12:08": no seconds, no zone.
  const stampsIn = (text: string) => text.replace(ISO_STAMP, (iso) => { const ms = Date.parse(iso); return Number.isFinite(ms) ? stamp(ms) : iso; });
  const entries: Entry[] = [];
  const add = (entry: Omit<Entry, "id"> & { id?: string }) => { entries.push({ ...entry, id: entry.id ?? `e${entries.length + 1}` }); };
  const risk = riskFor(pack, context);
  const wanderer = wandererFor(pack, context);

  // ---- Before surgery: PAC (text as written) ------------------------------------------------------------------------
  const pac = pacOf(pack)?.facts ?? null;
  const asa = headerAsa(pack);
  const pacAt = pac?.date ? Date.parse(pac.date) : NaN;
  const pacSort = Number.isFinite(pacAt) ? pacAt : start - 60000;
  const pacTime = Number.isFinite(pacAt) ? pacAt : null;
  const pacWho = pac?.source ? ` ${pac.source}.` : "";
  if (asa || pac?.anaesthesia_plan || pac?.fasting) {
    const parts = [asa ? `${asa.text}${asa.source ? ` (${SOURCE_NAME[asa.source]})` : ""}` : "", pac?.anaesthesia_plan ? `Plan: ${pac.anaesthesia_plan}` : "", pac?.fasting ? `Fasting: ${pac.fasting}` : ""].filter(Boolean);
    add({ id: "pac-main", kind: "record", group: "before", label: "PAC", text: parts.join(". "), detail: `${parts.join(". ")}.${pacWho}`, sort: pacSort, at: pacTime, verbatim: true });
  }
  if (pac?.comorbidities.length) {
    const text = `Conditions: ${sayList(pac.comorbidities)}`;
    add({ id: "pac-conditions", kind: "record", group: "before", label: "PAC conditions", text, detail: `${text}.${pacWho}`, sort: pacSort + 1, at: pacTime, verbatim: true });
  }
  if (pac && (pac.medications.length || pac.allergies.length)) {
    const parts = [pac.medications.length ? `Long-term medicines: ${sayList(pac.medications)}` : "", pac.allergies.length ? `Allergies: ${sayList(pac.allergies)}` : ""].filter(Boolean);
    add({ id: "pac-medicines", kind: "record", group: "before", label: "PAC medicines and allergies", text: parts.join(". "), detail: `${parts.join(". ")}.${pacWho}`, sort: pacSort + 1, at: pacTime, verbatim: true });
  }
  if (pac && (pac.airway || pac.baseline)) {
    const base = pac.baseline;
    const baseline = base ? [base.sbp !== undefined && base.dbp !== undefined ? `pressure ${base.sbp}/${base.dbp} mmHg` : "", base.hr !== undefined ? `pulse ${base.hr} per minute` : "", base.spo2 !== undefined ? `SpO2 ${base.spo2} %` : "", base.weight_kg !== undefined ? `weight ${base.weight_kg} kg` : ""].filter(Boolean) : [];
    const parts = [pac.airway ? `Airway: ${pac.airway}` : "", baseline.length ? `Baseline ${sayList(baseline)}` : ""].filter(Boolean);
    add({ id: "pac-airway", kind: "record", group: "before", label: "PAC airway and baseline", text: parts.join(". "), detail: `${parts.join(". ")}.${pacWho}`, sort: pacSort + 2, at: pacTime, verbatim: true });
  }
  if (pac?.investigations.length) add({ id: "pac-tests", kind: "record", group: "before", label: "PAC tests", text: `Tests before surgery: ${sayList(pac.investigations)}`, detail: `Tests before surgery: ${sayList(pac.investigations)}.${pacWho}`, sort: pacSort + 3, at: pacTime, verbatim: true });

  // ---- Course rows land in the group their time falls in ------------------------------------------------------------
  record.course.filter((row) => row.ms <= now).forEach((row, index) => {
    const entry = courseEntry(pack, row, index, stamp);
    entries.push(row.ms < start ? { ...entry, group: "before" } : row.ms <= end ? { ...entry, group: "theatre" } : entry);
  });

  // ---- Theatre: phases, key events, figures ------------------------------------------------------------------------
  const patientEvents = pack.events.filter((event) => !processKind(event));
  const quiet = /^(physio|device|gap|capture_gap|phase|process)$/i;
  const alarmLabel = /\balarm\b/i;
  const keyEvents = patientEvents.filter((event) => event.label.trim() && !alarmLabel.test(event.label) && !/^(device|gap|capture_gap|phase|process)$/i.test(event.kind) && !quiet.test(event.kind)).slice(0, 14);
  for (const event of keyEvents) add({ id: `ev-${event.id}`, kind: "theatre", group: "theatre", label: "", text: sentence(event.label), detail: event.note && event.note !== event.label ? event.note : undefined, sort: start + event.t_start, at: start + event.t_start, cite: eventCite(event) });
  const phases = pack.phases.filter((phase) => phase.t_end - phase.t_start >= 120000 && !/capture/i.test(phase.label)).slice(0, 8);
  for (const phase of phases) add({ id: `ph-${phase.id}`, kind: "theatre", group: "theatre", label: "Phase", text: sentence(`${phase.label} from ${stamp(start + phase.t_start)} to ${stamp(start + phase.t_end)}`), sort: start + phase.t_start, at: start + phase.t_start, cite: { t_start: phase.t_start, t_end: phase.t_end, artefact_id: phase.id, label: phase.label } });

  const source = (name: string | undefined) => (name ? ` (${name})` : "");
  const spread = Boolean(risk.inputs.eblRange && risk.inputs.eblRange.low !== risk.inputs.eblRange.high);
  if (spread && risk.inputs.eblEntries) add({ id: "ebl", kind: "record", group: "theatre", label: "Blood loss", text: sentence(eblRangeStatement(risk.inputs) as string), detail: `${detailLines(withHeardDetails(pack, context, risk.inputs.eblEntries), (ms) => stamp(ms) ?? null).join(". ")}.`, sort: end - 2, at: null, own: true });
  else if (risk.inputs.eblSaid) add({ id: "ebl", kind: "record", group: "theatre", label: "Blood loss", text: sentence(eblStatement(risk.inputs) as string), detail: `${risk.inputs.eblSaid.text}. Source: ${SOURCE_NAME[risk.inputs.eblSaid.source]}.`, sort: end - 2, at: null, own: true });
  else if (risk.inputs.ebl) add({ id: "ebl", kind: "record", group: "theatre", label: "Blood loss", text: sentence(`${eblWords(risk.inputs.ebl.ml)}${source(SOURCE_NAME[risk.inputs.ebl.source])}`), detail: `Blood loss ${eblWords(risk.inputs.ebl.ml)}. Source: ${SOURCE_NAME[risk.inputs.ebl.source] || "the case record"}.`, sort: end - 2, at: null, own: true });
  const given = wanderer?.inputs.filter((item) => item.held) ?? [];
  const red = given.find((item) => item.key === "eryUnits");
  if (red) add({ id: "rbc", kind: "record", group: "theatre", label: "Red cells given", text: sentence(Number(red.text) === 0 ? `None${source(red.source ? SOURCE_NAME[red.source] : undefined)}` : `${inWords(Number(red.text), "unit", "units")}${source(red.source ? SOURCE_NAME[red.source] : undefined)}`), sort: end - 3, at: null, own: true });
  for (const item of given.filter((input) => ["norepinephrine", "epinephrine", "vasopressin"].includes(input.key))) {
    add({ id: `drug-${item.key}`, kind: item.t !== undefined ? "theatre" : "record", group: "theatre", label: "Given", text: sentence(`${item.label.replace(/ given$/, "")} given${item.t !== undefined ? ` at ${stamp(start + item.t, true)}` : ""}${source(item.source ? SOURCE_NAME[item.source] : undefined)}`), sort: item.t !== undefined ? start + item.t : end - 4, at: item.t !== undefined ? start + item.t : null, cite: item.t !== undefined ? momentCite(pack, `drug-${item.key}`, item.t, `${item.label}`) : undefined, own: true });
  }
  const lines = given.filter((item) => (item.key === "arterialLine" || item.key === "centralLine") && item.text === "Yes");
  if (lines.length) add({ id: "lines", kind: "record", group: "theatre", label: "Lines", text: sentence(`${lines.map((item) => (item.key === "arterialLine" ? "Arterial line" : "Central line")).join(" and ")} in place`), sort: end - 5, at: null, own: true });
  // The same rows and bounds as the risk figures (cleanRows), so the figure agrees.
  const rows = cleanRows(pack.physio);
  const spo2Rows = rows.flatMap((row) => (row.spo2 != null ? [{ t: row.t, value: row.spo2 as number }] : []));
  const lowSpo2 = spo2Rows.length ? spo2Rows.reduce((best, row) => (row.value < best.value ? row : best)) : null;
  if (lowSpo2) add({ id: "spo2-min", kind: "theatre", group: "theatre", label: "", text: sentence(`Lowest SpO2 ${lowSpo2.value} % at ${stamp(start + lowSpo2.t, true)}`), sort: start + lowSpo2.t, at: start + lowSpo2.t, cite: momentCite(pack, "physio-spo2-min", lowSpo2.t, `Lowest SpO2 ${lowSpo2.value}%`), own: true });
  // The lowest single readings: a source of the chat only, given when the question asks for a single reading.
  const mapOf = (value: { map?: number | null; sys: number; dia: number }) => value.map ?? Math.round((value.sys + 2 * value.dia) / 3);
  const arterialReads = rows.flatMap((row) => (row.art ? [{ t: row.t, value: mapOf(row.art) }] : []));
  const mapReads = arterialReads.length ? arterialReads : rows.flatMap((row) => (row.cuff ? [{ t: row.t, value: mapOf(row.cuff) }] : []));
  const lowMap = mapReads.length ? mapReads.reduce((best, row) => (row.value < best.value ? row : best)) : null;
  if (lowMap) add({ id: "single-map", kind: "theatre", group: "fields", label: "Lowest single reading of MAP", text: `${lowMap.value} mmHg at ${stamp(start + lowMap.t, true)}.`, sort: start + lowMap.t, at: start + lowMap.t, cite: momentCite(pack, "single-map", lowMap.t, `Lowest single reading of MAP ${lowMap.value}`) });
  const rateReads = rows.flatMap((row) => (row.hr != null ? [{ t: row.t, value: row.hr as number }] : (row.pulse != null ? [{ t: row.t, value: row.pulse as number }] : [])));
  const lowRate = rateReads.length ? rateReads.reduce((best, row) => (row.value < best.value ? row : best)) : null;
  if (lowRate) add({ id: "single-hr", kind: "theatre", group: "fields", label: "Lowest single reading of heart rate", text: `${lowRate.value} per minute at ${stamp(start + lowRate.t, true)}.`, sort: start + lowRate.t, at: start + lowRate.t, cite: momentCite(pack, "single-hr", lowRate.t, `Lowest single reading of heart rate ${lowRate.value}`) });
  const drain = rankedDrain(context.saved, recordDrain(pack) ?? record.otNote?.drains);
  if (drain) add({ id: "drain", kind: "record", group: "after", label: "Drain", text: drain, sort: end + 2, at: null, verbatim: true });

  // ---- Hospital OT note (text as written) ---------------------------------------------------------------------------
  const note = record.otNote;
  if (note) {
    const who = [note.surgeon ? `Surgeon ${nameCase(note.surgeon)}` : "", note.anaesthetist ? `anaesthetist ${nameCase(note.anaesthetist)}` : ""].filter(Boolean).join(", ");
    const fields: [string, string | null | undefined][] = [["Findings", note.findings], ["Steps", note.steps], ["Specimens", note.specimens], ["Implants", note.implants], ["Complications", note.complications]];
    const heldFields = fields.filter((item): item is [string, string] => Boolean(item[1]));
    if (heldFields.length) add({ id: "ot-note", kind: "record", group: "after", label: "Hospital OT note", text: heldFields.map(([name, value]) => `${name}: ${value}`).slice(0, 3).join(". "), detail: `${heldFields.map(([name, value]) => `${name}: ${value}`).join("\n")}${who ? `\n${who}.` : ""}${note.source ? `\n${stampsIn(note.source)}.` : ""}`, sort: end + 1, at: null, verbatim: true });
    if (note.post_op_orders.length) add({ id: "ot-orders", kind: "record", group: "after", label: "Hospital OT note, post-operative orders", text: note.post_op_orders.join("; "), detail: note.post_op_orders.join("\n"), sort: end + 3, at: null, verbatim: true, lines: note.post_op_orders });
  }
  const orders: OrderSet[] = orderSets(record, now).map((set) => ({ ...set, written: set.at !== null ? stamp(set.at) : null }));
  orders.forEach((set, index) => add({ id: index === 0 ? "orders-latest" : `orders-${index + 1}`, kind: "record", group: "fields", label: `${set.source}, post-operative orders${set.written ? ` written ${set.written}` : ""}`, text: set.lines.join("; "), sort: set.at ?? end + 3, at: set.at, verbatim: true, lines: set.lines }));

  // ---- Every field of the hospital record is a source for the chat ---------------------------------------------------
  const PAC_LABELS: Record<string, string> = { asa: "ASA class", anaesthesia_plan: "anaesthesia plan", comorbidities: "conditions", medications: "long-term medicines", allergies: "allergies", airway: "airway", baseline: "baseline pressure, pulse, saturation and weight", fasting: "fasting", investigations: "tests before surgery", diagnosis: "diagnosis", planned_operation: "planned operation", history: "history", cardiac: "heart examination", lungs: "chest examination", examination: "examination", plan: "plan of the pre-anaesthesia check", date: "written", source: "source" };
  const OT_LABELS: Record<string, string> = { procedure: "operation", surgeon: "surgeon", anaesthetist: "anaesthetist", assistants: "assistants", from: "operation started", to: "operation ended", findings: "findings", steps: "steps", blood_given: "blood given", drains: "drains", specimens: "specimens", implants: "implants", complications: "complications", side: "side", position: "position", incision: "incision", equipment: "equipment", source: "written" };
  const DATES = new Set(["date", "from", "to"]);
  const PEOPLE = new Set(["surgeon", "anaesthetist", "assistants"]);
  const fieldText = (key: string, value: unknown): string | null => {
    if (value === null || value === undefined || value === "") return null;
    if (typeof value === "boolean") return value ? "Yes" : "No";
    if (Array.isArray(value)) return value.map(String).filter(Boolean).join("; ") || null;
    if (typeof value === "object") {
      const base = value as Record<string, unknown>;
      const parts = [base.sbp !== undefined && base.dbp !== undefined ? `pressure ${base.sbp}/${base.dbp} mmHg` : "", base.hr !== undefined ? `pulse ${base.hr} per minute` : "", base.spo2 !== undefined ? `SpO2 ${base.spo2} %` : "", base.weight_kg !== undefined ? `weight ${base.weight_kg} kg` : "", base.height_cm !== undefined ? `height ${base.height_cm} cm` : "", base.rr !== undefined ? `breathing rate ${base.rr} per minute` : "", base.temp !== undefined ? `temperature ${base.temp}${base.temp_unit ? ` ${base.temp_unit}` : ""}` : ""].filter(Boolean);
      return parts.join(", ") || null;
    }
    if (DATES.has(key)) { const ms = Date.parse(String(value)); return Number.isFinite(ms) ? stamp(ms) : String(value); }
    if (PEOPLE.has(key)) return nameCase(String(value));
    return stampsIn(String(value));
  };
  const addFields = (section: "pac" | "ot", data: Record<string, unknown> | null, labels: Record<string, string>, names: string, sort: number, at: number | null) => {
    if (!data) return;
    for (const [key, value] of Object.entries(data)) {
      if (key === "ebl_ml" || key === "ebl_text" || key === "ebl_source" || key === "post_op_orders") continue;
      const body = fieldText(key, value);
      if (!body) continue;
      add({ id: `f-${section}-${key}`, kind: "record", group: "fields", label: `${names}, ${labels[key] ?? key.replace(/_/g, " ")}`, text: body, sort, at, verbatim: true });
    }
  };
  addFields("pac", pac as Record<string, unknown> | null, PAC_LABELS, "PAC", pacSort + 10, pacTime);
  addFields("ot", record.otNote as Record<string, unknown> | null, OT_LABELS, "Hospital OT note", end + 10, null);
  if (record.otNote?.ebl_ml !== undefined && !entries.some((entry) => entry.id === "ebl")) add({ id: "f-ot-ebl", kind: "record", group: "fields", label: "Hospital OT note, blood loss", text: eblWords(Math.round(Number(record.otNote.ebl_ml))), sort: end + 10, at: null });
  const procedure = record.otNote?.procedure ?? pack.meta.record?.procedure_from_note ?? pack.meta.procedure;
  if (procedure) {
    const people = [record.otNote?.surgeon ? `Surgeon ${nameCase(record.otNote.surgeon)}` : "", record.otNote?.anaesthetist ? `anaesthetist ${nameCase(record.otNote.anaesthetist)}` : ""].filter(Boolean).join(", ");
    add({ id: "operation", kind: "record", group: "theatre", label: record.otNote?.procedure ? "Hospital OT note, operation" : "Operation", text: procedure.replace(/\s*\n+\s*/g, "; "), detail: people ? sentence(people) : undefined, sort: start - 1, at: null, verbatim: true });
  }
  // Our own sentence: the operation as the Hospital OT note names it, in sentence case. The note's own words stay in the time line.
  const operationName = record.otNote?.procedure ?? pack.meta.procedure;
  const ageYears = packAge(pack);
  if (ageYears !== null) add({ id: "age", kind: "record", group: "fields", label: "Patient", text: sentence(`Age ${ageYears} years`), sort: start - 2, at: null, own: true });
  if (operationName?.trim()) add({ id: "operation-name", kind: "record", group: "fields", label: "Operation", text: sentence(operationName.replace(/\s*\n+\s*/g, "; ")), sort: start - 1, at: null, own: true });
  if (pac?.anaesthesia_plan) add({ id: "anaesthesia-type", kind: "record", group: "fields", label: "Anaesthesia", text: sentence(pac.anaesthesia_plan.replace(/\s*\n+\s*/g, "; ")), sort: start - 1, at: null, own: true });
  if (record.dischargedAt !== null) add({ id: "f-discharged", kind: "record", group: "fields", label: "Discharge", text: sentence(stamp(record.dischargedAt)), sort: record.dischargedAt, at: record.dischargedAt, own: true });

  // ---- Risk figures (one source: risk.ts and wanderer.ts) ------------------------------------------------------------
  const at = (t: number) => stamp(start + t, true);
  const ownRisk = (entry: Omit<Entry, "id" | "kind" | "group" | "own"> & { id: string; kind?: EntryKind }) => add({ kind: "record", ...entry, group: "risk", own: true });
  if (risk.childAge !== null) ownRisk({ id: "risk-child", label: "Risk", text: childWords(pack, risk), sort: end, at: null });
  if (risk.inputs.map) ownRisk({ id: "risk-map", kind: "theatre", label: "Lowest MAP (5-minute median)", text: sentence(`${medianWords(risk.inputs.map.value)} mmHg at ${at(risk.inputs.map.t)}`), sort: start + risk.inputs.map.t, at: start + risk.inputs.map.t, cite: momentCite(pack, "risk-map", risk.inputs.map.t, `Lowest MAP (5-minute median) ${medianWords(risk.inputs.map.value)}`, 300000) });
  if (risk.inputs.hr) ownRisk({ id: "risk-hr", kind: "theatre", label: "Lowest heart rate (5-minute median)", text: sentence(`${medianWords(risk.inputs.hr.value)} per minute at ${at(risk.inputs.hr.t)}`), sort: start + risk.inputs.hr.t, at: start + risk.inputs.hr.t, cite: momentCite(pack, "risk-hr", risk.inputs.hr.t, `Lowest heart rate (5-minute median) ${medianWords(risk.inputs.hr.value)}`, 300000) });
  if (risk.childAge === null && risk.sas && risk.ends) ownRisk({ id: "risk-sas", label: "Surgical Apgar Score", text: sentence(`${pairWords(risk.ends.low.sas.total, risk.ends.high.sas.total)} of 10. Blood loss ${pairWords(risk.ends.low.sas.ebl, risk.ends.high.sas.ebl)} points (from ${eblRangeWords(risk.inputs)}), lowest MAP ${risk.sas.map} points, lowest heart rate ${risk.sas.hr} points`), sort: end, at: null });
  else if (risk.childAge === null && risk.sas) ownRisk({ id: "risk-sas", label: "Surgical Apgar Score", text: sentence(`${risk.sas.total} of 10. Blood loss ${risk.sas.ebl} points${risk.inputs.eblSaid && risk.inputs.ebl ? ` (from ${eblWords(risk.inputs.ebl.ml)}, ${SOURCE_NAME[risk.inputs.ebl.source] || "the case record"})` : ""}, lowest MAP ${risk.sas.map} points, lowest heart rate ${risk.sas.hr} points`), sort: end, at: null });
  if (risk.childAge === null && risk.sasa !== null && risk.inputs.asa) ownRisk({ id: "risk-sasa", label: "Surgical Apgar Score with ASA", text: sentence(`${risk.ends && risk.ends.low.sasa !== null && risk.ends.high.sasa !== null ? pairWords(risk.ends.low.sasa, risk.ends.high.sasa) : risk.sasa} of 20, with ASA ${risk.inputs.asa.value}`), sort: end, at: null });
  if (risk.childAge === null && risk.msas !== null && risk.inputs.minutes !== null) ownRisk({ id: "risk-msas", label: "Surgical Apgar Score, time-adjusted", text: sentence(`${risk.ends && risk.ends.low.msas !== null && risk.ends.high.msas !== null ? pairWords(risk.ends.low.msas, risk.ends.high.msas) : risk.msas} of 10 over ${risk.inputs.minutes} minutes on the table`), sort: end, at: null });
  if (risk.childAge === null && risk.band && bandAnswer(risk)) ownRisk({ id: "risk-band", label: "Risk of complication", text: sentence(bandAnswer(risk).replace(/ within 30 days/, "")), sort: end, at: null });
  if (wanderer && !wanderer.ageMissing && risk.childAge === null) ownRisk({ id: "risk-icu", label: "Calculated chance of unplanned ICU admission", text: sentence(wanderer.percent), sort: end, at: null });
  if (risk.icuPlanned) ownRisk({ id: "risk-icu-planned", label: "ICU admission", text: "The team planned ICU admission before surgery.", sort: end, at: null });
  // Minutes of measured time with the mean pressure under 65: the figure Handover shows (Z4), kept as a source for the chat.
  const under = minutesUnder65(pack, momentOf(pack, Number.MAX_SAFE_INTEGER));
  if (under !== null) add({ id: "under65", kind: "record", group: "risk", label: "Minutes with MAP under 65", text: under > 0 ? sentence(`${under} minutes of measured MAP under 65 mmHg`) : "No measured minutes with MAP under 65 mmHg.", sort: end, at: null, own: under > 0 });
  const minutes = patientWindowMs(pack);
  if (minutes !== null) add({ id: "time-table", kind: "record", group: "risk", label: "Time on the table", text: sentence(`${Math.round(minutes / 60000)} minutes`), sort: end, at: null, own: true });

  // ---- State now ----------------------------------------------------------------------------------------------------
  // Where the patient is: the latest transfer of the record up to now.
  const moves = record.course.filter((row) => row.kind === "transfer" && (row.ward || row.bed) && row.ms <= now);
  const lastMove = moves[moves.length - 1] ?? null;
  const wardRow = lastMove ? null : [...record.course].filter((row) => row.ward && row.ms <= now).pop() ?? null;
  const placeOf = (row: { ward?: string | null; bed?: string | null }) => [row.ward, row.bed].filter(Boolean).join(", ");
  if (record.dischargedAt !== null && record.dischargedAt <= now) add({ id: "now-discharged", kind: "record", group: "now", label: "Now", text: sentence(`Discharged at ${stamp(record.dischargedAt)}`), sort: now, at: record.dischargedAt, own: true });
  else if (lastMove) add({ id: "now-place", kind: "record", group: "now", label: "Where the patient is now", text: sentence(`In ${placeOf(lastMove)} since ${stamp(lastMove.ms)}`), sort: now, at: lastMove.ms, own: true });
  else if (wardRow && now > end) add({ id: "now-place", kind: "record", group: "now", label: "Where the patient is now", text: sentence(`In ${placeOf(wardRow)} since the note of ${stamp(wardRow.ms)}`), sort: now, at: wardRow.ms, own: true });
  else if (now > end) add({ id: "now-left", kind: "record", group: "now", label: "Where the patient is now", text: sentence(`The table was empty at ${stamp(end)}. The record gives no place after that`), sort: now, at: end, own: true });
  const lastVitals = [...record.course].filter((row) => row.kind === "vitals" && row.ms <= now).pop();
  if (lastVitals) add({ id: "now-vitals", kind: "record", group: "now", label: `Last observations at ${stamp(lastVitals.ms)}`, text: lastVitals.text, sort: now, at: lastVitals.ms, verbatim: true });
  const lastResult = [...record.course].filter((row) => (row.kind === "lab" || row.kind === "imaging") && row.ms <= now && held(row.value)).pop();
  if (lastResult) add({ id: "now-result", kind: "record", group: "now", label: "Last result", text: sentence(`${lastResult.name ?? lastResult.body ?? "Result"} ${lastResult.value}${lastResult.unit ? ` ${lastResult.unit}` : ""}${lastResult.flag ? `, ${lastResult.flag}` : ""} at ${stamp(lastResult.ms)}`), sort: now, at: lastResult.ms, own: true });

  // ---- Spoken lines (chat sources only, word for word) ---------------------------------------------------------------
  for (const line of pack.transcript ?? []) {
    if (line.kind === "noise" || line.kind === "social") continue;
    const body = englishText(line).trim();
    if (!body) continue;
    add({ id: `line-${line.id}`, kind: "speech", group: "speech", label: `Heard in the room, ${speakerPrefix(line.role).replace(/:\s*$/, "") || "spoken"}`, text: body, sort: start + line.t_rel_ms, at: start + line.t_rel_ms, verbatim: true, cite: { t_start: Math.max(0, line.t_rel_ms - 5000), t_end: Math.min(pack.manifest.clock.duration_ms, line.t_rel_ms + 10000), artefact_id: line.id, label: `${speakerPrefix(line.role)}${body}` } });
  }

  // ---- Do at this check-in ------------------------------------------------------------------------------------------
  const todo: Todo[] = [];
  const open = record.dischargedAt === null || record.dischargedAt > now;
  if (open) {
    for (const row of pendingResults(record.course, now)) todo.push({ text: sentence(`Result awaited: ${row.name ?? row.body ?? "result"}, asked at ${stamp(row.ms)}`), kind: "result" });
    for (const item of recommendations) {
      const body = (typeof item === "string" ? item : item.text).trim();
      if (body) todo.push({ text: sentence(body), kind: "recommendation" });
    }
  }
  // The to-do lines are also sources, so the chat can say what is awaited.
  todo.forEach((item, index) => add({ id: `todo-${index + 1}`, kind: "record", group: "now", label: "To do", text: item.text, sort: now, at: null, own: true }));

  const timeline = entries.filter((entry) => entry.group === "before" || entry.group === "theatre" || entry.group === "after").sort((a, b) => a.sort - b.sort);
  return { entries, timeline, todo, orders: open ? orders : [], multiDay, now, end };
}

/** The groups of the timeline in the order they are shown. */
export const TIMELINE_GROUPS: { group: "before" | "theatre" | "after"; title: string }[] = [
  { group: "before", title: "Before surgery" },
  { group: "theatre", title: "In theatre" },
  { group: "after", title: "After theatre" },
];
