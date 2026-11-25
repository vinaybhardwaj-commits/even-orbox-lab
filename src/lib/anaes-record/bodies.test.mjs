// Parity test: the entry bodies the During tab wrote before the extraction (copied here as they stood at d665a4d) against src/lib/anaes-record/bodies.ts.
// Run: node --test src/lib/anaes-record/bodies.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": `${process.cwd()}/src` }, interopDefault: true });
const V = await jiti.import(`${process.cwd()}/src/lib/anaes-record/vocab.ts`);
const M = await jiti.import(`${process.cwd()}/src/lib/anaes-record/model.ts`);
const B = await jiti.import(`${process.cwd()}/src/lib/anaes-record/bodies.ts`);
const { nameWords, drugClass, FLUID_QUICK, POSITIONS, PROBLEMS, MORE_SURGICAL, MORE_LINES, TRAY_PRESETS, saneTray } = V;

// ---- the old code, verbatim in behaviour --------------------------------------------------------------------------------------
const oldDrugEntry = (item, mode, dose) => ({ group: "drug", entry: item.entry ?? drugClass(item.name), name: nameWords(item.name), ...(dose !== undefined ? { dose, unit: item.unit } : {}), mode });
const oldGiveTray = (item, dose = item.dose) => [oldDrugEntry(item, "bolus", dose), ...(item.also ? [oldDrugEntry(item.also, "bolus", item.also.dose)] : [])];
const oldEvent = (entry, group = "event", extra = {}) => ({ group, entry, ...extra });
const oldTrayOf = (ctx) => {
  const card = ctx.record.setup.tray;
  const techniques = M.techniquesOf(ctx.record);
  const regional = techniques.length > 0 && !techniques.includes("general");
  const base = card && Array.isArray(card.data.items) ? saneTray(card.data.items) : TRAY_PRESETS[regional ? "regional" : "general"];
  const extra = saneTray(ctx.record.extra_tray).filter((item) => !base.some((held) => held.name === item.name && held.unit === item.unit));
  return { items: [...base, ...extra], confirmed: Boolean(card) };
};
const oldAirway = (record) => {
  const airwayType = M.airwayTypeOf(record);
  const tube = airwayType === "tracheal tube";
  const lma = airwayType === "laryngeal mask";
  const hideAirway = ["none", "face mask", "nasal cannula", "simple oxygen mask", "non-rebreather mask"].includes(airwayType);
  const last = [...M.activeEntries(record)].filter((entry) => entry.group === "airway").sort((a, b) => Date.parse(b.t) - Date.parse(a.t))[0];
  const wentIn = last && (last.entry === "intubation" || last.entry === "lma_in") ? last.entry : undefined;
  const inB = !hideAirway ? { label: tube ? "Intubation" : lma ? "LMA in" : "Airway in", entry: tube ? "intubation" : lma ? "lma_in" : null } : null;
  let outB = null;
  if (!hideAirway || wentIn) {
    const outEntry = wentIn ? (wentIn === "intubation" ? "extubation" : "lma_out") : tube ? "extubation" : lma ? "lma_out" : null;
    outB = { label: outEntry === "extubation" ? "Extubation" : outEntry === "lma_out" ? "LMA out" : "Airway out", entry: outEntry };
  }
  return { in: inB, out: outB };
};
const oldTourniquet = (record) => [...M.activeEntries(record)].filter((e) => e.entry === "tourniquet_up" || e.entry === "tourniquet_down").sort((a, b) => Date.parse(b.t) - Date.parse(a.t))[0]?.entry === "tourniquet_up";

const same = (a, b) => assert.equal(JSON.stringify(a), JSON.stringify(b));
const entry = (id, t, extra) => ({ id, t, made_at: t, by: "x", ...extra });
const recordWith = (setup = {}, entries = [], extra_tray = []) => ({ ...M.emptyRecord("c"), setup, entries, extra_tray });
const card = (data) => ({ data, confirmed_at: "2026-11-25T10:00:00Z", by: "x" });

const records = {
  empty: recordWith(),
  general: recordWith({ technique: card({ techniques: ["general"] }), airway: card({ type: "tracheal tube" }) }),
  lma: recordWith({ technique: card({ techniques: ["general"] }), airway: card({ type: "laryngeal mask" }) }),
  spinal: recordWith({ technique: card({ techniques: ["spinal"] }), airway: card({ type: "none" }) }),
  mask: recordWith({ airway: card({ type: "face mask" }) }),
  maskWithTubeIn: recordWith({ airway: card({ type: "face mask" }) }, [entry("a", "2026-11-25T10:00:00Z", { group: "airway", entry: "intubation" })]),
  lmaOut: recordWith({ airway: card({ type: "laryngeal mask" }) }, [entry("a", "2026-11-25T10:00:00Z", { group: "airway", entry: "lma_in" }), entry("b", "2026-11-25T10:30:00Z", { group: "airway", entry: "lma_out" })]),
  customTray: recordWith({ tray: card({ items: [{ name: "fentanyl", dose: 50, unit: "mcg", entry: "opioid" }, { name: "neostigmine", dose: 2.5, unit: "mg", entry: "reversal", also: { name: "glycopyrrolate", dose: 0.5, unit: "mg", entry: "anticholinergic" } }, { name: "bad" }] }) }, [], [{ name: "ketamine", dose: 20, unit: "mg", entry: "induction_agent" }, { name: "fentanyl", dose: 50, unit: "mcg" }]),
  tourniquetUp: recordWith({}, [entry("t", "2026-11-25T10:10:00Z", { group: "surgical", entry: "tourniquet_up" })]),
  tourniquetDown: recordWith({}, [entry("t", "2026-11-25T10:10:00Z", { group: "surgical", entry: "tourniquet_up" }), entry("u", "2026-11-25T10:50:00Z", { group: "surgical", entry: "tourniquet_down" })]),
};

test("tray, airway buttons and tourniquet read the record the same way", () => {
  for (const [name, record] of Object.entries(records)) {
    same(B.trayOf({ record }), oldTrayOf({ record }));
    same(B.airwayButtons(record), oldAirway(record));
    assert.equal(B.tourniquetIsUp(record), oldTourniquet(record), name);
  }
});

test("every chip of every tray gives the same bodies (bolus, pair, dose change, infusion start, rate change, stop)", () => {
  let n = 0;
  for (const record of Object.values(records)) {
    for (const item of oldTrayOf({ record }).items) {
      same(B.trayBodies(item), oldGiveTray(item)); n++;
      for (const dose of [item.dose * 0.5, item.dose * 2, 7]) { same(B.trayBodies(item, dose), oldGiveTray(item, dose)); n++; }
      for (const mode of ["infusion_start", "rate_change"]) for (const rate of [...(V.INFUSION_RATES[item.name] ?? []), item.dose]) { same(B.drugEntry(item, mode, rate), oldDrugEntry(item, mode, rate)); n++; }
      same(B.drugEntry(item, "stop"), oldDrugEntry(item, "stop")); n++;
    }
  }
  assert.ok(n > 100);
});

test("events, positions, more, lines, tourniquet, airway forms", () => {
  for (const e of ["induction", "incision"]) same(B.eventBody(e), oldEvent(e));
  for (const e of ["intubation", "extubation", "lma_in", "lma_out"]) same(B.eventBody(e, "airway"), oldEvent(e, "airway"));
  for (const e of ["tourniquet_up", "tourniquet_down"]) same(B.eventBody(e, "surgical"), oldEvent(e, "surgical"));
  for (const e of POSITIONS) same(B.eventBody(e, "position"), oldEvent(e, "position"));
  for (const e of MORE_SURGICAL) same(B.eventBody(e, "surgical"), oldEvent(e, "surgical"));
  for (const e of ["anaesthesia_start", "anaesthesia_end", "surgery_start", "surgery_end"]) same(B.eventBody(e), oldEvent(e));
  for (const e of MORE_LINES) { same(B.lineBody(e, ""), oldEvent(e, "line", {})); same(B.lineBody(e, "  left hand "), oldEvent(e, "line", { site: "left hand" })); }
  assert.deepEqual(B.airwayChoices("in"), [["intubation", "Intubation"], ["lma_in", "LMA in"]]);
  assert.deepEqual(B.airwayChoices("out"), [["extubation", "Extubation"], ["lma_out", "LMA out"]]);
});

test("fluids, blood, losses, notes, problems", () => {
  for (const q of FLUID_QUICK) same(B.fluidBody(q), { group: "fluid", entry: q.entry, name: nameWords(q.name), volume_ml: q.volume_ml, status: q.status });
  for (const [entry, name] of [["crystalloid", "ringer_lactate"], ["colloid", "gelatin"]]) for (const status of ["started", "completed"]) same(B.fluidBody({ entry, name, volume_ml: 250, status }), { group: "fluid", entry, name: nameWords(name), volume_ml: 250, status });
  for (const e of ["red_cells", "plasma", "platelets"]) same(B.bloodBody(e, 2), { group: "blood", entry: e, units: 2 });
  for (const e of ["urine_output", "estimated_blood_loss"]) same(B.lossBody(e, 350), { group: "loss", entry: e, volume_ml: 350 });
  same(B.noteBody("hello"), { group: "note", entry: "note", text: "hello" });
  for (const pick of PROBLEMS) { same(B.problemBody(pick, ""), { group: "event", entry: "problem", name: pick }); same(B.problemBody(pick, " words "), { group: "event", entry: "problem", name: pick, text: "words" }); }
});

// The Events row of the During tab as it stood at d665a4d (the JSX of the five buttons, copied in behaviour): id, label, active flag and what a tap does.
const oldEventsRow = (record) => {
  const airway = oldAirway(record);
  const up = oldTourniquet(record);
  const ev = (entry, group, extra) => oldEvent(entry, group, extra);
  const row = [{ id: "induction", label: "Induction", body: ev("induction") }];
  if (airway.in) row.push({ id: "airway-in", label: airway.in.label, body: airway.in.entry ? ev(airway.in.entry, "airway") : null });
  row.push({ id: "incision", label: "Incision", body: ev("incision", "surgical") });
  row.push({ id: "tourniquet", label: up ? "Tourniquet down" : "Tourniquet up", active: up, body: ev(up ? "tourniquet_down" : "tourniquet_up", "surgical") });
  if (airway.out) row.push({ id: "airway-out", label: airway.out.label, body: airway.out.entry ? ev(airway.out.entry, "airway") : null });
  return row;
};

test("the Events row: same members, order, labels, active flags and bodies as the page had (every record)", () => {
  for (const [name, record] of Object.entries(records)) {
    const now = B.eventsRow(record).map(({ choices, ...rest }) => { void choices; return rest; });
    same(now, oldEventsRow(record));
    // a button with no body asks what goes in or out, and offers the page's two choices
    for (const item of B.eventsRow(record)) {
      if (item.body === null) same(item.choices.map((c) => [c.body.entry, c.label]), B.airwayChoices(item.id === "airway-in" ? "in" : "out").map(([entry, label]) => [entry, label]));
      else assert.equal(item.choices, undefined, `${name} ${item.id}`);
    }
  }
});
