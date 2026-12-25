// stall-prod.mjs [rounds]: nothing shortened (10 s app timeout, 5 messages a second, 3 s wait of the knob after a retry); the app stands still 24 s just after an add reached it.
// OLD=1 old stack; PORT0 to run several side by side (5 in parallel, started 4 s apart, 9 rounds each = 45 stalls in about 4 min); STALL=ms; OFF=1 sends off.
import { NEW_APP, NEW_GW, OLD_APP, OLD_GW, X, EV, Knob, iso, record, setActive, sleep, startApp, startGw, tmp } from "./harness.mjs";
import { isAdd, startProxy } from "./proxy.mjs";
const old = !!process.env.OLD, rounds = Number(process.argv[2] ?? 5), base = Number(process.env.PORT0 ?? (old ? 47160 : 47150)), stallMs = Number(process.env.STALL ?? 24000);
const app = await startApp({ dir: old ? OLD_APP : NEW_APP, port: base, store: tmp("stallp") });
let arm = false;
const proxy = await startProxy(base + 1, base, { onRequest: async (text) => { if (arm && isAdd(text)) { arm = false; process.kill(app.child.pid, "SIGSTOP"); setTimeout(() => process.kill(app.child.pid, "SIGCONT"), stallMs); } } });
const gw = await startGw({ dir: old ? OLD_GW : NEW_GW, port: base + 2, appUrl: `http://127.0.0.1:${base + 1}`, rate: 5 });
try {
  await setActive(app.url, X);
  const k = await Knob.link(base + 2); await k.next((f) => f.type === "menu");
  for (let n = 1; n <= rounds; n++) {
    const msg = { type: "entry", seq: n, caseId: X, t: iso(Date.now()), body: { entry: EV }, ...(process.env.OFF ? { off: 0 } : {}) };
    const t0 = Date.now(), seen = []; arm = true;
    let ack = await k.ask(msg, "ack"); seen.push(`${((Date.now() - t0) / 1000).toFixed(1)} s: ${ack.ok ? "ok" : ack.retry ? "retry" : `refused "${ack.error}"`}`);
    while (!ack.ok && ack.retry) { await sleep(3000); ack = await k.ask(msg, "ack"); seen.push(`${((Date.now() - t0) / 1000).toFixed(1)} s: ${ack.ok ? `ok${ack.dup ? " dup" : ""}` : ack.retry ? "retry" : `refused "${ack.error}"`}`); }
    await sleep(500);
    const mine = (await record(app.url, X)).entries.filter((e) => e.from === `knob:k1:${n}`);
    console.log(`${old ? "OLD" : "NEW"} round ${n}: on the record ${mine.length} time(s), made_at ${mine.map((e) => e.made_at.slice(17, 23)).join(" / ")}; the knob saw ${seen.join(", ")}`);
  }
  k.close();
} finally { try { process.kill(app.child.pid, "SIGCONT"); } catch { /* gone */ } await gw.stop(); await app.stop(); proxy.close(); }
process.exit(0);
