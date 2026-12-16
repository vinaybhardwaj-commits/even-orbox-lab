import type { CasePack } from "@/lib/case-types";
import type { HandoverFacts } from "./facts";
import { entryKey, lineOf, sourceWord, totalsAt, words } from "./interventions";
import { packAsOf } from "./asof";
import type { GivenMark } from "./timeline";
import { inputsAt, momentOf, riskContextAt, spokenAt } from "./asof";
import { stampOf } from "./facts";
import { withHeardDetails } from "@/lib/blood-loss-heard";
import { detailLines, eblStatement, SOURCE_NAME, type SavedNote } from "@/lib/risk";
import { rankedBlood, statementUnits } from "@/lib/wanderer";
import { roomClock } from "@/lib/milestones";
import { isLogged } from "@/lib/anaes-record/model";

/** What the column "Given and lost so far" shows at the cursor, and what the summary says of it. One source for both. */
export type GivenView = {
  /** `source`: where the row's figure comes from, said beside it (the Blood loss row). */
  rows: { id: string; label: string; value: string; source?: string; /** The four sources of blood loss, one line each (the Blood loss row only). */ details?: string[]; /** The range of the four sources, shown in place of `value` (which stays the single figure other readers take). */ range?: string }[];
  /** The last three items, newest last, each with its whole line and its source. */
  last: { id: string; t: number; line: string; source: string }[];
  /** Lines in place (arterial, central, venous) and the position. Null parts are left out. */
  lines: string[];
  position: string | null;
  labs: number | null;
};

const units = (n: number) => `${n} ${n === 1 ? "unit" : "units"}`;

/**
 * The totals at `now`. With derived/interventions.json: the totals of the contract (items up to `now` only). Without it: what the room said and the record holds
 * (blood loss and red cells from risk.ts, fluids and urine from the live board, drugs and fluids said in the room).
 * A figure of the file wins over the figure of the facts for the same thing: the two are never both shown.
 */
export function givenAt(pack: CasePack, facts: HandoverFacts, now: number, context: { saved?: SavedNote; cvp?: boolean; recordLines?: string[] } = {}): GivenView {
  // The saved note counts once the case has ended, as in the facts.
  const known = { saved: momentOf(pack, now).ended ? context.saved ?? null : null, cvp: context.cvp };
  // Only what is known at `now`: items up to now, and the record's items of the OT note not before the case ends.
  const items = packAsOf(pack, now).interventions ?? [];
  const totals = totalsAt(items, now);
  const rows: GivenView["rows"] = [];
  const add = (id: string, label: string, value: string | null | undefined) => { if (value) rows.push({ id, label, value }); };
  // Blood loss and red cells are the figures of the facts at the cursor (risk.ts: the OT note after its time, the room before it): one source for this column, the summary and the warning lines.
  add("blood-loss", "Blood loss", facts.z5.bloodLoss);
  // The row names where its figure comes from, as the other rows of the Handover do: `inputs.ebl.source` of the same inputs the figure came from (Surgeon note, Surgeon draft not signed, Hospital OT note, Anaesthesia note, Heard in the room).
  const bloodRow = rows.find((row) => row.id === "blood-loss");
  const bloodInputs = bloodRow ? inputsAt(pack, now, known).inputs : null;
  const spread = Boolean(bloodInputs?.eblRange && bloodInputs.eblRange.low !== bloodInputs.eblRange.high);
  if (bloodRow && bloodInputs && !/\([^)]+\)\s*$/.test(bloodRow.value)) {
    // A range names no one source beside it: the four sources are in its details.
    const own = bloodInputs.ebl;
    const log = bloodInputs.eblEntries?.find((entry) => entry.source === "anaesthetist")?.from;
    // The anaesthesia record's own figure is named as the record, not as the pack's anaesthesia note.
    const named = own && !spread ? (own.source === "anaesthesia" && log?.startsWith("Anaesthesia record") ? log : SOURCE_NAME[own.source]) : "";
    if (named) bloodRow.source = named;
  }
  if (bloodRow && spread && facts.z5.bloodRange) bloodRow.range = facts.z5.bloodRange;
  if (bloodRow && spread && bloodInputs?.eblEntries) bloodRow.details = detailLines(withHeardDetails(pack, { spoken: spokenAt(pack) }, bloodInputs.eblEntries), (ms) => stampOf(pack, ms - Date.parse(pack.manifest.clock.t0)));
  // A figure of the anaesthesia log (cumulative blood loss, red cells) never replaces the figure of the record, the chart or the room: with none, the log figure is the row;
  // with another figure beside it, it stands in a row of its own that names its source.
  const logged = items.filter(isLogged);
  const loggedLoss = [...logged].reverse().find((item) => item.group === "loss" && entryKey(item.entry) === "estimated blood loss" && item.volume_ml !== undefined)?.volume_ml;
  if (loggedLoss !== undefined) {
    const mine = `${loggedLoss} mL`;
    // The anaesthetist's running total is one of the four sources of the range: it stands in the Blood loss row and its details, not in a row of its own.
    if (!bloodRow) rows.push({ id: "blood-loss", label: "Blood loss", value: mine, source: sourceWord("log") });
  }
  add("blood", "Red cells given", facts.z5.blood);
  const loggedCells = logged.filter((item) => item.group === "blood" && entryKey(item.entry) === "red cells" && item.units !== undefined).reduce((sum, item) => sum + (item.units as number), 0);
  if (loggedCells > 0) {
    if (!facts.z5.blood) rows.push({ id: "blood", label: "Red cells given", value: units(loggedCells), source: sourceWord("log") });
    else if (facts.z5.blood !== units(loggedCells)) rows.push({ id: "blood-log", label: "Red cells, anaesthesia log", value: units(loggedCells) });
  }
  add("plasma", "Plasma given", totals.plasma_units !== null ? units(totals.plasma_units) : null);
  add("platelets", "Platelets given", totals.platelets_units !== null ? units(totals.platelets_units) : null);
  add("crystalloid", "Crystalloid", totals.crystalloid_ml !== null ? `${totals.crystalloid_ml} mL` : null);
  add("colloid", "Colloid", totals.colloid_ml !== null ? `${totals.colloid_ml} mL` : null);
  add("irrigation", "Irrigation", totals.irrigation_ml !== null ? `${totals.irrigation_ml} mL` : null);
  // A total that adds entries of the anaesthesia log to the case's own items names both sources: "2000 mL (Anaesthesia log, Hospital record)". The case's own items of the OT3 log read "Theatre log", so the two never read alike.
  for (const [id, group, kind] of [["crystalloid", "fluid", "crystalloid"], ["colloid", "fluid", "colloid"], ["plasma", "blood", "plasma"], ["platelets", "blood", "platelets"]] as const) {
    const row = rows.find((item) => item.id === id);
    const mine = items.filter((item) => item.t_rel_ms <= now && item.group === group && entryKey(item.entry) === kind && (item.volume_ml !== undefined || item.units !== undefined));
    const own = mine.filter((item) => !isLogged(item));
    if (!row || !mine.length || mine.length === own.length) continue;
    row.source = [...new Set([sourceWord("log"), ...own.map((item) => (item.source === "log" ? "Theatre log" : sourceWord(item.source)))])].join(", ");
  }
  add("urine", "Urine", totals.urine_ml !== null ? `${totals.urine_ml} mL` : facts.z5.urine);
  // The latest cumulative urine figure is the row; it names the log when the log gave it.
  const urineRow = rows.find((row) => row.id === "urine");
  const urineLast = [...items].reverse().find((item) => item.group === "loss" && entryKey(item.entry) === "urine output" && item.volume_ml !== undefined);
  if (urineRow && urineLast && isLogged(urineLast)) urineRow.source = sourceWord("log");
  add("vasopressor", "Vasopressor boluses", totals.vasopressor_boluses !== null ? String(totals.vasopressor_boluses) : null);
  for (const text of totals.crystalloid_ml === null && totals.colloid_ml === null ? facts.z5.fluids : []) add("fluids", "Fluids", text);
  // One line for each device, with its site when the file gives one.
  const devices = new Map<string, { label: string; site: string | null }>();
  const device = (name: string) => (/arterial/i.test(name) ? ["arterial", "Arterial line"] : /central/i.test(name) ? ["central", "Central line"] : /\biv\b/i.test(name) ? ["iv", "IV line"] : [name.toLowerCase(), words(name)]);
  for (const name of facts.z4?.lines ?? []) { const [key, label] = device(name); devices.set(key, { label, site: null }); }
  for (const item of items) if (item.group === "line" && /\bin\b|\bnew iv\b/.test(entryKey(item.entry))) { const [key, label] = device(item.entry); devices.set(key, { label, site: item.site ?? devices.get(key)?.site ?? null }); }
  const lines = [...devices.values()].map((item) => (item.site ? `${item.label}, ${item.site}` : item.label));
  // The lines of the set-up card of the anaesthesia record.
  for (const text of context.recordLines ?? []) if (!lines.some((held) => held.toLowerCase() === text.toLowerCase())) lines.push(text);
  // The last items are items of the interventions file, nothing else: what was only planned or said in the room is not given.
  const last: GivenView["last"] = items.filter((item) => item.t_rel_ms <= now).slice(-3).map((item) => ({ id: item.id, t: item.t_rel_ms, line: lineOf(item), source: sourceWord(item.source) }));
  return { rows, last, lines, position: totals.position ? words(totals.position) : null, labs: facts.z5.labs?.t ?? null };
}

/** True when the pack holds anything that column could show at some time. */
export const holdsGiven = (pack: CasePack): boolean => Boolean(pack.interventions?.length) || pack.events.some((event) => event.kind === "drugs/fluids" || event.kind === "haemostasis/blood loss") || pack.meta.record?.ebl_ml != null || pack.meta.record?.rbc_units != null || Boolean(pack.meta.ebl);

/** Blood loss and red cells as the facts state them at `t`: the room's reports from their time, the hospital OT note's figure only from case end. */
export function bloodFactsAt(pack: CasePack, t: number, context: { saved?: SavedNote; cvp?: boolean } = {}): { loss: string | null; blood: string | null } {
  const moment = momentOf(pack, t);
  const known = { saved: moment.ended ? context.saved ?? null : null, cvp: context.cvp };
  const { view, inputs } = inputsAt(pack, t, known);
  const units = statementUnits(view, riskContextAt(view, known)).filter((unit) => moment.ended || (unit.t !== null && unit.t <= t));
  const cells = rankedBlood(pack, units, known.saved, moment.ended)?.value ?? null;
  return { loss: eblStatement(inputs), blood: cells !== null ? `${cells} ${cells === 1 ? "unit" : "units"}` : null };
}

/** The marks of the Given and lost lane for blood loss and red cells: one at each time the facts change, so the lane, the column and the summary say one thing. */
export function bloodMarks(pack: CasePack, context: { saved?: SavedNote; cvp?: boolean } = {}): GivenMark[] {
  const left = momentOf(pack, 0).left;
  const words = /blood|loss|unit|pint|bag|\bml\b|litre|liter|\bcc\b|transfus|\bpc\b|rbc/i;
  const times = new Set<number>([left]);
  for (const line of pack.transcript ?? []) if (words.test(line.text) || words.test(line.text_en ?? "")) times.add(line.t_rel_ms);
  for (const event of pack.events) if (event.kind === "haemostasis/blood loss" || event.kind === "drugs/fluids") times.add(event.t_start);
  for (const item of pack.noteSeed?.items ?? []) if (item.t_rel_ms !== null) times.add(item.t_rel_ms);
  const marks: GivenMark[] = [];
  let loss: string | null = null;
  let blood: string | null = null;
  const stamp = (t: number) => roomClock(pack, t) ?? String(t);
  for (const t of [...times].sort((a, b) => a - b)) {
    const now = bloodFactsAt(pack, t, context);
    const source = t >= left ? "Hospital OT note" : "Heard in the room";
    if (now.loss !== null && now.loss !== loss) marks.push({ id: `fact-loss-${stamp(t)}`, t, group: "loss", line: /^blood loss/i.test(now.loss) ? now.loss : `Blood loss ${now.loss}`, source });
    if (now.blood !== null && now.blood !== blood) marks.push({ id: `fact-blood-${stamp(t)}`, t, group: "blood", line: `Red cells given ${now.blood}`, source });
    loss = now.loss ?? loss;
    blood = now.blood ?? blood;
  }
  return marks;
}
