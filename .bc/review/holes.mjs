// Faults around a change of case at the BUILT app (fault-preload.cjs): the process dies or the disk is full at each of the two writes, the history cannot be read, the clock was put back, a case comes back.
// After each fault the app is started again. Asked each time: does a press for the case on the table go through, and does a press from another patient's time stay out?
// Run: node .bc/review/holes.mjs   (OLD=1: the version before the change)
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { NEW_APP, OLD_APP, X, Y, add, addBody, check, done, getActive, http, iso, record, startApp, tmp } from "./harness.mjs";
const old = !!process.env.OLD, preload = fileURLToPath(new URL("./fault-preload.cjs", import.meta.url)), MIN = 60000, port = old ? 47142 : 47141;
let seq = 0;
const line = (o, n, at, ot = "OT3") => JSON.stringify({ ev: "active-set", ot, old: o, new: n, at: iso(at) });
/** A fresh store with these active cases and history lines, and an app on it. */
async function world(active, lines) {
  const store = tmp("holes"), flag = join(store, "FAULT");
  writeFileSync(join(store, "knob-active-cases.json"), JSON.stringify(active)); if (lines) writeFileSync(join(store, "knob-active-audit.jsonl"), lines.map((l) => `${l}\n`).join(""));
  let app = await startApp({ dir: old ? OLD_APP : NEW_APP, port, store, preload, env: { RV_FAULT: flag } });
  const w = {
    store, get url() { return app.url; }, stop: () => app.stop(), alive: () => app.child.exitCode === null && app.child.signalCode === null,
    fault: (kind) => writeFileSync(flag, kind), struck: () => !existsSync(flag),
    async set(caseId, ot = "OT3") { try { return (await http(app.url, "/api/anaes-record/active", { ot, caseId })).status; } catch { await new Promise((r) => setTimeout(r, 400)); return "no answer"; } },
    async again() { await app.stop(); app = await startApp({ dir: old ? OLD_APP : NEW_APP, port, store, preload, env: { RV_FAULT: flag } }); },
    /** A press `ago` ms ago for a case (off: minutes; without = older knob). */
    async press(caseId, ago, { off = 0, without = false, ot = "OT3", dev = "k1" } = {}) { const p = Date.now() - ago, n = ++seq; const r = await add(app.url, addBody(caseId, n, { t: p - off * MIN, ot, dev, ...(without ? {} : { made: p }) })); const here = (await record(app.url, caseId))?.entries.filter((e) => e.from === `knob:${dev}:${n}`).length; return r.status === 200 && here === 1 ? "stored" : r.status === 200 ? "yes, but not there" : here ? "no, but there" : r.error === "case_closed" ? "case_closed" : `${r.status}`; },
    history: () => readFileSync(join(store, "knob-active-audit.jsonl"), "utf8"),
  };
  return w;
}
const is = (got, want, what) => check((Array.isArray(want) ? want : [want]).includes(got), `${what}: ${got}`);
// ---- 1. the app dies or the disk is full while the case changes from X to Y, X came back once before (X -120..-60, Y -60..-50, X -50..)
const now0 = Date.now(), before = () => { const n = Date.now(); return [line(null, X, n - 120 * MIN), line(X, Y, n - 60 * MIN), line(Y, X, n - 50 * MIN)]; };
for (const kind of ["kill", "half", "enospc", "torn", "second", "second-kill"]) {
  const w = await world({ OT3: X }, before()); w.fault(kind); const answer = await w.set(Y); if (!w.alive()) await w.again();
  const on = await getActive(w.url), label = `${kind} at X to Y (answer ${answer}, on the table: ${on === X ? "X" : on === Y ? "Y" : on})`;
  is(w.struck() ? "struck" : "not struck", old && kind.startsWith("second") ? ["struck", "not struck"] : "struck", `${label}, the fault`);
  is(await w.press(on, 0), "stored", `${label}, a press now for the case on the table`);
  is(await w.press(on, 0, { without: true }), "stored", `${label}, the same from the older knob`);
  is(await w.press(X, 55 * MIN), "case_closed", `${label}, a press for X from the time of Y`);
  is(await w.press(X, 30 * MIN), "stored", `${label}, a late press for X from its own time`);
  is(await w.press(on === X ? Y : X, 0), "case_closed", `${label}, a press now for the other case`);
  // the person tries again; then the new case is on the table
  is(await w.set(Y), 200, `${label}, the second try`); is(await getActive(w.url), Y, `${label}, then on the table`);
  is(await w.press(Y, 0), "stored", `${label}, then a press now for Y`); is(await w.press(Y, 30 * MIN), "case_closed", `${label}, then a press for Y from the time of X`);
  is(await w.press(X, 30 * MIN), "stored", `${label}, then a late press for X`); is(await w.press(X, 55 * MIN), "case_closed", `${label}, then a press for X from the time of Y`);
  await w.stop();
}
// ---- 2. the failed change is an end (X to none), and nobody tries again: X goes on, then really ends
for (const kind of ["second", "second-kill"]) {
  const n = Date.now(), w = await world({ OT3: X }, [line(null, X, n - 60 * MIN)]); w.fault(kind); await w.set(null); if (!w.alive()) await w.again();
  is(await w.press(X, 0), "stored", `${kind} at the end of X, a press now`); is(await w.press(X, 10 * MIN), "stored", `${kind} at the end of X, a press 10 min ago`);
  await new Promise((r) => setTimeout(r, 5000)); const goOn = Date.now(); await new Promise((r) => setTimeout(r, 1000));
  is(await w.press(X, Date.now() - goOn), "stored", `${kind} at the end of X, a press 5 s after the failed end, sent at once`);
  await w.set(Y); const late = await w.press(X, Date.now() - goOn); console.log(`note ${kind}: a press 5 s after the failed end, sent after the real end: ${late}`);
  is(late, ["case_closed", "stored"], `${kind} at the end of X, that press`); await w.stop();
}
// ---- 3. two OTs: X moves from OT1 to OT3 and the second write fails
{ const n = Date.now(), w = await world({ OT1: X, OT3: Y }, [line(null, X, n - 60 * MIN, "OT1"), line(null, Y, n - 60 * MIN)]); w.fault("second"); await w.set(X);
  is(await w.press(X, 0, { ot: "OT1", dev: "k2" }), "stored", "second write fails while X moves from OT1 to OT3: a press now in OT1"); is(await w.press(Y, 0), "stored", "the same: a press now for Y in OT3"); is(await w.press(X, 0), "case_closed", "the same: a press now for X in OT3"); await w.stop(); }
// ---- 4. the history cannot be read, is gone, or is damaged
{ const n = Date.now(), w = await world({ OT3: X }, [line(null, X, n - 30 * MIN)]), f = join(w.store, "knob-active-audit.jsonl");
  renameSync(f, `${f}.aside`); mkdirSync(f);
  is(await w.press(X, 0), "stored", "history unreadable: a press now for X"); is(await w.press(Y, 0), "500", "history unreadable: a press for another case gets an error (the knob tries again)"); is(await w.set(Y), 500, "history unreadable: a change of case is refused"); is(await getActive(w.url), X, "history unreadable: X stays on the table");
  rmdirSync(f); is(await w.press(X, 0), "stored", "history gone: a press now for X"); is(await w.press(Y, 0), "case_closed", "history gone: a press for another case");
  writeFileSync(f, "garbage\n"); is(await w.press(X, 0), "stored", "history damaged: a press now for X"); is(await w.set(Y), 200, "history damaged: a change of case"); is(await w.press(Y, 0), "stored", "then a press now for Y"); is(await w.press(Y, 20 * MIN), "case_closed", "then a press for Y 20 min ago"); await w.stop(); }
// ---- 5. the clock of the server was put back 2 h
{ const n = Date.now(), w = await world({ OT3: X }, [line(null, Y, n - 60 * MIN), line(Y, X, n + 120 * MIN)]);
  is(await w.press(X, 0), "stored", "clock put back 2 h: a press now for X"); is(await w.press(X, 0, { without: true }), "stored", "clock put back 2 h: a press now for X from the older knob"); is(await w.press(X, 30 * MIN), "case_closed", "clock put back 2 h: a press for X from the time of Y"); is(await w.press(Y, 0), "case_closed", "clock put back 2 h: a press now for Y");
  is(await w.set(Y), 200, "then Y is set"); is(await w.press(Y, 0), "stored", "then a press now for Y"); is(await w.press(X, 0), "case_closed", "then a press now for X"); await w.stop(); }
// The clock was put back 2 h between two cases: Y was cleared at the old clock, then X was set. X is on the table and its opening line has the right time.
{ const n = Date.now(), w = await world({ OT3: X }, [line(null, Y, n - 60 * MIN), line(Y, null, n + 115 * MIN), line(null, X, n - 2 * MIN)]);
  is(await w.press(X, 0), "stored", "clock put back 2 h between two cases (Y cleared, then X set): a press now for X"); is(await w.press(X, 0, { without: true }), "stored", "the same from the older knob"); await w.stop(); }
// ---- 6. X, Y for 15 minutes, X again; and a direct switch a few seconds ago
{ const n = Date.now(), w = await world({ OT3: X }, [line(null, X, n - 60 * MIN), line(X, Y, n - 20 * MIN), line(Y, X, n - 5 * MIN)]);
  is(await w.press(X, 12 * MIN), "case_closed", "X, Y, X: a press for X while Y was on"); is(await w.press(Y, 12 * MIN), "stored", "X, Y, X: a late press for Y from its own time"); is(await w.press(X, 12 * MIN, { without: true }), ["case_closed", "stored"], "X, Y, X: the same from the older knob (its press time is not known)"); await w.stop(); }
{ const n = Date.now(), w = await world({ OT3: Y }, [line(null, X, n - 60 * MIN), line(X, Y, n - 30000)]);
  is(await w.press(X, 28000), "stored", "2 s after a direct switch"); is(await w.press(X, 26000), "case_closed", "4 s after a direct switch"); is(await w.press(X, 18000), "case_closed", "12 s after a direct switch"); is(await w.press(Y, 29000), "stored", "Y, 1 s after the switch"); is(await w.press(Y, 32000), "stored", "Y, 2 s before the switch (a slow clock)"); is(await w.press(Y, 34000), "case_closed", "Y, 4 s before the switch"); await w.stop(); }
// ---- 7. a press from the future
{ const n = Date.now(), w = await world({ OT3: X }, [line(null, X, n - 60 * MIN)]); const r = await w.press(X, -600 * MIN); console.log(`note: a press 10 h in the future for the case on the table: ${r}`); await w.stop(); }
void appendFileSync; void now0;
done();
