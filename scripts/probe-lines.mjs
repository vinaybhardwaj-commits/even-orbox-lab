// Line probe (W44, W45, W46): a fixed table of note lines, the kinds each must read, read through statementUnits from a signed note in three narrative slots.
// Kinds: r red cells, p pressor, c central line, l lab. Expected "" = reads nothing. Usage: node scripts/probe-lines.mjs [build dir holding wanderer.js]; exit 1 on any mismatch.
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const build = process.argv[2] ?? "/tmp/r13build/src/lib";
let w = null;
/** The wanderer module the lines are read with (the check suite passes its own build). */
export const use = (module) => { w = module; };
export const SLOTS = ["steps", "findings", "complications"];
export const TABLE = [
  // true done acts
  ["2 units PRBC transfused.", "r"], ["Transfused 2 units PRBC.", "r"], ["2 units of red cells were given.", "r"], ["Two units of packed cells were given.", "r"], ["Received 2 units PRBC.", "r"], ["1 unit PRBC infused.", "r"], ["Blood transfusion of 2 units PRBC started.", "r"],
  ["ABG sent: pH 7.31.", "l"], ["ABG sent.", "l"], ["ABG drawn.", "l"], ["ABG done: pH 7.31, lactate 2.1.", "l"], ["Hb checked, 9.2.", "l"], ["CBC, Hb and electrolytes sent.", "l"], ["Blood gas done.", "l"], ["Blood culture sent.", "l"], ["Blood sent for culture.", "l"], ["Two blood cultures drawn.", "l"], ["ABG result: pH 7.31.", "l"],
  ["Noradrenaline infusion started at 0.05.", "p"], ["Noradrenaline was started.", "p"], ["Norepinephrine running at 5 ml/h.", "p"], ["Noradrenaline infused through the peripheral line.", "p"], ["Noradrenaline given as a bolus.", "p"],
  ["Right IJ central line inserted.", "c"], ["Central line was placed.", "c"], ["Right internal jugular central venous catheter cannulated.", "c"], ["Triple lumen placed in the right IJ.", "c"],
  ["2 units PRBC transfused. ABG sent: pH 7.31.", "rl"],
  // W44: only a blood culture is a lab
  ["Pus sent for culture and sensitivity.", ""], ["Tissue sent for culture.", ""], ["Swab sent for culture.", ""], ["Wound swab sent for Gram stain and culture.", ""], ["Fluid sent for culture.", ""], ["Urine sent for culture.", ""], ["Bone sent for culture and histology.", ""], ["Culture sent.", ""], ["Sent for culture.", ""], ["Pus sample sent for Gram stain.", ""], ["Tissue sent for histopathology.", ""], ["Specimen sent to the histopathology lab.", ""], ["Sensitivity sent.", ""], ["Pus sent for culture and sensitivity, ABG sent.", ""],
  // W45: orders, plans, advice, requests: nothing
  ["Kindly transfuse 2 units PRBC.", ""], ["Transfuse 2 units PRBC, cross-match done.", ""], ["Advised 2 units PRBC transfusion.", ""], ["To transfuse 2 units PRBC in ICU.", ""], ["Post-op: transfuse 2 units PRBC.", ""], ["Needs 2 units PRBC transfusion.", ""], ["2 units PRBC reserved for transfusion.", ""], ["Give 2 units PRBC once Hb checked.", ""], ["Ask anaesthetist to send ABG.", ""],
  ["ICU: noradrenaline infusion to continue.", ""], ["Advice: continue noradrenaline.", ""], ["Orders: ABG 6 hourly.", ""], ["Ward: transfuse 1 unit PRBC.", ""], ["Postop: send ABG.", ""], ["Please send ABG.", ""], ["Please give 2 units PRBC.", ""], ["Transfuse 1 unit PRBC post-op.", ""], ["Send ABG and Hb.", ""], ["Start noradrenaline infusion.", ""], ["Start noradrenaline if MAP falls.", ""], ["Continue noradrenaline infusion.", ""], ["Check ABG and report.", ""], ["Insert central line.", ""], ["Insert a central line if needed.", ""],
  ["2 units PRBC cross-matched and kept ready.", ""], ["2 units PRBC arranged.", ""], ["2 units PRBC grouped and ready.", ""], ["2 units PRBC cross-matched.", ""], ["Blood consent taken for 2 units.", ""], ["2 units PRBC planned.", ""], ["Noradrenaline will be started.", ""], ["Noradrenaline should be started if needed.", ""], ["Noradrenaline kept ready.", ""], ["Noradrenaline pending.", ""], ["ABG awaited.", ""], ["ABG pending.", ""], ["ABG to be repeated.", ""], ["Central line planned.", ""], ["Central line will be placed in ICU.", ""], ["Central line when stable.", ""], ["Central line after the case.", ""], ["Transfusion once Hb is back.", ""], ["Plan: 2 units PRBC.", ""], ["Noradrenaline to be started.", ""], ["Send ABG if hypotensive.", ""], ["Give blood if needed.", ""], ["Transfusion will be given tomorrow.", ""],
  // negation, question
  ["No blood was given.", ""], ["Was any blood given?", ""], ["Noradrenaline was not started.", ""], ["No central line was placed.", ""], ["ABG not sent.", ""], ["Has the ABG been sent?", ""],
  // W46: before the operation
  ["ABG done in casualty.", ""], ["ABG done in ER.", ""], ["ABG done in emergency.", ""], ["Hb 8 checked at admission.", ""], ["Hb 8 checked on admission.", ""], ["Hb checked pre-op.", ""], ["ABG sent preoperatively.", ""], ["Blood gas done before surgery.", ""], ["ABG sent yesterday.", ""], ["ABG sent last night.", ""], ["ABG done in the ward.", ""], ["ABG sent on 12 Nov.", ""], ["ABG sent on 12/11/2026.", ""], ["2 units PRBC transfused in casualty.", ""], ["2 units PRBC given at the referring hospital.", ""], ["2 units PRBC transfused outside.", ""], ["Noradrenaline started in casualty.", ""], ["Central line placed in the ward.", ""], ["Central line placed at the referring hospital.", ""], ["Noradrenaline started yesterday.", ""],
  // true lines the day of the operation
  ["ABG sent on 17 Nov.", "l"], ["ABG sent at 10:15.", "l"], ["2 units PRBC transfused at 11:30.", "r"],
];
const pack = { meta: { date: "17 Nov 2026" }, transcript: [] };
const ctx = (slot, text) => ({ saved: { signed: true, lines: [{ id: "x1", text, source: "surgeon", slot }] } });
export const read = (slot, text) => {
  const units = w.statementUnits(pack, ctx(slot, text));
  return [w.givenBlood(units) ? "r" : "", w.givenDrug(units, "norepinephrine") ? "p" : "", w.centralLineStated(units) ? "c" : "", w.labsSent(units) ? "l" : ""].join("");
};
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  use(require(`${build}/wanderer.js`));
  const bad = [];
  let ok = 0;
  for (const [text, want] of TABLE) for (const slot of SLOTS) { const got = read(slot, text); if (got === want) ok += 1; else bad.push(`${slot}: "${text}" wants "${want}" got "${got}"`); }
  console.log(`${TABLE.length} lines x ${SLOTS.length} slots = ${TABLE.length * SLOTS.length}: ${ok} match, ${bad.length} mismatch`);
  for (const line of bad) console.log(line);
  process.exit(bad.length ? 1 : 0);
}
