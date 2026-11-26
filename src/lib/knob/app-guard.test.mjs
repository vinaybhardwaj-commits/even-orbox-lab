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
const ev = (from) => ({ group: "event", entry: "induction", t: "2026-11-26T10:00:00Z", ...(from ? { from } : {}) });

test("A10c 1: a knob add is checked on the trimmed `from` (a leading space or capitals do not bypass it)", async () => {
  assert.equal((await setActive("OT3", X)).status, 200);
  for (const from of ["knob:t:1", " knob:t:2", "\tknob:t:3 ", "KNOB:t:4"]) {
    const refused = await add({ caseId: Y, ot: "OT3", entry: ev(from) });
    assert.equal(refused.status, 409, JSON.stringify(from));
    assert.equal((await add({ caseId: Y, entry: ev(from) })).status, 409, `no ot ${JSON.stringify(from)}`);
    assert.equal((await add({ caseId: Y, ot: "OT3", entries: [ev(), ev(from)] })).status, 409, `second entry ${JSON.stringify(from)}`);
  }
  assert.equal((await add({ caseId: X, ot: "OT3", entry: ev(" knob:t:9") })).status, 200); // the active case takes it
  assert.equal((await add({ caseId: Y, entry: ev() })).status, 200); // no knob `from`: not a knob write
});

test("A10c 2: the Host header must be on the allow-list (POST /active and knob adds); DNS rebinding is refused", async () => {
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
  assert.equal((await post(rec, "http://127.0.0.1:43145/api/anaes-record", { action: "void", caseId: X, by: "Knob other", ot: "OT3", ids: [id3] })).status, 409, "another device's entry");
  assert.equal((await voidIt([id3], { ot: "OT3" })).status, 200, "own newest entry within 10 s");
  // after 10 s the exception ends
  await setActive("OT3", X);
  const id4 = await made(4);
  await setActive("OT3", Y);
  const realNow = Date.now; Date.now = () => realNow() + 11000;
  try { assert.equal((await voidIt([id4], { ot: "OT3" })).status, 409); } finally { Date.now = realNow; }
  // a void with no knob mark (a person at the OR Box app) is untouched
  assert.equal((await post(rec, "http://127.0.0.1:43145/api/anaes-record", { action: "void", caseId: X, by: "Dr A", ids: [id4] })).status, 200);
});
