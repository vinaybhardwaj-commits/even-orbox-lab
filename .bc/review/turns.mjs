// The turns of the knob adds (route.ts, inTurn), by case, on the BUILT app: two cases interleaved, adds that fail in between, equal adds, and adds that arrive just when a case leaves the list of turns.
// Run: node .bc/review/turns.mjs
import { writeFileSync, existsSync } from "node:fs"; import { join } from "node:path"; import { fileURLToPath } from "node:url";
import { X, Y, add, addBody, check, done, record, setActive, sleep, startApp, tmp } from "./harness.mjs";
const preload = fileURLToPath(new URL("./fault-preload.cjs", import.meta.url)), store = tmp("turns"), flag = join(store, "FAULT"); const app = await startApp({ port: 47180, store, preload, env: { RV_FAULT: flag } });
let seq = 0; const one = (c, n, over = {}) => { const p = Date.now(); return { ...addBody(c, n, { t: p, made: p, ...(c === Y ? { ot: "OT1", dev: "k2" } : {}) }), ...over }; };
const count = async (c, n) => (await record(app.url, c)).entries.filter((e) => e.from === `knob:${c === Y ? "k2" : "k1"}:${n}`).length, tally = (list) => list.reduce((o, r) => { const k = `${r.status} ${r.error ?? "ok"}`; o[k] = (o[k] ?? 0) + 1; return o; }, {});
try {
  await setActive(app.url, X, "OT3"); await setActive(app.url, Y, "OT1");
  // 1. bursts over two cases: every entry sent twice, between them requests that fail (an unknown case, no time, a wrong OT, another device)
  const sent = []; let answers = [];
  for (let b = 0; b < 25; b++) { const jobs = []; for (let k = 0; k < 6; k++) for (const c of [X, Y]) { const n = ++seq, body = one(c, n); sent.push([c, n]); jobs.push(add(app.url, body), add(app.url, body)); if (k % 2) jobs.push(add(app.url, { ...one(c, ++seq), caseId: "no-such-case" }), add(app.url, { ...one(c, ++seq), made: "x" }), add(app.url, { ...one(c, ++seq), ot: "OT2" }), add(app.url, { ...one(c, ++seq), by: "Knob k9" })); } answers = answers.concat(await Promise.all(jobs)); }
  const recs = { [X]: (await record(app.url, X)).entries, [Y]: (await record(app.url, Y)).entries }; const times = sent.map(([c, n]) => recs[c].filter((e) => e.from === `knob:${c === Y ? "k2" : "k1"}:${n}`).length);
  check(times.every((t) => t === 1), `${sent.length} entries, each sent twice at once, over two cases with failing requests between: each once on the record`, tally(times.map((t) => ({ status: t })))); console.log(`     answers ${JSON.stringify(tally(answers))}`); check(recs[X].length + recs[Y].length === sent.length, "and nothing else is on the records", { x: recs[X].length, y: recs[Y].length });
  // 2. a case that left the list comes back: two equal adds at the moment the answer of the one before arrives, and some ms after it
  let twice = 0, none = 0; for (let r = 0; r < 400; r++) { await add(app.url, one(X, ++seq)); if (r % 4) await sleep((r % 4) - 1); const n = ++seq, body = one(X, n); await Promise.all([add(app.url, body), add(app.url, body), add(app.url, one(Y, ++seq))]); const t = await count(X, n); if (t > 1) twice++; if (t < 1) none++; }
  check(!twice && !none, `400 times: two equal adds just when the case leaves the list of turns: ${twice} doubled, ${none} lost`);
  // 3. an add whose write fails: its answer is an error, the next adds of that case go on, and its own resend is stored once
  for (const c of [X, Y]) { const n = ++seq, body = one(c, n); writeFileSync(flag, "fail-record"); const [a, b] = await Promise.all([add(app.url, body), add(app.url, one(c, ++seq))]); const again = await add(app.url, body); check(!existsSync(flag) && [a, b].filter((r) => r.status === 500).length === 1 && (a.status === 500 ? again.status === 200 : again.status === 409) && (await count(c, n)) === 1, `a write that fails: ${a.status}, the add behind it ${b.status}, sent again ${again.status}, once on the record`); }
  // 4. the order of the turns is the order of arrival
  const first = seq + 1, body = Array.from({ length: 30 }, () => one(X, ++seq)); await Promise.all(body.map(async (b, i) => { await sleep(i * 30); return add(app.url, b); })); const order = (await record(app.url, X)).entries.map((e) => Number(e.from?.split(":")[2])).filter((n) => n >= first); check(order.length === 30 && order.every((n, i) => !i || n > order[i - 1]), "30 adds 30 ms apart stand in the record in that order", order);
} finally { await app.stop(); }
done();
