// Tests of the app-side knob guards, calling the route handlers directly. Run: node --test src/lib/knob/app-guard.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

process.env.ORBOX_NOTE_STORE_DIR = mkdtempSync(join(tmpdir(), "knob-guard-"));
process.env.ORBOX_PRIVATE_CASES_DIR ??= `${process.env.HOME}/eta-data/orbox-private-cases`;
process.env.ORBOX_ALLOWED_HOSTS = "localhost,127.0.0.1,100.86.4.104:43147";
const stub = join(process.env.ORBOX_NOTE_STORE_DIR, "empty.mjs"); // "server-only" is a Next build marker; here it is an empty module
writeFileSync(stub, "export {};");
const jiti = createJiti(import.meta.url, { alias: { "@": `${process.cwd()}/src`, "server-only": stub }, interopDefault: true });
const A = await jiti.import(`${process.cwd()}/src/lib/knob/active.ts`);
const rec = await jiti.import(`${process.cwd()}/src/app/api/anaes-record/route.ts`);
const act = await jiti.import(`${process.cwd()}/src/app/api/anaes-record/active/route.ts`);
const { listCases } = await jiti.import(`${process.cwd()}/src/lib/read-case.ts`);
const cases = await listCases();
const [X, Y] = [cases[0].id, cases[1].id];

const post = (handler, url, body, headers = {}) => handler.POST(new Request(url, { method: "POST", headers: { "content-type": "application/json", host: "127.0.0.1:43145", ...headers }, body: JSON.stringify(body) }));
const setActive = (ot, caseId, headers) => post(act, "http://127.0.0.1:43145/api/anaes-record/active", { ot, caseId }, headers);
const add = (body, headers) => post(rec, "http://127.0.0.1:43145/api/anaes-record", { action: "add", by: "Knob t", ...body }, headers);
const bind = (device) => { process.env.ORBOX_KNOBS = JSON.stringify({ OT3: device }); }; // the knob setting: which device is bound to OT3
// `t` is now: a knob add with no `made` is filed only when `t` + 10 min reaches the time its case became active.
const ev = (from) => ({ group: "event", entry: "induction", t: new Date().toISOString(), ...(from ? { from } : {}) });

test("A10c 1: a knob add is checked on the trimmed `from` (a leading space or capitals do not bypass it)", async () => {
  bind("t");
  assert.equal((await setActive("OT3", X)).status, 200);
  for (const from of ["knob:t:1", " knob:t:2", "\tknob:t:3 ", "KNOB:t:4"]) {
    const refused = await add({ caseId: Y, ot: "OT3", entry: ev(from) });
    assert.equal(refused.status, 409, JSON.stringify(from));
    assert.equal((await add({ caseId: Y, entry: ev(from) })).status, 409, `no ot ${JSON.stringify(from)}`);
    assert.equal((await add({ caseId: Y, ot: "OT3", entries: [ev(), ev(from)] })).status, 409, `second entry ${JSON.stringify(from)}`);
  }
  assert.equal((await add({ caseId: X, ot: "OT3", entry: ev(" knob:t:9") })).status, 200); // the active case takes it
  assert.equal((await add({ caseId: Y, by: "Dr A", entry: ev() })).status, 200); // no knob `from`, not a knob `by`: not a knob write
});

test("A10c 2: the Host header must be on the allow-list (POST /active and knob adds); DNS rebinding is refused", async () => {
  bind("t");
  assert.equal(A.hostAllowed("localhost:43145"), true);
  assert.equal(A.hostAllowed("100.86.4.104:43147"), true);
  assert.equal(A.hostAllowed("100.86.4.104:1"), false);
  assert.equal(A.hostAllowed("evil.example"), false);
  assert.equal(A.hostAllowed(null), false);
  assert.equal(A.hostAllowed("127.0.0.1.evil.example"), false);
  const evil = { host: "evil.example", origin: "http://evil.example" };
  assert.equal((await setActive("OT3", X, evil)).status, 403);
  assert.equal((await setActive("OT3", X, { host: "100.86.4.104:43147" })).status, 200);
  assert.equal((await add({ caseId: X, ot: "OT3", entry: ev("knob:t:20") }, { host: "evil.example" })).status, 403);
  assert.equal((await add({ caseId: X, ot: "OT3", entry: ev("knob:t:21") }, { host: "localhost:43145" })).status, 200);
  assert.equal((await post(rec, "http://evil.example/x", { action: "void", caseId: X, by: "Knob t", ot: "OT3", ids: ["x"] }, { host: "evil.example" })).status, 403);
});

test("A10c 3: a knob void needs the case to be active, except the device's own newest entry within 10 s", async () => {
  bind("vd");
  await setActive("OT3", X);
  const made = async (n) => { const r = await add({ caseId: X, ot: "OT3", entry: ev(`knob:vd:${n}`), by: "Knob vd" }); assert.equal(r.status, 200); return (await r.json()).ids[0]; };
  const id1 = await made(1), id2 = await made(2);
  const voidIt = (ids, extra = {}) => post(rec, "http://127.0.0.1:43145/api/anaes-record", { action: "void", caseId: X, by: "Knob vd", ids, ...extra });
  // while active: any entry can be voided (with the OT)
  assert.equal((await voidIt([id1], { ot: "OT3" })).status, 200);
  const id3 = await made(3);
  await setActive("OT3", Y); // X is closed
  assert.equal((await voidIt([id2], { ot: "OT3" })).status, 409, "not the newest entry");
  assert.equal((await voidIt([id2])).status, 409, "no ot");
  assert.equal((await post(rec, "http://127.0.0.1:43145/api/anaes-record", { action: "void", caseId: X, by: "Knob other", ot: "OT3", ids: [id3] })).status, 403, "another device is not the bound knob (J2)");
  assert.equal((await voidIt([id3], { ot: "OT3" })).status, 200, "own newest entry within 10 s");
  // after 10 s the exception ends
  await setActive("OT3", X);
  const id4 = await made(4);
  await setActive("OT3", Y);
  const realNow = Date.now; Date.now = () => realNow() + 11000;
  try { assert.equal((await voidIt([id4], { ot: "OT3" })).status, 409); } finally { Date.now = realNow; }
  // a tablet void (no knob `by`) of a knob entry is allowed on any case (J1)
  assert.equal((await post(rec, "http://127.0.0.1:43145/api/anaes-record", { action: "void", caseId: X, by: "Dr A", ids: [id4] })).status, 200);
});

test("A10c-F3: an add whose `by` looks like a knob but has no knob `from` gets the knob check", async () => {
  bind("g");
  await setActive("OT3", X);
  for (const by of ["Knob g", "KNOB G", "\u200bKnob g", "Kno\u200db g", "KNOB\u00a0G", "\uff2bnob g"]) {
    assert.equal((await add({ caseId: Y, by, entry: ev() })).status, 409, JSON.stringify(by));
    assert.equal((await add({ caseId: Y, by, ot: "OT3", entry: ev() })).status, 409, `ot ${JSON.stringify(by)}`);
  }
  assert.equal((await add({ caseId: X, by: "Knob g", ot: "OT3", entry: ev() })).status, 200); // the active case takes it
  assert.equal((await add({ caseId: Y, by: "Dr A", entry: ev() })).status, 200); // a person
});

test("A10c-F2 / J1: a tablet void of a knob entry is allowed on a closed case whatever `by` says (only the exact knob form is a knob void)", async () => {
  bind("fz");
  await setActive("OT3", X);
  const id = async (n) => { const r = await add({ caseId: X, ot: "OT3", by: "Knob fz", entry: ev(`knob:fz:${n}`) }); assert.equal(r.status, 200); return (await r.json()).ids[0]; };
  const ids = []; for (let n = 1; n <= 6; n++) ids.push(await id(n));
  await setActive("OT3", Y); // X is closed
  for (const [k, by] of ["Knob\u200bg", "\u200bKnob g", "Knob_g", "Tablet", "Dr A"].entries()) {
    const r = await post(rec, "http://127.0.0.1:43145/api/anaes-record", { action: "void", caseId: X, by, ids: [ids[k]] });
    assert.equal(r.status, k === 1 ? 409 : 200, JSON.stringify(by)); // only the second is the knob form after cleaning: a knob void with no ot on a closed case
  }
  const plain = await (await add({ caseId: Y, by: "Dr A", entry: ev() })).json();
  assert.equal((await post(rec, "http://127.0.0.1:43145/api/anaes-record", { action: "void", caseId: Y, by: "Dr A", ids: [plain.ids[0]] })).status, 200);
});

test("J1: a tablet void of a knob entry works on the active case, after the knob moved to another case and after release (a signed record refuses every void, knob entry or not, with its own plain sentence)", async () => {
  bind("tb");
  const tablet = (ids, by) => post(rec, "http://127.0.0.1:43145/api/anaes-record", { action: "void", caseId: X, ...(by ? { by } : {}), ids });
  for (const [n, after] of [[1, "active"], [2, "moved"], [3, "released"]]) {
    await setActive("OT3", X);
    const r = await add({ caseId: X, ot: "OT3", by: "Knob tb", entry: ev(`knob:tb:${n}`) }); assert.equal(r.status, 200);
    const id = (await r.json()).ids[0];
    if (after === "moved") await setActive("OT3", Y);
    if (after === "released") await setActive("OT3", null);
    const out = await tablet([id], n % 2 ? undefined : "Dr A");
    const body = await out.json();
    assert.equal(out.status, 200, `${after}: ${JSON.stringify(body)}`);
    assert.ok(body.record.entries.some((e) => e.voids === id), after);
  }
});

test("J2: a knob add or void naming a device that is not the knob bound to its OT is refused 403 and nothing is stored", async () => {
  bind("knob1");
  await setActive("OT3", X);
  const count = async () => (await (await rec.GET(new Request(`http://127.0.0.1:43145/api/anaes-record?caseId=${X}`))).json()).record.entries.length;
  const before = await count();
  for (const body of [{ ot: "OT3", entry: ev("knob:knob2:1") }, { ot: "OT3", by: "Knob knob2", entry: ev() }, { ot: "OT3", entries: [ev("knob:knob1:90"), ev("knob:knob2:91")] }, { ot: "OT3", entry: ev("knob:knob1:x") }, { ot: "OT9", entry: ev("knob:knob1:92") }]) {
    const r = await add({ caseId: X, ...body, by: body.by ?? "Dr A" });
    assert.equal(r.status, 403, JSON.stringify(body));
    assert.doesNotMatch(JSON.stringify(await r.json()), /case_closed/);
  }
  assert.equal(await count(), before, "nothing stored");
  const ok = await add({ caseId: X, ot: "OT3", by: "Knob knob1", entry: ev("knob:knob1:1") });
  assert.equal(ok.status, 200);
  const id = (await ok.json()).ids[0];
  assert.equal((await post(rec, "http://127.0.0.1:43145/api/anaes-record", { action: "void", caseId: X, by: "Knob knob2", ot: "OT3", ids: [id] })).status, 403);
  assert.equal((await post(rec, "http://127.0.0.1:43145/api/anaes-record", { action: "void", caseId: X, by: "Knob knob1", ot: "OT3", ids: [id] })).status, 200);
});

test("A10e B2: only the exact knob `by` form is a knob; ordinary names are tablet adds", async () => {
  await setActive("OT3", X);
  for (const by of ["Knobloch", "Knoblauch A", "knobby", "K. Nobel", "Dr Knobel", "Knobg", "Knob_g", "K-n-o-b"]) {
    assert.equal((await add({ caseId: Y, by, entry: ev() })).status, 200, JSON.stringify(by));
  }
  for (const by of ["Knob g", "knob g", "KNOB G", "​Knob g", "K‍nob g", "Ｋｎｏｂ g", "Knob g", " Knob g "]) {
    assert.equal((await add({ caseId: Y, by, entry: ev() })).status, 409, JSON.stringify(by));
  }
});
