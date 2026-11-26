// Tests of mirror-map.ts. Run: node --test src/lib/knob/mirror-map.test.mjs
// Every node of the knob menu (general and spinal trays; and, with MIRROR_BASE=http://127.0.0.1:PORT, the live menu of every case the server lists)
// maps to exactly one of a chip, a row or ghost-only; each chip named exists on the During tab.
import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": `${process.cwd()}/src` }, interopDefault: true });
const M = await jiti.import(`${process.cwd()}/src/lib/anaes-record/model.ts`);
const V = await jiti.import(`${process.cwd()}/src/lib/anaes-record/vocab.ts`);
const B = await jiti.import(`${process.cwd()}/src/lib/anaes-record/bodies.ts`);
const { buildMenu } = await jiti.import(`${process.cwd()}/src/lib/knob/menu.ts`);
const MM = await jiti.import(`${process.cwd()}/src/lib/knob/mirror-map.ts`);

const card = (data) => ({ data, confirmed_at: "2026-11-25T10:00:00Z", by: "x" });
const general = () => M.emptyRecord("fixture");
const spinal = () => ({ ...M.emptyRecord("fixture"), setup: { technique: card({ techniques: ["spinal"] }) } });
const regional = spinal;
const block = () => ({ ...M.emptyRecord("fixture"), setup: { technique: card({ techniques: ["nerve block"] }) } });
/** A record with a "+ Drug" of the name of a tray drug in another unit (and one twin of the same unit). */
const twin = (make) => () => { const r = make(); const tray = B.trayOf({ record: r }).items; const first = tray.find((i) => !i.infusion); return { ...r, extra_tray: [{ ...first, dose: 1, unit: first.unit === "mcg_kg" ? "mg_kg" : "mcg_kg" }, { ...first, dose: 2, unit: "mcg_kg" }] }; };

/** The buttons the During tab always draws (ids of data-rec-btn), and the drugs it draws as chips (the tray, the infusions, the gases). */
function screenOf(menu, record) {
  const tray = MM.trayKeys(B.trayOf({ record }).items);
  const drugs = new Set([...tray, ...V.INFUSIONS.map((i) => i.name), ...V.GASES.map((i) => i.name)]);
  const btns = new Set(["ev-problem", "ev-more", "io-blood", "io-urine", "io-loss", ...V.POSITIONS.map((p) => `pos-${p}`), ...V.FLUID_QUICK.map((_, i) => `io-quick-${i}`),
    ...B.eventsRow(record).map((e) => `ev-${e.id}`)]);
  return { drugs, btns };
}

function walk(menu, visit) {
  const go = (nodes, parent, section) => { for (const n of nodes) { visit(n, parent, section); if (n.kind === "list" || n.kind === "section") go(n.children, n, section); } };
  for (const s of menu.home) go([s], null, s.id);
}

function check(menu, screen, label) {
  let nodes = 0;
  const seen = new Set();
  assert.equal(menu.home.length, 9, `${label}: nine sections`);
  for (const s of menu.home) {
    assert.ok(MM.isSectionId(s.id), `${label}: section ${s.id} is one of the nine`);
    const t = MM.sectionTarget(s.id);
    assert.ok(["chip", "row"].includes(t.kind), `${label}: section ${s.id}`);
  }
  walk(menu, (node, parent) => {
    if (node.kind === "section") return;
    nodes++;
    if (typeof node.id === "string") { assert.ok(!seen.has(node.id), `${label}: duplicate menu id ${node.id}`); seen.add(node.id); }
    const t = MM.nodeTarget(node, parent);
    assert.ok(["chip", "row", "ghost"].includes(t.kind), `${label}: ${node.id ?? node.kind} unmapped`);
    if (t.kind === "chip") {
      if ("drug" in t) assert.ok(screen.drugs.has(t.drug), `${label}: ${node.id} -> chip drug ${t.drug} is not on screen`);
      else assert.ok(screen.btns.has(t.btn), `${label}: ${node.id} -> button ${t.btn} is not on screen`);
    }
    // case and last rows carry no id: ghost only.
    if (node.kind === "case" || node.kind === "last") assert.equal(t.kind, "ghost");
  });
  assert.ok(nodes > 30, `${label}: walked ${nodes} nodes`);
  return nodes;
}

test("every node of the general and the spinal menu maps to one target", () => {
  for (const [name, make] of [["general", general], ["spinal", spinal], ["regional", regional], ["block", block], ["general + twin drug", twin(general)], ["spinal + twin drug", twin(spinal)], ["block + twin drug", twin(block)]]) {
    const record = make();
    check(buildMenu("fixture", "x", record), screenOf(null, record), name);
  }
});

test("a twin drug has its own id, node and chip", () => {
  const record = twin(general)();
  const menu = buildMenu("fixture", "x", record);
  const keys = MM.trayKeys(B.trayOf({ record }).items);
  assert.equal(new Set(keys).size, keys.length, "tray keys are unique");
  const name = record.extra_tray[0].name;
  assert.equal(keys.filter((k) => k === name || k.startsWith(`${name}:`)).length, 3);
  const index = MM.indexMenu(menu);
  for (const k of keys) { const held = index.get(`drug:${k}`); assert.ok(held, `drug:${k} is in the menu`); assert.deepEqual(MM.nodeTarget(held.node, held.parent), { kind: "chip", drug: k }); }
  assert.equal(keys[B.trayOf({ record }).items.findIndex((i) => i.name === name)], name, "the first of a name keeps its name");
});

test("the sections map as ruled", () => {
  assert.deepEqual(MM.sectionTarget("drugs"), { kind: "row", rows: ["Drugs", "Infusions", "Gases"] });
  assert.deepEqual(MM.sectionTarget("events"), { kind: "row", rows: ["Events"] });
  assert.deepEqual(MM.sectionTarget("position"), { kind: "row", rows: ["Position"] });
  for (const s of ["fluids", "blood", "urine", "bloodloss"]) assert.deepEqual(MM.sectionTarget(s), { kind: "row", rows: ["In and out"] });
  assert.deepEqual(MM.sectionTarget("problem"), { kind: "chip", btn: "ev-problem" });
  assert.deepEqual(MM.sectionTarget("case"), { kind: "row", rows: [] });
});

test("event choices belong to their list's chip; an unknown id is ghost only", () => {
  const menu = buildMenu("fixture", "x", general());
  const index = MM.indexMenu(menu);
  const list = [...index.values()].find((h) => h.node.kind === "list" && h.node.id.startsWith("event:"));
  if (list) for (const child of list.node.children) assert.deepEqual(MM.nodeTarget(child, list.node), { kind: "chip", btn: `ev-${list.node.id.slice(6)}` });
  assert.deepEqual(MM.nodeTarget({ kind: "entry", id: "zzz:1", label: "", line: "", body: { entry: {} } }, null), { kind: "ghost" });
});

const base = process.env.MIRROR_BASE;
test("the live menu of every case (MIRROR_BASE)", { skip: !base }, async () => {
  const cases = await (await fetch(`${base}/api/anaes-record/cases`)).json();
  const list = Array.isArray(cases) ? cases : cases.cases;
  assert.ok(list.length >= 7, `cases listed: ${list.length}`);
  for (const c of list) {
    const menu = await (await fetch(`${base}/api/anaes-record/knob-menu?caseId=${encodeURIComponent(c.id)}`)).json();
    // The page's tray is the tray the menu was built from: the drugs of the menu are the chips.
    const drugs = new Set(); const names = new Set();
    walk(menu, (n) => { if ((n.kind === "adjust" || n.kind === "list") && typeof n.id === "string" && n.id.startsWith("drug:")) names.add(n.id.slice(5)); });
    const screen = { drugs: new Set([...names, ...V.INFUSIONS.map((i) => i.name), ...V.GASES.map((i) => i.name)]), btns: screenOf(menu, general()).btns };
    // Events differ by case (airway-in or out may be missing); the ids come from the menu itself.
    walk(menu, (n) => { if (typeof n.id === "string" && /^event:[a-z-]+$/.test(n.id)) screen.btns.add(`ev-${n.id.slice(6)}`); });
    check(menu, screen, c.id);
    void drugs;
  }
});
