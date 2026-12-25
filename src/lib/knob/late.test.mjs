// Late knob entries at the record route: filed in the case they were made for while it is unsigned, never in another. Run: node --test src/lib/knob/late.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

const root = mkdtempSync(join(tmpdir(), "knob-late-"));
process.env.ORBOX_NOTE_STORE_DIR = root;
process.env.ORBOX_PRIVATE_CASES_DIR ??= `${process.env.HOME}/eta-data/orbox-private-cases`;
process.env.ORBOX_ALLOWED_HOSTS = "localhost,127.0.0.1";
process.env.ORBOX_KNOBS = JSON.stringify({ OT3: "k1" });
process.env.ORBOX_TABLETS = JSON.stringify({ OT3: "tab1" });
// While `stuck` is set, the write of that case's record does not end. Patched before the modules are loaded, because the loader keeps the functions it finds then.
let stuck = null;
const realRename = fsp.rename;
fsp.rename = async (from, to) => { if (stuck && String(to).endsWith(`anaes-record-${stuck.caseId}.json`)) { stuck.reached(); await stuck.released; } return realRename(from, to); };
syncBuiltinESMExports();
const stub = join(root, "empty.mjs");
writeFileSync(stub, "export {};");
const jiti = createJiti(import.meta.url, { alias: { "@": `${process.cwd()}/src`, "server-only": stub }, interopDefault: true });
const rec = await jiti.import(`${process.cwd()}/src/app/api/anaes-record/route.ts`);
const S = await jiti.import(`${process.cwd()}/src/lib/anaes-record/store.ts`);
const menuRoute = await jiti.import(`${process.cwd()}/src/app/api/anaes-record/knob-menu/route.ts`);
const { buildMenu } = await jiti.import(`${process.cwd()}/src/lib/knob/menu.ts`);
const { listCases } = await jiti.import(`${process.cwd()}/src/lib/read-case.ts`);
const cases = await listCases();
const [X, Y] = [cases[0].id, cases[1].id];

const URL_ = "http://127.0.0.1:43145/api/anaes-record";
const post = (body) => rec.POST(new Request(URL_, { method: "POST", headers: { "content-type": "application/json", host: "127.0.0.1:43145" }, body: JSON.stringify(body) }));
const T0 = Date.now() - 3600000;
const iso = (min) => new Date(T0 + min * 60000).toISOString();
const line = (min, old, next) => JSON.stringify({ ev: "active-set", ot: "OT3", old, new: next, at: iso(min) });
/** X from minute 10 to minute 20, then Y. */
const XY = [line(10, null, X), line(20, X, Y)];
function world(active, lines) {
  writeFileSync(join(root, "knob-active-cases.json"), JSON.stringify(active ? { OT3: active } : {}));
  writeFileSync(join(root, "knob-active-audit.jsonl"), lines.map((l) => `${l}\n`).join(""));
}
let seq = 0;
const ev = (t, from = `knob:k1:${++seq}`) => ({ group: "event", entry: "induction", t, from });
const knob = (caseId, extra) => post({ caseId, action: "add", by: "Knob k1", ot: "OT3", ...extra });
const answer = async (p) => { const r = await p; const body = await r.json(); return [r.status, body.error, body]; };
const entries = async (caseId) => (await S.readRecord(caseId)).entries;
/** Every record file of the store, as text: to see that no other case was written. */
const files = () => Object.fromEntries(readdirSync(root).filter((f) => f.startsWith("anaes-record-")).sort().map((f) => [f, readFileSync(join(root, f), "utf8")]));
const sign = async (caseId) => {
  const held = await S.readRecord(caseId);
  writeFileSync(join(root, `anaes-record-${caseId}.json`), JSON.stringify({ ...held, signed: { name: "Dr Signer", at: new Date().toISOString() } }));
};
const unsign = async (caseId) => writeFileSync(join(root, `anaes-record-${caseId}.json`), JSON.stringify({ ...(await S.readRecord(caseId)), signed: null }));

test("a late entry is stored in its own case, byte for byte as one stored on time (apart from id and made_at), with no `made`; no other case is written", async () => {
  world(X, [line(10, null, X)]);
  const entry = ev(iso(14), "knob:k1:100");
  const onTime = await answer(knob(X, { made: iso(15), entry }));
  assert.equal(onTime[0], 200, onTime[1]);
  const first = (await entries(X)).at(-1);
  writeFileSync(join(root, `anaes-record-${X}.json`), JSON.stringify({ ...(await S.readRecord(X)), entries: [] }));
  world(Y, XY); // X closed
  const before = files();
  const late = await answer(knob(X, { made: iso(15), entry }));
  assert.equal(late[0], 200, late[1]);
  const second = (await entries(X)).at(-1);
  const bare = ({ id, made_at, ...rest }) => { assert.ok(id && made_at); return JSON.stringify(rest); };
  assert.equal(bare(second), bare(first));
  assert.equal("made" in second, false);
  assert.doesNotMatch(readFileSync(join(root, `anaes-record-${X}.json`), "utf8"), /"made"/);
  const after = files();
  for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) if (name !== `anaes-record-${X}.json`) assert.equal(after[name], before[name], name);
});

test("an entry made after the close is refused, also after that case is active again, and also when its `t` is before the close", async () => {
  world(Y, XY);
  const before = files();
  for (const t of [iso(30), iso(18)]) assert.deepEqual((await answer(knob(X, { made: iso(30), entry: ev(t) }))).slice(0, 2), [409, "case_closed"]);
  world(X, [...XY, line(40, Y, X)]); // X again
  for (const t of [iso(30), iso(18)]) assert.deepEqual((await answer(knob(X, { made: iso(30), entry: ev(t) }))).slice(0, 2), [409, "case_closed"]);
  assert.deepEqual(files(), before, "no case was written");
  // and never into the case that is active instead
  assert.equal((await answer(knob(Y, { made: iso(15), entry: ev(iso(15)) })))[1], "case_closed");
  assert.deepEqual(files(), before);
});

test("`made` decides: inside, with a `t` ten minutes before the start, it is stored", async () => {
  world(X, [line(20, null, X)]);
  assert.equal((await answer(knob(X, { made: iso(20), entry: ev(iso(10)) })))[0], 200);
});

test("`made` that is not a time is 400 and nothing is stored", async () => {
  world(X, [line(10, null, X)]);
  const before = files();
  for (const made of ["", "soon", "2026-12-25", 5, null, `${iso(15)}${" ".repeat(20)}`]) {
    assert.deepEqual((await answer(knob(X, { made, entry: ev(iso(15)) }))).slice(0, 2), [400, "The entry has no time."], JSON.stringify(made));
  }
  assert.deepEqual(files(), before);
});

test("without `made`, active case: a `t` up to 10 minutes before the start is stored, an older one is not; both entries of a pair must pass", async () => {
  world(X, [line(30, null, X)]);
  assert.equal((await answer(knob(X, { entry: ev(iso(20)) })))[0], 200);
  assert.equal((await answer(knob(X, { entry: ev(iso(19)) })))[1], "case_closed");
  const n = (await entries(X)).length;
  assert.equal((await answer(knob(X, { entries: [ev(iso(31), "knob:k1:900"), ev(iso(1), "knob:k1:901")] })))[1], "case_closed");
  assert.equal((await answer(knob(X, { entry: ev("no time") })))[1], "case_closed");
  assert.equal((await entries(X)).length, n);
});

test("without `made`, closed case: stored only when `t` + 10 minutes is not after the end (with the slack)", async () => {
  world(Y, [line(0, null, X), line(20, X, Y)]);
  const at = (ms) => new Date(T0 + ms).toISOString();
  assert.equal((await answer(knob(X, { entry: ev(at(10 * 60000 + 3000)) })))[0], 200);
  assert.equal((await answer(knob(X, { entry: ev(at(10 * 60000 + 3001)) })))[1], "case_closed");
  assert.equal((await answer(knob(X, { entry: ev(iso(19)) })))[1], "case_closed");
});

test("a signed record answers 409 record_signed with no name, for the active case and for a closed one; an entry made after the close still says case_closed", async () => {
  for (const [active, lines] of [[X, [line(10, null, X)]], [Y, XY]]) {
    world(active, lines);
    await sign(X);
    const before = files();
    const [code, error, body] = await answer(knob(X, { made: iso(15), entry: ev(iso(15)) }));
    assert.deepEqual([code, error], [409, "record_signed"]);
    assert.deepEqual(body, { error: "record_signed" });
    assert.deepEqual(files(), before);
    await unsign(X);
  }
  await sign(X);
  assert.equal((await answer(knob(X, { made: iso(30), entry: ev(iso(30)) })))[1], "case_closed");
  await unsign(X);
});

test("signed is checked before `already in the record`: a resend to a signed record answers record_signed", async () => {
  world(X, [line(10, null, X)]);
  const entry = ev(iso(15), "knob:k1:500");
  assert.equal((await answer(knob(X, { made: iso(15), entry })))[0], 200);
  assert.equal((await answer(knob(X, { made: iso(15), entry })))[1], "That knob entry is already in the record.");
  await sign(X);
  assert.deepEqual((await answer(knob(X, { made: iso(15), entry }))).slice(0, 2), [409, "record_signed"]);
  await unsign(X);
});

test("a record signed between the check and the write also answers record_signed", async () => {
  world(X, [line(10, null, X)]);
  // The route reads the record, then writes. A sign queued on the same record just before the write makes apply.ts refuse.
  const file = join(root, `anaes-record-${X}.json`);
  const held = await S.readRecord(X);
  let reads = 0;
  const realParse = JSON.parse;
  JSON.parse = (text, ...rest) => {
    const value = realParse(text, ...rest);
    // the first read of the record is the route's own check: sign the file right after it
    if (value?.caseId === X && Array.isArray(value.entries) && ++reads === 1) writeFileSync(file, JSON.stringify({ ...held, signed: { name: "Dr Signer", at: iso(16) } }));
    return value;
  };
  try {
    const [code, error] = await answer(knob(X, { made: iso(15), entry: ev(iso(15)) }));
    assert.deepEqual([code, error], [409, "record_signed"]);
  } finally { JSON.parse = realParse; }
  await unsign(X);
});

test("one entry sent several times at once is stored once; different ones sent at once are all stored; a refusal does not block the next", async () => {
  world(X, [line(10, null, X)]);
  const from = "knob:k1:700";
  const same = await Promise.all(Array.from({ length: 6 }, () => answer(knob(X, { made: iso(15), entry: ev(iso(15), from) }))));
  assert.deepEqual(same.map(([code]) => code).sort(), [200, 409, 409, 409, 409, 409]);
  assert.equal((await entries(X)).filter((e) => e.from === from).length, 1);
  const four = [701, 702, 703, 704].map((n) => `knob:k1:${n}`);
  const codes = await Promise.all(four.map((f) => answer(knob(X, { made: iso(15), entry: ev(iso(15), f) }))));
  assert.deepEqual(codes.map(([code]) => code), [200, 200, 200, 200]);
  assert.deepEqual((await entries(X)).filter((e) => four.includes(e.from)).map((e) => e.from).sort(), four);
  const [unknown, next] = await Promise.all([answer(knob("no-such-case", { made: iso(15), entry: ev(iso(15)) })), answer(knob(X, { made: iso(15), entry: ev(iso(15)) }))]);
  assert.deepEqual([unknown[0], next[0]], [404, 200]);
});

test("an add of one case whose write never ends does not stop an add of another case; the adds of that case wait their turn", async () => {
  world(Y, XY);
  let reached, release;
  const atWrite = new Promise((done) => { reached = done; });
  stuck = { caseId: X, reached, released: new Promise((done) => { release = done; }) };
  const soon = (p) => Promise.race([p, new Promise((done) => setTimeout(done, 2000, ["still waiting"]))]);
  let first, second;
  try {
    first = answer(knob(X, { made: iso(15), entry: ev(iso(15), "knob:k1:800") }));
    await atWrite;
    second = answer(knob(X, { made: iso(15), entry: ev(iso(15), "knob:k1:801") }));
    assert.equal((await soon(answer(knob(Y, { made: iso(25), entry: ev(iso(25), "knob:k1:802") }))))[0], 200);
    assert.equal((await soon(second))[0], "still waiting");
  } finally { stuck = null; release(); }
  assert.deepEqual([(await first)[0], (await second)[0]], [200, 200]);
  // the list of turns is not visible from here: a later add to the same case is answered as before
  assert.equal((await answer(knob(X, { made: iso(15), entry: ev(iso(15), "knob:k1:803") })))[0], 200);
  assert.deepEqual((await entries(X)).filter((e) => /^knob:k1:80/.test(e.from)).map((e) => e.from), ["knob:k1:800", "knob:k1:801", "knob:k1:803"]);
});

test("an add that comes while others of its case still wait joins the end of the turns, also just after one of them has ended", async () => {
  world(Y, XY);
  /** The next write of X stops here until it is let go. */
  const gate = () => { let reached, release; const at = new Promise((done) => { reached = done; }); stuck = { caseId: X, reached, released: new Promise((done) => { release = done; }) }; return { at, release }; };
  const send = (n) => answer(knob(X, { made: iso(15), entry: ev(iso(15), `knob:k1:${n}`) }));
  try {
    const one = gate(), first = send(810);
    await one.at;
    const second = send(811); // waits for the first
    await new Promise((done) => setTimeout(done, 20));
    const two = gate(); // the write of the second stops too
    one.release();
    assert.equal((await first)[0], 200);
    await two.at;
    const again = send(811); // the knob sends the second one again while its write is under way
    await new Promise((done) => setTimeout(done, 50));
    stuck = null; two.release();
    assert.deepEqual([(await second)[0], (await again)[0]], [200, 409]);
  } finally { stuck = null; }
  assert.equal((await entries(X)).filter((e) => e.from === "knob:k1:811").length, 1);
});

test("a press just after a direct switch to the next patient does not get into the old case", async () => {
  world(Y, XY);
  const at = (ms) => new Date(T0 + 20 * 60000 + ms).toISOString();
  assert.equal((await answer(knob(X, { made: at(2000), entry: ev(at(2000)) })))[0], 200, "2 s: a difference between the clocks");
  for (const ms of [4000, 12000]) assert.deepEqual((await answer(knob(X, { made: at(ms), entry: ev(at(ms)) }))).slice(0, 2), [409, "case_closed"], `${ms} ms`);
});

test("the history cannot be read: the case on the table takes its entry, another case gives 500, so the knob keeps the entry and tries again", async () => {
  world(X, []);
  const path = join(root, "knob-active-audit.jsonl");
  rmSync(path);
  mkdirSync(path);
  try {
    assert.equal((await answer(knob(X, { made: iso(15), entry: ev(iso(15)) })))[0], 200);
    const n = (await entries(Y)).length;
    const [code, error] = await answer(knob(Y, { made: iso(15), entry: ev(iso(15)) }));
    assert.equal(code, 500);
    assert.match(error, /try again/);
    assert.equal((await entries(Y)).length, n);
  } finally { rmSync(path, { recursive: true }); }
});

test("tablet adds, knob voids and tablet voids are as before; a person's add to a signed record keeps the sentence with the name", async () => {
  world(Y, XY);
  const person = await answer(post({ caseId: X, action: "add", by: "Dr A", entry: { group: "event", entry: "induction", t: iso(30) } }));
  assert.equal(person[0], 200);
  const tab = (caseId) => post({ caseId, action: "add", by: "Tablet tab1", ot: "OT3", made: iso(15), entry: ev(iso(15), `tab:tab1:${++seq}`) });
  assert.equal((await answer(tab(X)))[1], "case_closed", "a tablet add has no late rule: `made` is not read");
  assert.equal((await answer(tab(Y)))[0], 200);
  const knobEntry = (await entries(X)).find((e) => e.from?.startsWith("knob:"));
  const realNow = Date.now; Date.now = () => realNow() + 11000; // past the knob's own 10 s exception
  try { assert.equal((await answer(post({ caseId: X, action: "void", by: "Knob k1", ot: "OT3", ids: [knobEntry.id] })))[1], "case_closed", "knob void on a closed case"); } finally { Date.now = realNow; }
  assert.equal((await answer(post({ caseId: X, action: "void", by: "Tablet tab1", ot: "OT3", ids: [knobEntry.id] })))[1], "case_closed", "tablet void on a closed case");
  await sign(X);
  assert.match((await answer(post({ caseId: X, action: "add", by: "Dr A", entry: { group: "event", entry: "induction", t: iso(30) } })))[1], /signed by Dr Signer/);
  await unsign(X);
});

test("the menu answer says `late: true` beside the menu's own fields; buildMenu does not", async () => {
  const r = await menuRoute.GET(new Request(`http://127.0.0.1:43145/api/anaes-record/knob-menu?caseId=${X}`));
  const body = await r.json();
  assert.equal(r.status, 200, body.error);
  assert.equal(body.late, true);
  assert.equal(body.caseId, X);
  assert.ok(!("late" in buildMenu(X, "A case", await S.readRecord(X))));
});
