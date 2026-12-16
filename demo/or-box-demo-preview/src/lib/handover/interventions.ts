// What was given and what was lost, one item each: derived/interventions.json of the case pack (contract: handover2/CONTRACT-interventions.md).
// Same vocabulary as the intra-operative view. The file is optional: a pack without it has no items.

/** The prefix of the id of an item that comes from the anaesthesia record (src/lib/anaes-record/model.ts re-exports it). */
export const LOG_PREFIX = "ar-";

export type InterventionGroup = "technique" | "airway" | "drug" | "fluid" | "blood" | "loss" | "position" | "line" | "surgical" | "note" | "event";
export type InterventionSource = "log" | "chart" | "record" | "heard";

export const GROUPS: InterventionGroup[] = ["technique", "airway", "drug", "fluid", "blood", "loss", "position", "line", "surgical", "note", "event"];

/** One item as the loader hands it over: the fields of the file, and `t_rel_ms` (the time on the case clock, ms from the manifest t0). */
export type Intervention = {
  id: string;
  /** ISO 8601 time on the room clock. */
  t: string;
  /** Case ms, set by the loader. */
  t_rel_ms: number;
  group: InterventionGroup;
  /** From the vocabulary, for example "vasopressor", "red cells", "estimated blood loss". */
  entry: string;
  name?: string;
  dose?: number;
  unit?: string;
  /** For a loss entry this is the cumulative figure. */
  volume_ml?: number;
  units?: number;
  site?: string;
  /** A drug entry: the route it was given by, when it was logged (iv, intrathecal, epidural, perineural, ...). */
  route?: string;
  text?: string;
  source: InterventionSource;
  /** Heard: the transcript line id. Record: the record field name. */
  ref?: string;
  /** A fluid entry that was started and one that was completed (the intra-operative view's own words). Absent: a completed volume. */
  status?: "started" | "completed";
  /** A drug entry: bolus, infusion_start, rate_change, stop. Absent counts as a bolus. */
  mode?: string;
};

/** The words of an entry: "red_cells" and "red cells" are one entry. */
export const entryKey = (entry: string) => entry.toLowerCase().replace(/[_\s]+/g, " ").trim();

const isGroup = (value: unknown): value is InterventionGroup => typeof value === "string" && (GROUPS as string[]).includes(value);
const isSource = (value: unknown): value is InterventionSource => value === "log" || value === "chart" || value === "record" || value === "heard";
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);
const str = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);

/** derived/interventions.json. Missing or malformed is none; a bad item is skipped. Sorted by time; `t0` is the manifest t0. */
export function parseInterventions(value: string | null, t0: string): Intervention[] {
  if (!value) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { return []; }
  const rows = Array.isArray(parsed) ? parsed : (parsed as { items?: unknown } | null)?.items;
  if (!Array.isArray(rows)) return [];
  const start = Date.parse(t0);
  if (!Number.isFinite(start)) return [];
  const seen = new Set<string>();
  const out: Intervention[] = [];
  for (const row of rows as Record<string, unknown>[]) {
    if (!row || typeof row !== "object") continue;
    const id = str(row.id);
    const at = typeof row.t === "string" ? Date.parse(row.t) : NaN;
    const entry = str(row.entry);
    if (!id || seen.has(id) || !Number.isFinite(at) || !entry || !isGroup(row.group)) continue;
    seen.add(id);
    const status = row.status === "started" || row.status === "completed" ? row.status : undefined;
    out.push({
      id, t: row.t as string, t_rel_ms: at - start, group: row.group, entry,
      name: str(row.name), dose: num(row.dose), unit: str(row.unit), volume_ml: num(row.volume_ml), units: num(row.units),
      site: str(row.site), route: str(row.route)?.toLowerCase(), text: str(row.text), source: isSource(row.source) ? row.source : "log", ref: str(row.ref), status, mode: str(row.mode),
    });
  }
  return out.sort((a, b) => a.t_rel_ms - b.t_rel_ms);
}

export type Totals = {
  crystalloid_ml: number | null;
  /** Irrigation fluid (glycine of a resection): its own figure, never part of the crystalloid. */
  irrigation_ml: number | null;
  colloid_ml: number | null;
  red_cells_units: number | null;
  plasma_units: number | null;
  platelets_units: number | null;
  /** The latest cumulative figure. */
  blood_loss_ml: number | null;
  urine_ml: number | null;
  vasopressor_boluses: number | null;
  position: string | null;
  lines: string[];
};

const sumOf = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) : null);

/**
 * Totals at `t` (case ms) from the items with t <= `t` only. A missing kind is null, never 0.
 * Fluids: every completed volume counts; a started volume counts only while no completed volume of the same kind and name is at the same time or later.
 * Blood loss and urine: the latest cumulative figure. Vasopressor boluses: a vasopressor drug entry with mode bolus or no mode.
 */
export function totalsAt(items: Intervention[], t: number): Totals {
  const known = items.filter((item) => item.t_rel_ms <= t);
  const fluid = (kind: string) => {
    const mine = known.filter((item) => item.group === "fluid" && entryKey(item.entry) === kind && item.volume_ml !== undefined);
    const counted = mine.filter((item) => item.status !== "started" || !mine.some((other) => other.status === "completed" && (other.name ?? "").toLowerCase() === (item.name ?? "").toLowerCase() && other.t_rel_ms >= item.t_rel_ms));
    return sumOf(counted.map((item) => item.volume_ml as number));
  };
  const blood = (kind: string) => sumOf(known.filter((item) => item.group === "blood" && entryKey(item.entry) === kind && item.units !== undefined).map((item) => item.units as number));
  const latest = (kind: string) => {
    const mine = known.filter((item) => item.group === "loss" && entryKey(item.entry) === kind && item.volume_ml !== undefined);
    return mine.length ? (mine[mine.length - 1].volume_ml as number) : null;
  };
  const boluses = known.filter((item) => item.group === "drug" && entryKey(item.entry) === "vasopressor" && (!item.mode || item.mode === "bolus")).length;
  const position = [...known].reverse().find((item) => item.group === "position");
  return {
    crystalloid_ml: fluid("crystalloid"),
    colloid_ml: fluid("colloid"),
    irrigation_ml: fluid("irrigation"),
    red_cells_units: blood("red cells"),
    plasma_units: blood("plasma"),
    platelets_units: blood("platelets"),
    blood_loss_ml: latest("estimated blood loss"),
    urine_ml: latest("urine output"),
    vasopressor_boluses: boluses > 0 ? boluses : null,
    position: position ? words(position.entry) : null,
    lines: known.filter((item) => item.group === "line" && /\bin\b|\bnew iv\b/.test(entryKey(item.entry))).map((item) => [words(item.entry), item.site].filter(Boolean).join(", ")),
  };
}

const TECHNIQUE: Record<string, string> = { general: "General anaesthesia", spinal: "Spinal anaesthesia", epidural: "Epidural anaesthesia", "regional block": "Regional block", sedation: "Sedation", combined: "Combined spinal and epidural anaesthesia" };

/** What the item is, in words: a technique names the anaesthesia, a position names itself as a position, a note says it is a note. */
export function headOf(item: Pick<Intervention, "group" | "entry">): string {
  const key = entryKey(item.entry);
  if (item.group === "technique") return TECHNIQUE[key] ?? `${words(item.entry)} anaesthesia`;
  if (item.group === "position") return `Position ${key}`;
  return words(item.entry);
}

/** Entries whose plain words are not the entry with a capital: "lma_in" is "LMA in". */
const ENTRY_WORDS: Record<string, string> = { lma_in: "LMA in", lma_out: "LMA out" };
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
/** An entry as words: "arterial_line_in" is "arterial line in". */
export const words = (entry: string) => ENTRY_WORDS[entryKey(entry).replace(/ /g, "_")] ?? sentence(entryKey(entry));

const SOURCE_WORDS: Record<InterventionSource, string> = { log: "Anaesthesia log", chart: "Chart", record: "Hospital record", heard: "Heard in the room" };
export const sourceWord = (source: InterventionSource) => SOURCE_WORDS[source];

const UNIT_WORDS: Record<string, string> = { mcg_kg_min: "mcg/kg/min", mcg_kg_h: "mcg/kg/h", mg_h: "mg/h", ml_h: "mL/h", ml: "mL", mcg_min: "mcg/min", percent: "%", meq: "mEq" };
const unitWord = (unit: string) => UNIT_WORDS[unit] ?? unit;

const BLOCK_HEAD: Record<string, string> = { "block height": "Block height", bromage: "Bromage", "block check": "Block check", "sedation score": "Sedation score" };

/** The whole line of one item: "Vasopressor, phenylephrine 100 mcg", "Red cells 2 units", "Estimated blood loss 600 mL". */
export function lineOf(item: Intervention): string {
  const mine = item.id.startsWith(LOG_PREFIX);
  // A problem of the anaesthesia record reads "Problem: bronchospasm, treated with ...".
  if (item.group === "event" && entryKey(item.entry) === "problem") return `Problem${item.name ? `: ${item.name}` : ""}${item.text ? `${item.name ? "," : ":"} ${item.text}` : ""}`;
  // A drug of the anaesthesia record names its mode in words and starts with a capital: "Dexmedetomidine 0.4 mcg/kg/h started", "Dexmedetomidine rate 0.2 mcg/kg/h", "Dexmedetomidine stopped".
  if (mine && item.group === "drug" && item.name) {
    const name = sentence(item.name);
    const dose = item.dose !== undefined ? `${item.dose}${item.unit ? ` ${unitWord(item.unit)}` : ""}` : "";
    // A volatile agent reads "Sevoflurane 2 %" (on or a change of concentration) and "Sevoflurane off".
    if (entryKey(item.entry) === "volatile") return item.mode === "stop" ? `${name} off` : [name, dose].filter(Boolean).join(" ");
    const head = entryKey(item.entry) === "other" ? "" : `${words(item.entry)}, `;
    if (item.mode === "infusion_start") return `${head}${[name, dose, "started"].filter(Boolean).join(" ")}`;
    if (item.mode === "rate_change") return `${head}${[name, "rate", dose].filter(Boolean).join(" ")}`;
    if (item.mode === "stop") return `${head}${name} stopped`;
    return `${head}${[name, dose].filter(Boolean).join(" ")}${[item.site, item.text].filter(Boolean).length ? `. ${[item.site, item.text].filter(Boolean).join(". ")}` : ""}`;
  }
  // A block height, a Bromage score, a block check and a sedation score of the record read "Block height T8 both sides, cold", "Bromage 3".
  if (mine && item.group === "event" && BLOCK_HEAD[entryKey(item.entry)]) return item.text ? `${BLOCK_HEAD[entryKey(item.entry)]} ${item.text}` : BLOCK_HEAD[entryKey(item.entry)];
  // A note of the anaesthesia record reads "Note, <text>".
  if (mine && item.group === "note" && item.text && !item.name) return `Note, ${item.text}`;
  const head = headOf(item);
  const amount = [
    item.dose !== undefined ? `${item.dose}${item.unit ? ` ${unitWord(item.unit)}` : ""}` : "",
    item.volume_ml !== undefined ? `${item.volume_ml} mL` : "",
    item.units !== undefined ? `${item.units} ${item.units === 1 ? "unit" : "units"}` : "",
  ].filter(Boolean).join(", ");
  const what = [item.name, amount].filter(Boolean).join(" ");
  const tail = [item.site, item.text].filter(Boolean).join(". ");
  return `${[head, what].filter(Boolean).join(", ")}${tail ? `. ${tail}` : ""}`;
}

/** One short glyph name per group, for the lane and the key. */
export const GROUP_WORDS: Record<InterventionGroup, string> = { technique: "Technique", airway: "Airway", drug: "Drug", fluid: "Fluid", blood: "Blood", loss: "Loss", position: "Position", line: "Line", surgical: "Surgical", note: "Note", event: "Event" };
