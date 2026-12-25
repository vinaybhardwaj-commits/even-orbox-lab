// Can one turn get stuck and stop every knob for good? One file operation of one knob add never settles (fault-preload.cjs, hang-*). Then: which other writes still work, and for how long do the knobs wait?
// Run: node .bc/review/stuck.mjs   (OLD=1: the version before the change; NEW_APP: another build)
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { EV, Knob, NEW_APP, NEW_GW, OLD_APP, OLD_GW, X, Y, add, addBody, http, iso, record, setActive, sleep, startApp, startGw, tmp, write } from "./harness.mjs";
const old = !!process.env.OLD, preload = fileURLToPath(new URL("./fault-preload.cjs", import.meta.url)), base = old ? 47820 : 47810;
/** The answer of a request, or "no answer in 4 s". */
const quick = async (p, ms = 4000) => Promise.race([p.then((r) => (r.status === 200 ? "ok" : `${r.status} ${r.error}`), () => "failed"), sleep(ms).then(() => `no answer in ${ms / 1000} s`)]);
let seq = 0;
for (const kind of process.env.KIND ? [process.env.KIND] : ["hang-read", "hang-write", "hang-history", "hang-append"]) {
  const store = tmp("stuck"), flag = join(store, "FAULT");
  const app = await startApp({ dir: old ? OLD_APP : NEW_APP, port: base, store, preload, env: { RV_FAULT: flag } });
  try {
    await setActive(app.url, X, "OT3"); await setActive(app.url, Y, "OT1");
    const k1 = () => { const p = Date.now(); return add(app.url, addBody(X, ++seq, { t: p, made: p })); }, k2 = () => { const p = Date.now(); return add(app.url, addBody(Y, ++seq, { t: p, made: p, ot: "OT1", dev: "k2" })); };
    const before = [await quick(k1()), await quick(k2())];
    writeFileSync(flag, kind);
    const first = kind === "hang-append" ? quick(setActive(app.url, X, "OT2")) : quick(k1()); await sleep(300);
    const out = { first: await first, "same knob, same case": await quick(k1()), "other knob, other OT and case": await quick(k2()), "a person, other case": await quick(write(app.url, Y, { action: "add", entry: { ...EV, t: iso(Date.now()) } })), "a person, same case": await quick(write(app.url, X, { action: "add", entry: { ...EV, t: iso(Date.now()) } })), "tablet add, other case": await quick(add(app.url, { caseId: X, action: "add", by: "Tablet tab1", ot: "OT3", entry: { ...EV, t: iso(Date.now()), from: `tab:tab1:${++seq}` } })), "a change of case": await quick(setActive(app.url, null, "OT2")), "reading a record": await quick(http(app.url, `/api/anaes-record?caseId=${Y}`)) };
    await sleep(Number(process.env.WAIT ?? 3000)); out["other knob, later"] = await quick(k2());
    console.log(`${old ? "OLD" : "NEW"} ${kind} (before: ${before.join(", ")})`); for (const [who, got] of Object.entries(out)) console.log(`   ${who}: ${got}`);
    if (process.env.GW) { // what the knob in the other OT sees through the gateway, with its real timeout of 10 s
      const gw = await startGw({ dir: old ? OLD_GW : NEW_GW, port: base + 1, appUrl: app.url }); const k = await Knob.link(base + 1, "k2"); await sleep(300); const at = Date.now(), n = ++seq;
      const a = await k.ask({ type: "entry", seq: n, caseId: Y, t: iso(at), off: 0, body: { entry: EV } }, "ack", 60000); console.log(`   the other knob through the gateway, after ${((Date.now() - at) / 1000).toFixed(1)} s: ${a.ok ? "ok" : a.retry ? "retry (the knob keeps it)" : a.error}`); k.close(); await gw.stop();
    }
    void record;
  } finally { await app.stop(); }
}
process.exit(0);
