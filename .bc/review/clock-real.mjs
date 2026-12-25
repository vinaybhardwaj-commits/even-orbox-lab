// The clock of the server is corrected (moved forward) while a knob is linked, and then a case starts. The BUILT app and gateway run with a clock that this test can move (clock-preload.cjs).
// The knob takes its time from `welcome` only, as its firmware does (the new software at each welcome that finds it more than 1 s off; the software in use today at the first welcome after power-on only).
// Run: node .bc/review/clock-real.mjs [minutes, 10 by default]   (OLD=1: the version before the change; NEW_GW: another gateway build)
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { EV, Knob, NEW_APP, NEW_GW, OLD_APP, OLD_GW, X, Y, iso, record, setActive, sleep, startApp, startGw, tmp } from "./harness.mjs";
const old = !!process.env.OLD, D = Number(process.argv[2] ?? 10) * 60000, base = old ? 47860 : 47850, preload = fileURLToPath(new URL("./clock-preload.cjs", import.meta.url));
const store = tmp("clock"), clockFile = join(store, "CLOCK"), env = { RV_CLOCK: clockFile }; writeFileSync(clockFile, String(-D)); // the server starts with a clock that is D behind
const app = await startApp({ dir: old ? OLD_APP : NEW_APP, port: base, store, preload, env }), gw = await startGw({ dir: old ? OLD_GW : NEW_GW, port: base + 1, appUrl: app.url, preload, env });
let seq = 0;
/** A knob with its own clock. `modern`: it sends `off` and takes the time from every welcome. */
async function link(modern) { const k = await Knob.link(base + 1); k.offset = null; k.modern = modern; const take = (now) => { const want = Date.parse(now) - performance.now(); if (k.offset === null || (modern && Math.abs(want - k.offset) > 1000)) k.offset = want; }; k.take = take; return k; }
async function press(k, caseId, off = 0) { for (const f of k.frames.splice(0)) if (f.type === "welcome") k.take(f.now); const at = k.offset + performance.now(); const a = await k.ask({ type: "entry", seq: ++seq, caseId, t: iso(at - off * 60000), body: { entry: EV }, ...(k.modern ? { off } : {}) }, "ack"); const e = (await record(app.url, caseId)).entries.find((x) => x.from === `knob:k1:${seq}`); return `${a.ok ? "stored" : a.retry ? "retry" : `refused: ${a.error}`}${e ? `, time on the record ${Math.round((Date.parse(e.t) - Date.now()) / 60000) || 0} min off` : ""}`; }
try {
  for (const modern of [true, false]) {
    writeFileSync(clockFile, String(-D)); await sleep(150); await setActive(app.url, null); const k = await link(modern); k.take(iso(Date.now() - D)); await sleep(300);
    writeFileSync(clockFile, "0"); await sleep(200); // the correction, for example by NTP a minute after a start without a network
    await setActive(app.url, X); await k.next((f) => f.type === "menu", 9000); const name = `${old ? "OLD" : "NEW"} stack, ${modern ? "new" : "older"} knob, clock corrected by +${D / 60000} min while it is linked`;
    console.log(`${name}: a press for the new case at once: ${await press(k, X)}`); await sleep(6000); console.log(`${name}: a press 6 s later: ${await press(k, X)}`);
    k.close(); await sleep(200); const again = await link(modern); again.offset = modern ? null : k.offset; again.take(iso(Date.now())); await sleep(200); console.log(`${name}: after a new link: ${await press(again, X)}`); again.close(); await setActive(app.url, Y); await sleep(100);
  }
} finally { await gw.stop(); await app.stop(); }
process.exit(0);
