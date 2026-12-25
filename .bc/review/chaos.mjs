// Kills, freezes, lost and late requests, case changes, sign/reopen; k1 (OT3) = new software, k2 (OT1) = older. Afterwards each entry must be once on the record of its own case, or refused for a true reason.
// Run: node .bc/review/chaos.mjs [seconds] [freeze 0|1]   (PORT0 to run several side by side)
import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { EV, Knob, NEW_APP, NEW_GW, X, Y, history, iso, prepareSign, record, reopen, setActive, sign, sleep, startApp, startGw, tmp } from "./harness.mjs";
import { isAdd, startProxy } from "./proxy.mjs";
const SECONDS = Number(process.argv[2] ?? 120), FREEZE = process.argv[3] !== "0", T = 800, MIN = 60000, base = Number(process.env.PORT0 ?? 47900);
const priv = tmp("cases"); for (const id of ["rv-a", "rv-b", "rv-c", "rv-d"]) { mkdirSync(join(priv, id)); cpSync(join(NEW_APP, "public/cases", Y), join(priv, id), { recursive: true }); }
const store = tmp("chaos"), env = { ORBOX_PRIVATE_CASES_DIR: priv }, gwState = tmp("chaos-gw");
const pick = (l) => l[Math.floor(Math.random() * l.length)], int = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
let app = await startApp({ dir: NEW_APP, port: base, store, env }), gw, running = true, reopened = false; const count = {}; const hit = (k) => { count[k] = (count[k] ?? 0) + 1; };
const proxy = await startProxy(base + 1, base, { onRequest: async (text, c) => { if (!running || !isAdd(text)) return; const r = Math.random(); if (r < 0.08) { c.dropAnswer = true; hit("answer lost"); } else if (r < 0.2) { hit("add late"); await sleep(int(50, T * 2.5)); } } });
const bootGw = () => startGw({ dir: NEW_GW, port: base + 2, appUrl: `http://127.0.0.1:${base + 1}`, state: gwState, timeoutMs: T }); gw = await bootGw();
const cases = [X, Y, "rv-a", "rv-b", "rv-c", "rv-d"]; const url = `http://127.0.0.1:${base}`;
const calm = async (fn) => { for (;;) { try { return await fn(); } catch { await sleep(100); } } };
const entries = new Map(); let seq = 1000;
async function knob(dev, modern) {
  let k = null, screen = null; const mine = [];
  const readScreen = () => { if (!k) return; for (const f of k.frames.splice(0)) { if (f.type === "menu") screen = f.menu.caseId; else if (f.type === "no_case") screen = null; } };
  const press = () => { if (screen && Math.random() < 0.5) { const e = { dev, seq: ++seq, c: screen, press: Date.now(), off: pick([0, 0, 2, 5, 10]), state: "waiting", tries: 0, again: 0 }; e.t = iso(e.press - e.off * MIN); mine.push(e); entries.set(`${dev}:${e.seq}`, e); } };
  while (running || mine.some((e) => e.state === "waiting") || (modern && mine.some((e) => e.state === "held" && !e.last))) {
    try {
      if (!k || k.closed) { k = await Knob.link(base + 2, dev); await sleep(100); for (const e of mine) if (e.state === "held") e.again = 0; }
      if (running && Math.random() < 0.03) { k.close(); k = null; hit("knob off line"); for (let i = int(2, 15); i > 0; i--) { press(); await sleep(150); } continue; }
      readScreen(); if (running) press();
      const e = mine.find((x) => x.state === "waiting") ?? (modern ? mine.find((x) => x.state === "held" && x.again <= Date.now() && !(x.last && reopened)) : undefined);
      if (!e) { await sleep(60); continue; }
      const final = reopened; e.tries++; // the last try counts only after every record was reopened
      k.send({ type: "entry", seq: e.seq, caseId: e.c, t: e.t, body: { entry: EV }, ...(modern ? { off: e.off } : {}) });
      const a = await k.next((f) => f.type === "ack" && f.seq === e.seq, 20000);
      if (a.ok) e.state = "saved"; else if (a.retry) await sleep(100); else { if (e.state === "waiting") hit(`${dev} refused: ${a.error}`); e.state = modern ? "held" : "deleted"; e.why = a.error; e.toldAt = Date.now(); e.again = Date.now() + 3000; e.last = final; }
    } catch { try { k?.close(); } catch { /* closed */ } k = null; await sleep(150); }
  }
  k?.close();
}
const world = [
  async () => { while (running) { await sleep(int(300, 2500)); await calm(() => setActive(url, pick([...cases, null]), pick(["OT3", "OT1"]))); hit("switch"); } },
  async () => { while (running) { await sleep(int(4000, 9000)); if (!running) break; hit("app killed"); await app.stop(); await sleep(int(0, 1500)); app = await startApp({ dir: NEW_APP, port: base, store, env }); } },
  async () => { while (running) { await sleep(int(5000, 12000)); if (!running) break; hit("gateway killed"); await gw.stop(); await sleep(int(0, 800)); gw = await bootGw(); } },
  async () => { while (running) { await sleep(int(200, 1500)); const c = pick(cases); try { if ((await sign(url, c)).status === 200) { hit("signed"); await sleep(int(100, 1500)); await calm(async () => { const r = await reopen(url, c); if (r.status >= 500) throw new Error("again"); }); } } catch { /* the app is away */ } } },
  async () => { while (running && FREEZE) { await sleep(int(1500, 5000)); const p = app.child.pid; try { process.kill(p, "SIGSTOP"); hit("app frozen"); await sleep(int(200, 2600)); process.kill(p, "SIGCONT"); } catch { /* it was killed meanwhile */ } } },
];
for (const c of cases) await prepareSign(url, c);
await setActive(url, X, "OT3"); await setActive(url, Y, "OT1");
const all = [knob("k1", true), knob("k2", false), ...world.map((w) => w())];
await sleep(SECONDS * 1000); running = false; await Promise.all(all.slice(2));
for (const c of cases) await calm(async () => { const r = await reopen(url, c); if (r.status >= 500) throw new Error("again"); });
reopened = true; await Promise.all(all.slice(0, 2));
const recs = {}; for (const c of cases) recs[c] = (await record(url, c)).entries; const spans = {};
for (const text of history(store)) { let l; try { l = JSON.parse(text); } catch { hit("unreadable history line"); continue; } const at = Date.parse(l.at), o = (spans[l.ot] ??= []); if (o.length && o.at(-1).end === null) o.at(-1).end = at; if (l.new) o.push({ c: l.new, start: at, end: null }); }
const sum = {}, bad = {}; const add = (o, k) => { o[k] = (o[k] ?? 0) + 1; }; const show = {};
for (const e of entries.values()) {
  const where = cases.flatMap((c) => recs[c].filter((r) => r.from === `knob:${e.dev}:${e.seq}`).map(() => c)); const ot = e.dev === "k1" ? "OT3" : "OT1";
  const inside = (spans[ot] ?? []).some((s) => s.c === e.c && e.press >= s.start && e.press < (s.end ?? Infinity));
  add(sum, `${e.dev === "k1" ? "new" : "older"} knob: ${e.state}${e.why && e.state !== "saved" ? ` (${e.why})` : ""}, ${inside ? "pressed in the time of its case" : "pressed after its case closed"}, on the record ${where.length}`);
  const fault = where.some((c) => c !== e.c) ? "IN ANOTHER CASE" : where.length > 1 ? "WRITTEN TWICE" : e.state === "saved" && !where.length ? "SAVED ON THE KNOB BUT NOT ON THE RECORD" : e.state !== "saved" && where.length ? "THE KNOB WAS TOLD NO, BUT IT IS ON THE RECORD" : e.dev === "k1" && e.state === "held" && inside ? "THE NEW KNOB CANNOT GET RID OF AN ENTRY THAT BELONGS HERE" : null;
  if (fault) { add(bad, `${e.dev === "k1" ? "new" : "older"} knob: ${fault}`); const r = where.length ? recs[where[0]].find((x) => x.from === `knob:${e.dev}:${e.seq}`) : null, ago = (ms) => `${((ms - e.press) / 1000).toFixed(2)} s`;
    show[fault] ??= { why: e.why, tries: e.tries, off: e.off, told: e.toldAt ? ago(e.toldAt) : null, storedAt: r ? ago(Date.parse(r.made_at)) : null, timesOfTheCase: (spans[ot] ?? []).filter((s) => s.c === e.c && Math.abs(s.start - e.press) < 60000).map((s) => `${ago(s.start)} to ${s.end ? ago(s.end) : "now"}`) }; }
}
console.log(`${SECONDS} s, ${entries.size} presses; faults ${JSON.stringify(count)}`); for (const k of Object.keys(sum).sort()) console.log(`  ${String(sum[k]).padStart(5)}  ${k}`);
console.log(Object.keys(bad).length ? `BROKEN: ${JSON.stringify(bad)} first ${JSON.stringify(show)}` : "nothing broken");
await gw.stop(); await app.stop(); proxy.close(); process.exit(0);
