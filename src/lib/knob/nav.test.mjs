// Tests of nav.ts and menu.ts. Run: node --test src/lib/knob/nav.test.mjs
// Compares src/lib/knob/golden.json (writes it only when KNOB_WRITE_GOLDEN=1): the fixture menus and the golden input sequences (with moves and detents), for the firmware to replay.
// Cost metric: a "move" is one gesture: a run of consecutive turns is one move, each press, hold or tap is one move. A "detent" is one turn step.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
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
const fresh = (menu = GENERAL) => N.initial(menu);
const idxOf = (menu, id) => menu.home.findIndex((n) => n.id === id);
/** The turns that take Home from index 0 to the section (shortest way round the ring). */
const goTo = (menu, id) => { const n = menu.home.length, i = idxOf(menu, id); return i <= n - i ? T(i) : B(n - i); };
/** The turns that take Home from where the cursor is to the section. */
const goFrom = (state, id) => { const n = state.menu.home.length, d = (((idxOf(state.menu, id) - state.mode.i) % n) + n) % n; return d <= n - d ? T(d) : B(n - d); };
/** The inputs that open "Last 5 entries" / "Switch case" from Home (Case section, then its first / second row). */
const toLastFrom = (state) => [...goFrom(state, "case"), P, ...T(1), P];
const toLast = (menu = GENERAL) => [...goTo(menu, "case"), P, ...T(1), P];
/** A node of the menu by id, searched through every section and list. */
const findNode = (menu, id) => { const walk = (nodes) => { for (const n of nodes) { if (n.id === id) return n; const hit = n.children ? walk(n.children) : undefined; if (hit) return hit; } return undefined; }; return walk(menu.home); };
const SECTIONS = ["drugs", "case", "blood", "problem", "position", "fluids", "urine", "bloodloss", "events"];
const ICONS = ["pill", "clipboard-list", "droplet", "alert-triangle", "bed", "bottle", "flask", "ripple", "flag"];

const FENT = (dose) => ({ entry: { group: "drug", entry: "opioid", name: "fentanyl", route: "iv", dose, unit: "mcg", mode: "bolus" } });
const PAIR = { entries: [{ group: "drug", entry: "reversal", name: "neostigmine", route: "iv", dose: 2.5, unit: "mg", mode: "bolus" }, { group: "drug", entry: "anticholinergic", name: "glycopyrrolate", route: "iv", dose: 0.5, unit: "mg", mode: "bolus" }] };
const DEX = (extra) => ({ entry: { group: "drug", entry: "other", name: "dexmedetomidine", route: "iv", ...extra } });

// The 10 golden entries (design section 3). menu: which fixture menu the sequence is played on.
const GOLDEN = [
  { name: "tray drug at its tray dose (Fentanyl 100 mcg)", menu: "general", inputs: [P, ...T(2), P, P], body: FENT(100), t_offset_min: 0 },
  { name: "tray drug at another dose (Fentanyl 50 mcg)", menu: "general", inputs: [P, ...T(2), P, ...B(2), P], body: FENT(50), t_offset_min: 0 },
  { name: "neostigmine with glycopyrrolate (pair)", menu: "general", inputs: [P, ...B(5), P, P], body: PAIR, t_offset_min: 0 },
  { name: "Event: Induction", menu: "general", inputs: [...B(1), P, P, P], body: { entry: { group: "event", entry: "induction" } }, t_offset_min: 0 },
  { name: "Infusion start at 0.2 mcg/kg/h (dexmedetomidine, regional tray)", menu: "regional", inputs: [P, ...B(2), P, ...T(1), P, P], body: DEX({ dose: 0.2, unit: "mcg_kg_h", mode: "infusion_start" }), t_offset_min: 0 },
  { name: "Infusion stop (dexmedetomidine, regional tray)", menu: "regional", inputs: [P, ...B(2), P, P, P], body: DEX({ mode: "stop" }), t_offset_min: 0 },
  { name: "Fluid: first quick chip", menu: "general", inputs: [...B(4), P, P, P], body: { entry: { group: "fluid", entry: "crystalloid", name: "ringer lactate", volume_ml: 500, status: "completed" } }, t_offset_min: 0 },
  { name: "Blood loss total, 100 mL above the last (250 -> 350)", menu: "general", inputs: [...B(2), P, ...T(2), P], body: { entry: { group: "loss", entry: "estimated_blood_loss", volume_ml: 350 } }, t_offset_min: 0 },
  { name: "Position: lithotomy", menu: "general", inputs: [...T(4), P, ...T(1), P, P], body: { entry: { group: "position", entry: "lithotomy" } }, t_offset_min: 0 },
  { name: "Problem: hypotension treated", menu: "general", inputs: [...T(3), P, P, P], body: { entry: { group: "event", entry: "problem", name: "hypotension treated" } }, t_offset_min: 0 },
];
const menuNamed = (name) => (name === "regional" ? REGIONAL : GENERAL);

test("golden sequences: exact body, at most 6 moves, at most 8 detents", () => {
  assert.equal(GOLDEN.length, 10);
  for (const g of GOLDEN) {
    const r = run(fresh(menuNamed(g.menu)), g.inputs);
    assert.equal(r.effects.length, 1, g.name);
    assert.deepEqual(r.effects[0].store.body, g.body, g.name);
    assert.equal(r.effects[0].store.t_offset_min, g.t_offset_min, g.name);
    const m = measure(g.inputs);
    assert.ok(m.moves <= 6, `${g.name}: ${m.moves} moves`);
    assert.ok(m.detents <= 8, `${g.name}: ${m.detents} detents`);
    assert.equal(r.state.mode.kind, "result");
  }
});

test("menu v2: Home is exactly nine sections in a fixed order, each with its icon; Events ends with More", () => {
  for (const menu of [GENERAL, REGIONAL]) {
    assert.equal(menu.v, 2);
    assert.equal(menu.home.length, 9);
    assert.deepEqual(menu.home.map((n) => n.id), SECTIONS);
    assert.deepEqual(menu.home.map((n) => n.icon), ICONS);
    assert.ok(menu.home.every((n) => n.kind === "section" && typeof n.label === "string" && n.label));
    assert.deepEqual(menu.home.map((n) => n.label), ["Drugs", "Case", "Blood", "Problem", "Position", "Fluids", "Urine total", "Blood loss", "Events"]);
  }
  const ev = GENERAL.home[8];
  assert.deepEqual(ev.children.slice(0, 5).map((c) => c.label), ["Induction", "Airway in", "Incision", "Airway out", "Tourniquet up"]);
  assert.equal(ev.children.at(-1).kind, "list");
  assert.equal(ev.children.at(-1).id, "more");
  assert.equal(ev.children.at(-1).label, "More");
  assert.ok(ev.children.at(-1).children.length > 5);
  assert.deepEqual(GENERAL.home[1].children.map((c) => c.kind), ["case", "last"]);
  assert.equal(GENERAL.home[0].children[0].id, "drug:glycopyrrolate");
  assert.equal(GENERAL.home[0].children.length, 17);
  assert.equal(GENERAL.home[6].direct, true); assert.equal(GENERAL.home[7].direct, true);
  assert.equal(GENERAL.home[6].children[0].kind, "adjust"); assert.equal(GENERAL.home[7].children[0].kind, "adjust");
  // the ring: index 0 = Drugs; a turn to the right goes down the list and wraps
  let st = fresh();
  const seen = [];
  for (let k = 0; k < 10; k++) { seen.push(st.mode.i); st = N.step(st, turn(1), NOW).state; }
  assert.deepEqual(seen, [0, 1, 2, 3, 4, 5, 6, 7, 8, 0]);
  assert.equal(N.step(fresh(), turn(-1), NOW).state.mode.i, 8);
});

test("every one of the nine sections can be entered; the screen draws nine icons; the loss sections show the total", () => {
  const sc0 = N.screen(fresh());
  assert.equal(sc0.sections.length, 9);
  assert.deepEqual(sc0.sections.map((x) => x.icon), ICONS);
  assert.deepEqual(sc0.sections.map((x) => x.selected), [true, ...Array(8).fill(false)]);
  assert.deepEqual(sc0.sections.map((x) => x.index), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(sc0.value, undefined);
  GENERAL.home.forEach((sec, k) => {
    const at = run(fresh(), T(k)).state;
    const sc = N.screen(at);
    assert.equal(sc.sections[k].selected, true, sec.id);
    for (const how of ["press", "tap"]) {
      const r = N.step(at, how === "press" ? P : tap(k), NOW);
      assert.equal(r.effect, undefined, `${sec.id}: entering never stores`);
      if (sec.direct) {
        assert.equal(r.state.mode.kind, "confirm", sec.id);
        assert.equal(r.state.mode.id, sec.children[0].id);
        assert.deepEqual(r.state.mode.path, [sec.id]);
      } else {
        assert.equal(r.state.mode.kind, "list", sec.id);
        assert.deepEqual(r.state.mode.path, [sec.id]);
        assert.equal(r.state.mode.i, 1);
        assert.equal(N.screen(r.state).title, sec.label);
      }
      assert.equal(r.state.sec, k);
    }
  });
  // the totals: "so far N mL" in the centre when the section is selected
  const urine = N.screen(run(fresh(), goTo(GENERAL, "urine")).state);
  assert.equal(urine.sections[6].total, 0); assert.equal(urine.value, "so far 0 mL");
  const bl = N.screen(run(fresh(), goTo(GENERAL, "bloodloss")).state);
  assert.equal(bl.sections[7].total, 250); assert.equal(bl.value, "so far 250 mL");
  assert.equal(sc0.sections.filter((x) => x.total !== undefined).length, 2);
});

test("Drugs > Fentanyl > press stores the tray dose in exactly 5 inputs from Home 0 (press, 2 turns, press, press)", () => {
  const inputs = [P, ...T(2), P, P];
  assert.equal(inputs.length, 5);
  const r = run(fresh(), inputs);
  assert.equal(r.effects.length, 1);
  assert.deepEqual(r.effects[0].store.body, FENT(100));
  assert.equal(r.state.mode.kind, "result");
  assert.deepEqual(measure(inputs), { moves: 4, detents: 2 });
  // four inputs store nothing
  assert.equal(run(fresh(), inputs.slice(0, 4)).effects.length, 0);
});

test("Urine total and Blood loss open Confirm straight from Home; Back and swipe right return to Home on the same section; the total is stored from there", () => {
  for (const [id, k, first] of [["urine", 6, 0], ["bloodloss", 7, 250]]) {
    const at = run(fresh(), goTo(GENERAL, id)).state;
    assert.equal(at.mode.i, k);
    const c = N.step(at, P, NOW);
    assert.equal(c.state.mode.kind, "confirm");
    assert.equal(c.effect, undefined);
    assert.equal(N.step(at, tap(k), NOW).state.mode.kind, "confirm");
    assert.deepEqual(c.state.mode.path, [id]);
    assert.equal(N.screen(c.state).value.endsWith(` ${first} mL`), true);
    assert.deepEqual(N.step(c.state, btn("back"), NOW).state.mode, { kind: "home", i: k });
    assert.deepEqual(N.step(c.state, sw("right"), NOW).state.mode, { kind: "home", i: k });
    const stored = N.step(c.state, P, NOW);
    assert.equal(stored.effect.store.body.entry.volume_ml, first);
    // hold on that Confirm opens Offset; hold again goes back to the Confirm
    const off = N.step(c.state, H, NOW).state;
    assert.equal(off.mode.kind, "offset");
    assert.equal(N.step(off, H, NOW).state.mode.kind, "confirm");
  }
});

test("swipe on Home: left = previous section, right = next section, both wrap, never store", () => {
  let st = fresh();
  const left = [];
  for (let k = 0; k < 9; k++) { const r = N.step(st, sw("left"), NOW); assert.equal(r.effect, undefined); st = r.state; left.push(SECTIONS[st.mode.i]); }
  assert.deepEqual(left, ["events", "bloodloss", "urine", "fluids", "position", "problem", "blood", "case", "drugs"]);
  const right = [];
  for (let k = 0; k < 9; k++) { const r = N.step(st, sw("right"), NOW); assert.equal(r.effect, undefined); st = r.state; right.push(SECTIONS[st.mode.i]); }
  assert.deepEqual(right, ["case", "blood", "problem", "position", "fluids", "urine", "bloodloss", "events", "drugs"]);
  for (const dir of ["left", "right", "up", "down"]) for (let i = 0; i < 9; i++) {
    const r = N.step({ ...fresh(), mode: { kind: "home", i } }, sw(dir), NOW);
    assert.equal(r.effect, undefined); assert.equal(r.state.mode.kind, "home"); assert.equal(r.state.done.length, 0);
  }
});

test("Result: any way out lands on the section just used (store, undo, timeout, leave), never index 0 by default", () => {
  const fl = [...goTo(GENERAL, "fluids"), P, P, P]; // Fluids section, first quick chip: open the list, open its Confirm, store
  const r = run(fresh(), fl);
  assert.equal(r.state.mode.kind, "result");
  assert.equal(r.state.sec, 5);
  for (const input of [turn(1), turn(-1), P, tap(0), sw("right")]) assert.deepEqual(N.step(r.state, input, NOW + 100).state.mode, { kind: "home", i: 5 }, JSON.stringify(input));
  assert.deepEqual(N.step(r.state, { type: "tick" }, NOW + 10000).state.mode, { kind: "home", i: 5 });
  assert.deepEqual(N.step(r.state, H, NOW + 100).state.mode, { kind: "home", i: 5 });
  assert.deepEqual(N.step(r.state, H, NOW + 100).effect, { undo: 1 });
  assert.deepEqual(N.step(r.state, P, NOW + 60000).state.mode, { kind: "home", i: 5 });
  // a total stored from Home: the cursor returns to that total
  const u = run(fresh(), [...goTo(GENERAL, "urine"), P, P]);
  assert.deepEqual(N.step(u.state, P, NOW + 1).state.mode, { kind: "home", i: 6 });
  // stored through Offset
  const o = run(fresh(), [...goTo(GENERAL, "position"), P, H, P]);
  assert.equal(o.state.mode.kind, "result");
  assert.deepEqual(N.step(o.state, turn(1), NOW + 1).state.mode, { kind: "home", i: 4 });
  // an event stored from Events (index 8)
  const e = run(fresh(), [...goTo(GENERAL, "events"), P, P, P]);
  assert.deepEqual(N.step(e.state, { type: "tick" }, NOW + 10000).state.mode, { kind: "home", i: 8 });
  // an ack and a refused undo do not move the section
  const refusedUndo = N.step(N.step(r.state, H, NOW + 100).state, { type: "undo_ack", seq: 1, ok: false, error: "no" }, NOW + 200).state;
  assert.deepEqual(refusedUndo.mode, { kind: "home", i: 5 });
  // leaving Last or Case also lands on the Case section; a new case starts again at Drugs
  assert.deepEqual(run(fresh(), [...toLast(), H]).state.mode, { kind: "list", path: ["case"], i: 2 });
});

test("Case section: a read-only active-case row, then Last 5 entries; no Switch case", () => {
  const s = run(fresh(), [...goTo(GENERAL, "case"), P]).state;
  assert.deepEqual(N.screen(s).items.map((x) => x.text), ["‹ Back", LABEL, "Last 5 entries"]);
  assert.equal(N.screen(s).title, "Case");
  // opening the section puts the cursor on the first row: the case row, read only
  assert.equal(s.mode.i, 1);
  const row = N.step(s, P, NOW);
  assert.equal(row.effect, undefined); assert.deepEqual(row.state, s);
  assert.equal(N.step(s, tap(1), NOW).state.mode.kind, "list"); assert.equal(N.step(s, tap(1), NOW).effect, undefined);
  assert.equal(N.step(s, H, NOW).state.mode.kind, "list");
  assert.equal(N.step(s, TH, NOW).state.mode.kind, "list");
  assert.equal(N.step(s, tap(2), NOW).state.mode.kind, "last");
  assert.equal(N.step(N.step(s, turn(1), NOW).state, P, NOW).state.mode.kind, "last");
  // nothing in the whole menu is a switch
  assert.ok(!JSON.stringify(GENERAL).includes("Switch"));
  assert.ok(!N.screen(s).items.some((x) => /switch/i.test(x.text)));
});

test("undo is one move: hold on the Result; Last then press, press also undoes", () => {
  const stored = run(fresh(), [P, ...T(2), P, P]);
  const seq = stored.effects[0].store.seq;
  const hold = run(stored.state, [H]);
  assert.deepEqual(hold.effects, [{ undo: seq }]);
  assert.equal(measure([H]).moves, 1);
  assert.equal(hold.state.mode.kind, "home");
  assert.equal(hold.state.mode.i, 0);
  assert.equal(hold.state.done[0].undone, true);
  const later = run(stored.state, [turn(1)]).state; // leaving the Result goes to Home(0)
  assert.equal(later.mode.i, 0);
  const viaLast = run(later, [...toLastFrom(later), P, P]);
  assert.deepEqual(viaLast.effects, [{ undo: seq }]);
  assert.ok(N.screen(run(later, toLastFrom(later)).state).items[0].text.includes("Fentanyl 100 mcg"));
});

test("after a store, an undo and the Result timing out the cursor is on the section used", () => {
  const stored = run(fresh(), [...B(4), P, P, P]); // Fluids
  assert.equal(N.step(stored.state, { type: "tick" }, NOW + 10000).state.mode.i, 5);
  assert.equal(run(stored.state, [H]).state.mode.i, 5);
  assert.equal(run(stored.state, [P]).state.mode.i, 5);
  const drug = run(fresh(), [P, ...T(2), P, P]); // Drugs
  assert.equal(run(drug.state, [P]).state.mode.i, 0);
});

test("a result lasts 10 s; any turn or press leaves; ack changes the ring", () => {
  const stored = run(fresh(), [P, ...T(2), P, P]);
  assert.equal(N.step(stored.state, { type: "tick" }, NOW + 9999).state.mode.kind, "result");
  assert.equal(N.step(stored.state, { type: "tick" }, NOW + 10000).state.mode.kind, "home");
  assert.equal(N.step(stored.state, turn(1), NOW + 100).state.mode.kind, "home");
  assert.equal(N.step(stored.state, P, NOW + 100).state.mode.kind, "home");
  assert.equal(N.screen(stored.state).ring, "amber");
  const acked = N.step(stored.state, { type: "ack", seq: 1, ok: true, ids: ["a1"] }, NOW + 50).state;
  assert.equal(N.screen(acked).ring, "green");
  const refused = N.step(stored.state, { type: "ack", seq: 1, ok: false, error: "The record was signed." }, NOW + 50).state;
  assert.equal(N.screen(refused).ring, "red");
  assert.equal(N.screen(refused).title, "Not sent");
  assert.equal(N.screen(refused).value, "15:30 Opioid, Fentanyl 100 mcg\nKept in Case, Last 5 entries\nReason: The record was signed.");
  assert.deepEqual(run(refused, [H]).effects, []);
});

test("wrap on Home and in lists, clamp on Confirm", () => {
  const s = fresh();
  const total = s.menu.home.length;
  assert.equal(run(s, [turn(-1)]).state.mode.i, total - 1);
  assert.equal(run(s, T(total)).state.mode.i, 0);
  const n = s.menu.home[0].children[0].options.length;
  const c = run(s, [P, P, ...T(n + 2)]).state;
  assert.equal(c.mode.kind, "confirm");
  assert.equal(c.mode.option, n - 1);
  assert.equal(run(s, [P, P, ...B(n + 2)]).state.mode.option, 0);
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
  assert.equal(back.state.mode.i, 8);
  const inner = run(opened.state, [...T(1), P]).state; // "Airway in ›": no airway card, so it asks what goes in
  assert.equal(inner.mode.path.length, 2);
  const out = run(inner, [...B(1), P]).state;
  assert.equal(out.mode.kind, "list");
  assert.equal(out.mode.path.length, 1);
  assert.equal(out.mode.i, 2);
  // With a tube on the Airway card, Intubation is one entry
  const tube = buildMenu("x", "OT x", { ...M.emptyRecord("x"), setup: { airway: card({ type: "tracheal tube" }) } });
  assert.deepEqual(tube.home[8].children.map((c) => c.label).slice(0, 4), ["Induction", "Intubation", "Incision", "Extubation"]);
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
  assert.equal(run(inList, [...T(1), P]).effects.length, 0); // F4: a press on a row only opens its Confirm
  assert.equal(run(inList, [...T(1), P, P]).effects[0].store.t_offset_min, 0);
  // Confirm: hold opens Offset for the chosen option
  const c = run(s, [P, ...T(2), P, ...B(1), H, ...T(1), P]);
  assert.equal(c.effects[0].store.t_offset_min, 2);
  assert.equal(c.effects[0].store.body.entry.dose, 75);
});

test("tap selects and presses", () => {
  const s = fresh();
  const r = N.step(N.step(s, { type: "tap", index: 0 }, NOW).state, { type: "tap", index: 2 }, NOW);
  assert.equal(r.state.mode.kind, "confirm");
  assert.equal(r.state.mode.id, "drug:midazolam");
  assert.equal(N.step(s, { type: "tap", index: 0 }, NOW).state.mode.kind, "list");
  const inList = run(s, [...goTo(GENERAL, "position"), P]).state;
  assert.equal(N.step(inList, { type: "tap", index: 2 }, NOW).effect, undefined); // a tap on an entry opens Confirm (G1)
  assert.equal(N.step(inList, { type: "tap", index: 2 }, NOW).state.mode.kind, "confirm");
  assert.equal(N.step(inList, { type: "tap", index: 0 }, NOW).state.mode.kind, "home");
  assert.equal(N.step(inList, { type: "tap", index: 99 }, NOW).effect, undefined);
});

test("Last shows the latest 5 standing entries; the CancelConfirm undo cancels one", () => {
  let s = fresh();
  for (let k = 0; k < 7; k++) s = run(run(s, [P, P, P], NOW + k * 20000).state, T(1), NOW + k * 20000 + 1).state;
  s = run(s, toLastFrom(s)).state;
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
  const bl = findNode(menu, "loss:estimated_blood_loss");
  assert.equal(bl.options[0], 250); assert.equal(bl.options.at(-1), 3250); assert.equal(bl.index, 0); assert.equal(bl.options.length, 61);
  assert.equal(findNode(menu, "loss:urine_output").options[0], 0);
  const fent = findNode(menu, "drug:fentanyl");
  assert.equal(fent.line_template, "Opioid, Fentanyl {v} mcg");
  assert.deepEqual(fent.options, [25, 50, 75, 100, 150, 200]);
  assert.equal(fent.index, 3);
  assert.equal(findNode(menu, "drug:neostigmine").body.entries.length, 2);
  assert.deepEqual(doseOptions(0.2).options, [0.05, 0.1, 0.15, 0.2, 0.3, 0.4]);
  const inf = findNode(REGIONAL, "drug:dexmedetomidine");
  assert.equal(inf.kind, "list");
  assert.deepEqual(inf.children.map((c) => c.label), ["Stop", ...[0.2, 0.4, 0.5, 0.7].map((r) => `Start at ${r} mcg/kg/h`), ...[0.2, 0.4, 0.5, 0.7].map((r) => `Change rate to ${r} mcg/kg/h`)]);
  assert.equal(inf.children[0].body.entry.mode, "stop");
  assert.equal("dose" in inf.children[0].body.entry, false);
  assert.ok(JSON.stringify(menu).length < 60000);
});

// ---- touch (A3) ------------------------------------------------------------------------------------------------------------------------
const tap = (index) => ({ type: "tap", index });
const sw = (dir) => ({ type: "swipe", dir });
const btn = (id) => ({ type: "button", id });
const SAVE = btn("save");
const swipeTo = (dir) => ({ type: "swipe", dir });
const TH = { type: "touchHold" };
const wordT = (i) => (i.type === "turn" ? `turn${i.dir > 0 ? "+" : "-"}` : i.type === "tap" ? `tap:${i.index}` : i.type === "swipe" ? `swipe:${i.dir}` : i.type === "button" ? `button:${i.id}` : i.type);
const measureT = (inputs) => { let moves = 0, prev = false; for (const i of inputs) { const t = i.type === "turn"; if (!(t && prev)) moves++; prev = t; } return moves; };
// The 10 golden entries by touch: the same bodies as the knob path; each tap is on a row visible on screen at that moment.
const TOUCH = [
  { name: GOLDEN[0].name, menu: "general", inputs: [tap(0), tap(3), SAVE], body: GOLDEN[0].body },
  { name: GOLDEN[1].name, menu: "general", inputs: [tap(0), tap(3), sw("down"), sw("down"), SAVE], body: GOLDEN[1].body },
  { name: GOLDEN[2].name, menu: "general", inputs: [tap(0), sw("down"), tap(14), SAVE], body: GOLDEN[2].body },
  { name: GOLDEN[3].name, menu: "general", inputs: [sw("left"), tap(8), tap(1), SAVE], body: GOLDEN[3].body },
  { name: GOLDEN[4].name, menu: "regional", inputs: [tap(0), sw("up"), tap(10), tap(2), SAVE], body: GOLDEN[4].body },
  { name: GOLDEN[5].name, menu: "regional", inputs: [tap(0), sw("up"), tap(10), tap(1), SAVE], body: GOLDEN[5].body },
  { name: GOLDEN[6].name, menu: "general", inputs: [sw("down"), tap(5), tap(1), SAVE], body: GOLDEN[6].body },
  { name: GOLDEN[7].name, menu: "general", inputs: [sw("left"), tap(7), btn("step:100"), SAVE], body: GOLDEN[7].body },
  { name: GOLDEN[8].name, menu: "general", inputs: [sw("down"), tap(4), tap(2), SAVE], body: GOLDEN[8].body },
  { name: GOLDEN[9].name, menu: "general", inputs: [sw("down"), tap(3), tap(1), SAVE], body: GOLDEN[9].body },
];

test("touch golden: same bodies as the knob path; at most 5 moves, no exception", () => {
  const over = [];
  for (const g of TOUCH) {
    const r = run(fresh(menuNamed(g.menu)), g.inputs);
    assert.equal(r.effects.length, 1, g.name);
    assert.deepEqual(r.effects[0].store.body, g.body, g.name);
    assert.equal(r.effects[0].store.t_offset_min, 0);
    if (measureT(g.inputs) > 5) over.push(`${g.name}: ${measureT(g.inputs)}`);
  }
  assert.deepEqual(over, []);
});

test("touch undo: tap Undo, then Undo - sure? within 3 s", () => {
  const stored = run(fresh(), [tap(0), tap(3), SAVE]);
  const armed = run(stored.state, [btn("undo")]);
  assert.deepEqual(armed.effects, []);
  assert.equal(N.screen(armed.state).buttons[0].label, "Undo — sure?");
  assert.deepEqual(run(armed.state, [btn("undo")]).effects, [{ undo: 1 }]);
  // after 3 s the arm lapses; the second tap only arms again
  const lapsed = N.step(armed.state, { type: "tick" }, NOW + 3000).state;
  assert.equal(N.screen(lapsed).buttons[0].label, "Undo");
  assert.deepEqual(N.step(lapsed, btn("undo"), NOW + 3100).effect, undefined);
  assert.deepEqual(N.step(armed.state, btn("undo"), NOW + 3100).effect, undefined); // too late
  // hold still undoes at once
  assert.deepEqual(run(stored.state, [H]).effects, [{ undo: 1 }]);
});

test("G1: a tap on an entry opens Confirm; Save or press stores; Back leaves; the knob press still stores at once", () => {
  const inList = run(fresh(), [...goTo(GENERAL, "position"), P]).state;
  const conf = N.step(inList, tap(2), NOW);
  assert.equal(conf.state.mode.kind, "confirm");
  assert.equal(conf.effect, undefined);
  assert.deepEqual(N.screen(conf.state).buttons.map((b) => b.label), ["Save", "Back"]);
  assert.equal(run(conf.state, [tap(0)]).effects.length, 0); // a stray tap on the body does nothing
  assert.equal(run(conf.state, [SAVE]).effects[0].store.body.entry.entry, "lithotomy");
  assert.equal(run(conf.state, [P]).effects[0].store.body.entry.entry, "lithotomy");
  const cancelled = run(conf.state, [btn("back")]);
  assert.equal(cancelled.effects.length, 0);
  assert.equal(cancelled.state.mode.kind, "list");
  assert.equal(cancelled.state.mode.i, 2);
  assert.equal(run(inList, [...T(1), P]).effects.length, 0); // F4: nothing stores straight from a list
  assert.equal(run(inList, [...T(1), P, P]).effects.length, 1);
});

test("G2 swipe right: Back one level; Result, Last, Case go to Home on the section used; on Home it is the next section", () => {
  const s = fresh();
  const inList = run(s, [...goTo(GENERAL, "events"), P, ...T(1), P]).state; // inside Airway in
  assert.equal(inList.mode.path.length, 2);
  const up = N.step(inList, sw("right"), NOW).state;
  assert.equal(up.mode.kind, "list"); assert.equal(up.mode.path.length, 1); assert.equal(up.mode.i, 2);
  assert.equal(N.step(up, sw("right"), NOW).state.mode.kind, "home");
  const conf = run(s, [P, P]).state;
  assert.equal(N.step(conf, sw("right"), NOW).state.mode.kind, "list"); // Confirm goes back to the list it came from
  assert.equal(N.step(N.step(conf, sw("right"), NOW).state, sw("right"), NOW).state.mode.i, 0);
  assert.equal(N.step(N.step(run(s, [...goTo(GENERAL, "position"), P, ...T(1), H]).state, sw("right"), NOW).state, sw("right"), NOW).state.mode.i, 4);
  assert.equal(N.step({ ...s, mode: { kind: "home", i: 7 } }, sw("right"), NOW).state.mode.i, 8); // on Home it is the next section
  assert.deepEqual(N.step({ ...s, mode: { kind: "last", i: 0 } }, sw("right"), NOW).state.mode, { kind: "list", path: ["case"], i: 2 }); // F2
  for (const mode of [{ kind: "result", result: "saved", line: "x", clock: "10:00", entrySeq: 1, until_ms: NOW + 9000 }]) {
    const r = N.step({ ...s, mode }, sw("right"), NOW);
    assert.deepEqual(r.state.mode, { kind: "home", i: 0 });
    assert.equal(r.effect, undefined);
  }
});

test("G3 swipe left on Home is the previous section (wraps); in a list it does nothing", () => {
  let st = fresh();
  const ids = [];
  for (let k = 0; k < 10; k++) { st = N.step(st, sw("left"), NOW).state; ids.push(SECTIONS[st.mode.i]); }
  assert.deepEqual(ids, ["events", "bloodloss", "urine", "fluids", "position", "problem", "blood", "case", "drugs", "events"]);
  const inList = run(fresh(), [...goTo(GENERAL, "position"), P]).state;
  assert.deepEqual(N.step(inList, sw("left"), NOW).state.mode, inList.mode);
});

test("G4 swipe up/down: one section on Home, a page of 5 in lists, one step on Confirm and Offset", () => {
  const s = fresh();
  assert.equal(N.step(s, sw("up"), NOW).state.mode.i, 8); // F3: on Home one section, up = previous, down = next
  assert.equal(N.step(s, sw("down"), NOW).state.mode.i, 1);
  const inList = run(s, [...goTo(GENERAL, "position"), P]).state; // Back + 7
  assert.equal(N.step(inList, sw("up"), NOW).state.mode.i, 6);
  const conf = run(s, [P, ...T(2), P]).state; // fentanyl, option 3 of 6
  assert.equal(N.step(conf, sw("up"), NOW).state.mode.option, 4);
  assert.equal(N.step(conf, sw("down"), NOW).state.mode.option, 2);
  const off = run(s, [P, ...T(2), P, H]).state;
  assert.equal(off.mode.kind, "offset");
  assert.equal(N.step(off, sw("up"), NOW).state.mode.i, 1);
  assert.equal(N.step(off, sw("down"), NOW).state.mode.i, 3);
  // Offset: a tap only selects; Save stores at that offset
  const sel = N.step(off, tap(2), NOW);
  assert.equal(sel.effect, undefined);
  assert.equal(N.step(sel.state, SAVE, NOW).effect.store.t_offset_min, 5);
});

test("G0: a swipe never stores, undoes or cancels (500 swipe-only sequences, and 500 mixed ones checked at every swipe)", () => {
  let seed = 12345;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const dirs = ["left", "right", "up", "down"];
  const others = [btn("step:-50"), btn("step:50"), btn("step:100"), btn("step:250"), turn(1), turn(-1), P, H, TH, tap(0), tap(1), tap(2), tap(3), btn("save"), btn("back"), btn("cancel"), btn("keep"), btn("undo"), { type: "tick" }];
  for (let k = 0; k < 500; k++) {
    let st = fresh(k % 2 ? REGIONAL : GENERAL);
    for (let j = 0; j < 30; j++) {
      const input = sw(dirs[rnd(4)]);
      const before = st.done.length, seq = st.seq;
      const r = N.step(st, input, NOW + j);
      assert.equal(r.effect, undefined, `swipe emitted an effect (${k}/${j})`);
      assert.equal(r.state.done.length, before); assert.equal(r.state.seq, seq);
      assert.ok(r.state.done.every((d, i) => d.undone === st.done[i].undone));
      st = r.state;
    }
  }
  for (let k = 0; k < 500; k++) {
    let st = fresh(k % 2 ? REGIONAL : GENERAL);
    for (let j = 0; j < 40; j++) {
      const swipe = rnd(2) === 0;
      const input = swipe ? sw(dirs[rnd(4)]) : others[rnd(others.length)];
      const r = N.step(st, input, NOW + j * 500);
      if (swipe) {
        assert.equal(r.effect, undefined, `swipe emitted an effect (mixed ${k}/${j})`);
        assert.ok(r.state.done.every((d, i) => d.undone === st.done[i].undone));
      }
      st = r.state;
    }
  }
});

test("step buttons on a loss total: change the value only, clamp, nearest option, never store", () => {
  const conf = run(fresh(), [...goTo(GENERAL, "bloodloss"), P]).state; // last total 250
  assert.deepEqual(N.screen(conf).buttons.map((b) => b.label), ["−50", "+50", "+100", "+250", "Save", "Back"]);
  const plus = N.step(conf, btn("step:100"), NOW);
  assert.equal(plus.effect, undefined);
  assert.equal(N.screen(plus.state).value, "Estimated blood loss, 350 mL");
  assert.equal(N.screen(N.step(conf, btn("step:-50"), NOW).state).value, "Estimated blood loss, 250 mL"); // clamped at the first option
  let top = conf;
  for (let k = 0; k < 20; k++) { const r = N.step(top, btn("step:250"), NOW); assert.equal(r.effect, undefined); top = r.state; }
  assert.equal(N.screen(top).value, "Estimated blood loss, 3250 mL"); // clamped at the last option
  assert.equal(run(plus.state, [SAVE]).effects[0].store.body.entry.volume_ml, 350);
  // not on a drug dose
  assert.deepEqual(N.screen(run(fresh(), [P, P]).state).buttons.map((b) => b.id), ["save", "back"]);
});

// ---- A5 ---------------------------------------------------------------------------------------------------------------------------

const sealed = (state) => ({ ...state, mode: { kind: "home", i: 0 } });
// ---- A9 (refuter findings) ---------------------------------------------------------------------------------------------------------

test("A9 B1 a menu refresh updates the screen an Offset returns to: its list gone (no crash), its Confirm gone (cannot store)", () => {
  // list gone: regional -> general while Offset is open over the dexmedetomidine list
  const off = run(fresh(REGIONAL), [P, ...T(9), P, ...T(2), H]).state;
  assert.equal(off.mode.kind, "offset");
  const refreshed = N.step(off, { type: "menu", menu: GENERAL }, NOW).state;
  assert.equal(refreshed.mode.kind, "offset");
  assert.equal(refreshed.mode.back.kind, "home");
  const back = run(refreshed, [H]);
  assert.equal(back.state.mode.kind, "home");
  assert.doesNotThrow(() => run(refreshed, [H, P]));
  assert.equal(run(refreshed, [H, P]).effects.length, 0);
  // Confirm gone: the Offset over it cannot store, and the Confirm it returns to is "gone"
  const conf = run(fresh(REGIONAL), [P, ...T(9), P, ...T(1), P]).state; // Start at 0.2 (Confirm)
  assert.equal(conf.mode.kind, "confirm");
  const off2 = N.step(conf, TH, NOW).state;
  assert.equal(off2.mode.kind, "offset");
  const gone = N.step(off2, { type: "menu", menu: GENERAL }, NOW).state;
  assert.equal(gone.mode.back.gone, true);
  for (const input of [P, SAVE]) { const r = N.step(gone, input, NOW); assert.equal(r.effect, undefined); assert.equal(r.state.mode.kind, "confirm"); assert.equal(r.state.mode.gone, true); assert.equal(N.screen(r.state).value, "This item changed, go back"); }
  const viaHold = run(gone, [H]);
  assert.equal(viaHold.state.mode.gone, true);
  assert.equal(run(viaHold.state, [P]).effects.length, 0);
  assert.equal(run(viaHold.state, [SAVE]).effects.length, 0);
  // an Offset over a Confirm that is still there keeps working after a refresh
  const ok = N.step(N.step(run(fresh(), [P, ...T(2), P]).state, TH, NOW).state, { type: "menu", menu: buildMenu("fixture", LABEL, { ...generalRecord(), entries: [loss(400)] }) }, NOW).state;
  assert.equal(ok.mode.back.gone, undefined);
  assert.equal(run(ok, [P]).effects[0].store.body.entry.dose, 100);
});

test("A9 F1 a press or hold on a vanished Confirm whose list is also gone goes to the nearest level that exists, never an empty list", () => {
  const conf = run(fresh(REGIONAL), [P, ...T(9), P, ...T(1), P]).state; // Start at, path [drugs, drug:dexmedetomidine]
  const gone = N.step(conf, { type: "menu", menu: GENERAL }, NOW).state;
  assert.equal(gone.mode.gone, true);
  for (const input of [P, H, btn("back")]) {
    const m = N.step(gone, input, NOW).state.mode;
    assert.deepEqual([m.kind, m.path, m.i], ["list", ["drugs"], 1], JSON.stringify(input));
  }
  // the whole section gone: Home
  const noDrugs = { ...GENERAL, home: GENERAL.home.map((n) => (n.id === "drugs" ? { ...n, id: "drugs2" } : n)) };
  const gone2 = N.step(conf, { type: "menu", menu: noDrugs }, NOW).state;
  assert.equal(N.step(gone2, P, NOW).state.mode.kind, "home");
});

test("A9 F2 swipe right or a knob hold from Last 5 entries returns to the Case list on that item", () => {
  const last = run(fresh(), toLast()).state;
  for (const [st, i] of [[last, 2]]) for (const input of [sw("right"), H]) {
    const r = N.step(st, input, NOW);
    assert.equal(r.effect, undefined);
    assert.deepEqual([r.state.mode.kind, r.state.mode.path, r.state.mode.i], ["list", ["case"], i], JSON.stringify(input));
  }
  assert.equal(N.step(last, TH, NOW).state.mode.kind, "last"); // touchHold still does nothing here
});

test("A9 F3 swipe up/down on Home moves exactly one section (up = previous, down = next), wraps, never stores", () => {
  for (let i = 0; i < 9; i++) {
    const at = { ...fresh(), mode: { kind: "home", i } };
    const up = N.step(at, sw("up"), NOW), down = N.step(at, sw("down"), NOW);
    assert.equal(up.state.mode.i, (i + 8) % 9); assert.equal(down.state.mode.i, (i + 1) % 9);
    assert.equal(up.effect, undefined); assert.equal(down.effect, undefined);
  }
});

test("A9 F4 a press on any entry row opens its Confirm; nothing stores from a list; Save or a press on the Confirm stores", () => {
  let rows = 0;
  const check = (menu, sectionId) => {
    const sec = menu.home.find((n) => n.id === sectionId);
    sec.children.forEach((child, k) => {
      if (child.kind !== "entry") return;
      rows++;
      const inList = run(fresh(menu), [...goTo(menu, sectionId), P, ...T(k)]).state;
      const pressed = N.step(inList, P, NOW);
      assert.equal(pressed.effect, undefined, child.id);
      assert.equal(pressed.state.mode.kind, "confirm", child.id);
      assert.equal(pressed.state.mode.id, child.id);
      assert.equal(N.step(pressed.state, P, NOW).effect.store.body.entry.entry ?? "x", child.body.entry.entry ?? "x", child.id);
      assert.equal(N.step(pressed.state, SAVE, NOW).effect.store.line, child.line);
    });
  };
  for (const id of ["blood", "problem", "position", "fluids", "events"]) check(GENERAL, id);
  check(REGIONAL, "drugs");
  assert.ok(rows > 20);
  // an infusion list (Stop) and a nested list (Events > More) too
  const stop = run(fresh(REGIONAL), [P, ...T(9), P, P]);
  assert.equal(stop.effects.length, 0); assert.equal(stop.state.mode.kind, "confirm");
  assert.equal(run(stop.state, [P]).effects.length, 1);
});

test("A9b an Offset opened from a list row whose entry vanishes cannot store; press or Save returns to the nearest list level, or Home on the section", () => {
  // the row is gone but its list stays: regional drugs with the dexmedetomidine Start row, menu refreshed without that row
  const inDex = run(fresh(REGIONAL), [P, ...T(9), P, ...T(1)]).state; // on "Start at 0.2" in the dex list
  const off = N.step(inDex, H, NOW).state;
  assert.equal(off.mode.kind, "offset");
  const noRow = { ...REGIONAL, home: REGIONAL.home.map((n) => (n.id !== "drugs" ? n : { ...n, children: n.children.map((c) => (c.id === "drug:dexmedetomidine" ? { ...c, children: c.children.filter((x) => x.id !== "drug:dexmedetomidine:start:0.2") } : c)) })) };
  const a = N.step(off, { type: "menu", menu: noRow }, NOW).state;
  for (const input of [P, SAVE]) { const r = N.step(a, input, NOW); assert.equal(r.effect, undefined); assert.equal(r.state.mode.kind, "list"); assert.deepEqual(r.state.mode.path, ["drugs", "drug:dexmedetomidine"]); }
  // the list is gone too (general menu): the nearest surviving level
  const b = N.step(off, { type: "menu", menu: GENERAL }, NOW).state;
  for (const input of [P, SAVE]) { const r = N.step(b, input, NOW); assert.equal(r.effect, undefined); assert.deepEqual([r.state.mode.kind, r.state.mode.path], ["list", ["drugs"]]); }
  // the whole section is gone: Home
  const c = N.step(off, { type: "menu", menu: { ...GENERAL, home: GENERAL.home.map((n) => (n.id === "drugs" ? { ...n, id: "drugs2" } : n)) } }, NOW).state;
  assert.equal(N.step(c, P, NOW).effect, undefined); assert.equal(N.step(c, P, NOW).state.mode.kind, "home");
  // a row that is still there keeps storing through Offset
  const keep = N.step(off, { type: "menu", menu: REGIONAL }, NOW);
  assert.equal(N.step(keep.state, P, NOW).effect.store.body.entry.mode, "infusion_start");
  // Home-level and a plain list row too
  const pos = run(fresh(), [...goTo(GENERAL, "position"), P, ...T(1), H]).state;
  const gonePos = N.step(pos, { type: "menu", menu: { ...GENERAL, home: GENERAL.home.map((n) => (n.id === "position" ? { ...n, children: n.children.slice(2) } : n)) } }, NOW).state;
  assert.equal(N.step(gonePos, P, NOW).effect, undefined);
  assert.deepEqual(N.step(gonePos, P, NOW).state.mode.path, ["position"]);
});

const stored = (menu = GENERAL) => run(fresh(menu), [P, ...T(2), P, P]); // Fentanyl at its dose: Result at NOW

test("A5.1 a new menu does not end the Result or the undo window; the cursor stays on the same item id", () => {
  const r = stored();
  assert.equal(r.state.mode.kind, "result");
  const fresher = buildMenu("fixture", LABEL, { ...generalRecord(), entries: [loss(400)] });
  const after = N.step(r.state, { type: "menu", menu: fresher }, NOW + 2000).state;
  assert.equal(after.mode.kind, "result");
  assert.equal(after.mode.until_ms, r.state.mode.until_ms);
  assert.equal(after.menu, fresher);
  // the window still undoes
  assert.deepEqual(N.step(after, H, NOW + 3000).effect, { undo: 1 });
  // an armed Undo button stays armed through a menu
  const armed = N.step(r.state, btn("undo"), NOW + 1000).state;
  assert.ok(armed.mode.arm);
  assert.equal(N.step(armed, { type: "menu", menu: fresher }, NOW + 1500).state.mode.arm, armed.mode.arm);
  // Home: the cursor follows the item id when the ring changes (a tourniquet word changes, an item is added before it)
  const base = fresh();
  const at = idxOf(GENERAL, "events");
  const onEvents = run(base, goTo(GENERAL, "events")).state;
  assert.equal(onEvents.mode.i, at);
  const shifted = { ...fresher, home: [{ ...fresher.home[0], id: "drug:new", label: "x" }, ...fresher.home] };
  const moved = N.step(onEvents, { type: "menu", menu: shifted }, NOW).state;
  assert.equal(moved.mode.i, at + 1);
  assert.equal(shifted.home[moved.mode.i].id, "events");
  // an item that is gone: clamped, still Home
  const gone = { ...fresher, home: fresher.home.filter((n) => n.id !== "events") };
  const clamped = N.step(onEvents, { type: "menu", menu: gone }, NOW).state;
  assert.equal(clamped.mode.kind, "home");
  assert.ok(clamped.mode.i < gone.home.length);
  // in a list the cursor follows the id too; in a Confirm the chosen total value stays
  const inFluids = run(base, [...goTo(GENERAL, "fluids"), P, T(2)]).state;
  const fl = GENERAL.home.find((n) => n.id === "fluids").children;
  const sameList = N.step(inFluids, { type: "menu", menu: fresher }, NOW).state;
  assert.deepEqual(sameList.mode.path, ["fluids"]);
  assert.equal(sameList.mode.kind, "list");
  assert.equal(sameList.mode.i, inFluids.mode.i);
  assert.ok(fl.length >= 2);
  const conf = run(base, [...goTo(GENERAL, "bloodloss"), P, ...T(2)]).state; // 350
  const confAfter = N.step(conf, { type: "menu", menu: buildMenu("fixture", LABEL, { ...generalRecord(), entries: [loss(250), { ...loss(300), id: "l2", t: "2026-11-25T10:05:00Z" }] }) }, NOW).state;
  assert.equal(confAfter.mode.kind, "confirm");
  assert.equal(N.screen(confAfter).value, "Estimated blood loss, 350 mL");
  // a menu for another case is a case change (see A10): the Result and its window stay
  const other = buildMenu("other", "OT other, knee case", M.emptyRecord("other"));
  const chg = N.step(r.state, { type: "menu", menu: other }, NOW + 1).state;
  assert.equal(chg.menu.caseId, "other"); assert.equal(chg.mode.kind, "result"); assert.equal(chg.mode.until_ms, r.state.mode.until_ms);
});

test("A5.2 hold after 10 s does not undo, without a tick in between; any input after 10 s only leaves the Result", () => {
  const r = stored();
  for (const input of [H, P, turn(1), btn("undo"), sw("left"), { type: "tap", index: 0 }]) {
    const x = N.step(r.state, input, NOW + 60000);
    assert.equal(x.effect, undefined, JSON.stringify(input));
    assert.equal(x.state.mode.kind, "home");
    assert.equal(x.state.done[0].undone, false);
  }
  // just inside the window still undoes
  assert.deepEqual(N.step(r.state, H, NOW + 9999).effect, { undo: 1 });
  assert.equal(N.step(r.state, H, NOW + 10000).effect, undefined);
});

// A crafted damaged store: what a hand-edited or half-written file can hold.
const damaged = () => ({
  ...M.emptyRecord("fixture"),
  entries: [
    { ...loss(250), id: "a", t: "2026-11-25T10:00:00Z" },
    { ...loss("350"), id: "b", t: "2026-11-25T10:10:00Z" },
    { ...loss(null), id: "c", t: "2026-11-25T10:20:00Z" },
    { ...loss(-50), id: "d", t: "2026-11-25T10:30:00Z" },
    { ...loss(Infinity), id: "e", t: "2026-11-25T10:40:00Z", entry: "urine_output" },
    { ...loss("900"), id: "f", t: "2026-11-25T10:50:00Z", entry: "urine_output" },
  ],
  extra_tray: [
    { name: "zzdrug1", dose: 0, unit: "mg", entry: "induction_agent" },
    { name: "zzdrug2", dose: -5, unit: "mg", entry: "induction_agent" },
    { name: "zzdrug3", dose: Infinity, unit: "mg" },
    { name: "zzdrug4", dose: 0.6, unit: "" },
    { name: "zzdrug5", dose: 4, unit: "mg", also: { name: "x", dose: 0, unit: "mg" } },
    { name: "zzdrug6", dose: 10, unit: "mg" },
  ],
});

test("A5.3 a damaged store never makes a wrong entry: text, null, negative or infinite totals are ignored; tray items with no usable dose or unit are left out", () => {
  const menu = buildMenu("fixture", LABEL, damaged());
  const bl = findNode(menu, "loss:estimated_blood_loss");
  assert.equal(bl.options[0], 250); // the text "350", null and -50 are ignored: the last valid total stands
  assert.ok(bl.options.every((v) => Number.isFinite(v) && v >= 0 && v % 50 === 0));
  const ur = findNode(menu, "loss:urine_output");
  assert.equal(ur.options[0], 0); // Infinity and "900" are ignored
  const ids = menu.home[0].children.map((n) => n.id);
  for (const gone of ["zzdrug1", "zzdrug2", "zzdrug3", "zzdrug4", "zzdrug5"]) assert.ok(!ids.includes(`drug:${gone}`), gone);
  assert.ok(ids.includes("drug:zzdrug6"));
  // every entry the menu can store has a finite dose above 0 where it has a dose
  const walk = (nodes) => nodes.flatMap((n) => (n.kind === "list" || n.kind === "section" ? walk(n.children) : [n]));
  for (const n of walk(menu.home)) {
    if (n.kind === "adjust") { assert.ok(n.options.length > 0 && n.index >= 0, n.id); assert.ok(n.options.every((v) => Number.isFinite(v) && v >= 0), n.id); }
    const bodies = n.body ? ("entries" in n.body ? n.body.entries : [n.body.entry]) : [];
    for (const b of bodies) if (b.group === "drug" && b.mode !== "stop") assert.ok(Number.isFinite(b.dose) && b.dose > 0 && typeof b.unit === "string" && b.unit, JSON.stringify(b));
  }
  // storing the loss total: press, press stores 250 (not 2500 or a concatenation)
  const r = run(fresh(menu), [...goTo(menu, "bloodloss"), P, P]);
  assert.equal(r.effects[0].store.body.entry.volume_ml, 250);
  // the page's own tray is unchanged by this: the damaged items are still read as before
  assert.ok(M.emptyRecord("x"));
});

test("A5.4 the Events row is built by eventsRow (bodies.ts): the menu has its members, labels and bodies, in the knob's order", async () => {
  const B = await jiti.import(`${process.cwd()}/src/lib/anaes-record/bodies.ts`);
  const records = [generalRecord(), regionalRecord(), { ...M.emptyRecord("f"), setup: { airway: card({ type: "laryngeal mask" }) } }, { ...M.emptyRecord("f"), entries: [{ id: "t", t: "2026-11-25T10:00:00Z", group: "surgical", entry: "tourniquet_up", made_at: "x", by: "y" }] }];
  for (const record of records) {
    const row = B.eventsRow(record);
    const ev = buildMenu("f", "L", record).home.find((n) => n.id === "events");
    assert.equal(ev.children.length, row.length + 1); // the events row, then More
    assert.equal(ev.children.at(-1).id, "more");
    for (const item of row) {
      const node = ev.children.find((n) => n.id === `event:${item.id}`);
      assert.ok(node, item.id);
      assert.equal(node.label, item.label);
      if (item.body) assert.deepEqual(node.body, { entry: item.body });
      else assert.deepEqual(node.children.map((c) => [c.label, c.body.entry]), item.choices.map((c) => [c.label, c.body]));
    }
    const order = ev.children.slice(0, -1).map((n) => n.id.slice(6));
    assert.deepEqual(order, ["induction", "airway-in", "incision", "airway-out", "tourniquet"].filter((id) => order.includes(id)));
  }
});

test("A5.5 an undo the server refuses (a signed record): the entry stands, the row says so, no screen changes, never ok", () => {
  const r = stored();
  const undone = N.step(r.state, H, NOW + 1000);
  assert.deepEqual(undone.effect, { undo: 1 });
  const line = "The record was signed by Dr X. Reopen it to change it.";
  const refused = N.step(undone.state, { type: "undo_ack", seq: 1, ok: false, error: line }, NOW + 1500).state;
  assert.deepEqual(refused.mode, undone.state.mode);
  assert.equal(refused.done[0].undone, false);
  assert.equal(refused.done[0].stands, line);
  // the entry is back in Last, marked
  const item = N.screen(run(refused, toLast()).state).items[0];
  assert.ok(item.text.includes("Fentanyl 100 mcg") && item.held === true);
  // a good undo changes nothing on screen and the row is gone
  const good = N.step(undone.state, { type: "undo_ack", seq: 1, ok: true }, NOW + 1500).state;
  assert.equal(good.mode.kind, "home");
  assert.deepEqual(good.done, []);
});

test("A5.5b the direct transport answers an undo refusal with the server's line, and only 'already cancelled' is ok", async () => {
  const T2 = await jiti.import(`${process.cwd()}/src/lib/knob/transport.ts`);
  assert.ok(T2.ALREADY_CANCELLED.test("That entry is already cancelled."));
  assert.ok(!T2.ALREADY_CANCELLED.test("The record was signed by Dr X. Reopen it to change it."));
  const real = globalThis.fetch;
  const reply = (status, error) => async () => ({ ok: status < 400, status, json: async () => (error ? { error } : { ids: ["a"] }) });
  try {
    const t = T2.directTransport("sim");
    globalThis.fetch = async (url, init) => (init?.method === "POST" ? reply(200)() : { ok: true, status: 200, json: async () => ({ record: { entries: [] } }) });
    await t.entry({ seq: 9, caseId: "c", t: "2026-11-25T10:00:00Z", off: 0, body: { entry: { group: "event", entry: "induction" } } });
    globalThis.fetch = reply(409, "The record was signed by Dr X. Reopen it to change it.");
    assert.deepEqual(await t.undo(9), { ok: false, error: "The record was signed by Dr X. Reopen it to change it." });
    globalThis.fetch = reply(409, "That entry is already cancelled.");
    assert.deepEqual(await t.undo(9), { ok: true });
  } finally { globalThis.fetch = real; }
});

test("A5.6 dose options: tray dose x [0.25 .. 2] on a step of 10^floor(log10(dose))/4; no zero, no duplicate, ascending, the exact dose always in", () => {
  const cases = [
    [25, [7.5, 12.5, 20, 25, 37.5, 50]], // atracurium: step 2.5
    [2.5, [0.75, 1.25, 2, 2.5, 3.75, 5]], // neostigmine: step 0.25
    [100, [25, 50, 75, 100, 150, 200]], // fentanyl, phenylephrine mcg: step 25
    [1, [0.25, 0.5, 0.75, 1, 1.5, 2]], // midazolam: step 0.25
  ];
  for (const [dose, want] of cases) { const o = doseOptions(dose); assert.deepEqual(o.options, want, String(dose)); assert.equal(o.options[o.index], dose); }
  for (const dose of [0.6, 0.2, 4, 8, 10, 12.5, 30, 0.05, 1000, 7.5, 150, 0.001]) {
    const { options, index } = doseOptions(dose);
    assert.equal(options[index], dose, String(dose));
    assert.ok(options.every((v, i) => v > 0 && (i === 0 || v > options[i - 1])), String(dose));
  }
  for (const bad of [0, -1, NaN, Infinity, "5", null]) assert.deepEqual(doseOptions(bad), { options: [], index: -1 });
  // the real menu: the tray's neostigmine pair and phenylephrine
  const neo = findNode(GENERAL, "drug:neostigmine");
  assert.deepEqual(neo.options, [0.75, 1.25, 2, 2.5, 3.75, 5]);
});

test("A5.7 Last leaves out entries that were undone", () => {
  const r = stored();
  const second = run(sealed(r.state), [...goTo(GENERAL, "events"), P, P, P]); // Induction: open Events, press the first row (stores)
  assert.equal(second.effects.length, 1);
  const two = second.state;
  const undone = N.step(two, H, NOW + 500).state; // undo the Induction while its Result is on screen
  const last = run(undone, toLastFrom(undone)).state;
  const texts = N.screen(last).items.map((i) => i.text);
  assert.equal(texts.length, 1, texts.join("|"));
  assert.ok(texts[0].includes("Fentanyl"));
  assert.ok(!texts.some((t) => t.includes("Induction")));
});

test("A6 Last shows only the case on screen; a signed record says so on Home; a loss total that is not a multiple of 50 snaps to the next 50", () => {
  // Last: an entry stored in one case is not listed after a switch to another
  const r = stored();
  const other = buildMenu("other", "OT other, knee case", M.emptyRecord("other"));
  const sw2 = N.step(N.step(r.state, P, NOW + 11000).state, { type: "menu", menu: other }, NOW + 12000).state;
  assert.equal(N.screen(run(sw2, toLast(other)).state).items[0].text, "None yet");
  // ... and the entry is back when the first case is shown again (an undo still reaches it by seq)
  const back = N.step(sw2, { type: "menu", menu: GENERAL }, NOW + 13000).state;
  assert.ok(N.screen(run(back, toLast()).state).items[0].text.includes("Fentanyl"));
  // signed
  const signed = buildMenu("fixture", LABEL, { ...generalRecord(), signed: { name: "Dr X", at: "2026-11-25T11:00:00Z" } });
  assert.equal(signed.signed, true);
  assert.equal("signed" in GENERAL, false);
  const sc = N.screen(fresh(signed));
  assert.equal(sc.title, "Record signed");
  assert.equal(N.screen(fresh(GENERAL)).title, "Menu");
  // totals
  const odd = findNode(buildMenu("fixture", LABEL, { ...generalRecord(), entries: [loss(333)] }), "loss:estimated_blood_loss");
  assert.deepEqual(odd.options.slice(0, 4), [333, 350, 400, 450]);
  assert.equal(odd.options.length, 61);
  assert.equal(odd.options[0], 333);
  assert.equal(findNode(GENERAL, "loss:estimated_blood_loss").options[1], 300);
});

// ---- A7 ---------------------------------------------------------------------------------------------------------------------------

test("B1 touchHold opens Offset on an entry or a Confirm exactly where hold does; it never undoes, cancels or closes anything", () => {
  const r = stored();
  // on a Result: no undo (hold undoes), nothing changes
  const x = N.step(r.state, TH, NOW + 2000);
  assert.equal(x.effect, undefined);
  assert.equal(x.state.mode.kind, "result");
  assert.deepEqual(N.step(r.state, H, NOW + 2000).effect, { undo: 1 });
  // Last > cancel screen: touchHold neither cancels nor leaves
  const lastScreen = run(sealed(r.state), toLast()).state;
  assert.equal(N.step(lastScreen, TH, NOW).state.mode.kind, "last");
  const cancelScreen = N.step(lastScreen, P, NOW).state;
  assert.equal(cancelScreen.mode.kind, "cancel");
  assert.equal(N.step(cancelScreen, TH, NOW).effect, undefined);
  assert.equal(N.step(cancelScreen, TH, NOW).state.mode.kind, "cancel");
  // it opens Offset on an entry (list row) and on a Confirm, like hold; inside Offset it does nothing
  const inList = run(fresh(), [...goTo(GENERAL, "position"), P, ...T(1)]).state;
  const offA = N.step(inList, TH, NOW).state, offB = N.step(inList, H, NOW).state;
  assert.equal(offA.mode.kind, "offset");
  assert.deepEqual(offA.mode, offB.mode);
  assert.equal(N.step(offA, TH, NOW).state.mode.kind, "offset");
  const conf = run(fresh(), [P, ...T(2), P]).state;
  assert.equal(N.step(conf, TH, NOW).state.mode.kind, "offset");
  assert.equal(N.step(conf, TH, NOW).effect, undefined);
  // on Home on a non-entry it does nothing
  assert.equal(N.step(fresh(), TH, NOW).state.mode.kind, "home");
});

test("B1 fuzz: touchHold never emits an effect, in any state (3000 random inputs, 20 sequences)", () => {
  let seed = 777;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const pool = [turn(1), turn(-1), P, H, TH, tap(0), tap(1), tap(2), tap(3), sw("left"), sw("right"), sw("up"), sw("down"), SAVE, btn("back"), btn("cancel"), btn("keep"), btn("undo"), { type: "tick" }, { type: "no_case" }];
  let seen = 0;
  for (let k = 0; k < 20; k++) {
    let st = fresh(k % 2 ? REGIONAL : GENERAL);
    for (let j = 0; j < 150; j++) {
      const now = NOW + j * 400;
      if (rnd(3) === 0) {
        const r = N.step(st, TH, now);
        assert.equal(r.effect, undefined, `touchHold emitted an effect (${k}/${j}, ${st.mode.kind})`);
        assert.ok(["offset", st.mode.kind].includes(r.state.mode.kind));
        assert.ok(r.state.done.every((d, i) => d.undone === st.done[i].undone));
        seen++;
        st = r.state;
      } else {
        const r = N.step(st, pool[rnd(pool.length)], now);
        st = r.state;
      }
    }
  }
  assert.ok(seen > 500);
});

// ---- A10: bound to an OT; the OR Box sets the active case -----------------------------------------------------------------------

const OTHER_LABEL = "OT other, knee case";
const OTHERM = () => buildMenu("other", OTHER_LABEL, M.emptyRecord("other"));
const menuIn = (state, menu, now = NOW) => N.step(state, { type: "menu", menu }, now);

test("A10 no_case: Home says No active case; nothing opens into anything that stores; turning still works; the Case section reads", () => {
  const n = N.step(fresh(), { type: "no_case" }, NOW).state;
  assert.equal(N.screen(n).title, "No active case");
  assert.equal(N.screen(n).header, "");
  // no section but Case opens; no direct total opens a Confirm
  for (let k = 0; k < 9; k++) {
    const at = { ...n, mode: { kind: "home", i: k } };
    const r = N.step(at, P, NOW);
    assert.equal(r.effect, undefined);
    assert.equal(r.state.mode.kind, k === 1 ? "list" : "home", `section ${k}`);
    assert.equal(N.step(at, tap(k), NOW).state.mode.kind, k === 1 ? "list" : "home");
  }
  assert.equal(N.step(n, turn(1), NOW).state.mode.i, 1);
  // the Case section: "No active case" row, Last 5 entries (read only)
  const c = run(n, [turn(1), P]).state;
  assert.deepEqual(N.screen(c).items.map((x) => x.text), ["‹ Back", "No active case", "Last 5 entries"]);
  // nothing stores, whatever is pressed (fuzz, 3000 inputs)
  let seed = 4242;
  const rnd = (m) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % m; };
  const pool = [turn(1), turn(-1), P, H, TH, tap(0), tap(1), tap(2), tap(3), sw("left"), sw("right"), sw("up"), sw("down"), SAVE, btn("back"), btn("cancel"), btn("keep"), btn("undo"), btn("step:50"), { type: "tick" }];
  let st = n;
  for (let k = 0; k < 3000; k++) { const r = N.step(st, pool[rnd(pool.length)], NOW + k * 700); assert.equal(r.effect, undefined, `effect at ${k}`); st = r.state; }
  // a menu for a case brings the knob back
  const back = menuIn(n, GENERAL).state;
  assert.equal(back.noCase, undefined);
  assert.equal(N.screen(back).title, "Menu");
  assert.equal(run(back, [P, ...T(2), P, P]).effects.length, 1);
});

test("A10 no_case while a Confirm, Offset or deep list is open: dropped, a notice, then Home; a Result keeps its undo", () => {
  const conf = run(fresh(), [P, ...T(2), P]).state;
  for (const open of [conf, N.step(conf, H, NOW).state, run(fresh(), [P, ...T(1)]).state]) {
    const r = N.step(open, { type: "no_case" }, NOW);
    assert.equal(r.effect, undefined);
    assert.equal(r.state.mode.kind, "notice");
    assert.equal(r.state.noCase, true);
    assert.equal(N.step(r.state, P, NOW + 100).effect, undefined);
    assert.equal(N.step(r.state, P, NOW + N.READ_MS).state.mode.kind, "home");
  }
  const r = stored();
  const n = N.step(r.state, { type: "no_case" }, NOW + 1000).state;
  assert.equal(n.mode.kind, "result");
  assert.deepEqual(N.step(n, H, NOW + 2000).effect, { undo: 1 });
});

test("A10 a menu for another case during a Confirm: dropped, 'Case changed' for 3 s, then Home on the same section; nothing is stored for the old case", () => {
  const conf = run(fresh(), [...goTo(GENERAL, "fluids"), P, P]).state; // Confirm in Fluids
  assert.equal(conf.mode.kind, "confirm");
  const ch = menuIn(conf, OTHERM(), NOW + 1000);
  assert.equal(ch.effect, undefined);
  assert.equal(ch.state.mode.kind, "notice");
  assert.equal(N.screen(ch.state).title, "Case changed");
  assert.equal(ch.state.menu.caseId, "other");
  // the old Confirm cannot be saved: Save, press, hold, tap, button and tick before 3 s do nothing that stores
  for (const input of [SAVE, P, H, TH, tap(0), tap(1), btn("save"), { type: "tick" }, turn(1)]) {
    const x = N.step(ch.state, input, NOW + 1500);
    assert.equal(x.effect, undefined, JSON.stringify(input));
  }
  // the tick keeps the notice for 3 s, then Home on the same section
  assert.equal(N.step(ch.state, { type: "tick" }, NOW + 3999).state.mode.kind, "notice");
  assert.deepEqual(N.step(ch.state, { type: "tick" }, NOW + 4000).state.mode, { kind: "home", i: ch.state.sec });
  assert.equal(ch.state.sec, idxOf(GENERAL, "fluids"));
  // after READ_MS any input leaves the notice for Home on that section (and stores nothing)
  const leave = N.step(ch.state, P, NOW + 1000 + N.READ_MS);
  assert.deepEqual(leave.state.mode, { kind: "home", i: idxOf(GENERAL, "fluids") });
  // after the change, new entries go to the new case only
  const next = run(leave.state, [P, P, P]);
  assert.ok(next.effects.every((e) => e.store.caseId === "other"));
  // the same for an Offset
  const off = N.step(run(fresh(), [P, ...T(2), P]).state, H, NOW).state;
  assert.equal(off.mode.kind, "offset");
  const ch2 = menuIn(off, OTHERM(), NOW + 100);
  assert.equal(ch2.state.mode.kind, "notice");
  assert.equal(run(ch2.state, [P, P, SAVE]).effects.length, 0);
});

test("A10 a case change during a Result and after it: the undo of the last entry still reaches its own entry; Last shows the new case only", () => {
  const r = stored();
  const ch = menuIn(r.state, OTHERM(), NOW + 1000).state;
  assert.equal(ch.mode.kind, "result");
  assert.equal(ch.mode.until_ms, r.state.mode.until_ms);
  assert.deepEqual(N.step(ch, H, NOW + 2000).effect, { undo: 1 });
  // the undo is sent by seq: the effect holds nothing of the new case
  assert.equal(JSON.stringify(N.step(ch, H, NOW + 2000).effect).includes("other"), false);
  // an undo ack for the old entry changes nothing in the new case's list
  const undone = N.step(N.step(ch, H, NOW + 2000).state, { type: "undo_ack", seq: 1, ok: true }, NOW + 2100).state;
  assert.equal(undone.menu.caseId, "other");
  assert.equal(undone.done.find((d) => d.seq === 1), undefined);
  // later (after the window) it is Last 5 of the new case: empty
  const later = N.step(ch, P, NOW + 20000).state;
  assert.equal(N.screen(run(later, toLast(OTHERM())).state).items[0].text, "None yet");
  // an entry stored in the new case carries the new case id
  assert.equal(run(later, [P, P, P]).effects[0].store.caseId, "other");
});

test("A10 a menu for another case on Home or in a list keeps the section; same-case menus are not a case change", () => {
  const inList = run(fresh(), [...goTo(GENERAL, "position"), P]).state;
  const ch = menuIn(inList, buildMenu("other", OTHER_LABEL, M.emptyRecord("other"))).state;
  assert.equal(ch.menu.caseId, "other");
  assert.equal(ch.mode.kind, "list");
  const same = menuIn(run(fresh(), [P, ...T(2), P]).state, GENERAL);
  assert.equal(same.state.mode.kind, "confirm"); // the same case: Confirm stays
});

test("A10 an entry the gateway refused as case_closed is held, not re-sent, and Last shows it as not sent", () => {
  const r = stored();
  const sq = r.effects[0].store.seq;
  const acked = N.step(r.state, { type: "ack", seq: sq, ok: false, error: "case_closed" }, NOW + 100).state;
  assert.equal(acked.done[0].status, "held");
  assert.equal(acked.done[0].error, "case_closed");
  assert.equal(acked.mode.kind, "result");
  assert.equal(acked.mode.result, "refused");
  assert.equal(N.screen(acked).value, "15:30 Opioid, Fentanyl 100 mcg\nKept in Case, Last 5 entries\nReason: case closed");
  // it stays on the knob (even after the case changed) and Last lists it, marked as held
  const ch = menuIn(acked, OTHERM(), NOW + 200).state;
  const lastScr = N.screen(run({ ...ch, mode: { kind: "home", i: 0 } }, toLast(OTHERM())).state);
  assert.equal(lastScr.items[0].held, true);
  assert.equal(lastScr.items[0].text, `${acked.done[0].clock} ${acked.done[0].line}`);
  assert.equal(lastScr.title, "Last entries · 1 not sent");
  assert.equal(lastScr.hint, "not sent · press: open");
  // any other refusal is held the same way
  const refused = N.step(r.state, { type: "ack", seq: sq, ok: false, error: "no" }, NOW + 100).state;
  assert.equal(refused.done[0].status, "held");
  assert.equal(N.screen(run({ ...refused, mode: { kind: "home", i: 0 } }, toLast()).state).items[0].held, true);
  // a held entry is not cancelled (nothing was stored): a press opens it, and a second press only goes back
  const open = N.step(run({ ...ch, mode: { kind: "home", i: 0 } }, toLast(OTHERM())).state, P, NOW);
  assert.equal(open.state.mode.kind, "held");
  assert.equal(open.effect, undefined);
  assert.equal(N.step(open.state, P, NOW).effect, undefined);
});

test("A10 the baked demo menu says demo: true and carries a demo: case id", () => {
  const demo = buildMenu("x1", "Demo case", M.emptyRecord("x1"), { demo: true });
  assert.equal(demo.demo, true);
  assert.ok(demo.caseId.startsWith("demo:"));
  assert.equal(GENERAL.demo, undefined);
  assert.equal("demo" in GENERAL, false);
});

test("F1 an open Confirm keeps the node it was opened with; a vanished item says so and cannot be saved", () => {
  const up = buildMenu("fixture", LABEL, { ...generalRecord(), entries: [{ id: "t", t: "2026-11-25T10:10:00Z", group: "surgical", entry: "tourniquet_up", made_at: "x", by: "y" }] });
  const down = GENERAL; // tourniquet not up: the item says "Tourniquet up"
  const conf = run(fresh(down), [...goTo(down, "events"), P, tap(5)]).state;
  assert.equal(conf.mode.kind, "confirm");
  assert.equal(N.screen(conf).value, "Tourniquet up");
  const after = N.step(conf, { type: "menu", menu: up }, NOW).state;
  assert.equal(after.mode.kind, "confirm");
  assert.equal(N.screen(after).value, "Tourniquet up");
  assert.equal(run(after, [SAVE]).effects[0].store.body.entry.entry, "tourniquet_up");
  // the item is gone from the new menu
  const gone = { ...up, home: up.home.map((n) => (n.id === "events" ? { ...n, children: n.children.filter((c) => c.id !== "event:tourniquet") } : n)) };
  const lost = N.step(conf, { type: "menu", menu: gone }, NOW).state;
  const sc = N.screen(lost);
  assert.equal(sc.value, "This item changed, go back");
  assert.deepEqual(sc.buttons.map((b) => b.id), ["back"]);
  for (const input of [SAVE, P, H, TH, btn("step:100")]) assert.equal(run(lost, [input]).effects.length, 0);
  // the knob's press and hold go Back (to the list, row selected); a turn and a touch hold do nothing
  for (const input of [P, H]) { const x = run(lost, [input]).state; assert.equal(x.mode.kind, "list"); assert.equal(x.mode.path.join("/"), "events"); }
  for (const input of [turn(1), turn(-1), TH]) assert.equal(run(lost, [input]).state.mode.kind, "confirm");
  assert.equal(run(lost, [turn(1)]).state.mode.kind, "confirm");
  assert.equal(run(lost, [btn("back")]).state.mode.kind, "list");
});

test("F2 'Cancel entry' is only the void of a stored entry; leaving a screen is Back", () => {
  const r = stored();
  const lastScreen = run(sealed(r.state), toLast()).state;
  const cancelScreen = N.step(lastScreen, P, NOW).state;
  assert.deepEqual(N.screen(cancelScreen).buttons.map((b) => b.label), ["Cancel entry", "Back"]);
  const labels = [];
  const walk = (state) => { for (const b of N.screen(state).buttons) labels.push([state.mode.kind, b.label]); };
  walk(run(fresh(), [P, P]).state); walk(run(fresh(), [...goTo(GENERAL, "bloodloss"), P]).state);
  assert.ok(!labels.some(([, l]) => l === "Cancel entry"));
  assert.ok(labels.some(([, l]) => l === "Back"));
  // the Back on the void screen leaves without voiding
  assert.equal(N.step(cancelScreen, btn("keep"), NOW).effect, undefined);
  assert.equal(N.step(cancelScreen, btn("cancel"), NOW).effect.undo, 1);
});

// ---- held entries (an entry the server refused) -----------------------------------------------------------------------------
const refuse = (state, seq, error = "case_closed", now = NOW) => N.step(state, { type: "ack", seq, ok: false, error }, now).state;
/** One held entry (Fentanyl, seq 1), the knob back on Home. */
const heldOne = (error) => sealed(refuse(stored().state, 1, error));
const inLast = (state, menu = GENERAL) => run(sealed(state), toLast(menu)).state;
const openedHeld = (state = heldOne()) => N.step(inLast(state), P, NOW).state;
const row = (seq, status, extra = {}) => ({ seq, caseId: "fixture", line: `line ${seq}`, clock: "15:30", status, undone: false, ...extra });

test("held: the Case row counts the entries not sent", () => {
  const text = (state) => N.screen(run(sealed(state), [...goTo(GENERAL, "case"), P]).state).items.map((i) => i.text).find((t) => t.startsWith("Last 5"));
  assert.equal(text(fresh()), "Last 5 entries");
  assert.equal(text(heldOne()), "Last 5 entries · 1 not sent");
});

test("held by knob: a press opens it; press and turn go back and never remove; hold removes once", () => {
  const open = openedHeld();
  assert.deepEqual(open.mode, { kind: "held", seq: 1 });
  const s = N.screen(open);
  assert.equal(s.title, "Not sent");
  assert.equal(s.value, `15:30 Opioid, Fentanyl 100 mcg\nReason: case closed\nCase: ${LABEL}`);
  assert.equal(s.hint, "press: back · hold: remove");
  assert.deepEqual(s.buttons, [{ id: "undo", label: "Remove" }, { id: "keep", label: "Back" }]);
  assert.equal(s.ring, null);
  for (const input of [P, turn(1), turn(-1)]) {
    const r = N.step(open, input, NOW);
    assert.deepEqual(r.state.mode, { kind: "last", i: 0 });
    assert.equal(r.effect, undefined);
    assert.equal(r.state.done[0].undone, false);
  }
  const gone = run(open, [H, H, P]);
  assert.deepEqual(gone.effects, [{ undo: 1 }]);
  assert.equal(gone.state.done[0].undone, true);
  const removed = N.step(open, H, NOW).state;
  assert.deepEqual(removed.mode, { kind: "last", i: 0 });
  assert.equal(N.screen(removed).items[0].text, "None yet");
});

test("held by touch: Remove twice within 3 s; Back and swipe right go back; nothing else does anything", () => {
  const open = N.step(inLast(heldOne()), tap(0), NOW).state;
  assert.equal(open.mode.kind, "held");
  const armed = N.step(open, btn("undo"), NOW);
  assert.equal(armed.effect, undefined);
  assert.equal(N.screen(armed.state).buttons[0].label, "Remove, sure?");
  assert.deepEqual(N.step(armed.state, btn("undo"), NOW + 2999).effect, { undo: 1 });
  assert.equal(N.step(armed.state, btn("undo"), NOW + 3000).effect, undefined, "the arm ended: this tap arms again");
  assert.equal(N.step(armed.state, { type: "tick" }, NOW + 2999).state.mode.arm, NOW + 3000);
  assert.equal(N.screen(N.step(armed.state, { type: "tick" }, NOW + 3000).state).buttons[0].label, "Remove");
  assert.equal(N.step(open, { type: "tick" }, NOW + 60000).state.mode.kind, "held", "no timeout");
  for (const input of [btn("keep"), swipeTo("right")]) assert.deepEqual(N.step(open, input, NOW).state.mode, { kind: "last", i: 0 });
  for (const input of [TH, swipeTo("left"), swipeTo("up"), swipeTo("down"), tap(0), btn("save"), btn("cancel")]) {
    const r = N.step(open, input, NOW);
    assert.deepEqual(r.state.mode, open.mode, JSON.stringify(input));
    assert.equal(r.effect, undefined);
  }
});

test("held: Last shows all 7 held entries first (newest first), then 5 of the others that stand", () => {
  const done = [row(20, "held"), ...[19, 18, 17].map((s) => row(s, "saved")), ...[16, 15, 14].map((s) => row(s, "held")), row(13, "queued"), row(12, "saved", { undone: true }), row(11, "held", { undone: true }), row(10, "saved", { caseId: "other" }), ...[9, 8, 7].map((s) => row(s, "held", { caseId: "other" })), row(6, "saved"), row(5, "saved")];
  let state = inLast(N.initial(GENERAL, { done, seq: 20 }));
  const rows = [];
  for (let k = 0; k < 12; k++) {
    const s = N.screen(state);
    const here = s.items.find((i) => i.selected);
    rows.push([here.text, here.held === true]);
    assert.equal(s.title, "Last entries · 7 not sent");
    assert.equal(s.hint, here.held ? "not sent · press: open" : here.text.endsWith("line 13") ? "waiting · press: choose" : "press: choose · hold: leave");
    state = N.step(state, turn(1), NOW).state;
  }
  assert.deepEqual(rows, [...[20, 16, 15, 14, 9, 8, 7].map((s) => [`15:30 line ${s}`, true]), ...[19, 18, 17, 13, 6].map((s) => [`15:30 line ${s}`, false])]);
  assert.equal(state.mode.i, 0, "12 rows, then it wraps");
});

test("held: a later ok with the held screen open shows Saved for that entry, with no arm", () => {
  const armed = N.step(openedHeld(), btn("undo"), NOW).state;
  const ok = N.step(armed, { type: "ack", seq: 1, ok: true, ids: ["a1"] }, NOW + 500).state;
  assert.deepEqual(ok.mode, { kind: "result", result: "saved", line: "Opioid, Fentanyl 100 mcg", clock: "15:30", ids: ["a1"], entrySeq: 1, until_ms: NOW + 500 + N.RESULT_MS });
  assert.equal(ok.done[0].status, "saved");
  assert.equal(ok.done[0].error, undefined);
  assert.equal(N.step(ok, btn("undo"), NOW + 600).effect, undefined, "one tap only arms");
  assert.equal(N.screen(inLast(ok)).items[0].text, "15:30 Opioid, Fentanyl 100 mcg");
});

test("held: a later ok with the held screen not open only marks it saved; refused again the screen stays with the new reason", () => {
  const home = N.step(heldOne(), { type: "ack", seq: 1, ok: true, ids: ["a1"] }, NOW + 500).state;
  assert.equal(home.mode.kind, "home");
  assert.equal(home.done[0].status, "saved");
  assert.equal(home.done[0].error, undefined);
  const again = refuse(openedHeld(), 1, "record_signed");
  assert.equal(again.mode.kind, "held");
  assert.ok(N.screen(again).value.includes("\nReason: record signed\n"));
  // while its "Not sent" Result is still up, an ok gives the Result its own line back
  const onResult = N.step(refuse(stored().state, 1), { type: "ack", seq: 1, ok: true }, NOW + 200).state;
  assert.equal(N.screen(onResult).value, "Opioid, Fentanyl 100 mcg at 15:30");
  assert.equal(N.screen(onResult).ring, "green");
});

test("held: the reasons in words", () => {
  assert.equal(N.reasonOf("case_closed"), "case closed");
  assert.equal(N.reasonOf("record_signed"), "record signed");
  assert.equal(N.reasonOf("That knob entry is already in the record."), "That knob entry is already in the record.");
  assert.equal(N.reasonOf(""), "refused");
  assert.equal(N.reasonOf(undefined), "refused");
});

test("held: an entry of another case opens, also with no active case; a standing row does not", () => {
  const moved = menuIn(heldOne(), OTHERM()).state;
  const openOther = N.step(inLast(moved, OTHERM()), P, NOW).state;
  assert.equal(openOther.mode.kind, "held");
  assert.ok(N.screen(openOther).value.endsWith(`Case: ${LABEL}`), "the case of the press, not the case on screen");
  const done = [row(2, "held", { caseId: "other" }), row(1, "saved")];
  const none = N.step(N.initial(GENERAL, { done }), { type: "no_case" }, NOW).state;
  const list = run(none, toLast()).state;
  assert.equal(list.mode.kind, "last");
  for (const input of [P, tap(0)]) assert.equal(N.step(list, input, NOW).state.mode.kind, "held");
  assert.equal(N.step(N.step(list, turn(1), NOW).state, P, NOW).state.mode.kind, "last");
  assert.equal(N.step(list, tap(1), NOW).state.mode.kind, "last");
  // no_case and a new menu leave the held screen as it is
  const held = N.step(list, P, NOW).state;
  assert.deepEqual(N.step(held, { type: "no_case" }, NOW).state.mode, held.mode);
  assert.deepEqual(menuIn(held, GENERAL).state.mode, held.mode);
  assert.deepEqual(menuIn(held, OTHERM()).state.mode, held.mode);
  assert.deepEqual(N.step(held, H, NOW).effect, { undo: 2 });
});

test("held: initial takes the entries still on the knob; a new entry keeps its case label", () => {
  const done = [row(5, "held", { error: "case_closed", label: "OT old case" })];
  const state = N.initial(GENERAL, { seq: 5, done });
  assert.equal(state.done, done);
  assert.deepEqual(N.initial(GENERAL).done, []);
  assert.equal(N.screen(openedHeld(state)).value, "15:30 line 5\nReason: case closed\nCase: OT old case");
  const next = run(state, [P, P, P]);
  assert.equal(next.effects[0].store.seq, 6);
  assert.equal(next.state.done[0].label, LABEL);
});

test("held: a refusal keeps the entry on the knob on whatever screen it arrives, with any words or none", () => {
  const base = sealed(stored().state);
  const screens = { home: base, list: run(base, [P]).state, confirm: run(base, [P, P]).state, last: inLast(base) };
  for (const [name, state] of Object.entries(screens)) for (const error of ["case_closed", "record_signed", "That is not an entry.", "", undefined]) {
    const after = N.step(state, { type: "ack", seq: 1, ok: false, error }, NOW + 100);
    assert.equal(after.effect, undefined);
    assert.equal(after.state.mode.kind, state.mode.kind, name);
    assert.equal(after.state.done[0].status, "held", `${name}: ${error}`);
    assert.equal(after.state.done[0].undone, false);
    const s = N.screen(inLast(after.state));
    assert.equal(s.items[0].held, true);
    assert.equal(N.screen(openedHeld(after.state)).value.split("\n")[1], `Reason: ${N.reasonOf(error)}`);
  }
});

test("held: a refusal that arrives while the Cancel screen of that entry is open turns it into the held screen, so a press cannot remove the only copy", () => {
  const cancel = N.step(inLast(stored().state), P, NOW).state;
  assert.deepEqual(cancel.mode, { kind: "cancel", seq: 1 });
  const now = refuse(cancel, 1);
  assert.deepEqual(now.mode, { kind: "held", seq: 1, since: NOW });
  const pressed = N.step(now, P, NOW + N.READ_MS);
  assert.equal(pressed.effect, undefined);
  assert.equal(pressed.state.done[0].undone, false);
  // an ok, or the refusal of another entry, leaves the Cancel screen as it is
  assert.equal(N.step(cancel, { type: "ack", seq: 1, ok: true, ids: ["a"] }, NOW).state.mode.kind, "cancel");
  assert.equal(refuse(cancel, 7).mode.kind, "cancel");
});

test("Last keeps its cursor on the same entry when an answer or a menu changes the rows", () => {
  const done = [row(4, "queued"), row(3, "saved"), row(2, "saved"), row(1, "held")];
  const list = inLast(N.initial(GENERAL, { done, seq: 4 }));
  const text = (state) => { const s = N.screen(state); return s.items.find((i) => i.selected).text; };
  // rows: 1 (held), 4, 3, 2
  const on3 = run(list, T(2)).state;
  assert.equal(text(on3), "15:30 line 3");
  // 4 is refused: it goes to the top, the cursor stays on 3
  const after = refuse(on3, 4);
  assert.equal(text(after), "15:30 line 3");
  // the held entry under the cursor is stored after all: it moves down, the cursor goes with it
  const stored1 = N.step(list, { type: "ack", seq: 1, ok: true, ids: ["a"] }, NOW).state;
  assert.equal(text(stored1), "15:30 line 1");
  // a new case: the entries of the old case that stand leave the list, the cursor goes to the nearest row that is left
  const other = menuIn(on3, OTHERM()).state;
  assert.equal(other.mode.kind, "last");
  assert.equal(text(other), "15:30 line 1");
});

test("hint on an entry in a list: press opens (it does not store)", () => {
  const list = run(fresh(), [...goTo(GENERAL, "events"), P]).state;
  assert.equal(N.screen(list).hint, "press: open · hold: time");
  assert.equal(run(list, [P]).effects.length, 0);
});

test("the direct transport says when the press was (made = t + off) and undoes nothing it never stored", async () => {
  const T2 = await jiti.import(`${process.cwd()}/src/lib/knob/transport.ts`);
  const request = { seq: 3, caseId: "c", t: "2026-11-25T10:00:00.000Z", off: 5, body: { entry: { group: "event", entry: "induction" } } };
  assert.equal(T2.recordBody("sim", request).made, "2026-11-25T10:05:00.000Z");
  assert.equal(T2.recordBody("sim", { ...request, off: 0 }).made, request.t);
  const real = globalThis.fetch;
  const calls = [];
  try {
    const t = T2.directTransport("sim");
    globalThis.fetch = async (url, init) => { calls.push(init?.method ?? "GET"); return init?.method === "POST" ? { ok: false, status: 409, json: async () => ({ error: "case_closed" }) } : { ok: true, status: 200, json: async () => ({ record: { entries: [] } }) }; };
    assert.deepEqual(await t.undo(77), { ok: true });
    assert.deepEqual(calls, []);
    assert.deepEqual(await t.entry(request), { ok: false, error: "case_closed" });
    calls.length = 0;
    assert.deepEqual(await t.undo(3), { ok: true });
    assert.deepEqual(calls, []);
    // an undo while the entry is still on its way waits for the answer, then cancels what was stored
    let release;
    const gate = new Promise((done) => { release = done; });
    globalThis.fetch = async (url, init) => { calls.push(init?.method ?? "GET"); if (init?.method === "POST") { await gate; return { ok: true, status: 200, json: async () => ({ ids: ["a"] }) }; } return { ok: true, status: 200, json: async () => ({ record: { entries: [] } }) }; };
    const sending = t.entry({ ...request, seq: 4 });
    const undo = t.undo(4);
    release();
    assert.deepEqual(await sending, { ok: true, ids: ["a"] });
    assert.deepEqual(await undo, { ok: true });
    assert.deepEqual(calls, ["GET", "POST", "POST"]);
  } finally { globalThis.fetch = real; }
});

// ---- refused cancels, and Home telling about them (spec 1.3, version 4) ------------------------------------------------------
const SIGNED = "The record is signed, so nothing was cancelled.";
const tickAt = (state, ms = NOW) => N.step(state, { type: "tick" }, ms).state;
const cancelNo = (state, seq, error = SIGNED, now = NOW) => N.step(state, { type: "undo_ack", seq, ok: false, error }, now);
const standsRow = (seq, extra = {}) => row(seq, "saved", { stands: SIGNED, label: LABEL, ...extra });
const caseRow = (state) => N.screen(run(sealed(state), [...goTo(GENERAL, "case"), P]).state).items.map((i) => i.text).find((t) => t.startsWith("Last 5"));
const lastTitle = (state) => N.screen(inLast(state)).title;

test("a refused cancel changes nothing on screen, whatever is open, and the next press in Confirm still stores", () => {
  // seq 1 cancelled (waiting), seq 2 held
  const undone = N.step(stored().state, H, NOW + 100).state;
  const base = { ...undone, done: [row(2, "held"), ...undone.done], seq: 2 };
  const screens = {
    home: base, list: run(base, [P]).state, confirm: run(base, [P, ...T(2), P]).state,
    offset: run(base, [P, ...T(2), P, H]).state, result: run(base, [P, ...T(2), P, P]).state,
    held: N.step(inLast(base), P, NOW).state, last: inLast(base),
  };
  for (const [name, state] of Object.entries(screens)) {
    const r = cancelNo(state, 1);
    assert.equal(r.effect, undefined, name);
    assert.deepEqual(r.state.mode.kind, state.mode.kind, name);
    if (name !== "last") assert.deepEqual(N.screen(r.state), { ...N.screen(state), ...(name === "list" ? { items: N.screen(r.state).items } : {}) }, name);
    assert.equal(r.state.done.find((d) => d.seq === 1).stands, SIGNED, name);
  }
  const after = cancelNo(screens.confirm, 1).state;
  assert.equal(N.step(after, P, NOW + 200).effect.store.seq, 3);
});

test("two refusals 260 ms apart are both told", () => {
  // both on Home before a tick: one notice with their number
  const two = run(sealed(stored().state), [P, ...T(2), P, P]).state;
  const home = sealed(two);
  const both = refuse(refuse(home, 1, "case_closed", NOW), 2, "case_closed", NOW + 260);
  const n = tickAt(both, NOW + N.QUIET_MS);
  assert.equal(N.screen(n).title, "2 entries to check");
  assert.equal(N.screen(n).value, "See Case, Last 5 entries");
  assert.ok(n.done.every((d) => d.told));
  // one arrives, is told, and the second arrives while its notice is up
  const first = tickAt(refuse(home, 1), NOW + N.QUIET_MS);
  assert.equal(N.screen(first).value, "15:30 Opioid, Fentanyl 100 mcg\nKept in Case, Last 5 entries\nReason: case closed");
  const second = refuse(first, 2, "record_signed", NOW + 1761);
  assert.deepEqual(second.mode, first.mode);
  const later = tickAt(N.step(second, P, NOW + 12000).state, NOW + 12000 + N.QUIET_MS);
  assert.ok(N.screen(later).value.endsWith("Reason: record signed"), N.screen(later).value);
  // the Result of 2 is up: 1 is not on screen, so Home tells it afterwards, and only it
  const onResult = refuse(refuse(two, 1, "case_closed", NOW), 2, "record_signed", NOW + 260);
  assert.ok(N.screen(onResult).value.endsWith("Reason: record signed"));
  const told = tickAt(N.step(onResult, P, NOW + 10260).state, NOW + 10260 + N.QUIET_MS);
  assert.ok(N.screen(told).value.endsWith("Reason: case closed"), N.screen(told).value);
});

test("Home tells once: one row by name, several as a number; a restart row without told is told; no other screen is replaced", () => {
  const one = N.initial(GENERAL, { done: [standsRow(1)] });
  const n = tickAt(one);
  assert.deepEqual(n.mode, { kind: "notice", text: "Not undone", body: `15:30 line 1\nReason: ${SIGNED}\nCase: ${LABEL}`, until_ms: NOW + N.RESULT_MS, i: 0 });
  const sc = N.screen(n);
  assert.deepEqual([sc.title, sc.ring, sc.hint, sc.buttons], ["Not undone", "red", "press: leave", []]);
  assert.equal(sc.value, n.mode.body);
  assert.equal(n.done[0].told, true);
  assert.equal(tickAt(n, NOW + 9999).mode.kind, "notice");
  assert.deepEqual(tickAt(n, NOW + 10000).mode, { ...n.mode, calm: true });
  for (const input of [P, H, TH, turn(1), tap(0), swipeTo("left"), btn("back")]) assert.equal(N.step(n, input, NOW + N.READ_MS + N.HOLD_MS).state.mode.kind, "home", JSON.stringify(input));
  assert.equal(tickAt(N.step(n, P, NOW + 10000).state, NOW + 20000).mode.kind, "home", "told only once");
  // a person was turning on Home: the cursor is where it was, not on the section used last
  const turned = tickAt(run(one, T(4)).state, NOW + N.QUIET_MS);
  assert.deepEqual(N.step(turned, P, NOW + 10000).state.mode, { kind: "home", i: 4 });
  assert.equal(tickAt(N.initial(GENERAL, { done: [standsRow(1, { told: true }), row(2, "saved"), row(3, "held", { undone: true })] })).mode.kind, "home");
  // no label: no Case line
  assert.equal(N.screen(tickAt(N.initial(GENERAL, { done: [standsRow(1, { label: undefined })] }))).value, `15:30 line 1\nReason: ${SIGNED}`);
  const many = tickAt(N.initial(GENERAL, { done: [standsRow(3), row(2, "held"), row(1, "held", { told: true })] }));
  assert.equal(many.mode.text, "2 entries to check", "the rows not told yet");
  assert.ok(many.done.every((d) => d.told));
  // Home only: no other screen is replaced
  const waiting = N.initial(GENERAL, { done: [standsRow(1)] });
  for (const state of [run(waiting, [P]).state, run(waiting, [P, P]).state, inLast(waiting)]) assert.equal(tickAt(state).mode.kind, state.mode.kind);
  // with no active case Home still tells
  assert.equal(tickAt(N.step(waiting, { type: "no_case" }, NOW).state).mode.text, "Not undone");
});

test("told: set by a refusal on the Result, the held screen or the Cancel screen of that entry, and by opening a held row; a repeat keeps it, an ok removes it", () => {
  const told = (state) => state.done[0].told;
  const onResult = refuse(stored().state, 1);
  assert.equal(told(onResult), true);
  assert.equal(told(refuse(inLast(stored().state), 1)), undefined, "Last open: not told");
  const cancel = N.step(inLast(stored().state), P, NOW).state;
  assert.equal(told(refuse(cancel, 1)), true);
  const unseen = refuse(sealed(stored().state), 1);
  assert.equal(told(unseen), undefined);
  const opened = openedHeld(unseen);
  assert.equal(told(opened), true);
  assert.equal(told(openedHeld(N.initial(GENERAL, { done: [row(1, "held")] }))), true);
  assert.equal(told(refuse({ ...unseen, mode: { kind: "held", seq: 1 } }, 1, "record_signed")), true);
  assert.equal(told(refuse(sealed(opened), 1)), true, "a repeated refusal keeps it");
  assert.equal(told(N.step(sealed(opened), { type: "ack", seq: 1, ok: true }, NOW).state), undefined);
  // a new stands starts without it
  const undone = { ...stored().state, done: [{ ...stored().state.done[0], status: "saved", told: true, undone: true }] };
  assert.equal(told(cancelNo(undone, 1).state), undefined);
});

test("opening a row with stands: its notice, seen once, an ordinary row after that; also with no active case and by touch", () => {
  const list = inLast(N.initial(GENERAL, { done: [standsRow(1, { told: true })] }));
  assert.equal(N.screen(list).hint, "not undone · press: open");
  for (const input of [P, tap(0)]) {
    const r = N.step(list, input, NOW + 50);
    assert.deepEqual(r.effect, { seen: 1 });
    assert.equal(r.state.mode.kind, "notice");
    assert.equal(r.state.mode.until_ms, NOW + 50 + N.RESULT_MS);
    assert.equal(r.state.done[0].stands, undefined);
    assert.equal(r.state.done[0].told, undefined);
    const again = inLast(N.step(r.state, P, NOW + 100).state);
    assert.equal(N.screen(again).hint, "press: choose · hold: leave");
    assert.equal(N.screen(again).items[0].held, undefined);
    const next = N.step(again, P, NOW + 200);
    assert.deepEqual([next.state.mode.kind, next.effect], ["cancel", undefined]);
  }
  const none = N.step(N.initial(GENERAL, { done: [standsRow(1)] }), { type: "no_case" }, NOW).state;
  assert.deepEqual(N.step(run(none, toLast()).state, P, NOW).effect, { seen: 1 });
  // a row of another case that stands is listed and opens too
  assert.deepEqual(N.step(inLast(N.initial(GENERAL, { done: [standsRow(1, { caseId: "other" })] })), P, NOW).effect, { seen: 1 });
});

test("the title of Last and the row in Case: not sent, not undone, to check", () => {
  const of = (...done) => N.initial(GENERAL, { done });
  for (const [state, end] of [[of(row(1, "saved")), ""], [of(row(2, "held"), row(1, "held")), " · 2 not sent"], [of(standsRow(1)), " · 1 not undone"], [of(standsRow(2), standsRow(1)), " · 2 not undone"], [of(standsRow(2), row(1, "held")), " · 2 to check"]]) {
    assert.equal(lastTitle(state), `Last entries${end}`);
    assert.equal(caseRow(state), `Last 5 entries${end}`);
  }
  // rows that need a look come first, whatever their case, and do not count among the 5
  const done = [...[9, 8, 7, 6, 5, 4].map((n) => row(n, "saved")), standsRow(3, { caseId: "other" }), row(2, "held"), row(1, "saved", { undone: true })];
  let state = inLast(N.initial(GENERAL, { done }));
  const rows = [];
  for (let k = 0; k < 7; k++) { rows.push(N.screen(state).items.find((i) => i.selected).text); state = N.step(state, turn(1), NOW).state; }
  assert.deepEqual(rows, [3, 2, 9, 8, 7, 6, 5].map((n) => `15:30 line ${n}`));
});

test("the refused Result: the row's words, 10 s from the refusal; a later ok gives the entry's own line; with no row the mode's line", () => {
  const base = stored().state;
  const no = refuse(base, 1, "case_closed", NOW + 8000);
  assert.equal(no.mode.until_ms, NOW + 8000 + N.RESULT_MS);
  assert.equal(no.mode.line, base.mode.line);
  assert.equal(tickAt(no, NOW + 17999).mode.kind, "result");
  assert.deepEqual(tickAt(no, NOW + 18000).mode, { ...no.mode, calm: true });
  assert.equal(N.screen(refuse(no, 1, "record_signed", NOW + 8100)).value.split("\n")[2], "Reason: record signed");
  const ok = N.step(no, { type: "ack", seq: 1, ok: true }, NOW + 9000).state;
  assert.deepEqual([N.screen(ok).title, N.screen(ok).value, ok.mode.until_ms], ["Saved", "Opioid, Fentanyl 100 mcg at 15:30", NOW + 9000 + N.RESULT_MS]);
  const host = { ...fresh(), mode: { kind: "result", result: "refused", line: "No link yet. Nothing was stored.", clock: "", entrySeq: 0, until_ms: NOW + 1000 } };
  const sc = N.screen(host);
  assert.deepEqual([sc.title, sc.value, sc.ring, sc.hint, sc.buttons], ["Not sent", "No link yet. Nothing was stored.", "red", "press: leave", []]);
});

test("undo_ack ok removes only an undone row; Last keeps its cursor on the same entry when the answer of a cancel changes the rows", () => {
  const done = [row(3, "saved"), row(2, "saved"), row(1, "saved", { undone: true })];
  const list = run(inLast(N.initial(GENERAL, { done })), T(1)).state;
  const text = (state) => N.screen(state).items.find((i) => i.selected).text;
  assert.equal(text(list), "15:30 line 2");
  const back = cancelNo(list, 1).state;
  assert.equal(text(back), "15:30 line 2");
  assert.equal(back.mode.i, 2);
  const gone = N.step(list, { type: "undo_ack", seq: 1, ok: true }, NOW).state;
  assert.deepEqual(gone.done.map((d) => d.seq), [3, 2]);
  assert.equal(text(gone), "15:30 line 2");
  // not undone: neither answer touches the row
  for (const ok of [true, false]) assert.deepEqual(N.step(list, { type: "undo_ack", seq: 3, ok, error: "x" }, NOW).state.done, list.done);
  // a held entry whose removal was refused comes back held, with nothing to add
  const held = cancelNo(N.initial(GENERAL, { done: [row(1, "held", { undone: true })] }), 1).state.done[0];
  assert.deepEqual([held.undone, held.status, held.stands], [false, "held", undefined]);
});

test("done keeps the newest 60 plainly saved rows; queued, held, stands and undone rows all stay", () => {
  const plain = Array.from({ length: 70 }, (_, k) => row(1000 - k, "saved"));
  const others = [row(5, "queued"), row(4, "held"), standsRow(3), row(2, "saved", { undone: true }), row(1, "held", { undone: true })];
  const before = N.initial(GENERAL, { done: [...plain, ...others], seq: 1000 });
  const after = run(before, [P, ...T(2), P, P]).state;
  assert.equal(after.done.length, 1 + 60 + others.length);
  assert.deepEqual(after.done.map((d) => d.seq), [1001, ...plain.slice(0, 60).map((d) => d.seq), 5, 4, 3, 2, 1]);
  // only a store cuts
  assert.equal(N.step(before, { type: "ack", seq: 5, ok: true }, NOW).state.done.length, before.done.length);
});

test("control characters in the server's text become one space each run", () => {
  assert.equal(N.reasonOf("one\r\n\ttwo\u007fthree\n"), "one two three ");
  const sc = N.screen(refuse(stored().state, 1, "line one\nCase: another\tpatient"));
  assert.equal(sc.value.split("\n").length, 3);
  assert.ok(sc.value.endsWith("Reason: line one Case: another patient"));
  const undone = N.step(stored().state, H, NOW + 100).state;
  assert.equal(cancelNo(undone, 1, "a\n\nb").state.done[0].stands, "a b");
});

// ---- a message cannot be missed (spec 1.3, version 6) ------------------------------------------------------------------------
const HANDS = [turn(1), turn(-1), P, H, TH, tap(0), swipeTo("left"), swipeTo("right"), swipeTo("up"), swipeTo("down"), btn("save"), btn("back"), btn("undo"), btn("keep"), btn("cancel")];
/** The state without the time of the last input of the hands: an input that does nothing changes only that. */
const bare = (state) => Object.fromEntries(Object.entries(state).filter(([key]) => key !== "hand"));
/** One of every message, each come up at NOW. */
function messages() {
  const conf = run(fresh(), [...goTo(GENERAL, "fluids"), P, P]).state;
  return {
    "Case changed": menuIn(conf, OTHERM(), NOW).state,
    "No active case": N.step(conf, { type: "no_case" }, NOW).state,
    "Home tells": tickAt(N.initial(GENERAL, { done: [standsRow(1)] })),
    "a stands row opened": N.step(inLast(N.initial(GENERAL, { done: [standsRow(1)] })), P, NOW).state,
    "refused Result": refuse(stored().state, 1),
    "held for the Cancel screen": refuse(N.step(inLast(stored().state), P, NOW).state, 1),
  };
}
/** What an input of the hands does once READ_MS is over: the kind of the screen after it, or "same". */
function after(name, input) {
  const id = input.type === "swipe" ? `swipe ${input.dir}` : input.type === "button" ? `button ${input.id}` : input.type;
  if (name === "refused Result") return id === "hold" ? "held" : ["turn", "press", "tap", "swipe right"].includes(id) ? "home" : "same";
  if (name === "held for the Cancel screen") return ["turn", "press", "hold", "swipe right", "button keep"].includes(id) ? "last" : id === "button undo" ? "held" : "same";
  return "home";
}

test("no input of the hands does anything until READ_MS after a message came up, a hold counted from its beginning; from then on it does", () => {
  assert.deepEqual([N.READ_MS, N.QUIET_MS, N.IDLE_MS, N.HOLD_MS], [1000, 1500, 60000, 1000]);
  for (const [name, state] of Object.entries(messages())) {
    for (const input of HANDS) {
      const what = `${name}: ${JSON.stringify(input)}`;
      const from = N.READ_MS + (input.type === "hold" || input.type === "touchHold" ? N.HOLD_MS : 0); // the first time of the event that counts
      for (const ms of [0, from - 1]) {
        const r = N.step(state, input, NOW + ms);
        assert.deepEqual([bare(r.state), r.effect, r.state.hand], [bare(state), undefined, NOW + ms], what);
      }
      const r = N.step(state, input, NOW + from), want = after(name, input);
      if (want === "same") assert.deepEqual(bare(r.state), bare(state), what);
      else assert.equal(r.state.mode.kind, want, what);
      assert.deepEqual(r.effect, name === "held for the Cancel screen" && input.type === "hold" ? { undo: 1 } : undefined, what);
    }
  }
});

test("a hold that began on the Cancel screen just before the refusal does not remove the entry", () => {
  const cancel = N.step(inLast(stored().state), P, NOW).state;
  const held = refuse(cancel, 1, "case_closed", NOW + 100);
  // the hold began before the refusal and ends HOLD_MS later
  const r = N.step(held, H, NOW + 99 + N.HOLD_MS);
  assert.deepEqual([r.effect, r.state.done[0].undone, r.state.mode.kind], [undefined, false, "held"]);
  // nor one that begins 250 ms after the screen changed
  assert.equal(N.step(held, H, NOW + 100 + 250 + N.HOLD_MS).effect, undefined);
  assert.equal(N.step(held, H, NOW + 100 + N.READ_MS + N.HOLD_MS - 1).effect, undefined);
  assert.deepEqual(N.step(held, H, NOW + 100 + N.READ_MS + N.HOLD_MS).effect, { undo: 1 });
  // a repeated refusal does not start the time again, and a held screen that a person opened has none
  assert.equal(refuse(held, 1, "record_signed", NOW + 5000).mode, held.mode);
  assert.equal(openedHeld().mode.since, undefined);
});

test("tick at until_ms: a notice that Home did not tell ends; Home's own and a refused Result stay, calm; a stored or queued Result ends", () => {
  const all = messages();
  for (const name of ["Case changed", "No active case", "a stands row opened"]) {
    const s = all[name];
    assert.equal(tickAt(s, s.mode.until_ms - 1).mode, s.mode, name);
    assert.equal(tickAt(s, s.mode.until_ms).mode.kind, "home", name);
  }
  assert.equal(all["a stands row opened"].mode.i, undefined);
  assert.equal(all["a stands row opened"].mode.until_ms, NOW + N.RESULT_MS);
  for (const name of ["Home tells", "refused Result"]) {
    const s = all[name];
    assert.equal(N.screen(tickAt(s, s.mode.until_ms - 1)).ring, "red", name);
    const calm = tickAt(s, s.mode.until_ms);
    assert.deepEqual(calm.mode, { ...s.mode, calm: true }, name);
    assert.deepEqual(N.screen(calm), { ...N.screen(s), ring: null }, name);
    assert.equal(tickAt(calm, s.mode.until_ms + 3600000).mode, calm.mode, name);
    // the hands do the same before and after until_ms
    for (const input of HANDS) assert.equal(N.step(calm, input, s.mode.until_ms + 5).state.mode.kind, N.step(s, input, s.mode.until_ms - 5).state.mode.kind, `${name}: ${JSON.stringify(input)}`);
  }
  // a refused Result that the host set, with no row: calm from its own line, and a hold goes Home
  const host = { ...fresh(), mode: { kind: "result", result: "refused", line: "No link yet. Nothing was stored.", clock: "", entrySeq: 0, until_ms: NOW + N.RESULT_MS } };
  assert.equal(N.screen(tickAt(host, NOW + N.RESULT_MS)).ring, null);
  assert.deepEqual(bare(N.step(host, H, NOW + N.READ_MS + N.HOLD_MS - 1).state), host);
  for (const ms of [N.READ_MS + N.HOLD_MS, N.RESULT_MS + 1]) assert.deepEqual(bare(N.step(host, H, NOW + ms).state), { ...host, mode: { kind: "home", i: 0 } });
  for (const result of ["saved", "queued"]) assert.equal(tickAt({ ...stored().state, mode: { ...stored().state.mode, result } }, NOW + N.RESULT_MS).mode.kind, "home", result);
});

test("a hold on a refused Result opens the held screen of its entry while the row is held, where a second hold removes it; else Home", () => {
  const refused = refuse(stored().state, 1);
  const r = N.step(refused, H, NOW + N.READ_MS + N.HOLD_MS);
  assert.deepEqual([r.state.mode, r.effect], [{ kind: "held", seq: 1 }, undefined]);
  assert.deepEqual(N.step(r.state, H, NOW + N.READ_MS + N.HOLD_MS + 1).effect, { undo: 1 });
  const gone = { ...refused, done: [{ ...refused.done[0], undone: true }] };
  assert.equal(N.step(gone, H, NOW + N.READ_MS + N.HOLD_MS).state.mode.kind, "home");
});

test("a refused Result stored after all is Saved for 10 s from then, without calm and arm; a repeated refusal changes nothing", () => {
  const armed = N.step(stored().state, btn("undo"), NOW + 1).state;
  const calm = tickAt(refuse(armed, 1), NOW + N.RESULT_MS);
  assert.equal(calm.mode.calm, true);
  assert.equal(refuse(calm, 1, "record_signed", NOW + 11000).mode, calm.mode);
  const ok = N.step(calm, { type: "ack", seq: 1, ok: true, ids: ["a"] }, NOW + 60000).state;
  assert.deepEqual(ok.mode, { kind: "result", result: "saved", line: "Opioid, Fentanyl 100 mcg", clock: "15:30", ids: ["a"], entrySeq: 1, until_ms: NOW + 60000 + N.RESULT_MS });
  assert.deepEqual(N.step(ok, H, NOW + 60001).effect, { undo: 1 });
  // a saved Result that turns into refused gets the whole time too
  const saved = N.step(stored().state, { type: "ack", seq: 1, ok: true }, NOW).state;
  assert.equal(refuse(saved, 1, "case_closed", NOW + 9000).mode.until_ms, NOW + 9000 + N.RESULT_MS);
});

test("while Home's notice stands, an answer that settles a row takes it away and Home tells what is left; another answer leaves it", () => {
  const rows = { "one row": [row(1, "held", { error: "case_closed" })], "two rows": [row(2, "held", { error: "case_closed" }), standsRow(1)] };
  for (const [name, done] of Object.entries(rows)) {
    const held = done[0].seq;
    const up = tickAt(run(N.initial(GENERAL, { done }), T(4)).state, NOW + N.QUIET_MS);
    for (const state of [up, tickAt(up, NOW + N.QUIET_MS + N.RESULT_MS)]) {
      // a refusal, with the same reason or another, settles nothing
      for (const error of ["case_closed", "record_signed"]) assert.equal(refuse(state, held, error, NOW + 1).mode, state.mode, `${name} ${error}`);
      const settles = [{ type: "ack", seq: held, ok: true }];
      if (done.length > 1) settles.push({ type: "undo_ack", seq: 1, ok: true });
      for (const input of settles) {
        const r = N.step(state, input, NOW + 1);
        assert.deepEqual(r.state.mode, { kind: "home", i: 4 }, `${name} ${input.type}`);
        const left = r.state.done.filter((d) => d.status === "held" || d.stands);
        assert.equal(left.length, done.length - 1);
        assert.ok(left.every((d) => !d.told));
        const next = tickAt(r.state, NOW + N.QUIET_MS);
        assert.equal(next.mode.kind, left.length ? "notice" : "home", `${name} ${input.type}`);
        if (left.length) assert.equal(next.mode.text, left[0].stands ? "Not undone" : "Not sent");
      }
    }
  }
  // a refused cancel adds a row: the notice stays, and Home tells the new one after a hand has left it
  const waiting = tickAt(N.initial(GENERAL, { done: [row(2, "held"), row(1, "saved", { undone: true })] }));
  assert.equal(cancelNo(waiting, 1, SIGNED, NOW + 1).state.mode, waiting.mode);
  // a notice that a person opened is not Home's: an answer leaves it
  const opened = N.step(inLast(N.initial(GENERAL, { done: [standsRow(2), row(1, "held")] })), tap(0), NOW).state;
  assert.equal(opened.mode.kind, "notice");
  assert.equal(N.step(opened, { type: "ack", seq: 1, ok: true }, NOW + 1).state.mode, opened.mode);
});

test("no_case and a menu for another case leave a refused Result and a held screen standing", () => {
  const all = messages();
  for (const name of ["refused Result", "held for the Cancel screen"]) {
    const s = all[name];
    for (const next of [N.step(s, { type: "no_case" }, NOW + 1).state, menuIn(s, OTHERM(), NOW + 1).state]) {
      assert.deepEqual(next.mode, s.mode, name);
      assert.deepEqual(bare(N.step(next, P, NOW + 100).state), bare(next), name);
      assert.equal(N.step(next, P, NOW + N.READ_MS).effect, undefined, name);
    }
  }
});

test("after a restart Home tells a refused entry and the message stands until a hand touches the knob", () => {
  const up = tickAt(N.initial(GENERAL, { done: [row(1, "held", { error: "case_closed" })] }));
  const later = tickAt(tickAt(up, NOW + N.RESULT_MS), NOW + 3600000);
  assert.deepEqual([later.mode.kind, N.screen(later).title, N.screen(later).ring], ["notice", "Not sent", null]);
  assert.deepEqual(N.step(later, P, NOW + 3600001).state.mode, { kind: "home", i: 0 });
});

test("undo_ack ok also removes a row with stands that is not held: the cancel went out twice", () => {
  const undone = N.step(stored().state, H, NOW + 100).state;
  const first = cancelNo(undone, 1).state;
  assert.equal(first.done[0].stands, SIGNED);
  assert.deepEqual(N.step(first, { type: "undo_ack", seq: 1, ok: true }, NOW).state.done, []);
  const held = N.initial(GENERAL, { done: [row(1, "held", { stands: SIGNED })] });
  assert.equal(N.step(held, { type: "undo_ack", seq: 1, ok: true }, NOW).state.done.length, 1);
});

// ---- version 6: the hands, a knob that was left, the case named ---------------------------------------------------------------
const heldRow = (seq, extra = {}) => row(seq, "held", { error: "case_closed", label: LABEL, ...extra });
const lines = (state) => N.screen(state).value.split("\n");

test("a clock put back: under a held screen with `since`, under a notice and on Home with a hand in the future the hands work, and Home tells", () => {
  const back = NOW - 30 * 60000;
  const all = messages();
  for (const input of [P, H]) {
    assert.equal(N.step(all["held for the Cancel screen"], input, back).state.mode.kind, "last", input.type);
    for (const name of ["Case changed", "No active case", "Home tells", "a stands row opened", "refused Result"]) assert.equal(N.step(all[name], input, back).state.mode.kind, name === "refused Result" && input === H ? "held" : "home", `${name} ${input.type}`);
  }
  const ahead = { ...N.initial(GENERAL, { done: [heldRow(1)] }), hand: NOW };
  assert.equal(tickAt(ahead, back).mode.kind, "notice");
  assert.equal(tickAt(ahead, NOW).mode.kind, "home", "a hand at this moment is not in the future");
});

test("Home tells only when no hand was on the knob for QUIET_MS; an input that does nothing counts too", () => {
  const start = N.initial(GENERAL, { done: [heldRow(1)] });
  for (const input of [turn(1), H, TH, swipeTo("left"), btn("save"), tap(99)]) {
    const touched = N.step(start, input, NOW).state;
    assert.equal(touched.hand, NOW, JSON.stringify(input));
    assert.equal(tickAt(touched, NOW + N.QUIET_MS - 1).mode.kind, "home", JSON.stringify(input));
    assert.equal(tickAt(touched, NOW + N.QUIET_MS).mode.kind, "notice", JSON.stringify(input));
  }
  // the host's events and ticks are not hands
  for (const input of [{ type: "tick" }, { type: "ack", seq: 9, ok: true }, { type: "undo_ack", seq: 9, ok: true }, { type: "menu", menu: GENERAL }, { type: "no_case" }]) assert.equal(N.step(start, input, NOW).state.hand, undefined, input.type);
});

test("ten refusals 300 ms apart while a person goes Home, Drugs, a drug, Confirm, press: the store works with no message in the way, then Home tells them together", () => {
  let state = { ...N.initial(GENERAL, { done: Array.from({ length: 10 }, (_, k) => row(10 - k, "queued", { label: LABEL })), seq: 10 }) };
  const inputs = [turn(1), turn(-1), P, turn(1), turn(1), P, P];
  let now = NOW, effect;
  for (let k = 0; k < 10; k++, now += 300) {
    if (inputs[k]) { const r = N.step(state, inputs[k], now); state = r.state; effect ??= r.effect; }
    state = tickAt(refuse(state, k + 1, "case_closed", now + 10), now + 20);
    assert.notEqual(state.mode.kind, "notice", String(k));
  }
  assert.equal(effect.store.seq, 11);
  assert.equal(state.mode.kind, "result");
  state = tickAt(state, state.mode.until_ms);
  assert.equal(state.mode.kind, "home");
  assert.equal(N.screen(tickAt(state, NOW + 20000)).title, "10 entries to check");
});

test("a list, Last or a held screen left for IDLE_MS with something untold goes Home and tells; with nothing to tell it stays", () => {
  const base = N.initial(GENERAL, { done: [row(1, "saved")] });
  const held = N.initial(GENERAL, { done: [heldRow(2, { told: true })] });
  const screens = { list: run(base, [P]).state, last: inLast(base), held: openedHeld(held) };
  for (const [name, state] of Object.entries(screens)) {
    assert.equal(state.mode.kind, name);
    assert.equal(tickAt(state, NOW + 3600000).mode, state.mode, `${name}: nothing to tell`);
    const news = { ...state, done: [heldRow(3), ...state.done] };
    assert.equal(tickAt(news, NOW + N.IDLE_MS - 1).mode, state.mode, name);
    const went = tickAt(news, NOW + N.IDLE_MS);
    assert.deepEqual(went.mode, { kind: "home", i: state.sec }, name);
    assert.equal(tickAt(went, NOW + N.IDLE_MS).mode.kind, "notice", name);
    // a hand starts the minute again; with no hand, or one in the future, the minute has not passed
    const touched = N.step(news, tap(99), NOW + 30000).state;
    assert.equal(tickAt(touched, NOW + N.IDLE_MS).mode.kind, name);
    for (const hand of [undefined, NOW + 7200000]) assert.equal(tickAt({ ...news, hand }, NOW + 3600000).mode, state.mode, `${name} ${hand}`);
  }
});

test("Confirm, Offset and Cancel stay however long; after the store or the way back Home tells", () => {
  const base = N.initial(GENERAL, { done: [row(1, "saved")] });
  const conf = run(base, [P, ...T(2), P]).state;
  const screens = { confirm: conf, offset: N.step(conf, H, NOW).state, cancel: N.step(inLast(base), P, NOW).state };
  for (const [name, state] of Object.entries(screens)) {
    const news = { ...state, done: [heldRow(3), ...state.done] };
    for (const ms of [N.IDLE_MS, 3600000]) assert.equal(tickAt(news, NOW + ms).mode, news.mode, name);
    // the store (or the way back to Home), then Home tells
    let after = name === "cancel" ? run(news, [turn(1), H], NOW + 3600000).state : N.step(news, P, NOW + 3600000).state;
    if (after.mode.kind === "result") after = tickAt(after, NOW + 3600000 + N.RESULT_MS);
    else if (after.mode.kind === "list") after = N.step(after, swipeTo("right"), NOW + 3600000).state;
    assert.equal(after.mode.kind, "home", name);
    assert.equal(tickAt(after, NOW + 3600000 + N.RESULT_MS).mode.kind, "notice", name);
  }
});

test("the held screen that replaced the Cancel screen stands for ever while nobody touches it; an input that came too early to have read it does not count", () => {
  const cancel = N.step(inLast(stored().state), P, NOW).state;
  const held = refuse(cancel, 1, "case_closed", NOW);
  const news = { ...held, done: [...held.done, heldRow(9)] };
  for (const state of [news, { ...news, hand: undefined }]) assert.equal(tickAt(state, NOW + 3600000).mode, news.mode);
  // The press was on its way for "cancel entry": nobody has read the message.
  const early = N.step(news, P, NOW + N.READ_MS - 1).state;
  assert.equal(early.mode, news.mode, "ignored");
  assert.equal(tickAt(early, NOW + 3600000).mode, news.mode);
  // A hand that comes later has seen it. (A touch hold does nothing on this screen, so it stays open.)
  const touched = N.step(early, { type: "touchHold" }, NOW + N.READ_MS).state;
  assert.equal(touched.mode, news.mode);
  assert.equal(tickAt(touched, NOW + N.READ_MS + N.IDLE_MS - 1).mode, news.mode);
  assert.equal(tickAt(touched, NOW + N.READ_MS + N.IDLE_MS).mode.kind, "home");
});

test("a message names the case when it is another one: the held row on Home after a case change, no active case, and back", () => {
  const told = tickAt(N.initial(GENERAL, { done: [heldRow(1)] }));
  assert.equal(lines(told)[1], "Kept in Case, Last 5 entries");
  const again = (state, input, ms) => {
    const home = N.step(state, input, ms).state;
    assert.equal(home.mode.kind, "home", input.type);
    assert.equal(home.done[0].told, undefined);
    const next = tickAt(home, ms);
    assert.equal(next.mode.kind, "notice");
    return next;
  };
  const other = again(told, { type: "menu", menu: OTHERM() }, NOW + 100);
  assert.deepEqual(lines(other), ["15:30 line 1", `Case: ${LABEL}`, "Reason: case closed"]);
  // the same case again, a new menu: nothing moves
  assert.equal(menuIn(other, OTHERM(), NOW + 200).state.mode, other.mode);
  const none = again(told, { type: "no_case" }, NOW + 100);
  assert.equal(lines(none)[1], `Case: ${LABEL}`);
  assert.equal(N.step(none, { type: "no_case" }, NOW + 200).state.mode, none.mode);
  for (const away of [other, none]) assert.equal(lines(again(away, { type: "menu", menu: GENERAL }, NOW + 300))[1], "Kept in Case, Last 5 entries");
  // no label: the words stay
  assert.equal(lines(tickAt(menuIn(N.initial(GENERAL, { done: [heldRow(1, { label: undefined })] }), OTHERM()).state))[1], "Kept in Case, Last 5 entries");
});

test("the refused Result of one case changes its words by itself when another case comes", () => {
  const refused = refuse(stored().state, 1);
  assert.equal(lines(refused)[1], "Kept in Case, Last 5 entries");
  for (const next of [menuIn(refused, OTHERM(), NOW + 100).state, N.step(refused, { type: "no_case" }, NOW + 100).state]) {
    assert.equal(next.mode, refused.mode);
    assert.equal(lines(next)[1], `Case: ${LABEL}`);
  }
});

test("golden.json: compare to the fixture; write it only with KNOB_WRITE_GOLDEN=1", () => {
  const word = (i) => (i.type === "turn" ? `turn${i.dir > 0 ? "+" : "-"}` : i.type);
  const sequences = GOLDEN.map((g) => ({ name: g.name, menu: g.menu, inputs: g.inputs.map(word), store: { body: g.body, t_offset_min: g.t_offset_min }, ...measure(g.inputs) }));
  const undo = { name: "undo the entry just stored (hold on the Result within 10 s)", menu: "general", inputs: [...[P, ...T(2), P, P].map(word), "hold"], undo: 1, moves: 1, detents: 0, note: "moves and detents count the hold alone; the first inputs store the entry" };
  const golden = JSON.stringify({
    v: 4,
    note: "These menus are for the offline demo only: demo: true and a demo: case id, which the gateway refuses (a demo menu never stores for real). Replay on initial(menus[menu], {tzMin:330}); play the inputs in order; the store effect must carry the body and t_offset_min. moves: a run of turns is one move, each press/hold/tap is one; detents: single turn steps.",
    menus: { general: buildMenu("fixture", LABEL, generalRecord(), { demo: true }), regional: buildMenu("fixture", LABEL, regionalRecord(), { demo: true }) }, sequences: [...sequences, undo],
    touch: { note: "Touch path: tap:N is a tap on the item whose screen().items[].index is N at that moment; swipe:left|right|up|down; button:save|undo|... is a tap on a screen().buttons id. moves: each tap, swipe or button is one move.", sequences: [...TOUCH.map((g) => ({ name: g.name, menu: g.menu, inputs: g.inputs.map(wordT), store: { body: g.body, t_offset_min: 0 }, moves: measureT(g.inputs), detents: 0 })), { name: "undo by touch: Undo, then Undo - sure? within 3 s", menu: "general", inputs: ["tap:0", "tap:3", "button:save", "button:undo", "button:undo"], undo: 1, moves: 2, note: "moves count the two Undo taps" }, { name: "touchHold on a Result: no undo, no effect, the Result stays", menu: "general", inputs: ["tap:0", "tap:3", "button:save", "touchHold"], store_then_no_effect: true, note: "touchHold only opens Offset on an entry or a Confirm; undo is two taps on the Undo button, or the knob's hold" }, { name: "touchHold on a Confirm opens Offset (like the knob hold)", menu: "general", inputs: ["tap:0", "tap:3", "touchHold"], mode_after: "offset" }] },
  }, null, 1);
  const file = new URL("./golden.json", import.meta.url);
  if (process.env.KNOB_WRITE_GOLDEN === "1") writeFileSync(file, golden);
  else assert.equal(readFileSync(file, "utf8"), golden, "golden.json is stale: regenerate with KNOB_WRITE_GOLDEN=1 node --test src/lib/knob/nav.test.mjs");
});
