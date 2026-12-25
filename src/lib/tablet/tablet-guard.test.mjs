// Tests of the server-side tablet guards (F2), calling the route handlers directly. Run: node --test src/lib/tablet/tablet-guard.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

process.env.ORBOX_NOTE_STORE_DIR = mkdtempSync(join(tmpdir(), "tablet-guard-"));
process.env.ORBOX_PRIVATE_CASES_DIR ??= `${process.env.HOME}/eta-data/orbox-private-cases`;
process.env.ORBOX_ALLOWED_HOSTS = "localhost,127.0.0.1";
process.env.ORBOX_TABLETS = JSON.stringify({ OT3: "tab1" });
process.env.ORBOX_KNOBS = JSON.stringify({ OT3: "k1" });
const stub = join(process.env.ORBOX_NOTE_STORE_DIR, "empty.mjs");
writeFileSync(stub, "export {};");
const jiti = createJiti(import.meta.url, { alias: { "@": `${process.cwd()}/src`, "server-only": stub }, interopDefault: true });
const rec = await jiti.import(`${process.cwd()}/src/app/api/anaes-record/route.ts`);
const act = await jiti.import(`${process.cwd()}/src/app/api/anaes-record/active/route.ts`);
const T = await jiti.import(`${process.cwd()}/src/app/api/anaes-record/active/tablets.ts`);
const { listCases } = await jiti.import(`${process.cwd()}/src/lib/read-case.ts`);
const cases = await listCases();
const [X, Y] = [cases[0].id, cases[1].id];

const URL_ = "http://127.0.0.1:43145/api/anaes-record";
const post = (handler, url, body, headers = {}) => handler.POST(new Request(url, { method: "POST", headers: { "content-type": "application/json", host: "127.0.0.1:43145", ...headers }, body: JSON.stringify(body) }));
const setActive = (ot, caseId) => post(act, `${URL_}/active`, { ot, caseId });
// `t` is now: a knob add with no `made` is filed only when `t` + 10 min reaches the time its case became active.
const ev = (from) => ({ group: "event", entry: "induction", t: new Date().toISOString(), ...(from ? { from } : {}) });
const add = (body, headers) => post(rec, URL_, { action: "add", by: "Tablet tab1", ot: "OT3", ...body }, headers);
const voidIt = (caseId, ids, extra = {}, headers) => post(rec, URL_, { action: "void", caseId, by: "Tablet tab1", ids, ...extra }, headers);
const errOf = async (r) => (await r.json()).error;

test("tablet setting: env, then tablet-devices.json, then the default; a damaged one reads as the default", async () => {
  assert.deepEqual(await T.tabletDevices(), { OT3: "tab1" });
  process.env.ORBOX_TABLETS = JSON.stringify({ ot2: "tab-7", OT3: "bad name" });
  assert.deepEqual(await T.tabletDevices(), { OT2: "tab-7" });
  process.env.ORBOX_TABLETS = "{not json";
  writeFileSync(join(process.env.ORBOX_NOTE_STORE_DIR, "tablet-devices.json"), JSON.stringify({ OT1: "tab9" }));
  assert.deepEqual(await T.tabletDevices(), { OT1: "tab9" });
  writeFileSync(join(process.env.ORBOX_NOTE_STORE_DIR, "tablet-devices.json"), "[]");
  assert.deepEqual(await T.tabletDevices(), T.DEFAULT_TABLETS);
  process.env.ORBOX_TABLETS = JSON.stringify({ OT3: "tab1" });
});

test("rule 1: a tablet add from a Host off the list is 403", async () => {
  await setActive("OT3", X);
  const r = await add({ caseId: X, entry: ev("tab:tab1:1") }, { host: "evil.example" });
  assert.equal(r.status, 403);
  assert.equal((await add({ caseId: X, entry: ev("tab:tab1:1") })).status, 200);
});

test("rule 2: the add needs `ot`, and the case must be that OT's active case (409 case_closed)", async () => {
  await setActive("OT3", X);
  for (const [name, body] of [
    ["other case", { caseId: Y, ot: "OT3", entry: ev("tab:tab1:10") }],
    ["no ot", { caseId: X, ot: undefined, entry: ev("tab:tab1:11") }],
    ["bad ot", { caseId: X, ot: "../x", entry: ev("tab:tab1:13") }],
    ["second entry", { caseId: Y, ot: "OT3", entries: [ev(), ev("tab:tab1:14")] }],
    ["leading space, capitals", { caseId: Y, ot: "OT3", entry: ev(" TAB:tab1:15") }],
  ]) {
    const r = await add(body);
    assert.equal(r.status, 409, name);
    assert.equal(await errOf(r), "case_closed", name);
  }
  assert.equal((await add({ caseId: X, entry: ev(" tab:tab1:16") })).status, 200, "the active case takes it");
  assert.equal((await add({ caseId: X, ot: "OT1", entry: ev("tab:tab1:12") })).status, 403, "an OT with no tablet: the bound device is checked first");
  // a tablet `by` with no tab: from is not a tablet add (the dock names tablet-width browsers that way)
  assert.equal((await add({ caseId: Y, entry: ev() })).status, 200, "tablet by, no tab: from, on a closed case");
  assert.equal((await post(rec, URL_, { action: "add", caseId: Y, by: "Dr A", entry: ev() })).status, 200, "a person's add is not a tablet add");
});

test("rule 3: the device must be the one bound to the OT (from and by), else 403", async () => {
  await setActive("OT3", X);
  const msg = "That tablet is not set up for this operating room, so nothing was stored.";
  for (const [name, body] of [
    ["unbound from", { entry: ev("tab:tab9:1") }],
    ["unbound by", { by: "Tablet tab9", entry: ev("tab:tab1:2") }],
    ["second entry unbound", { entries: [ev("tab:tab1:3"), ev("tab:tab9:3")] }],
    ["unreadable device", { entry: ev("tab:::4") }],
    ["bad seq", { entry: ev("tab:tab1:x") }],
    ["OT with no tablet", { ot: "OT2", entry: ev("tab:tab1:5") }],
  ]) {
    if (name === "OT with no tablet") await setActive("OT2", X);
    const r = await add({ caseId: X, ...body });
    assert.equal(r.status, 403, name);
    assert.equal(await errOf(r), msg, name);
  }
  await setActive("OT3", X); // the OT2 step moved X; put it back
  assert.equal((await add({ caseId: X, by: "tablet TAB1", entry: ev("TAB:Tab1:6") })).status, 200, "case-insensitive");
  assert.equal((await add({ caseId: X, by: "Tablet\u00a0tab1", entry: ev("tab:tab1:7") })).status, 200, "NBSP in by");
  assert.equal((await add({ caseId: X, by: "Tab\u200blet tab9", entry: ev("tab:tab1:8") })).status, 403, "zero-width space does not hide the by");
});

test("rule 4: a tab: from already on the record (cancelled or not), or twice in the request, is 409", async () => {
  await setActive("OT3", X);
  const first = await add({ caseId: X, entry: ev("tab:tab1:40") });
  assert.equal(first.status, 200);
  const r = await add({ caseId: X, entry: ev(" TAB:tab1:40") });
  assert.equal(r.status, 409);
  assert.equal(await errOf(r), "That tablet entry is already in the record.");
  assert.equal((await voidIt(X, (await first.json()).ids, { ot: "OT3" })).status, 200);
  assert.equal((await add({ caseId: X, entry: ev("tab:tab1:40") })).status, 409, "still taken once cancelled");
  assert.equal((await add({ caseId: X, entries: [ev("tab:tab1:41"), ev("tab:tab1:41")] })).status, 409, "twice in one request");
  // one tap that holds a pair (neostigmine with glycopyrrolate): two drugs, one `from`
  const drug = (name, dose) => ({ ...ev("tab:tab1:48"), group: "drug", entry: "reversal", name, dose, unit: "mg", mode: "bolus" });
  assert.equal((await add({ caseId: X, entries: [drug("neostigmine", 2.5), drug("neostigmine", 5)] })).status, 409, "the same drug twice in one request");
  assert.equal((await add({ caseId: X, entries: [drug("neostigmine", 2.5), drug("glycopyrrolate", 0.4)] })).status, 200, "a pair");
  assert.equal((await add({ caseId: X, entries: [drug("neostigmine", 2.5), drug("glycopyrrolate", 0.4)] })).status, 409, "the pair again");
  assert.equal((await add({ caseId: X, entries: [ev("tab:tab1:42"), ev()] })).status, 200);
  assert.equal((await add({ caseId: X, entry: ev("tab:tab1:43") })).status, 200);
});

test("rule 5: a body mixing knob: and tab: sources is 400", async () => {
  await setActive("OT3", X);
  assert.equal((await add({ caseId: X, entries: [ev("knob:k1:1"), ev("tab:tab1:50")] })).status, 400);
  assert.equal((await add({ caseId: X, by: "Knob k1", entry: ev("tab:tab1:51") })).status, 400);
  assert.equal((await add({ caseId: X, entry: ev("tab:tab1:52") })).status, 200, "nothing of the refused ones was stored");
  const stored = (await (await rec.GET(new Request(`${URL_}?caseId=${X}`))).json()).record.entries.filter((e) => /^(knob|tab):.*:5[01]$|knob:k1:[12]$/.test(e.from ?? ""));
  assert.equal(stored.length, 0);
});

test("void: a tablet void is allowed while the case is active, with `ot` and not routed as a knob void", async () => {
  await setActive("OT3", X);
  const made = async (n) => { const r = await add({ caseId: X, entry: ev(`tab:tab1:${100 + n}`) }); assert.equal(r.status, 200); return (await r.json()).ids[0]; };
  const a = await made(1), b = await made(2);
  assert.equal((await voidIt(X, [a], { ot: "OT3" })).status, 200, "an older entry, case active");
  assert.equal((await voidIt(X, [b], { ot: "OT3" }, { host: "evil.example" })).status, 403, "Host off the list");
  assert.equal((await voidIt(X, [b], { ot: "OT3", by: "Tablet tab9" })).status, 403, "another device");
  assert.equal((await voidIt(X, [b], { ot: "OT2" })).status, 403, "an OT with no tablet bound");
  assert.equal((await voidIt(X, [b])).status, 200, "no ot, own newest within 10 s");
});

test("void exception: after the case closed, only the device's own newest entry within 10 s", async () => {
  await setActive("OT3", X);
  const made = async (n) => { const r = await add({ caseId: X, entry: ev(`tab:tab1:${200 + n}`) }); assert.equal(r.status, 200); return (await r.json()).ids[0]; };
  const id1 = await made(1), id2 = await made(2);
  await setActive("OT3", Y); // X is closed
  assert.equal((await voidIt(X, [id1], { ot: "OT3" })).status, 409, "not the newest");
  assert.equal(await errOf(await voidIt(X, [id1], { ot: "OT3" })), "case_closed");
  assert.equal((await voidIt(X, [id2], { ot: "OT3", by: "Tablet tab9" })).status, 403, "another device");
  // another device's entry is never "own": bind a second device to OT2 and let it try
  process.env.ORBOX_TABLETS = JSON.stringify({ OT3: "tab1", OT2: "tab2" });
  assert.equal((await voidIt(X, [id2], { ot: "OT2", by: "Tablet tab2" })).status, 409, "an entry of tab1 is not tab2's");
  process.env.ORBOX_TABLETS = JSON.stringify({ OT3: "tab1" });
  assert.equal((await voidIt(X, [id2], { ot: "OT3" })).status, 200, "own newest, inside 10 s, case closed");
  // after 10 s the exception ends
  await setActive("OT3", X);
  const id3 = await made(3);
  await setActive("OT3", Y);
  const realNow = Date.now; Date.now = () => realNow() + 11000;
  try { assert.equal((await voidIt(X, [id3], { ot: "OT3" })).status, 409, "after 10 s"); } finally { Date.now = realNow; }
  assert.equal((await voidIt(X, [id3], { ot: "OT3" })).status, 200, "still inside 10 s on the real clock");
});

test("knob bodies are untouched: a knob void with `ot` still takes the knob path, a person's void is still any case", async () => {
  await setActive("OT3", X);
  const k = await post(rec, URL_, { action: "add", caseId: X, ot: "OT3", by: "Knob k1", entry: ev("knob:k1:1") });
  assert.equal(k.status, 200);
  const kid = (await k.json()).ids[0];
  await setActive("OT3", Y);
  assert.equal((await post(rec, URL_, { action: "void", caseId: X, by: "Knob k1", ot: "OT3", ids: [kid] })).status, 200, "knob own newest within 10 s");
  assert.equal((await post(rec, URL_, { action: "add", caseId: Y, ot: "OT3", by: "Knob k1", entry: ev("knob:k1:2") })).status, 200);
  assert.equal((await post(rec, URL_, { action: "void", caseId: X, by: "Dr A", ids: ["nope"] })).status, 404, "a person's void is not guarded");
});

test("dock body shapes: a 'Tablet <3 chars>' by with no tab: from and no ot is not the tablet page (parity with c54ff54)", async () => {
  await setActive("OT3", X);
  const dockAdd = (by, caseId) => post(rec, URL_, { caseId, action: "add", by, entry: ev() });
  assert.equal((await dockAdd("Tablet x7k", X)).status, 200, "dock add on the active case");
  assert.equal((await dockAdd("Tablet x7k", Y)).status, 200, "dock add on a case that is not active");
  assert.equal((await post(rec, URL_, { caseId: X, action: "add", by: "Tablet tab9", ot: "OT3", entry: ev() })).status, 200, "a tablet-form by alone, even with an ot, is no tablet add");
  const r = await dockAdd("Tablet oam", Y);
  const id = (await r.json()).ids[0];
  await setActive("OT3", X);
  assert.equal((await post(rec, URL_, { caseId: Y, action: "void", by: "Tablet oam", id })).status, 200, "dock cancel (no ot) on a case that is not active");
  assert.equal((await post(rec, URL_, { caseId: X, action: "void", by: "Tablet oam", id: "nope" })).status, 404, "dock cancel of an unknown id is as before");
});

test("the tablet add checks the bound device before the active case (403, not 409)", async () => {
  await setActive("OT3", Y);
  assert.equal((await add({ caseId: X, by: "Tablet tab9", entry: ev("tab:tab9:900") })).status, 403);
  assert.equal((await add({ caseId: X, entry: ev("tab:tab1:901") })).status, 409);
});
