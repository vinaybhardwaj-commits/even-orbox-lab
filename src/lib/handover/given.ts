import type { CasePack } from "@/lib/case-types";
import type { HandoverFacts } from "./facts";
import { entryKey, lineOf, sourceWord, totalsAt, words } from "./interventions";
import { packAsOf } from "./asof";
import { eventMarks } from "./timeline";

/** What the column "Given and lost so far" shows at the cursor, and what the summary says of it. One source for both. */
export type GivenView = {
  rows: { id: string; label: string; value: string }[];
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
export function givenAt(pack: CasePack, facts: HandoverFacts, now: number): GivenView {
  // Only what is known at `now`: items up to now, and the record's items of the OT note not before the case ends.
  const items = packAsOf(pack, now).interventions ?? [];
  const totals = totalsAt(items, now);
  const rows: GivenView["rows"] = [];
  const add = (id: string, label: string, value: string | null | undefined) => { if (value) rows.push({ id, label, value }); };
  // Blood loss and red cells are the figures of the facts at the cursor (risk.ts: the OT note after its time, the room before it): one source for this column, the summary and the warning lines.
  add("blood-loss", "Blood loss", facts.z5.bloodLoss);
  add("blood", "Red cells given", facts.z5.blood);
  add("plasma", "Plasma given", totals.plasma_units !== null ? units(totals.plasma_units) : null);
  add("platelets", "Platelets given", totals.platelets_units !== null ? units(totals.platelets_units) : null);
  add("crystalloid", "Crystalloid", totals.crystalloid_ml !== null ? `${totals.crystalloid_ml} mL` : null);
  add("colloid", "Colloid", totals.colloid_ml !== null ? `${totals.colloid_ml} mL` : null);
  add("urine", "Urine", totals.urine_ml !== null ? `${totals.urine_ml} mL` : facts.z5.urine);
  add("vasopressor", "Vasopressor boluses", totals.vasopressor_boluses !== null ? String(totals.vasopressor_boluses) : null);
  for (const text of totals.crystalloid_ml === null && totals.colloid_ml === null ? facts.z5.fluids : []) add("fluids", "Fluids", text);
  // One line for each device, with its site when the file gives one.
  const devices = new Map<string, { label: string; site: string | null }>();
  const device = (name: string) => (/arterial/i.test(name) ? ["arterial", "Arterial line"] : /central/i.test(name) ? ["central", "Central line"] : /\biv\b/i.test(name) ? ["iv", "IV line"] : [name.toLowerCase(), words(name)]);
  for (const name of facts.z4?.lines ?? []) { const [key, label] = device(name); devices.set(key, { label, site: null }); }
  for (const item of items) if (item.group === "line" && /\bin\b|\bnew iv\b/.test(entryKey(item.entry))) { const [key, label] = device(item.entry); devices.set(key, { label, site: item.site ?? devices.get(key)?.site ?? null }); }
  const lines = [...devices.values()].map((item) => (item.site ? `${item.label}, ${item.site}` : item.label));
  let last: GivenView["last"];
  if (items.length) {
    last = items.filter((item) => item.t_rel_ms <= now).slice(-3).map((item) => ({ id: item.id, t: item.t_rel_ms, line: lineOf(item), source: sourceWord(item.source) }));
  } else {
    // A pack with no interventions file: the drugs and fluids said in the room, up to now.
    const said = facts.z5.drugs.filter((drug) => drug.t !== null).map((drug) => ({ id: `${drug.t}-${drug.text}`, t: drug.t as number, line: drug.text, source: "Heard in the room" })).sort((a, b) => a.t - b.t);
    last = said.slice(-3);
  }
  return { rows, last, lines, position: totals.position ? words(totals.position) : null, labs: facts.z5.labs?.t ?? null };
}

/** True when the pack holds anything that column could show at some time. */
export const holdsGiven = (pack: CasePack): boolean => Boolean(pack.interventions?.length) || eventMarks(pack).length > 0 || pack.events.some((event) => event.kind === "drugs/fluids" || event.kind === "haemostasis/blood loss") || pack.meta.record?.ebl_ml != null || pack.meta.record?.rbc_units != null || Boolean(pack.meta.ebl);
