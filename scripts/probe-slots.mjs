// Slot probe (W39): for every slot id of the four note sheets (plus the slots the surgeon view adds), one signed line of each kind of statement.
// Prints a table: which kinds each slot reads. Usage: node scripts/probe-slots.mjs <build dir with wanderer.js>
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const build = process.argv[2] ?? "/tmp/r11build";
const w = require(`${build}/wanderer.js`);
export const SHEETS = ["generic-operative-note-sheet", "lap-chole-beat-sheet", "open-facial-repair-beat-sheet", "tkr-beat-sheet"];
export const ADDED = ["surgeon", "assistant", "anaesthetist", "steps", "blood_given", "operation_times", "procedure_performed", "transfusion"];
export const slotIds = () => [...new Set([...SHEETS.flatMap((name) => JSON.parse(readFileSync(new URL(`../lib/note-agent/${name}.json`, import.meta.url), "utf8")).slots.map((slot) => slot.id)), ...ADDED])];
export const LINES = { red_cells: "2 units of red cells were given.", pressor: "Noradrenaline was started.", central_line: "Central line was placed.", lab: "ABG sent." };
const ctx = (slot, text) => [{ text, source: "surgeon_note", t: null, slot }];
export const readsKind = (slot, kind) => {
  const units = ctx(slot, LINES[kind]);
  if (kind === "red_cells") return w.givenBlood(units)?.value === 2;
  if (kind === "pressor") return w.givenDrug(units, "norepinephrine") !== null;
  if (kind === "central_line") return w.centralLineStated(units) !== null;
  return w.labsSent(units) !== null;
};
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  const ids = slotIds();
  console.log(`${ids.length} slot ids`);
  const refused = [], all4 = [];
  for (const id of ids) {
    const row = Object.keys(LINES).map((kind) => readsKind(id, kind));
    (row.every(Boolean) ? all4 : refused).push(`${id}:${row.map((x) => (x ? "1" : "0")).join("")}`);
  }
  console.log(`reads all 4 kinds: ${all4.length}`);
  console.log(`not all 4 (red cells, pressor, central line, lab): ${refused.join(" ")}`);
}
