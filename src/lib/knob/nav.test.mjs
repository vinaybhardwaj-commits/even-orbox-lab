// Tests of nav.ts and menu.ts. Run: node --test src/lib/knob/nav.test.mjs
// Writes src/lib/knob/golden.json: the fixture menus and the golden input sequences (with moves and detents), for the firmware to replay.
// Cost metric: a "move" is one gesture: a run of consecutive turns is one move, each press, hold or tap is one move. A "detent" is one turn step.
import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": `${process.cwd()}/src` }, interopDefault: true });
const M = await jiti.import(`${process.cwd()}/src/lib/anaes-record/model.ts`);
const { buildMenu, doseOptions } = await jiti.import(`${process.cwd()}/src/lib/knob/menu.ts`);
const N = await jiti.import(`${process.cwd()}/src/lib/knob/nav.ts`);

const card = (data) => ({ data, confirmed_at: "2026-11-25T10:00:00Z", by: "x" });
const loss = (volume_ml) => ({ id: "l1", t: "2026-11-25T10:00:00Z", group: "loss", entry: "estimated_blood_loss", volume_ml, made_at: "x", by: "y" });
// The general preset tray of the facial trauma case (no tray card, no airway card), with a last blood loss total of 250 mL.
const generalRecord = () => ({ ...M.emptyRecord("fixture"), entries: [loss(250)] });
// The regional preset tray (it holds the dexmedetomidine infusion); a test fixture only.
const regionalRecord = () => ({ ...M.emptyRecord("fixture"), setup: { technique: card({ techniques: ["spinal"] }) } });
const LABEL = "OT fixture, general anaesthesia case";
const GENERAL = buildMenu("fixture", LABEL, generalRecord());
const REGIONAL = buildMenu("fixture", LABEL, regionalRecord());
const CASES = [{ id: "fixture", label: LABEL }, { id: "other", label: "OT other, knee case" }];
const NOW = Date.parse("2026-11-25T10:00:00Z");

const turn = (d) => ({ type: "turn", dir: d });
const T = (n = 1) => Array(n).fill(turn(1));
const B = (n = 1) => Array(n).fill(turn(-1));
const P = { type: "press" }, H = { type: "hold" };
const measure = (inputs) => {
  let moves = 0, prev = false, detents = 0;
  for (const i of inputs) { const isTurn = i.type === "turn"; if (isTurn) detents++; if (!(isTurn && prev)) moves++; prev = isTurn; }
  return { moves, detents };
};
function run(state, inputs, now = NOW) {
  const effects = [];
  for (const input of inputs.flat()) {
    const r = N.step(state, input, now);
    state = r.state;
    if (r.effect) effects.push(r.effect);
  }
  return { state, effects };
}
const fresh = (menu = GENERAL) => N.initial(menu, { cases: CASES });
const idxOf = (menu, id) => menu.home.findIndex((n) => (n.id ?? n.kind) === id);
/** The turns that take Home from index 0 to the node (shortest way round the ring). */
const goTo = (menu, id) => { const n = menu.home.length, i = idxOf(menu, id); return i <= n - i ? T(i) : B(n - i); };

const FENT = (dose) => ({ entry: { group: "drug", entry: "opioid", name: "fentanyl", dose, unit: "mcg", mode: "bolus" } });
const PAIR = { entries: [{ group: "drug", entry: "reversal", name: "neostigmine", dose: 2.5, unit: "mg", mode: "bolus" }, { group: "drug", entry: "anticholinergic", name: "glycopyrrolate", dose: 0.5, unit: "mg", mode: "bolus" }] };
const DEX = (extra) => ({ entry: { group: "drug", entry: "other", name: "dexmedetomidine", ...extra } });

// The 10 golden entries (design section 3). menu: which fixture menu the sequence is played on.
const GOLDEN = [
  { name: "tray drug at its tray dose (Fentanyl 100 mcg)", menu: "general", inputs: [...T(2), P, P], body: FENT(100), t_offset_min: 0 },
  { name: "tray drug at another dose (Fentanyl 50 mcg)", menu: "general", inputs: [...T(2), P, ...B(2), P], body: FENT(50), t_offset_min: 0 },
  { name: "neostigmine with glycopyrrolate (pair)", menu: "general", inputs: [...T(8), P, P], body: PAIR, t_offset_min: 0 },
  { name: "Event: Induction", menu: "general", inputs: [...B(1), P, P], body: { entry: { group: "event", entry: "induction" } }, t_offset_min: 0 },
  { name: "Infusion start at 0.2 mcg/kg/h (dexmedetomidine, regional tray)", menu: "regional", inputs: [...T(7), P, ...T(1), P], body: DEX({ dose: 0.2, unit: "mcg_kg_h", mode: "infusion_start" }), t_offset_min: 0 },
  { name: "Infusion stop (dexmedetomidine, regional tray)", menu: "regional", inputs: [...T(7), P, P], body: DEX({ mode: "stop" }), t_offset_min: 0 },
  { name: "Fluid: first quick chip", menu: "general", inputs: [...B(4), P, P], body: { entry: { group: "fluid", entry: "crystalloid", name: "ringer lactate", volume_ml: 500, status: "completed" } }, t_offset_min: 0 },
  { name: "Blood loss total, 100 mL above the last (250 -> 350)", menu: "general", inputs: [...B(2), P, ...T(2), P], body: { entry: { group: "loss", entry: "estimated_blood_loss", volume_ml: 350 } }, t_offset_min: 0 },
  { name: "Position: lithotomy", menu: "general", inputs: [...B(5), P, ...T(1), P], body: { entry: { group: "position", entry: "lithotomy" } }, t_offset_min: 0 },
  { name: "Problem: hypotension treated", menu: "general", inputs: [...B(6), P, P], body: { entry: { group: "event", entry: "problem", name: "hypotension treated" } }, t_offset_min: 0 },
];
const menuNamed = (name) => (name === "regional" ? REGIONAL : GENERAL);

test("golden sequences: exact body, at most 4 moves, at most 8 detents", () => {
  assert.equal(GOLDEN.length, 10);
  for (const g of GOLDEN) {
    const r = run(fresh(menuNamed(g.menu)), g.inputs);
    assert.equal(r.effects.length, 1, g.name);
    assert.deepEqual(r.effects[0].store.body, g.body, g.name);
    assert.equal(r.effects[0].store.t_offset_min, g.t_offset_min, g.name);
    const m = measure(g.inputs);
    assert.ok(m.moves <= 4, `${g.name}: ${m.moves} moves`);
    assert.ok(m.detents <= 8, `${g.name}: ${m.detents} detents`);
    assert.equal(r.state.mode.kind, "result");
  }
});

test("home order: tray to the right of 0, then to the left Events, Blood loss, Urine, Fluids, Position, Problem, Blood, More, Last, Case", () => {
  const n = GENERAL.home.length;
  const left = ["events", "loss:estimated_blood_loss", "loss:urine_output", "fluids", "position", "problem", "blood", "more", "last", "case"];
  left.forEach((id, k) => assert.equal(GENERAL.home[n - 1 - k].id ?? GENERAL.home[n - 1 - k].kind, id));
  assert.equal(GENERAL.home[0].id, "drug:glycopyrrolate");
  assert.equal(n, 11 + 10);
  // Events: Induction, Airway in, Incision, Airway out, Tourniquet
  assert.deepEqual(GENERAL.home[n - 1].children.map((c) => c.label), ["Induction", "Airway in", "Incision", "Airway out", "Tourniquet up"]);
});

test("undo is one move: hold on the Result; Last then press, press also undoes", () => {
  const stored = run(fresh(), [...T(2), P, P]);
  const seq = stored.effects[0].store.seq;
  const hold = run(stored.state, [H]);
  assert.deepEqual(hold.effects, [{ undo: seq }]);
  assert.equal(measure([H]).moves, 1);
  assert.equal(hold.state.mode.kind, "home");
  assert.equal(hold.state.mode.i, 0);
  assert.equal(hold.state.done[0].undone, true);
  const later = run(stored.state, [turn(1)]).state; // leaving the Result goes to Home(0)
  assert.equal(later.mode.i, 0);
  const viaLast = run(later, [...goTo(GENERAL, "last"), P, P, P]);
  assert.deepEqual(viaLast.effects, [{ undo: seq }]);
  assert.ok(N.screen(run(later, [...goTo(GENERAL, "last"), P]).state).items[0].text.includes("Fentanyl 100 mcg"));
});

test("after a store, an undo and the Result timing out the cursor is at 0", () => {
  const stored = run(fresh(), [...B(4), P, P]);
  assert.equal(N.step(stored.state, { type: "tick" }, NOW + 10000).state.mode.i, 0);
  assert.equal(run(stored.state, [H]).state.mode.i, 0);
  assert.equal(run(stored.state, [P]).state.mode.i, 0);
});

test("a result lasts 10 s; any turn or press leaves; ack changes the ring", () => {
  const stored = run(fresh(), [...T(2), P, P]);
  assert.equal(N.step(stored.state, { type: "tick" }, NOW + 9999).state.mode.kind, "result");
  assert.equal(N.step(stored.state, { type: "tick" }, NOW + 10000).state.mode.kind, "home");
  assert.equal(N.step(stored.state, turn(1), NOW + 100).state.mode.kind, "home");
  assert.equal(N.step(stored.state, P, NOW + 100).state.mode.kind, "home");
  assert.equal(N.screen(stored.state).ring, "amber");
  const acked = N.step(stored.state, { type: "ack", seq: 1, ok: true, ids: ["a1"] }, NOW + 50).state;
  assert.equal(N.screen(acked).ring, "green");
  const refused = N.step(stored.state, { type: "ack", seq: 1, ok: false, error: "The record was signed." }, NOW + 50).state;
  assert.equal(N.screen(refused).ring, "red");
  assert.equal(N.screen(refused).value, "The record was signed.");
  assert.deepEqual(run(refused, [H]).effects, []);
});

test("wrap on Home and in lists, clamp on Confirm", () => {
  const s = fresh();
  const total = s.menu.home.length;
  assert.equal(run(s, [turn(-1)]).state.mode.i, total - 1);
  assert.equal(run(s, T(total)).state.mode.i, 0);
  const n = s.menu.home[0].options.length;
  const c = run(s, [P, ...T(n + 2)]).state;
  assert.equal(c.mode.kind, "confirm");
  assert.equal(c.mode.option, n - 1);
  assert.equal(run(s, [P, ...B(n + 2)]).state.mode.option, 0);
  const inList = run(s, [...goTo(GENERAL, "position"), P]).state; // Back + 7 positions
  assert.equal(inList.mode.kind, "list");
  assert.equal(inList.mode.i, 1);
  assert.equal(run(inList, B(1)).state.mode.i, 0);
  assert.equal(run(inList, B(2)).state.mode.i, 7);
});

test("Back returns to the parent, from a list and from a list inside a list", () => {
  const s = fresh();
  const opened = run(s, [...goTo(GENERAL, "events"), P]);
  assert.equal(opened.state.mode.kind, "list");
  assert.equal(opened.state.mode.i, 1);
  const back = run(opened.state, [...B(1), P]);
  assert.equal(back.state.mode.kind, "home");
  assert.equal(back.state.mode.i, GENERAL.home.length - 1);
  const inner = run(opened.state, [...T(1), P]).state; // "Airway in ›": no airway card, so it asks what goes in
  assert.equal(inner.mode.path.length, 2);
  const out = run(inner, [...B(1), P]).state;
  assert.equal(out.mode.kind, "list");
  assert.equal(out.mode.path.length, 1);
  assert.equal(out.mode.i, 2);
  // With a tube on the Airway card, Intubation is one entry
  const tube = buildMenu("x", "OT x", { ...M.emptyRecord("x"), setup: { airway: card({ type: "tracheal tube" }) } });
  assert.deepEqual(tube.home.at(-1).children.map((c) => c.label).slice(0, 4), ["Induction", "Intubation", "Incision", "Extubation"]);
});

test("hold on an entry or on Confirm opens Offset; turn picks; press stores at the offset", () => {
  const s = fresh();
  const inList = run(s, [...goTo(GENERAL, "position"), P]).state;
  const r = run(inList, [...T(1), H, ...T(2), P]);
  assert.equal(r.effects[0].store.t_offset_min, 5);
  assert.deepEqual(Object.keys(r.effects[0].store.body), ["entry"]);
  assert.equal(r.effects[0].store.body.entry.group, "position");
  assert.equal(r.state.mode.clock, N.clockOf(NOW - 5 * 60000, 330));
  const off = run(inList, [...T(1), H]).state;
  assert.equal(off.mode.kind, "offset");
  assert.equal(run(off, B(1)).state.mode.i, 3);
  assert.equal(run(off, [H]).state.mode.kind, "list");
  assert.equal(run(inList, [...B(1), H]).effects.length, 0);
  assert.equal(run(inList, [...T(1), P]).effects[0].store.t_offset_min, 0);
  // Confirm: hold opens Offset for the chosen option
  const c = run(s, [...T(2), P, ...B(1), H, ...T(1), P]);
  assert.equal(c.effects[0].store.t_offset_min, 2);
  assert.equal(c.effects[0].store.body.entry.dose, 75);
});

test("tap selects and presses", () => {
  const s = fresh();
  const r = N.step(s, { type: "tap", index: 1 }, NOW);
  assert.equal(r.state.mode.kind, "confirm");
  assert.equal(r.state.mode.id, "drug:midazolam");
  const inList = run(s, [...goTo(GENERAL, "position"), P]).state;
  assert.equal(N.step(inList, { type: "tap", index: 2 }, NOW).effect.store.body.entry.group, "position");
  assert.equal(N.step(inList, { type: "tap", index: 0 }, NOW).state.mode.kind, "home");
  assert.equal(N.step(inList, { type: "tap", index: 99 }, NOW).effect, undefined);
});

test("Case: a second press on 'Switch to <label>?' switches; the header keeps the case label", () => {
  const s = fresh();
  const inCase = run(s, goTo(GENERAL, "case")).state;
  assert.equal(inCase.mode.i, GENERAL.home.length - 10);
  const open = run(inCase, [P]).state;
  assert.equal(open.mode.kind, "case");
  assert.equal(N.screen(open).header, LABEL);
  const pick = run(open, [...T(1), P]);
  assert.equal(pick.effects.length, 0);
  assert.equal(N.screen(pick.state).items[1].text, "Switch to OT other, knee case?");
  assert.equal(run(pick.state, T(1)).state.mode.confirm, null);
  const go = run(pick.state, [P]);
  assert.deepEqual(go.effects, [{ switch_case: "other" }]);
  assert.equal(go.state.mode.kind, "loading");
  assert.equal(run(go.state, [P, P]).effects.length, 0);
  const next = N.step(go.state, { type: "menu", menu: buildMenu("other", "OT other, knee case", M.emptyRecord("other")) }, NOW).state;
  assert.equal(next.mode.kind, "home");
  assert.equal(N.screen(next).header, "OT other, knee case");
  assert.equal(run(next, [P, P]).effects[0].store.caseId, "other");
  assert.equal(run(open, [P, P]).state.mode.kind, "home");
});

test("Last shows the latest 5 standing entries; the CancelConfirm undo cancels one", () => {
  let s = fresh();
  for (let k = 0; k < 7; k++) s = run(run(s, [P, P], NOW + k * 20000).state, T(1), NOW + k * 20000 + 1).state;
  s = run(s, [...goTo(GENERAL, "last"), P]).state;
  assert.equal(s.mode.kind, "last");
  assert.equal(N.screen(s).items.length, 5);
  const ask = run(s, [P]);
  assert.equal(ask.state.mode.kind, "cancel");
  assert.equal(ask.state.mode.seq, 7);
  assert.deepEqual(run(ask.state, [P]).effects, [{ undo: 7 }]);
  assert.equal(run(ask.state, T(1)).state.mode.kind, "last");
});

test("menu: options, totals, pair, infusion, labels", () => {
  const menu = GENERAL;
  const n = menu.home.length;
  const bl = menu.home[n - 2];
  assert.equal(bl.options[0], 250); assert.equal(bl.options.at(-1), 3250); assert.equal(bl.index, 0); assert.equal(bl.options.length, 61);
  assert.equal(menu.home[n - 3].options[0], 0);
  const fent = menu.home.find((x) => x.id === "drug:fentanyl");
  assert.equal(fent.line_template, "Opioid, Fentanyl {v} mcg");
  assert.deepEqual(fent.options, [25, 50, 75, 100, 150, 200]);
  assert.equal(fent.index, 3);
  assert.equal(menu.home.find((x) => x.id === "drug:neostigmine").body.entries.length, 2);
  assert.deepEqual(doseOptions(0.2).options, [0.05, 0.1, 0.15, 0.2, 0.3, 0.4]);
  const inf = REGIONAL.home.find((x) => x.id === "drug:dexmedetomidine");
  assert.equal(inf.kind, "list");
  assert.deepEqual(inf.children.map((c) => c.label), ["Stop", ...[0.2, 0.4, 0.5, 0.7].map((r) => `Start at ${r} mcg/kg/h`), ...[0.2, 0.4, 0.5, 0.7].map((r) => `Change rate to ${r} mcg/kg/h`)]);
  assert.equal(inf.children[0].body.entry.mode, "stop");
  assert.equal("dose" in inf.children[0].body.entry, false);
  assert.ok(JSON.stringify(menu).length < 60000);
});

test("write golden.json", () => {
  const word = (i) => (i.type === "turn" ? `turn${i.dir > 0 ? "+" : "-"}` : i.type);
  const sequences = GOLDEN.map((g) => ({ name: g.name, menu: g.menu, inputs: g.inputs.map(word), store: { body: g.body, t_offset_min: g.t_offset_min }, ...measure(g.inputs) }));
  const undo = { name: "undo the entry just stored (hold on the Result within 10 s)", menu: "general", inputs: [...[...T(2), P, P].map(word), "hold"], undo: 1, moves: 1, detents: 0, note: "moves and detents count the hold alone; the first inputs store the entry" };
  writeFileSync(new URL("./golden.json", import.meta.url), JSON.stringify({
    v: 2,
    note: "Replay on initial(menus[menu], {tzMin:330}); play the inputs in order; the store effect must carry the body and t_offset_min. moves: a run of turns is one move, each press/hold/tap is one; detents: single turn steps.",
    menus: { general: GENERAL, regional: REGIONAL }, sequences: [...sequences, undo],
  }, null, 1));
});
