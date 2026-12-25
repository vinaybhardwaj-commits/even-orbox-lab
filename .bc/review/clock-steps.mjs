// The server's clock is stepped (put back or forward, by seconds, minutes or hours) while cases change, knobs lose their link and entries arrive late. The history is undamaged and `made` is known.
// The knob takes the server's clock at each link only (as the firmware does), so an off-line knob keeps the old clock and the old case. Truth is kept in real time.
// Run: node .bc/review/clock-steps.mjs [presses] [seed] [steps per case change, 0.15 by default]   (ACTIVE_TS: another active.ts, for example one with a fix; RETELL=1: the gateway tells a linked knob the time again)
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const REPO = fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/, "");
const { createJiti } = createRequire(join(REPO, "package.json"))("jiti");
const jiti = createJiti(import.meta.url, { alias: { "@": `${REPO}/src` }, interopDefault: true });
const WANT = Number(process.argv[2] ?? 60000), RATE = Number(process.argv[4] ?? 0.15); let s = Number(process.argv[3] ?? 1) >>> 0;
const rand = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const int = (a, b) => a + Math.floor(rand() * (b - a + 1)), pick = (l) => l[Math.floor(rand() * l.length)];
const RealDate = globalThis.Date; let real = RealDate.parse("2026-12-25T02:00:00.000Z"), shift = 0; const server = () => real + shift;
globalThis.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [server()])); } static now() { return server(); } };
const steady0 = real; performance.now = () => real - steady0; // the steady clock goes with real time, whatever is done to the wall clock
const print = console.log.bind(console); console.log = () => undefined;
const A = await jiti.import(process.env.ACTIVE_TS ?? `${REPO}/src/lib/knob/active.ts`);
const MIN = 60000, base = existsSync("/dev/shm") ? "/dev/shm" : tmpdir(), tally = {}, examples = {}; const bump = (k) => { tally[k] = (tally[k] ?? 0) + 1; };
let presses = 0, steps = 0;
while (presses < WANT) {
  const root = mkdtempSync(join(base, "clock-")); process.env.ORBOX_NOTE_STORE_DIR = root; real += int(1, 600) * MIN; shift = 0;
  const times = []; let active = null, linked = true, shown = null, clock = 0; const waiting = [], log = [];
  const link = () => { linked = true; clock = shift + int(-1000, 1000); shown = active; };
  const judge = async (e) => {
    const got = await A.madeWhileActive("OT3", e.c, e.made, e.made); presses++;
    const on = times.find((i) => i.start <= e.at && (i.end === null || e.at < i.end)), really = on?.c === e.c, fresh = real - e.at < 1000 && active === e.c;
    const moved = log.length > 0 ? "after a clock step" : "no clock step so far";
    if (got === really) { bump(`${moved} | right: ${got ? "stored" : "refused"}`); return; }
    if (!got) { bump(`${moved} | ${fresh ? "LOCKED OUT: pressed just now for the case on the table" : active === e.c ? "late entry of the case on the table refused" : "late entry of a closed case refused (safe)"}`); if (fresh) (examples[`locked out`] ??= []).push({ log: [...log], times: times.map((i) => ({ ...i })), e, real }); return; }
    const mine = times.filter((i) => i.c === e.c), outside = Math.min(...mine.map((i) => (e.at < i.start ? i.start - e.at : e.at - (i.end ?? Infinity))).filter((d) => d >= 0));
    const near = outside <= 17000;
    bump(`${moved} | ${near ? "stored within 17 s of its own case (slack and clock)" : `WRONG RECORD, ${on ? "another case was on the table" : "no case was on the table"}, ${active === e.c ? "the case is on again" : "the case is closed"}`}`);
    if (!near) { const key = active === e.c ? "case on again" : "case closed"; if ((examples[key] ??= []).length < 2) examples[key].push({ minutesOutside: Math.round(outside / 6000) / 10, truth: times.map((i) => `${i.c} ${((i.start - e.at) / MIN).toFixed(1)}..${i.end === null ? "now" : ((i.end - e.at) / MIN).toFixed(1)}`), madeOff: `${((e.made - e.at) / MIN).toFixed(1)} min`, steps: log.map((l) => `${((l.at - e.at) / MIN).toFixed(1)}: ${(l.by / MIN).toFixed(1)}`), sentAfter: `${((real - e.at) / MIN).toFixed(1)} min` }); }
  };
  for (let n = int(4, 14); n > 0; n--) {
    real += pick([int(1000, 30000), int(1, 40) * MIN, int(40, 200) * MIN]);
    if (rand() < RATE) { const by = pick([int(-5000, 5000), int(-60, 60) * MIN, pick([-330, 330]) * MIN, int(-600, 600) * MIN]); shift += by; steps++; log.push({ at: real, by }); if (rand() < 0.5) { real += int(1, 90) * MIN; shift -= by; log.push({ at: real, by: -by }); } if (process.env.RETELL && linked) clock = shift + int(-1000, 1000); } // RETELL: the gateway tells a linked knob the time again after a clock step
    if (rand() < 0.6) { const c = rand() < 0.25 ? null : pick(["X", "Y", "Z"]); await A.setActive("OT3", c); if (c !== active) { if (active) times.at(-1).end = real; if (c) times.push({ c, start: real, end: null }); active = c; if (linked) shown = c; } }
    if (rand() < 0.35) { if (linked) linked = false; else { link(); for (const e of waiting.splice(0)) await judge(e); } }
    for (let k = int(0, 6); k > 0; k--) { real += pick([int(0, 3000), int(0, 60000), int(0, 20) * MIN]); if (!shown) continue; const e = { c: shown, at: real, made: real + clock }; if (linked) await judge(e); else waiting.push(e); }
  }
  if (!linked) { link(); for (const e of waiting.splice(0)) await judge(e); }
  rmSync(root, { recursive: true, force: true });
}
print(`${presses} presses, ${steps} clock steps, seed ${process.argv[3] ?? 1}`); for (const k of Object.keys(tally).sort()) print(`${String(tally[k]).padStart(8)}  ${k}`);
for (const [k, list] of Object.entries(examples)) for (const e of list.slice(0, 2)) print(`example, ${k}: ${JSON.stringify(e).slice(0, 700)}`);
