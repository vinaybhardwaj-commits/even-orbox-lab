// Parity test for the tablet page: a body the tablet stores is the body the Handover dock would send for the same choice (bodies.ts builders), plus `t` and `from: tab:<device>:<seq>`.
// Run: node --test src/lib/tablet/entries.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "@": `${process.cwd()}/src` }, interopDefault: true });
const E = await jiti.import(`${process.cwd()}/src/lib/tablet/entries.ts`);
const B = await jiti.import(`${process.cwd()}/src/lib/anaes-record/bodies.ts`);
const V = await jiti.import(`${process.cwd()}/src/lib/anaes-record/vocab.ts`);
const M = await jiti.import(`${process.cwd()}/src/lib/anaes-record/model.ts`);
const { buildMenu } = await jiti.import(`${process.cwd()}/src/lib/knob/menu.ts`);

const record = M.emptyRecord("c1");
const menu = buildMenu("c1", "Case", record, {});
const nodes = menu.home.flatMap((s) => s.children);
const node = (id) => { const n = nodes.find((x) => x.id === id); assert.ok(n, id); return n; };
const T = "2026-01-01T10:00:00Z";
// What the dock sends: { action: "add", entries: list.map((item) => ({ t, ...item })) } (from only for a heard line); the tablet adds `from`.
const dock = (list) => list.map((item) => ({ t: T, ...item }));
const tablet = (body, seq = 7) => E.addRequest("c1", "tab1", seq, body, T).entries;
const withFrom = (list, seq = 7) => list.map((item) => ({ ...item, from: `tab:tab1:${seq}` }));
const same = (a, b) => assert.equal(JSON.stringify(a), JSON.stringify(b));

test("a drug of the tray, at the tray dose and at a stepped dose, is the dock's trayBodies", () => {
  const item = B.trayOf({ record }).items.find((i) => !i.infusion && !i.also);
  const n = nodes.find((x) => x.kind === "adjust" && x.label === V.trayLine(item));
  assert.ok(n);
  same(tablet(n.body), withFrom(dock(B.trayBodies(item))));
  const step = E.stepperOf(n);
  assert.equal(step.values[step.index], item.dose);
  const up = step.values[step.index + 1];
  same(tablet(E.withValue(n.body, step.field, up)), withFrom(dock(B.trayBodies(item, up))));
});
test("a pair of drugs keeps its second drug", () => {
  const pair = B.trayOf({ record }).items.find((i) => i.also);
  if (!pair) return;
  const n = nodes.find((x) => x.kind === "adjust" && x.label === V.trayLine(pair));
  same(tablet(E.withValue(n.body, "dose", pair.dose * 2)), withFrom(dock(B.trayBodies(pair, pair.dose * 2))));
});
test("an event is the dock's eventBody", () => {
  same(tablet(node("event:induction").body), withFrom(dock([B.eventBody("induction")])));
  same(tablet(node("position:" + V.POSITIONS[0]).body), withFrom(dock([B.eventBody(V.POSITIONS[0], "position")])));
});
test("a fluid, stepped, is the dock's fluidBody", () => {
  const q = V.FLUID_QUICK[0];
  const n = node("fluid:0");
  same(tablet(n.body), withFrom(dock([B.fluidBody(q)])));
  const step = E.stepperOf(n);
  assert.equal(step.values[step.index], q.volume_ml);
  same(tablet(E.withValue(n.body, step.field, 750)), withFrom(dock([B.fluidBody({ ...q, volume_ml: 750 })])));
});
test("blood and blood loss are the dock's bloodBody and lossBody", () => {
  const blood = nodes.find((x) => x.id?.startsWith("blood:"));
  same(tablet(E.withValue(blood.body, "units", 2)), withFrom(dock([B.bloodBody(String(blood.body.entry.entry), 2)])));
  const loss = node("loss:estimated_blood_loss");
  const step = E.stepperOf(loss);
  const v = step.values[step.index + 2];
  same(tablet(E.withValue(loss.body, step.field, v)), withFrom(dock([B.lossBody("estimated_blood_loss", v)])));
  const urine = node("loss:urine_output");
  same(tablet(E.withValue(urine.body, "volume_ml", 300)), withFrom(dock([B.lossBody("urine_output", 300)])));
});
test("a problem is the dock's problemBody", () => {
  same(tablet(node("problem:" + V.PROBLEMS[1]).body), withFrom(dock([B.problemBody(V.PROBLEMS[1])])));
});

test("device name and entry number", () => {
  assert.equal(E.deviceOf(undefined), "tab1");
  assert.equal(E.deviceOf("Bad Name!"), "tab1");
  assert.equal(E.deviceOf("x".repeat(17)), "tab1");
  assert.equal(E.deviceOf("tab-2"), "tab-2");
  const mem = new Map();
  const s = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  assert.deepEqual([E.nextSeq("tab1", s), E.nextSeq("tab1", s), E.nextSeq("tab2", s)], [1, 2, 1]);
  assert.equal(E.nextSeq("tab1", null, 555), 555);
  assert.equal(E.nextSeq("tab1", { getItem() { throw new Error("no"); }, setItem() {} }, 556), 556);
  assert.equal(E.fromOf("tab1", 3), "tab:tab1:3");
});

test("seq: cleared storage still starts above the highest tab:<device>:<n> of the loaded record, and the result is kept", () => {
  const mem = new Map();
  const s = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v) };
  const entries = [{ from: "tab:tab1:4" }, { from: "TAB:TAB1:7" }, { from: "tab:tab2:50" }, { from: "knob:k1:99" }, {}];
  assert.equal(E.highestSeq("tab1", entries), 7);
  assert.equal(E.highestSeq("tab1", []), 0);
  assert.equal(E.nextSeq("tab1", s, 1, E.highestSeq("tab1", entries)), 8);
  assert.equal(mem.get("orbox-tab-seq:tab1"), "8");
  assert.equal(E.nextSeq("tab1", s, 1, 3), 9, "a counter above the record wins");
});

test("requests: the add and the void carry the ot and the tablet `by`, never a knob mark", () => {
  const add = E.addRequest("c1", "tab1", 1, node("event:induction").body, T, "OT3");
  assert.equal(add.ot, "OT3");
  assert.ok(add.entries.every((e) => e.from.startsWith("tab:")));
  assert.equal(add.by, "Tablet tab1");
  assert.equal(/^knob\s/i.test(add.by), false);
  const v = E.voidRequest("c1", "tab1", ["a"], "OT3");
  assert.deepEqual(Object.keys(v).sort(), ["action", "by", "caseId", "ids", "ot"]);
  assert.equal(v.ot, "OT3");
  assert.equal(/^knob\s/i.test(v.by), false);
  assert.equal("ot" in E.voidRequest("c1", "tab1", ["a"]), false);
});
