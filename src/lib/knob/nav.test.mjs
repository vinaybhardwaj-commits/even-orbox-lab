// Tests of nav.ts and menu.ts. Run: node --test src/lib/knob/nav.test.mjs
// Writes src/lib/knob/golden.json: the fixture menu and the golden input sequences, for the firmware to replay.
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": `${process.cwd()}/src` }, interopDefault: true });
const M = await jiti.import(`${process.cwd()}/src/lib/anaes-record/model.ts`);
const { buildMenu, doseOptions } = await jiti.import(`${process.cwd()}/src/lib/knob/menu.ts`);
const N = await jiti.import(`${process.cwd()}/src/lib/knob/nav.ts`);

const card = (data) => ({ data, confirmed_at: "2026-11-25T10:00:00Z", by: "x" });
const record = (entries = []) => ({
  ...M.emptyRecord("fixture"), entries,
  setup: {
    technique: card({ techniques: ["general"] }), airway: card({ type: "tracheal tube" }),
    tray: card({ items: [
      { name: "fentanyl", dose: 50, unit: "mcg", entry: "opioid" },
      { name: "ephedrine", dose: 6, unit: "mg", entry: "vasopressor" },
      { name: "neostigmine", dose: 2.5, unit: "mg", entry: "reversal", also: { name: "glycopyrrolate", dose: 0.5, unit: "mg", entry: "anticholinergic" } },
    ] }),
  },
});
const menuOf = (entries) => buildMenu("fixture", "OT fixture, general anaesthesia case", record(entries));
const CASES = [{ id: "fixture", label: "OT fixture, general anaesthesia case" }, { id: "other", label: "OT other, knee case" }];
const NOW = Date.parse("2026-11-25T10:00:00Z");

const I = { turn: (d) => ({ type: "turn", dir: d }), press: { type: "press" }, hold: { type: "hold" }, tick: { type: "tick" } };
/** Runs the inputs; returns the state, the effects and the count of the person's inputs. */
function run(state, inputs, now = NOW) {
  const effects = [];
  let count = 0;
  for (const input of inputs) {
    const r = N.step(state, input, now);
    state = r.state;
    if (r.effect) effects.push(r.effect);
    if (!["tick", "ack", "menu", "cases"].includes(input.type)) count++;
  }
  return { state, effects, count };
}
const fresh = (entries) => N.initial(menuOf(entries), { cases: CASES });
const FENT = (dose) => ({ entry: { group: "drug", entry: "opioid", name: "fentanyl", dose, unit: "mcg", mode: "bolus" } });
const EPH = (dose) => ({ entry: { group: "drug", entry: "vasopressor", name: "ephedrine", dose, unit: "mg", mode: "bolus" } });
const PAIR = { entries: [{ group: "drug", entry: "reversal", name: "neostigmine", dose: 2.5, unit: "mg", mode: "bolus" }, { group: "drug", entry: "anticholinergic", name: "glycopyrrolate", dose: 0.5, unit: "mg", mode: "bolus" }] };
const T = I.turn(1), B = I.turn(-1), P = I.press, H = I.hold;

// The 10 golden entries: the cheapest taps of the tray of this fixture (fentanyl, ephedrine, neostigmine with glycopyrrolate).
const GOLDEN = [
  { name: "fentanyl at the tray dose", inputs: [P, P], body: FENT(50), t_offset_min: 0 },
  { name: "fentanyl 0.75x", inputs: [P, B, P], body: FENT(38), t_offset_min: 0 },
  { name: "fentanyl 1.5x", inputs: [P, T, P], body: FENT(75), t_offset_min: 0 },
  { name: "fentanyl 0.5x", inputs: [P, B, B, P], body: FENT(25), t_offset_min: 0 },
  { name: "fentanyl 2x", inputs: [P, T, T, P], body: FENT(100), t_offset_min: 0 },
  { name: "fentanyl at the tray dose, 2 min ago", inputs: [P, H, T, P], body: FENT(50), t_offset_min: 2 },
  { name: "ephedrine at the tray dose", inputs: [T, P, P], body: EPH(6), t_offset_min: 0 },
  { name: "ephedrine 0.75x", inputs: [T, P, B, P], body: EPH(4.5), t_offset_min: 0 },
  { name: "ephedrine 1.5x", inputs: [T, P, T, P], body: EPH(9), t_offset_min: 0 },
  { name: "neostigmine with glycopyrrolate", inputs: [T, T, P, P], body: PAIR, t_offset_min: 0 },
];

test("golden sequences: the exact body, the count, at most 4", () => {
  assert.equal(GOLDEN.length, 10);
  for (const g of GOLDEN) {
    const r = run(fresh(), g.inputs);
    assert.equal(r.effects.length, 1, g.name);
    assert.deepEqual(r.effects[0].store.body, g.body, g.name);
    assert.equal(r.effects[0].store.t_offset_min, g.t_offset_min, g.name);
    assert.equal(r.effects[0].store.caseId, "fixture");
    assert.ok(r.count <= 4, `${g.name}: ${r.count} inputs`);
    assert.equal(r.state.mode.kind, "result");
  }
});

test("undo is one input (hold on the result), and Last then press, press also undoes", () => {
  const stored = run(fresh(), [P, P]);
  const seq = stored.effects[0].store.seq;
  const hold = run(stored.state, [H]);
  assert.deepEqual(hold.effects, [{ undo: seq }]);
  assert.equal(hold.count, 1);
  assert.equal(hold.state.mode.kind, "home");
  assert.equal(hold.state.done[0].undone, true);
  // later: Home -> Last (turn back twice from index 0: Case, Last) -> press -> press
  const later = run(stored.state, [T]).state; // leaves the result to Home
  const viaLast = run(later, [B, B, P, P, P]);
  assert.deepEqual(viaLast.effects, [{ undo: seq }]);
  assert.equal(N.screen(run(later, [B, B, P]).state).items[0].text.includes("Fentanyl 50 mcg"), true);
});

test("a result lasts 10 s, then Home; any turn or press leaves at once", () => {
  const stored = run(fresh(), [P, P]);
  assert.equal(N.step(stored.state, I.tick, NOW + 9999).state.mode.kind, "result");
  assert.equal(N.step(stored.state, I.tick, NOW + 10000).state.mode.kind, "home");
  assert.equal(N.step(stored.state, T, NOW + 100).state.mode.kind, "home");
  assert.equal(N.step(stored.state, P, NOW + 100).state.mode.kind, "home");
  assert.equal(N.screen(stored.state).ring, "amber");
  const acked = N.step(stored.state, { type: "ack", seq: 1, ok: true, ids: ["a1"] }, NOW + 50).state;
  assert.equal(N.screen(acked).ring, "green");
  const refused = N.step(stored.state, { type: "ack", seq: 1, ok: false, error: "The record was signed." }, NOW + 50).state;
  assert.equal(N.screen(refused).ring, "red");
  assert.equal(N.screen(refused).value, "The record was signed.");
  // hold on a refused result stores nothing to undo
  assert.deepEqual(run(refused, [H]).effects, []);
});

test("wrap on Home and in lists, clamp on Confirm", () => {
  const s = fresh();
  const total = s.menu.home.length;
  assert.equal(run(s, [B]).state.mode.i, total - 1);
  assert.equal(run(s, Array(total).fill(T)).state.mode.i, 0);
  // Confirm clamps: fentanyl has 6 options, index 3; 3 turns up end at 5, a 4th stays
  const c = run(s, [P, T, T, T, T, T]).state;
  assert.equal(c.mode.kind, "confirm");
  assert.equal(c.mode.option, 5);
  assert.equal(run(s, [P, B, B, B, B, B]).state.mode.option, 0);
  // a list wraps: Position has Back + 7 entries
  const idx = s.menu.home.findIndex((n) => n.id === "position");
  const inList = run(s, [...Array(idx).fill(T), P]).state;
  assert.equal(inList.mode.kind, "list");
  assert.equal(inList.mode.i, 1);
  assert.equal(run(inList, [B]).state.mode.i, 0);
  assert.equal(run(inList, [B, B]).state.mode.i, 7);
});

test("Back returns to the parent, from a list and from a list inside a list", () => {
  const s = fresh();
  const events = s.menu.home.findIndex((n) => n.id === "events");
  const opened = run(s, [...Array(events).fill(T), P]);
  assert.equal(opened.state.mode.kind, "list");
  const back = run(opened.state, [B, P]);
  assert.equal(back.state.mode.kind, "home");
  assert.equal(back.state.mode.i, events);
  // Airway words follow Set-up: with a tube the Events list holds Intubation, no inner list
  const titles = N.screen(opened.state).items.map((i) => i.text);
  assert.ok(titles.includes("Intubation"));
  // an unknown airway makes an inner list
  const bare = N.initial(buildMenu("x", "OT x", { ...M.emptyRecord("x") }), { cases: CASES });
  const e2 = bare.menu.home.findIndex((n) => n.id === "events");
  const inEvents = run(bare, [...Array(e2).fill(T), P]).state;
  const airwayIn = N.screen(inEvents).items.findIndex((i) => i.text === "Airway in ›");
  assert.ok(airwayIn > 0);
  const inner = run(inEvents, [...Array(airwayIn - 1).fill(T), P]).state;
  assert.equal(inner.mode.path.length, 2);
  const out = run(inner, [B, P]).state;
  assert.equal(out.mode.kind, "list");
  assert.equal(out.mode.path.length, 1);
  assert.equal(out.mode.i, airwayIn);
});

test("hold on an entry or on Confirm opens Offset; turn picks; press stores at the offset", () => {
  const s = fresh();
  const pos = s.menu.home.findIndex((n) => n.id === "position");
  const inList = run(s, [...Array(pos).fill(T), P]).state;
  // second child (prone? any) with hold: offset 5 min
  const r = run(inList, [T, H, T, T, P]);
  assert.equal(r.effects[0].store.t_offset_min, 5);
  assert.deepEqual(Object.keys(r.effects[0].store.body), ["entry"]);
  assert.equal(r.effects[0].store.body.entry.group, "position");
  assert.equal(r.state.mode.clock, N.clockOf(NOW - 5 * 60000, 330));
  // Offset wraps and hold leaves it
  const off = run(inList, [T, H]).state;
  assert.equal(off.mode.kind, "offset");
  assert.equal(run(off, [B]).state.mode.i, 3);
  assert.equal(run(off, [H]).state.mode.kind, "list");
  // hold on a plain list item or a Back does nothing
  assert.equal(run(inList, [B, H]).effects.length, 0);
  // press on an entry stores at now
  assert.equal(run(inList, [T, P]).effects[0].store.t_offset_min, 0);
});

test("tap selects and presses", () => {
  const s = fresh();
  const r = N.step(s, { type: "tap", index: 1 }, NOW);
  assert.equal(r.state.mode.kind, "confirm");
  assert.equal(r.state.mode.id, "drug:ephedrine");
  const e = fresh();
  const pos = e.menu.home.findIndex((n) => n.id === "position");
  const inList = run(e, [...Array(pos).fill(T), P]).state;
  assert.equal(N.step(inList, { type: "tap", index: 2 }, NOW).effect.store.body.entry.group, "position");
  assert.equal(N.step(inList, { type: "tap", index: 0 }, NOW).state.mode.kind, "home");
  assert.equal(N.step(inList, { type: "tap", index: 99 }, NOW).effect, undefined);
});

test("Case: a second press on 'Switch to <label>?' switches; the header keeps the case label", () => {
  const s = fresh();
  const last = s.menu.home.length - 1;
  const inCase = run(s, [B]).state; // Home wraps to the last item, Case
  assert.equal(inCase.mode.i, last);
  const open = run(inCase, [P]).state;
  assert.equal(open.mode.kind, "case");
  assert.equal(N.screen(open).header, "OT fixture, general anaesthesia case");
  const pick = run(open, [T, P]); // first press only asks
  assert.equal(pick.effects.length, 0);
  assert.equal(N.screen(pick.state).items[1].text, "Switch to OT other, knee case?");
  assert.equal(run(pick.state, [T]).state.mode.confirm, null); // turning clears the question
  const go = run(pick.state, [P]);
  assert.deepEqual(go.effects, [{ switch_case: "other" }]);
  assert.equal(go.state.mode.kind, "loading");
  // nothing is stored until the new menu arrives
  assert.equal(run(go.state, [P, P]).effects.length, 0);
  const next = N.step(go.state, { type: "menu", menu: buildMenu("other", "OT other, knee case", record()) }, NOW).state;
  assert.equal(next.mode.kind, "home");
  assert.equal(N.screen(next).header, "OT other, knee case");
  assert.equal(run(next, [P, P]).effects[0].store.caseId, "other");
  // pressing the case that is open only goes Home
  assert.equal(run(open, [P, P]).state.mode.kind, "home");
});

test("Last shows the latest 5 standing entries; the CancelConfirm undo cancels one", () => {
  let s = fresh();
  for (let k = 0; k < 7; k++) s = run(run(s, [P, P], NOW + k * 20000).state, [T], NOW + k * 20000 + 1).state;
  s = run(s, [B, B, P]).state;
  assert.equal(s.mode.kind, "last");
  assert.equal(N.screen(s).items.length, 5);
  const ask = run(s, [P]);
  assert.equal(ask.state.mode.kind, "cancel");
  assert.equal(ask.state.mode.seq, 7); // the newest first
  assert.deepEqual(run(ask.state, [P]).effects, [{ undo: 7 }]);
  assert.equal(run(ask.state, [T]).state.mode.kind, "last"); // turning keeps it
});

test("menu: tray order, options, totals, events words, pair, infusion, no patient words", () => {
  const menu = menuOf([{ id: "a", t: "2026-11-25T10:00:00Z", group: "loss", entry: "estimated_blood_loss", volume_ml: 300, made_at: "x", by: "y" }]);
  const ids = menu.home.map((n) => n.id ?? n.kind);
  assert.deepEqual(ids.slice(0, 3), ["drug:fentanyl", "drug:ephedrine", "drug:neostigmine"]);
  assert.deepEqual(ids.slice(3), ["loss:estimated_blood_loss", "loss:urine_output", "events", "fluids", "blood", "position", "problem", "more", "last", "case"]);
  const bl = menu.home[3];
  assert.equal(bl.options[0], 300); assert.equal(bl.options.at(-1), 3300); assert.equal(bl.index, 0); assert.equal(bl.options.length, 61);
  assert.equal(menu.home[4].options[0], 0);
  assert.equal(menu.home[0].line_template, "Opioid, Fentanyl {v} mcg");
  assert.deepEqual(menu.home[0].options, [13, 25, 38, 50, 75, 100]);
  assert.equal(menu.home[0].index, 3);
  assert.equal(menu.home[2].field, "dose");
  assert.equal(menu.home[2].body.entries.length, 2);
  assert.deepEqual(doseOptions(0.2).options, [0.05, 0.1, 0.15, 0.2, 0.3, 0.4]);
  // regional preset tray carries the infusion as a list
  const regional = buildMenu("r", "OT r", M.emptyRecord("r"));
  assert.ok(regional.home.length > 3);
  const spinal = buildMenu("r", "OT r", { ...M.emptyRecord("r"), setup: { technique: card({ techniques: ["spinal"] }) } });
  const inf = spinal.home.find((n) => n.id === "drug:dexmedetomidine");
  assert.equal(inf.kind, "list");
  assert.deepEqual(inf.children.map((c) => c.label), ["Start at 0.2 mcg/kg/h", "Start at 0.4 mcg/kg/h", "Start at 0.5 mcg/kg/h", "Start at 0.7 mcg/kg/h", "Change rate to 0.2 mcg/kg/h", "Change rate to 0.4 mcg/kg/h", "Change rate to 0.5 mcg/kg/h", "Change rate to 0.7 mcg/kg/h", "Stop"]);
  assert.equal(inf.children.at(-1).body.entry.mode, "stop");
  assert.equal("dose" in inf.children.at(-1).body.entry, false);
  assert.ok(JSON.stringify(menu).length < 60000);
});

test("write golden.json", () => {
  const menu = menuOf();
  const sequences = GOLDEN.map((g) => ({ name: g.name, inputs: g.inputs.map((i) => (i.type === "turn" ? `turn${i.dir > 0 ? "+" : "-"}` : i.type)), store: { body: g.body, t_offset_min: g.t_offset_min }, count: g.inputs.length }));
  const undo = { name: "undo the entry just stored", inputs: ["press", "press", "hold"], undo: 1, count: 1, note: "count is the hold alone; the first two inputs store the entry" };
  writeFileSync(new URL("./golden.json", import.meta.url), JSON.stringify({ v: 1, note: "Replay: initial(menu, {tzMin:330}); each input in order; the last must emit the store effect (or, for undo, the undo effect after the store).", menu, sequences: [...sequences, undo] }, null, 1));
});
