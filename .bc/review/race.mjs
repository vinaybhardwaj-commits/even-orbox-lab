// Real HTTP races against the BUILT app and gateway: cases change, records are signed and reopened, a person writes, four direct adders and two knobs press, all at the same time.
// Afterwards every answer is judged by the history: X/Y came and went in the last hour (seeded), then change every 0 to 30 ms.
// Run: node .bc/review/race.mjs [seconds]   (PORT0 for the ports)
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { EV, Knob, SIGNER, X, Y, add, addBody, history, iso, prepareSign, record, reopen, rnd, setActive, sign, sleep, startApp, startGw, tmp, write } from "./harness.mjs";
const SECONDS = Number(process.argv[2] ?? 60), base = Number(process.env.PORT0 ?? 47400), MIN = 60000, FAR = 15000, NEAR = 3000, MAX_OFF = 10 * MIN;
const store = tmp("race"), t0 = Date.now(), at = (m) => iso(t0 + m * MIN);
const seed = [["OT3", null, X, -60], ["OT3", X, Y, -40], ["OT3", Y, X, -20], ["OT3", X, null, -10], ["OT3", null, Y, -5]];
writeFileSync(join(store, "knob-active-cases.json"), JSON.stringify({ OT3: Y }));
writeFileSync(join(store, "knob-active-audit.jsonl"), seed.map(([ot, old, nu, m]) => JSON.stringify({ ev: "active-set", ot, old, new: nu, at: at(m) })).join("\n") + "\n");
const app = await startApp({ port: base, store }), gw = await startGw({ port: base + 1, appUrl: app.url });
const pick = (l) => l[rnd(l.length)]; let running = true, changes = 0, signatures = 0, names = 0; const sent = [], signedSpans = { [X]: [], [Y]: [] };
await prepareSign(app.url, X); await prepareSign(app.url, Y);
let next = 0;
/** A press: now, in the last hour, or near one of the old edges. */
const moment = () => { const r = rnd(10); return r < 4 ? Date.now() : r < 7 ? t0 - rnd(62) * MIN - rnd(60000) : t0 + pick(seed)[3] * MIN + rnd(80001) - 40000; };
function note(e, r) { sent.push({ ...e, answered: Date.now(), ...r }); if (JSON.stringify(r).includes(SIGNER)) names++; }
const direct = async () => { while (running) {
  const caseId = pick([X, Y]), press = moment(), known = rnd(10) < 7, off = pick([0, 0, 2, 5, 10]) * MIN, seq = ++next, t = press - off, sentAt = Date.now();
  const r = await add(app.url, addBody(caseId, seq, { t, ...(known ? { made: press } : {}) }));
  note({ dev: "k1", ot: "OT3", caseId, seq, press, known, t, sentAt }, { ok: r.status === 200, error: r.error, status: r.status }); await sleep(rnd(12));
} };
const knob = async (dev, ot) => { const k = await Knob.link(base + 1, dev); while (running) {
  const caseId = pick([X, Y]), press = moment(), known = rnd(10) < 7, off = pick([0, 0, 2, 5, 10]), seq = ++next, t = press - off * MIN, sentAt = Date.now();
  const a = await k.ask({ type: "entry", seq, caseId, t: iso(t), body: { entry: EV }, ...(known ? { off } : {}) }, "ack");
  note({ dev, ot, caseId, seq, press, known, t, sentAt, viaGateway: true }, { ok: a.ok, error: a.error, retry: a.retry }); await sleep(rnd(15));
} k.close(); };
const switches = async () => { while (running) { const r = rnd(10); await setActive(app.url, r < 7 ? pick([X, Y, null]) : pick([X, Y]), r < 7 ? "OT3" : pick(["OT1", "OT2"])); changes++; await sleep(rnd(31)); } };
const signer = async (c) => { while (running) { await sleep(rnd(250)); const from = Date.now(), r = await sign(app.url, c); if (r.status !== 200) continue; const sure = Date.now(); signatures++; await sleep(rnd(120)); const until = Date.now(); const o = await reopen(app.url, c); if (o.status === 200) signedSpans[c].push({ from, sure, until, open: Date.now() }); } };
const person = async () => { while (running) { await write(app.url, pick([X, Y]), { action: "add", entry: { ...EV, t: iso(Date.now()) } }); await sleep(rnd(60)); } };
const all = [direct(), direct(), direct(), direct(), knob("k1", "OT3"), knob("k2", "OT1"), switches(), switches(), signer(X), signer(Y), person()];
await sleep(SECONDS * 1000); running = false; await Promise.all(all);
for (const c of [X, Y]) await reopen(app.url, c);
// ---- judge
const lines = history(store).map((l) => JSON.parse(l)).map((l) => ({ ...l, at: Date.parse(l.at) }));
/** The times of a case in an OT, from the history: [start, end], end Infinity when still open. */
const spansOf = (ot) => { const out = []; for (const l of lines.filter((x) => x.ot === ot)) { if (out.length && out.at(-1).end === Infinity) out.at(-1).end = l.at; if (l.new) out.push({ c: l.new, start: l.at, end: Infinity }); } return out; };
const spans = { OT3: spansOf("OT3"), OT1: spansOf("OT1") };
const recs = {}; for (const c of [X, Y]) recs[c] = (await record(app.url, c)).entries;
const bad = {}; const fault = (k, e) => { (bad[k] ??= []).push(e); }; const tally = {};
for (const e of sent) {
  const from = `knob:${e.dev}:${e.seq}`, here = recs[e.caseId].filter((r) => r.from === from), there = recs[e.caseId === X ? Y : X].filter((r) => r.from === from);
  if (there.length) fault("in the other record", e); if (here.length > 1) fault("twice", e);
  if (e.ok && !here.length) fault("told yes, not on the record", e); if (!e.ok && here.length) fault("told no, on the record", e);
  const lo = e.known ? e.press : e.t, hi = e.known ? e.press : e.t + MAX_OFF, list = spans[e.ot];
  // The widest reading that the spec allows at any moment of the race: some time of the case that covers the press with the slack; an open time counts when the case could be active while the request ran.
  const may = list.some((s, i) => { if (s.c !== e.caseId) return false; const before = list.slice(0, i).filter((o) => o.c !== s.c).at(-1), after = list.slice(i + 1).find((o) => o.c !== s.c);
    const lower = Math.max(s.start - FAR, before ? before.end - NEAR : -Infinity), upper = Math.min(s.end + FAR, after ? after.start + NEAR : Infinity);
    const openThen = s.start <= e.answered && s.end >= e.sentAt; return (lower <= lo && hi <= upper) || (openThen && hi >= lower); });
  if (e.ok && !may) fault("stored, but its case was not active at the press", e);
  // Certainly right to store: wholly inside one time that was over before the race, and the record was not signed.
  const must = list.some((s) => s.c === e.caseId && s.end < t0 && s.start <= lo && hi <= s.end);
  if (!e.ok && must && e.error === "case_closed") fault("refused, though the case was active at the press", e);
  if (e.ok && signedSpans[e.caseId].some((s) => { const made = Date.parse(here[0]?.made_at); return made > s.sure && made < s.until; })) fault("written while the record was signed", e);
  if (!e.ok && e.error === "record_signed" && !signedSpans[e.caseId].some((s) => s.from <= e.answered && s.open >= e.sentAt)) tally["record_signed near the end of the run"] = (tally["record_signed near the end of the run"] ?? 0) + 1;
  const key = e.ok ? "stored" : `refused: ${e.error}`; tally[key] = (tally[key] ?? 0) + 1;
}
if (names) fault("the signer's name in an answer", names);
console.log(`${SECONDS} s: ${sent.length} presses, ${changes} changes of case (${lines.length} history lines), ${signatures} signatures; ${JSON.stringify(tally)}`);
console.log(Object.keys(bad).length ? `BROKEN ${Object.entries(bad).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.length : v}, first ${JSON.stringify(v[0])}`).join("\n")}` : "nothing broken: no wrong record, no other case, nothing twice, every yes is on the record, no stored entry was told no, nothing written while signed, no name");
await gw.stop(); await app.stop(); process.exit(Object.keys(bad).length ? 1 : 0);
