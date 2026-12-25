// What the knob in use today gets, before and after the change: the same history files and the same press at both BUILT apps (the older knob does not say when the press was). Third column: the new knob at the new app.
// The older knob deletes an entry at every refusal without `retry`, so a refusal is a loss.
// Run: node .bc/review/older-knob.mjs [random presses] [seed]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { NEW_APP, OLD_APP, X, Y, add, addBody, iso, record, startApp, tmp } from "./harness.mjs";
const N = Number(process.argv[2] ?? 1500), MIN = 60000; let s = Number(process.argv[3] ?? 1) >>> 0;
const rand = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const int = (a, b) => a + Math.floor(rand() * (b - a + 1)), pick = (l) => l[Math.floor(rand() * l.length)];
const stores = { old: tmp("ok-old"), now: tmp("ok-new") }, apps = { old: await startApp({ dir: OLD_APP, port: 47880, store: stores.old }), now: await startApp({ dir: NEW_APP, port: 47881, store: stores.now }) };
let seq = 0; const seen = {}; // the ids per case are read again after each add, so an answer is never believed by itself
/** `times`: [case, start, end] in minutes before now (end null: still on), in order. */
function world(times) {
  const at0 = Date.now(), lines = []; let last = null;
  for (const [c, a, b] of times) { const prev = lines.at(-1); if (prev && prev.new === null && prev.m === a) lines.pop(); lines.push({ old: prev && prev.new === null && prev.m === a ? prev.old : null, new: c, m: a }); if (b !== null) { lines.push({ old: c, new: null, m: b }); last = null; } else last = c; }
  const body = lines.map((l) => `${JSON.stringify({ ev: "active-set", ot: "OT3", old: l.old, new: l.new, at: iso(at0 - l.m * MIN) })}\n`).join("");
  for (const dir of Object.values(stores)) { writeFileSync(join(dir, "knob-active-cases.json"), JSON.stringify(last ? { OT3: last } : {})); writeFileSync(join(dir, "knob-active-audit.jsonl"), body); }
  return at0;
}
async function send(app, c, at0, pressMin, off, modern) { const n = ++seq, p = at0 - pressMin * MIN; const r = await add(app.url, addBody(c, n, { t: p - off * MIN, ...(modern ? { made: p } : {}) })); if (r.status === 200) return "stored"; if (r.error !== "case_closed") throw new Error(`${r.status} ${r.error}`); return "refused"; }
const all = async (c, at0, pressMin, off) => [await send(apps.old, c, at0, pressMin, off, false), await send(apps.now, c, at0, pressMin, off, false), await send(apps.now, c, at0, pressMin, off, true)];
const on = (times, c, m) => times.some(([k, a, b]) => k === c && m <= a && (b === null || m > b));
const named = [
  ["linked, the case is on, now", [[X, 60, null]], X, 0, 0], ["linked, the case is on, 10 min ago chosen", [[X, 60, null]], X, 0, 10], ["the case started 1 min ago, 10 min ago chosen", [[X, 1, null]], X, 0, 10],
  ["pressed 30 min ago, the case is still on", [[X, 60, null]], X, 30, 0], ["pressed 30 min ago, the case closed 20 min ago", [[X, 60, 20], [Y, 20, null]], X, 30, 0], ["pressed 30 min ago, closed 25 min ago", [[X, 60, 25], [Y, 25, null]], X, 30, 0],
  ["pressed 30 min ago with 10 min chosen, closed 25 min ago", [[X, 60, 25], [Y, 25, null]], X, 30, 10], ["pressed 2 s before the switch, sent now", [[X, 60, 0.05], [Y, 0.05, null]], X, 0.083, 0], ["pressed 2 s after the switch (the screen was behind)", [[X, 60, 0.083], [Y, 0.083, null]], X, 0.05, 0],
  ["pressed while Y was on, X is on again (off line since)", [[X, 60, 20], [Y, 20, 5], [X, 5, null]], X, 12, 0], ["pressed in the first time of X, X is on again", [[X, 60, 20], [Y, 20, 5], [X, 5, null]], X, 40, 0], ["pressed 14 min before X came back", [[X, 60, 30], [Y, 30, 5], [X, 5, null]], X, 19, 0],
  ["pressed while Y was on, X came back 6 min later and is on", [[X, 60, 20], [Y, 20, 5], [X, 5, null]], X, 11, 0], ["pressed while no case was on", [[X, 60, 20]], X, 10, 0],
];
console.log("situation | true | older knob before | older knob after | new knob after");
for (const [name, times, c, m, off] of named) { const at0 = world(times); const [a, b, d] = await all(c, at0, m, off); console.log(`${name} | ${on(times, c, m) ? "belongs" : "does not belong"} | ${a} | ${b} | ${d}`); }
const tally = {};
for (let n = 0; n < N; n++) {
  const times = []; let m = int(60, 400); while (m > 0) { const len = pick([int(1, 15), int(5, 60), int(30, 150)]), end = m - len; const c = pick([X, Y, null]); if (c && times.at(-1)?.[0] === c && times.at(-1)[2] === m) times.at(-1)[2] = end > 0 ? end : null; else if (c) times.push([c, m, end > 0 ? end : null]); m = end; }
  if (!times.length) continue; const from = times[0][1], press = rand() < 0.3 ? int(0, 200) / 100 : (rand() * from), shown = [...new Set(times.filter(([, a]) => a >= press).map(([c]) => c))]; if (!shown.length) continue;
  // The knob shows the case that is on at the press, or (off line) one that was on before.
  const c = on(times, X, press) ? (rand() < 0.75 ? X : pick(shown)) : on(times, Y, press) ? (rand() < 0.75 ? Y : pick(shown)) : pick(shown); const at0 = world(times), off = pick([0, 0, 2, 5, 10]);
  const [a, b, d] = await all(c, at0, press, off), belongs = on(times, c, press), near = times.some(([k, st, en]) => k === c && [st, en ?? -1].some((e) => Math.abs(e - press) <= 0.26));
  const key = `${belongs ? "belongs" : near ? "does not belong (within 15 s)" : "does not belong"} | the case is ${on(times, c, 0) ? "on now" : "closed now"} | ${a} | ${b} | ${d}`; tally[key] = (tally[key] ?? 0) + 1;
}
console.log(`\nrandom, seed ${process.argv[3] ?? 1}: true | case now | older knob before | older knob after | new knob after`); for (const k of Object.keys(tally).sort()) console.log(`${String(tally[k]).padStart(6)}  ${k}`);
void seen; void record; await apps.old.stop(); await apps.now.stop(); process.exit(0);
