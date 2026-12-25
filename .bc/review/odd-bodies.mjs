// Odd requests at the record route of the BUILT app: X was active 60 to 30 minutes ago in OT3, Y is active now. No odd body may be stored, unless it means the same as a right one.
// Run: node .bc/review/odd-bodies.mjs
import { writeFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { EV, X, Y, add, addBody, check, done, http, iso, prepareSign, record, reopen, setActive, sign, SIGNER, startApp, tmp } from "./harness.mjs";
const store = tmp("odd"), now = Date.now(), MIN = 60000, at = (m) => iso(now + m * MIN);
writeFileSync(join(store, "knob-active-cases.json"), JSON.stringify({ OT3: Y }));
writeFileSync(join(store, "knob-active-audit.jsonl"), [["OT3", null, X, -60], ["OT3", X, Y, -30]].map(([ot, old, nu, m]) => JSON.stringify({ ev: "active-set", ot, old, new: nu, at: at(m) })).join("\n") + "\n");
const app = await startApp({ port: 47131, store });
let seq = 0;
const count = async (c) => (await record(app.url, c)).entries.length;
/** Sends the body and says whether the records are as before (refused) or have one more entry in `c` (stored). */
async function expect(what, body, want, c = X, headers) {
  const b = [await count(X), await count(Y)], r = await add(app.url, body, headers), a = [await count(X), await count(Y)];
  const more = [a[0] - b[0], a[1] - b[1]], stored = want === "stored" || typeof want === "object";
  const right = stored ? r.status === 200 && more[c === X ? 0 : 1] === (want.n ?? 1) && more[c === X ? 1 : 0] === 0 : r.status !== 200 && !more[0] && !more[1] && (want === "refused" || (Array.isArray(want) ? want : [want]).some((w) => w === r.status || w === r.error));
  check(right, `${what}: ${r.status} ${r.error ?? "stored"}`, { more });
  return r;
}
const inside = now - 45 * MIN, late = (over = {}, opt = {}) => ({ ...addBody(X, ++seq, { t: inside, made: inside, ...opt }), ...over });
try {
  await expect("a late entry inside the time of X", late(), "stored");
  const kept = (await record(app.url, X)).entries.at(-1);
  check(kept.made === undefined && kept.off === undefined && !JSON.stringify(await record(app.url, X)).includes('"made"'), "`made` is not on the record");
  // ---- the press time
  for (const [what, made] of [["after X closed", now - 10 * MIN], ["now", now], ["before X", now - 70 * MIN], ["4 s after the switch", now - 30 * MIN + 4000], ["10 h in the future", now + 600 * MIN]]) await expect(`made ${what}`, late({}, { made }), "case_closed");
  await expect("made 2 s after the switch", late({}, { made: now - 30 * MIN + 2000 }), "stored");
  for (const made of ["", " ", "yesterday", "2026", "2026-12-25", "12:30", null, 0, 1, now, true, [], {}, [iso(inside)], { t: iso(inside) }, `${iso(inside)} `, ` ${iso(inside)}`, iso(inside).replace("T", " "), iso(inside).replace("Z", ""), `${iso(inside)}${"0".repeat(60)}`, "Infinity", "NaN", "2026-13-45T99:99:99Z"]) await expect(`made ${JSON.stringify(made).slice(0, 44)}`, { ...late(), made }, "refused");
  const plus = new Date(inside + 330 * MIN).toISOString().replace("Z", "+05:30");
  await expect("made with the Indian offset", { ...late(), made: plus }, "stored");
  await expect("made with the wrong offset (5.5 h later)", { ...late(), made: iso(inside).replace("Z", "-05:30") }, "case_closed");
  // ---- `t` with and without `made`
  await expect("no made, t in the middle of X (older knob)", { ...late(), made: undefined }, "stored");
  await expect("no made, t 35 min ago: the press may have been after the end", addBody(X, ++seq, { t: now - 35 * MIN }), "case_closed");
  await expect("no made, t before X", addBody(X, ++seq, { t: now - 61 * MIN }), "case_closed");
  for (const t of ["", "soon", null, 0, {}, []]) await expect(`t ${JSON.stringify(t)}, no made`, { ...addBody(X, ++seq, {}), entry: { ...EV, t, from: `knob:k1:${seq}` } }, "refused");
  const noT = late(); delete noT.entry.t; await expect("no t at all, made right", noT, "refused");
  // ---- the shape of the entries
  const pair = (a, b, extra = {}) => ({ caseId: X, action: "add", by: "Knob k1", ot: "OT3", ...extra, entries: [a, b] });
  const ent = (n, t = inside, more = {}) => ({ ...EV, t: iso(t), from: `knob:k1:${n}`, ...more });
  await expect("two entries of two presses, both inside", pair(ent(++seq), ent(++seq, inside, { entry: "surgery_start" })), { n: 2 });
  await expect("two entries without made, one inside and one after", pair(ent(++seq), ent(++seq, now - 5 * MIN)), "case_closed");
  await expect("two entries with one from and one thing", pair(ent(++seq), ent(seq), { made: iso(inside) }), "That knob entry is already in the record.");
  await expect("the same with other letters and blanks", pair(ent(++seq), { ...ent(seq), from: ` KNOB:k1:${seq} `, entry: " Induction " }, { made: iso(inside) }), "refused");
  const drug = (n, name) => ({ group: "drug", entry: "reversal", name, dose: 1, unit: "mg", mode: "bolus", t: iso(inside), from: `knob:k1:${n}` });
  await expect("a pair: one from, two drugs", pair(drug(++seq, "neostigmine"), drug(seq, "glycopyrrolate"), { made: iso(inside) }), { n: 2 });
  await expect("the pair again", pair(drug(seq, "neostigmine"), drug(seq, "glycopyrrolate"), { made: iso(inside) }), "That knob entry is already in the record.");
  await expect("one half of the pair again", { ...late(), entry: drug(seq - 1, "neostigmine") }, "That knob entry is already in the record.");
  for (const entries of [[], null, "x", {}, [null], [[]], [1]]) await expect(`entries ${JSON.stringify(entries)}`, { caseId: X, action: "add", by: "Knob k1", ot: "OT3", made: iso(inside), entries }, "refused");
  // ---- the device and the OT
  for (const ot of [undefined, null, "", "OT4", "OT1", "ot 3", "__proto__", ["OT3"], { a: 1 }, 3]) await expect(`ot ${JSON.stringify(ot)}`, { ...late(), ot }, "refused");
  await expect("ot in small letters", { ...late(), ot: "ot3" }, "refused");
  for (const from of ["knob:k2:9", "knob::9", "knob:k1:", "knob:k1:x", "knob:K9:1", "knob:k1:12345678901234567"]) { const b = late(); b.entry.from = from; await expect(`from ${from}`, b, "refused"); }
  const caps = late(); caps.entry.from = `KNOB:K1:${seq}`; await expect("from in capitals, a new number", caps, ["stored", 403, 409].includes("stored") ? "stored" : "refused");
  await expect("by another knob", { ...late(), by: "Knob k2" }, 403);
  const plain = late(); delete plain.entry.from; await expect("by the knob, no from", plain, "stored");
  const human = late({ by: "Dr A" }); await expect("a knob from under a person's name, press inside", human, "stored");
  const human2 = late({ by: "Dr A" }, { made: now }); await expect("a knob from under a person's name, press now", human2, "case_closed");
  // ---- the case
  for (const caseId of ["", "no-such-case", "../x", "SIM-LAP-CHOLE", `${X} `, null, 7, [X]]) await expect(`caseId ${JSON.stringify(caseId)}`, { ...late(), caseId }, "refused");
  await expect("Y now", { ...late({}, { made: now }), caseId: Y }, "stored", Y);
  await expect("Y at a time when X was active", { ...late(), caseId: Y }, "case_closed");
  await http(app.url, "/api/anaes-record/active", { ot: "OT1", caseId: X });
  await expect("X is active in OT1 now, the knob of OT3 presses now", late({}, { made: Date.now() }), "case_closed");
  await http(app.url, "/api/anaes-record/active", { ot: "OT1", caseId: null });
  // ---- the host, a tablet and a knob in one, a long body
  const hostTest = (host) => new Promise((resolve, reject) => { const b = JSON.stringify(late()); const q = request(`${app.url}/api/anaes-record`, { method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(b), host } }, (r) => { r.resume(); r.on("end", () => resolve(r.statusCode)); }); q.on("error", reject); q.end(b); });
  for (const [host, want] of [["evil.example", 403], ["127.0.0.1.evil.example", 403], [`127.0.0.1:${app.port}`, 200]]) { const got = await hostTest(host); check(got === want, `Host ${host}: ${got}`); }
  const both = pair(ent(++seq), { ...ent(seq), from: "tab:tab1:1" }, { made: iso(inside) }); await expect("a knob and a tablet entry in one request", both, "refused");
  await expect("a body over the limit", { ...late(), pad: "x".repeat(70000) }, 413);
  // ---- a signed record
  await prepareSign(app.url, X); const signed = await sign(app.url, X); check(signed.status === 200, `signed ${signed.status} ${signed.error ?? ""}`);
  const no = await expect("a late entry for a signed record", late(), "record_signed"); check(!JSON.stringify(no.body).includes(SIGNER), "the answer has no name");
  await reopen(app.url, X); await expect("the same after the record was reopened", late(), "stored");
} finally { await app.stop(); }
done();
