// Model-based test of madeWhileActive (rule of the spec, version 3). Reading A: the rule from the TRUE times (fair when nothing is damaged); B: the rule from the lines as the spec says it (fair always).
// Run: node .bc/review/oracle.mjs [presses] [seed] [largest clock difference in ms, 15000 by default]
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import fsp from "node:fs/promises";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const REPO = fileURLToPath(new URL("../../", import.meta.url)).replace(/\/$/, "");
// ---- faults of the two writes of setActive, put in before the module is loaded
let fault = null; const diskFull = () => Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
const realAppend = fsp.appendFile, realRename = fsp.rename;
let rand;
fsp.appendFile = async (f, data, ...r) => { if (fault === "append") throw diskFull(); if (fault === "torn") { await realAppend(f, String(data).slice(0, 1 + Math.floor(rand() * (String(data).length - 2))), ...r); throw diskFull(); } return realAppend(f, data, ...r); };
fsp.rename = async (...a) => { if (fault === "second") throw diskFull(); return realRename(...a); };
syncBuiltinESMExports();
const { createJiti } = createRequire(join(REPO, "package.json"))("jiti");
const jiti = createJiti(import.meta.url, { alias: { "@": `${REPO}/src` }, interopDefault: true });
const A = await jiti.import(process.env.ACTIVE_TS ?? `${REPO}/src/lib/knob/active.ts`);
const WANT = Number(process.argv[2] ?? 120000), DRIFT = Number(process.argv[4] ?? 15000);
let s = Number(process.argv[3] ?? 1) >>> 0;
rand = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const int = (a, b) => a + Math.floor(rand() * (b - a + 1)), pick = (list) => list[Math.floor(rand() * list.length)];
const RealDate = globalThis.Date; let now = RealDate.parse("2026-12-25T02:00:00.000Z");
globalThis.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } };
const print = console.log.bind(console); console.log = () => undefined;
const FAR = 15000, NEAR = 3000, MIN = 60000, OTS = ["OT1", "OT2", "OT3"], CASES = ["A", "B", "C", "D"], OFFS = [0, 2, 5, 10];
const MODES = ["undamaged", "undamaged", "lost-line", "bad-line", "lost-file", "write-fails", "second-write-fails"];
const base = existsSync("/dev/shm") ? "/dev/shm" : tmpdir();
const gap = () => pick([() => int(0, 5000), () => int(0, 20000), () => int(5000, 60000), () => int(1, 20) * MIN + int(0, 59999), () => int(60, 300) * MIN])();
function fromTruth(times, c, lo, hi) {
  return times.some((i, k) => {
    if (i.c !== c) return false;
    const before = times.slice(0, k).filter((o) => o.c !== c).at(-1), after = times.slice(k + 1).find((o) => o.c !== c);
    const lower = Math.max(i.start - FAR, before ? before.end - NEAR : -Infinity), upper = i.end === null ? Infinity : Math.min(i.end + FAR, after ? after.start + NEAR : Infinity);
    return i.end === null ? hi >= lower : lower <= lo && hi <= upper;
  });
}
function fromLines(lines, c, active, lo, hi, nowMs) {
  const foreign = (x) => typeof x === "string" && x !== c; let open = null; const closed = [];
  lines.forEach((l, k) => { if (!l) { open = null; return; } if (open !== null) { if (l.old === c && l.at >= lines[open].at) closed.push([open, k]); open = null; } if (l.new === c) open = k; });
  const evidence = (k, step) => { for (let j = k; j >= 0 && j < lines.length; j += step) { const l = lines[j]; if (j !== k && !l) return "here"; const near = step > 0 ? l.old : l.new, far = step > 0 ? l.new : l.old; if (j !== k && foreign(near)) return "here"; if (foreign(far)) return l.at; } return null; };
  const upper = (k) => { const e = evidence(k, 1); return e === "here" ? lines[k].at + NEAR : e === null ? lines[k].at + FAR : Math.min(lines[k].at + FAR, e + NEAR); };
  const lower = (k) => { const e = evidence(k, -1); return e === "here" ? lines[k].at - NEAR : e === null ? lines[k].at - FAR : Math.max(lines[k].at - FAR, e - NEAR); };
  if (closed.some(([a, b]) => lower(a) <= lo && hi <= upper(b))) return "closed time";
  if (!active) return null;
  if (open !== null) return hi >= (lines[open].at > nowMs ? nowMs - FAR : lower(open)) ? "open time" : null;
  const known = lines.filter(Boolean).at(-1);
  return !known || hi >= Math.min(known.at, nowMs) - NEAR ? "no opening line" : null;
}
const parse = (text, ot) => { let l; try { l = JSON.parse(text); } catch { return null; } if (!l || typeof l !== "object" || Array.isArray(l) || l.ev !== "active-set" || typeof l.ot !== "string" || typeof l.at !== "string" || !Number.isFinite(RealDate.parse(l.at))) return null; return l.ot === ot ? { old: l.old, new: l.new, at: RealDate.parse(l.at) } : undefined; };
const table = {}; const bump = (mode, known, key) => { for (const row of [`${mode === "undamaged" ? "undamaged" : "damaged"} | ${known ? "made known" : "older knob"}`, `  ${mode} | ${known ? "made known" : "older knob"}`]) (table[row] ??= {})[key] = (table[row][key] ?? 0) + 1; };
const examples = {}, holes = {}; const keepExample = (key, value) => { (examples[key] ??= []).length < 2 && examples[key].push(value); };
let presses = 0, badA = 0, badB = 0, worst = { near: 0, far: 0, depth: 0 }, changes = 0, failed = 0;
while (presses < WANT) {
  const root = mkdtempSync(join(base, "oracle-")); process.env.ORBOX_NOTE_STORE_DIR = root; const audit = join(root, "knob-active-audit.jsonl"); const mode = pick(MODES); now += int(0, 1000) * MIN;
  const truth = Object.fromEntries(OTS.map((ot) => [ot, []])), openOf = (ot) => truth[ot].find((i) => i.end === null) ?? null, t0 = now;
  const change = async (ot, c) => { // the world moves only when the case file was written
    changes++; let ok = true; try { await A.setActive(ot, c); } catch { ok = false; failed++; }
    if (!ok) return;
    if (c !== null) for (const other of OTS) if (other !== ot && openOf(other)?.c === c) openOf(other).end = now;
    const held = openOf(ot); if ((held?.c ?? null) !== c) { if (held) held.end = now; if (c !== null) truth[ot].push({ c, start: now, end: null }); }
  };
  for (let step = int(3, 14); step > 0; step--) {
    now += gap(); const ot = pick(OTS), c = rand() < 0.25 ? null : pick(CASES), hit = mode !== "undamaged" && rand() < 0.35;
    if (hit && mode === "write-fails") fault = pick(["append", "torn", "torn"]); if (hit && mode === "second-write-fails") fault = "second";
    await change(ot, c);
    if (fault) { fault = null; if (rand() < 0.5) { now += int(500, 20000); await change(ot, c); } } // half of the time the person tries again
    if (hit && existsSync(audit)) {
      const lines = readFileSync(audit, "utf8").split("\n").filter(Boolean), save = () => writeFileSync(audit, lines.map((l) => `${l}\n`).join(""));
      if (mode === "lost-line" && lines.length) { lines.splice(rand() < 0.4 ? lines.length - 1 : int(0, lines.length - 1), 1); save(); }
      if (mode === "bad-line" && lines.length) { const k = int(0, lines.length - 1); lines[k] = pick(["garbage", lines[k].slice(0, int(1, 60)), "null", "{}", lines[k].replace(/"at":"[^"]*"/, '"at":"?"')]); save(); }
      if (mode === "lost-file") rmSync(audit);
    }
    now += pick([0, 0, int(0, 40000), int(1, 30) * MIN]);
    for (let n = 0; n < 12; n++) {
      const pot = pick(OTS), list = truth[pot], edges = list.flatMap((i) => [i.start, ...(i.end !== null ? [i.end] : [])]);
      let p = rand() < 0.6 && edges.length ? pick(edges) + pick([int(-40000, 40000), int(-6000, 6000), int(-11 * MIN, 11 * MIN), 0]) : int(t0, now); p = Math.min(Math.max(p, t0), now);
      const shown = [...new Set(list.filter((i) => i.start <= p).map((i) => i.c))]; if (!shown.length) continue; // a knob shows only a case it was told of
      const cc = pick(shown), delta = pick([0, int(-DRIFT, DRIFT), DRIFT, -DRIFT, int(-Math.min(1000, DRIFT), Math.min(1000, DRIFT))]), known = rand() < 0.6, off = pick(OFFS) * MIN, made = p + delta, t = made - off, [lo, hi] = known ? [made, made] : [t, t + 10 * MIN];
      const got = await A.madeWhileActive(pot, cc, lo, hi); presses++;
      const mine = list.filter((i) => i.c === cc), really = mine.some((i) => i.start <= p && (i.end === null || p < i.end)), present = mine.find((i) => i.end === null) ?? null;
      const lines = (existsSync(audit) ? readFileSync(audit, "utf8").split("\n").filter(Boolean) : []).map((x) => parse(x, pot)).filter((x) => x !== undefined), active = present !== null;
      const a = fromTruth(list, cc, lo, hi), b = fromLines(lines, cc, active, lo, hi, now);
      if (mode === "undamaged" && got !== a) { badA++; keepExample("MISMATCH with the true times", { lo, hi, got, list }); }
      if (got !== (b !== null)) { badB++; keepExample("MISMATCH with the text of the spec", { lo, hi, now, got, b, cc, active, lines }); }
      if (got && really) bump(mode, known, "right: stored"); else if (!got && !really) bump(mode, known, "right: refused");
      else if (!got) {
        if (present && p >= present.start) { // the case is on the table, and the press was for it: a lock-out when it was pressed just now, else a late entry that is lost for the record
          const slow = delta < -NEAR, fresh = now - p <= 10000;
          bump(mode, known, fresh ? (slow ? "refused just now: the knob's clock is more than 3 s slow and the case has just started" : "LOCKED OUT: pressed just now for the case on the table, clock not more than 3 s slow") : slow ? "late entry of the case on the table refused, the knob's clock is more than 3 s slow" : "late entry of the case on the table refused, clock not more than 3 s slow");
          if (!slow) keepExample(`${fresh ? "LOCKED OUT" : "late entry refused"} ${mode} ${known ? "made known" : "older knob"}`, { secondsAgo: Math.round((now - p) / 1000), delta, off, present: Math.round((present.start - p) / 1000), lines: lines.map((l) => (l ? `${l.old}>${l.new} ${Math.round((l.at - p) / 1000)}` : "unreadable")) }); }
        else bump(mode, known, "safe: refused though active");
      } else {
        const outside = Math.min(...mine.map((i) => (p < i.start ? i.start - p : p - (i.end ?? Infinity))).filter((d) => d >= 0)), other = list.find((i) => i.start <= p && (i.end === null || p < i.end))?.c ?? null;
        if (known && a && other) { const o = list.find((i) => i.start <= p && (i.end === null || p < i.end)); worst.depth = Math.max(worst.depth, Math.min(...mine.map((i) => (i.start <= o.start ? p - o.start : (o.end ?? Infinity) - p)))); }
        if (known && a) { bump(mode, known, `UNSAFE, inside the allowed seconds (${other ? "another case was active" : "no case was active"})`); worst[other ? "near" : "far"] = Math.max(worst[other ? "near" : "far"], outside); }
        else if (!known && a && !(present && hi >= present.start - FAR && lo < present.start - FAR)) bump(mode, known, `UNSAFE, inside the allowed seconds (${other ? "another case was active" : "no case was active"})`);
        else { bump(mode, known, "UNSAFE: WRONG RECORD outside the allowed seconds"); const key = `${mode} | ${known ? "made known" : "older knob"} | said yes: ${b} | ${other ? "another case was active" : "no case was active"} | the case was active ${mine.length > 1 ? "more than once" : "ONCE"}`; holes[key] = (holes[key] ?? 0) + 1; keepExample(key, { secondsOutside: Math.round(outside / 1000), truth: list.map((i) => `${i.c} ${Math.round((i.start - p) / 1000)}..${i.end === null ? "now" : Math.round((i.end - p) / 1000)}`), lines: lines.map((l) => (l ? `${l.old}>${l.new} ${Math.round((l.at - p) / 1000)}` : "unreadable")) }); }
      }
    }
  }
  rmSync(root, { recursive: true, force: true });
}
print(`presses ${presses}, seed ${process.argv[3] ?? 1}, clock difference up to ${DRIFT} ms, ${changes} changes of which ${failed} failed`);
print(`mismatches: with the rule from the true times (undamaged only) ${badA}; with a second reading of the spec from the lines (always) ${badB}`);
for (const k of Object.keys(table).sort((x, y) => x.trim().localeCompare(y.trim()))) { print(`\n${k}`); for (const key of Object.keys(table[k]).sort()) print(`${String(table[k][key]).padStart(9)}  ${key}`); }
print(`\nfarthest press outside its case that was stored inside the allowed seconds: ${worst.near} ms while another case was active, ${worst.far} ms while none was; deepest into the time of the other case: ${worst.depth} ms`);
print("\nwrong records outside the allowed seconds, by what said yes:"); for (const k of Object.keys(holes).sort()) print(`${String(holes[k]).padStart(9)}  ${k}`);
print("\nexamples (seconds from the press):"); for (const [k, v] of Object.entries(examples)) for (const e of v) print(`  ${k}: ${JSON.stringify(e).slice(0, 620)}`);
