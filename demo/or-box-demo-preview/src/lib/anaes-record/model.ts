// The anaesthesia record of one case: its shape, the rules every write follows, and what it hands to the Handover page.
// Pure code: the server (store.ts) and the page both use it. No model call, no network.

import type { CasePack } from "@/lib/case-types";
import type { Intervention, InterventionGroup } from "@/lib/handover/interventions";
import { entryKey, LOG_PREFIX } from "@/lib/handover/interventions";
import { ENTRIES, ENTRY_GROUPS, DRUG_UNITS, ROUTES, saneTray, unitLabel, type TrayItem } from "./vocab";
import { blockWords, DERMATOMES, HEIGHT_METHODS, isBlockEntry, isDermatome, LIMBS, localOnlyNames } from "./technique";

/** The prefix of the id of an item that comes from the record: the page tells a logged item by it. */
export { LOG_PREFIX };
export const isLogged = (item: { id: string }) => item.id.startsWith(LOG_PREFIX);

export type RecEntry = {
  id: string;
  /** ISO 8601, the room clock. */
  t: string;
  group: InterventionGroup;
  entry: string;
  name?: string;
  dose?: number;
  unit?: string;
  volume_ml?: number;
  units?: number;
  site?: string;
  /** A drug: the route it was given by (iv, intrathecal, epidural, perineural, ...), when the page knew it. */
  route?: string;
  text?: string;
  mode?: string;
  status?: "started" | "completed";
  /** A block height: the dermatome of each side (T2 to L1) and the method. A Bromage or a sedation score: `score`. A block check: the limb and three yes/no answers. */
  left?: string;
  right?: string;
  method?: string;
  score?: number;
  limb?: string;
  onset?: boolean;
  sensory?: boolean;
  motor?: boolean;
  /** Where the entry came from: "setup:antibiotic:0" for an antibiotic of the set-up card, "heard:<id>" for a suggestion that was added. */
  from?: string;
  /** Server time of the write. */
  made_at: string;
  /** The device label of the writer. */
  by: string;
  /** Set on a cancelling entry: the id of the entry it cancels. */
  voids?: string;
};

export const CARDS = ["before", "technique", "airway", "lines", "antibiotic", "tray"] as const;
export type CardKey = (typeof CARDS)[number];
export type SetupCard = { data: Record<string, unknown>; confirmed_at: string; by: string };

export type TimeAnswer = { t: string; source: string; confirmed_at: string };
export type TotalAnswer = { value: number | null; measured: boolean; source: string; confirmed_at: string; /** The case clock time (ISO, room clock) at which the total was confirmed; `confirmed_at` is the wall clock of the write. */ t?: string };
export const TIME_KEYS = ["anaes_start", "anaes_end", "surgery_start", "surgery_end"] as const;
export const TOTAL_KEYS = ["crystalloid", "red_cells", "plasma", "platelets", "urine", "loss"] as const;
export const SCORE_KEYS = ["activity", "respiration", "circulation", "consciousness", "saturation", "pain"] as const;

/** The block at handover (a neuraxial case): the height of each side, the Bromage score, the time of the last sensory check, urine. Values only; the page sets no pass or fail rule. */
export type CloseBlock = { left?: string; right?: string; method?: string; bromage?: number; sensory_t?: string; urine?: "passed" | "catheter" };

export type Closeout = {
  times?: Partial<Record<(typeof TIME_KEYS)[number], TimeAnswer>>;
  totals?: Partial<Record<(typeof TOTAL_KEYS)[number], TotalAnswer>>;
  score?: Partial<Record<(typeof SCORE_KEYS)[number], 0 | 1 | 2>>;
  orders?: Record<string, unknown>;
  transfer?: { to: "Recovery" | "ICU"; t: string; confirmed_at: string };
  block?: CloseBlock;
};

export type AnaesRecord = {
  v: 1;
  caseId: string;
  entries: RecEntry[];
  setup: Partial<Record<CardKey, SetupCard>>;
  /** Drugs added with "+ Drug": they join the tray for this case. */
  extra_tray: TrayItem[];
  closeout: Closeout;
  signed: { name: string; at: string } | null;
  /** Each "Reopen": who and when (the signature that was cleared). */
  reopened: { at: string; was: string }[];
  /** Counts every write. */
  rev: number;
  updated_at: string | null;
};

export const emptyRecord = (caseId: string): AnaesRecord => ({ v: 1, caseId, entries: [], setup: {}, extra_tray: [], closeout: {}, signed: null, reopened: [], rev: 0, updated_at: null });

export class RecordError extends Error {
  constructor(message: string, readonly status = 400, readonly missing?: string[]) { super(message); }
}

const str = (value: unknown, max = 200): string | undefined => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined);
const num = (value: unknown, max = 1e6): number | undefined => (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= max ? value : undefined);

/** The entries that stand: not cancelled, and not a cancelling entry. */
export function activeEntries(record: Pick<AnaesRecord, "entries">): RecEntry[] {
  const cancelled = new Set(record.entries.flatMap((item) => (item.voids ? [item.voids] : [])));
  return record.entries.filter((item) => !item.voids && !cancelled.has(item.id));
}

// ---- one entry as written -----------------------------------------------------------------------------------------------

export type NewEntry = Partial<Omit<RecEntry, "id" | "made_at" | "voids">> & { group: InterventionGroup; entry: string; t: string };

/** Checks one entry from the page against the vocabulary and returns it clean. Throws a RecordError with one plain line. */
export function cleanEntry(raw: unknown): Omit<RecEntry, "id" | "made_at" | "by"> {
  const body = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const group = body.group as InterventionGroup;
  if (!ENTRY_GROUPS.includes(group)) throw new RecordError("That kind of entry is not known.");
  const entry = str(body.entry, 60)?.toLowerCase().replace(/[\s]+/g, "_");
  if (!entry || !ENTRIES[group].includes(entry)) throw new RecordError("That entry is not in the list for its kind.");
  const t = typeof body.t === "string" ? Date.parse(body.t) : NaN;
  if (!Number.isFinite(t)) throw new RecordError("The entry has no time.");
  const out: Omit<RecEntry, "id" | "made_at" | "by"> = { t: body.t as string, group, entry };
  const name = str(body.name, 60);
  if (name) out.name = name;
  const stops = body.mode === "stop";
  if (body.dose !== undefined && !stops) {
    const dose = num(body.dose, 100000);
    if (dose === undefined || dose <= 0) throw new RecordError("The dose must be a number above zero.");
    out.dose = dose;
    const unit = str(body.unit, 20);
    if (!unit || !(DRUG_UNITS as readonly string[]).concat(["g", "%"]).includes(unit)) throw new RecordError("The dose needs a unit.");
    out.unit = unit;
  }
  if (body.volume_ml !== undefined) {
    const volume = num(body.volume_ml, group === "loss" ? 20000 : 5000);
    if (volume === undefined || (group === "fluid" && volume <= 0)) throw new RecordError("The volume must be a number in mL.");
    out.volume_ml = volume;
  }
  if (body.units !== undefined) {
    const units = num(body.units, 50);
    if (units === undefined || units <= 0) throw new RecordError("The units must be a number above zero.");
    out.units = units;
  }
  if (group === "fluid" && out.volume_ml === undefined) throw new RecordError("A fluid needs a volume.");
  if (group === "blood" && out.units === undefined) throw new RecordError("Blood needs a number of units.");
  if (group === "loss" && out.volume_ml === undefined) throw new RecordError("This needs a figure in mL.");
  const site = str(body.site, 60);
  if (site) out.site = site;
  const route = str(body.route, 20)?.toLowerCase();
  if (route && group === "drug" && (ROUTES as readonly string[]).includes(route)) out.route = route;
  const text = str(body.text, 500);
  if (text) out.text = text;
  if (group === "note" && !text) throw new RecordError("A note needs words.");
  if (group === "drug" && !name) throw new RecordError("A drug needs a name.");
  const mode = str(body.mode, 20);
  if (mode) {
    if (!["bolus", "infusion_start", "rate_change", "stop"].includes(mode)) throw new RecordError("That drug mode is not known.");
    out.mode = mode;
  }
  if (body.status !== undefined) {
    if (body.status !== "started" && body.status !== "completed") throw new RecordError("A fluid is started or completed.");
    out.status = body.status;
  }
  const from = str(body.from, 60);
  if (from) out.from = from;
  if (group === "event" && isBlockEntry(entry)) cleanBlockEntry(body, entry, out);
  return out;
}

/** The whole number of a body value between `low` and `high`, or undefined. */
const whole = (value: unknown, low: number, high: number): number | undefined => (typeof value === "number" && Number.isInteger(value) && value >= low && value <= high ? value : undefined);

/** The fields of the block entries, checked on the server. A bad value is a plain 400. The words of the entry are written by the page's own code, never taken from the body. */
function cleanBlockEntry(body: Record<string, unknown>, entry: string, out: Omit<RecEntry, "id" | "made_at" | "by">): void {
  delete out.text; delete out.name; delete out.dose; delete out.unit; delete out.volume_ml; delete out.units; delete out.site; delete out.route; delete out.mode; delete out.status;
  const dermatome = (value: unknown, side: string) => {
    const level = typeof value === "string" ? value.trim().toUpperCase() : "";
    if (!isDermatome(level)) throw new RecordError(`The ${side} level must be a dermatome from ${DERMATOMES[0]} to ${DERMATOMES[DERMATOMES.length - 1]}.`);
    return level;
  };
  const yesNo = (value: unknown, what: string) => { if (typeof value !== "boolean") throw new RecordError(`Answer yes or no for ${what}.`); return value; };
  if (entry === "block_height") {
    out.left = dermatome(body.left, "left"); out.right = dermatome(body.right, "right");
    const method = typeof body.method === "string" ? body.method.trim().toLowerCase() : "";
    if (!(HEIGHT_METHODS as readonly string[]).includes(method)) throw new RecordError("The method of the block height is cold or pinprick.");
    out.method = method;
  } else if (entry === "bromage") {
    const score = whole(body.score, 0, 3);
    if (score === undefined) throw new RecordError("The Bromage score is 0, 1, 2 or 3.");
    out.score = score;
  } else if (entry === "sedation_score") {
    const score = whole(body.score, -5, 4);
    if (score === undefined) throw new RecordError("The sedation score (RASS) is a whole number from -5 to +4.");
    out.score = score;
  } else if (entry === "block_check") {
    const limb = typeof body.limb === "string" ? body.limb.trim().toLowerCase() : "";
    if (!(LIMBS as readonly string[]).includes(limb)) throw new RecordError("Choose the limb of the block check: left arm, right arm, left leg or right leg.");
    out.limb = limb;
    out.onset = yesNo(body.onset, "onset"); out.sensory = yesNo(body.sensory, "sensory block"); out.motor = yesNo(body.motor, "motor block");
  }
  const words = blockWords({ ...out, entry });
  if (words) out.text = words;
}

// ---- the page reads the record through these --------------------------------------------------------------------------

/** An entry as an item of the interventions the page already reads. `t0` is the manifest t0. */
export function toIntervention(entry: RecEntry, t0: string): Intervention | null {
  const start = Date.parse(t0);
  const at = Date.parse(entry.t);
  if (!Number.isFinite(start) || !Number.isFinite(at)) return null;
  return {
    id: `${LOG_PREFIX}${entry.id}`, t: entry.t, t_rel_ms: at - start, group: entry.group, entry: entry.entry,
    name: entry.name, dose: entry.dose, unit: entry.unit, volume_ml: entry.volume_ml, units: entry.units, site: entry.site, route: entry.route, text: entry.group === "event" && isBlockEntry(entry.entry) ? blockWords(entry) || entry.text : entry.text,
    source: "log", status: entry.status, mode: entry.mode,
  };
}

/** The pack's interventions with the record's entries joined, sorted by time. With no entry it returns `base` itself (not a copy). */
export function joinEntries(base: Intervention[] | undefined, record: Pick<AnaesRecord, "entries"> | null, t0: string): Intervention[] | undefined {
  const mine = record ? activeEntries(record).flatMap((entry) => toIntervention(entry, t0) ?? []) : [];
  if (!mine.length) return base;
  return [...(base ?? []), ...mine].sort((a, b) => a.t_rel_ms - b.t_rel_ms);
}

/**
 * The pack with the anaesthesia record joined: its entries become interventions (source "log") and its close-out total of blood loss becomes the anaesthetist's figure.
 * The Handover, the Case history and its chat read the pack through this one function, so a logged figure shows the same range and scores on each. With nothing to join it returns `base` itself.
 */
export function withAnaesRecord(base: CasePack, record: Pick<AnaesRecord, "entries" | "closeout">): CasePack {
  const items = joinEntries(base.interventions, record, base.manifest.clock.t0);
  const total = record.closeout?.totals?.loss;
  const anaesthesiaRecord = total && typeof total.value === "number" ? { lossMl: total.value, at: total.t ?? null } : null;
  return items === base.interventions && !anaesthesiaRecord ? base : { ...base, interventions: items, ...(anaesthesiaRecord ? { anaesthesiaRecord } : {}) };
}

/** An ISO time on the room clock of the pack: `ms` (case ms) from the manifest t0, written with the zone of t0. */
export function isoAt(t0: string, ms: number): string {
  const start = Date.parse(t0);
  const zone = /([+-])(\d\d):?(\d\d)$/.exec(t0);
  const offset = zone ? (zone[1] === "-" ? -1 : 1) * (Number(zone[2]) * 60 + Number(zone[3])) : 0;
  const local = new Date(start + Math.round(ms) + offset * 60000).toISOString().replace(/\.\d{3}Z$/, "");
  const sign = offset < 0 ? "-" : "+";
  const abs = Math.abs(offset);
  return `${local}${zone ? `${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}` : "Z"}`;
}

/** Case ms of a clock time "HH:MM" on the room clock, the nearest to `near` (case ms). Null when the text is no clock time. */
export function clockToMs(t0: string, clock: string, near: number): number | null {
  const m = /^(\d{1,2})[:.](\d{2})$/.exec(clock.trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  const start = Date.parse(t0);
  const zone = /([+-])(\d\d):?(\d\d)$/.exec(t0);
  const offset = zone ? (zone[1] === "-" ? -1 : 1) * (Number(zone[2]) * 60 + Number(zone[3])) : 0;
  const localStartMin = Math.floor(start / 60000) + offset;
  const dayStart = Math.floor(localStartMin / 1440) * 1440;
  const wanted = Number(m[1]) * 60 + Number(m[2]);
  let best: number | null = null;
  for (const day of [-1440, 0, 1440]) {
    const ms = (dayStart + day + wanted - offset) * 60000 - start;
    if (best === null || Math.abs(ms - near) < Math.abs(best - near)) best = ms;
  }
  return best;
}

// ---- the set-up cards as words -----------------------------------------------------------------------------------------

const get = (data: Record<string, unknown>, key: string) => data[key];
const text = (value: unknown) => (typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "");
const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
const cap = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);
const yes = (value: unknown) => value === true || value === "yes";

/** The techniques chosen on the technique card. */
export const techniquesOf = (record: Pick<AnaesRecord, "setup"> | null): string[] => list(record?.setup.technique?.data.techniques);

/** The airway device of the airway card: its type, "" when none is confirmed. */
export const airwayTypeOf = (record: Pick<AnaesRecord, "setup"> | null): string => text(record?.setup.airway?.data.type);

export function summaryOf(card: CardKey, data: Record<string, unknown>): string {
  const bits: string[] = [];
  const add = (label: string, value: unknown, unit = "") => { const t = text(value); if (t) bits.push(`${label}${t}${unit}`); };
  switch (card) {
    case "before":
      add("ASA ", get(data, "asa")); add("Mallampati ", get(data, "mallampati")); add("", get(data, "weight"), " kg"); add("NPO since ", get(data, "npo")); add("Allergy: ", get(data, "allergy"));
      if (text(get(data, "sbp")) && text(get(data, "dbp"))) bits.push(`BP ${text(get(data, "sbp"))}/${text(get(data, "dbp"))}`);
      add("Pulse ", get(data, "pulse")); add("SpO₂ ", get(data, "spo2"), " %"); add("Premedication: ", get(data, "premed"));
      break;
    case "technique":
      for (const tech of list(data.techniques)) {
        const f = (key: string) => text(data[`${tech}.${key}`]);
        if (tech === "general") bits.push(["General", yes(data["general.rsi"]) ? "rapid sequence" : "", f("route")].filter(Boolean).join(", "));
        else if (tech === "spinal") bits.push(["Spinal", f("level"), f("position"), f("needle") ? `${f("needle")} G` : "", f("drug"), f("conc") ? `${f("conc")} %` : "", f("volume") ? `${f("volume")} mL` : "", f("adjuvant"), f("attempts") ? `${f("attempts")} attempt${f("attempts") === "1" ? "" : "s"}` : "", yes(data["spinal.us"]) ? "ultrasound" : ""].filter(Boolean).join(", "));
        else if (tech === "epidural") bits.push(["Epidural", f("level"), f("depth") ? `catheter ${f("depth")} cm` : "", f("drug"), f("notes")].filter(Boolean).join(", "));
        else if (tech === "nerve block") bits.push(["Nerve block", f("name"), f("side"), f("guide"), f("needle"), f("drug"), f("conc") ? `${f("conc")} %` : "", f("volume") ? `${f("volume")} mL per side` : ""].filter(Boolean).join(", "));
        else if (tech === "sedation") bits.push(["Sedation", f("route")].filter(Boolean).join(", "));
        else bits.push([tech === "local infiltration" ? "Local infiltration" : tech, f("drug"), f("conc") ? `${f("conc")} %` : "", f("volume") ? `${f("volume")} mL` : ""].filter(Boolean).join(", "));
      }
      break;
    case "airway": {
      const type = text(data.type);
      if (type === "laryngeal mask") bits.push(`Laryngeal mask${text(data.size) ? ` size ${text(data.size)}` : ""}`);
      else if (type === "tracheal tube") bits.push(["Tracheal tube", text(data.route), text(data.size) ? `size ${text(data.size)}` : "", text(data.taped) ? `taped at ${text(data.taped)} cm` : "", text(data.attempts) ? `${text(data.attempts)} attempt${text(data.attempts) === "1" ? "" : "s"}` : "", text(data.scope), text(data.grade) ? `Cormack ${text(data.grade)}` : "", yes(data.difficult) ? "difficult" : "", yes(data.breath) ? "breath sounds" : ""].filter(Boolean).join(", "));
      else if (type) bits.push(`${type.charAt(0).toUpperCase() + type.slice(1)}${text(data.flow) ? ` ${text(data.flow)} L/min` : ""}`);
      if (type && type !== "none") { add("", get(data, "vent")); }
      if (text(data.throat)) bits.push(`Throat pack ${text(data.throat)}`);
      break;
    }
    case "lines": {
      const iv = (n: 1 | 2) => (text(data[`iv${n}.site`]) || text(data[`iv${n}.gauge`]) ? `IV ${n}${text(data[`iv${n}.site`]) ? ` ${text(data[`iv${n}.site`])}` : ""}${text(data[`iv${n}.gauge`]) ? ` ${text(data[`iv${n}.gauge`])} G` : ""}` : "");
      bits.push(...[iv(1), iv(2)].filter(Boolean));
      if (yes(data.art)) bits.push(`Arterial line${text(data["art.site"]) ? ` ${text(data["art.site"])}` : ""}`);
      if (yes(data.cvc)) bits.push(`Central line${text(data["cvc.site"]) ? ` ${text(data["cvc.site"])}` : ""}`);
      if (yes(data.foley)) bits.push(`Urinary catheter${text(data["foley.size"]) ? ` ${text(data["foley.size"])} Fr` : ""}`);
      if (yes(data.ngt)) bits.push("Nasogastric tube");
      for (const [key, label] of [["warmer", "Fluid warmer"], ["blanket", "Warming blanket"], ["eyes", "Eye care"], ["padded", "Pressure points padded"]] as const) if (yes(data[key])) bits.push(label);
      break;
    }
    case "antibiotic": {
      const rows = Array.isArray(data.rows) ? (data.rows as Record<string, unknown>[]) : [];
      for (const row of rows) if (row && text(row.name)) bits.push(`${cap(text(row.name))} ${text(row.dose)} ${text(row.unit) ? unitLabel(text(row.unit)) : ""}`.replace(/\s+/g, " ").trim() + (text(row.when) && !/^now$/i.test(text(row.when)) ? ` at ${text(row.when)}` : ""));
      if (!rows.length) bits.push("No antibiotic");
      break;
    }
    case "tray": {
      const items = saneTray(data.items);
      bits.push(`${items.length} drug${items.length === 1 ? "" : "s"}`);
      break;
    }
  }
  return bits.filter(Boolean).join("; ");
}

/** The line the Airway and ventilator panel gains: "Airway: <summary> (Anaesthesia record)". Null with no airway card, or with the type "none". */
export function airwayLine(record: Pick<AnaesRecord, "setup"> | null): string | null {
  const card = record?.setup.airway;
  if (!card) return null;
  return `Airway: ${summaryOf("airway", card.data) || "none"} (Anaesthesia record)`;
}

/** Lines of the lines card for "Lines in place": one string each ("IV 1 left forearm 20 G"). */
export function lineWords(record: Pick<AnaesRecord, "setup"> | null): string[] {
  const card = record?.setup.lines;
  return card ? summaryOf("lines", card.data).split("; ").filter(Boolean) : [];
}

/** The record parts the sign rule asks for, in plain words. Empty when the record may be signed. */
export function missingForSign(record: AnaesRecord): string[] {
  const out: string[] = [];
  if (!record.setup.technique || !techniquesOf(record).length) out.push("A technique is not confirmed");
  if (!record.setup.airway && !localOnlyNames(techniquesOf(record))) out.push("The airway card is not confirmed");
  const names: Record<string, string> = { anaes_start: "anaesthesia start", anaes_end: "anaesthesia end", surgery_start: "surgery start", surgery_end: "surgery end" };
  for (const key of TIME_KEYS) if (!record.closeout.times?.[key]) out.push(`The ${names[key]} time is not set`);
  const totals: Record<string, string> = { crystalloid: "crystalloid", red_cells: "red cells", plasma: "plasma", platelets: "platelets", urine: "urine", loss: "blood loss" };
  for (const key of TOTAL_KEYS) if (!record.closeout.totals?.[key]) out.push(`The total for ${totals[key]} is not answered`);
  // The order of the times: anaesthesia holds surgery, and every end is after its start.
  const at = (key: (typeof TIME_KEYS)[number]) => { const t = record.closeout.times?.[key]?.t; const ms = typeof t === "string" ? Date.parse(t) : NaN; return Number.isFinite(ms) ? ms : null; };
  const [as, ae, ss, se] = TIME_KEYS.map(at);
  if (as !== null && ss !== null && as > ss) out.push("The anaesthesia start is after the surgery start");
  if (se !== null && ae !== null && se > ae) out.push("The surgery end is after the anaesthesia end");
  if (as !== null && ae !== null && ae < as) out.push("The anaesthesia end is before the anaesthesia start");
  if (ss !== null && se !== null && se < ss) out.push("The surgery end is before the surgery start");
  if (!record.closeout.transfer) out.push("The transfer is not set");
  return out;
}

export { entryKey };
