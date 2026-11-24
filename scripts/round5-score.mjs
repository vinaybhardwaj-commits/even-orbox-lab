#!/usr/bin/env node
// Round 5 scorer. Reads the surgeon answers file and scores every reader and every agreement rule against it.
// Usage: node round5-score.mjs [--answers <file>] [--readers a,b,c] [--json out.json]
// Answers file (JSON lines): {"window":"C118-w0027","step_choice":"S5"}. `window` may also be `id` or `window_id`.
//   step_choice: a step id (S<n>), "none" (also "none of these"), or "cannot tell"/"unsure"/"skip" (also null).
// Key rules: a key window whose choice is a step id is scored right / wrong / abstained for each reader.
//   key = none: reader `none` is right, any named step is wrong, `cannot` is abstained.
//   key = cannot tell: the window is left out of scoring (counted separately).
// Agreement rules (answer = the step the rule names, else abstain): any2 = at least 2 readers name the same step; all = every reader that has a row names the same step;
//   gate+1 = the round 4 gate names a step and at least one other reader names the same step.
//   Rules use readers given in --readers (default: every reader with rows except none). A decoy id (D<n>) is never right.
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { R5, NP, CASES } from "./round5-lib.mjs";
const argv = process.argv.slice(2), flag = (k, d) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : d);
const AF = flag("--answers", join(NP, "surgeon2", "answers.jsonl"));
const READERS_ALL = ["qwen-captions", "gate", "sonnet", "surgvlm", "gemini"];
const lines = (f) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
if (!existsSync(AF)) { console.error("answers file not found:", AF); process.exit(2); }
const key = new Map(); let leftOut = 0;
for (const a of lines(AF)) {
  const id = a.window ?? a.id ?? a.window_id, v = String(a.step_choice ?? "cannot tell").trim();
  if (!id) continue;
  if (/^S\d+$/i.test(v)) key.set(id, v.toUpperCase()); else if (/^none/i.test(v)) key.set(id, "none"); else leftOut++;
}
const rows = {}; for (const m of READERS_ALL) { rows[m] = new Map(); for (const c of CASES) for (const r of lines(join(R5, m, `${c}.jsonl`))) rows[m].set(r.window, r.answer); }
const readers = flag("--readers", READERS_ALL.filter((m) => rows[m].size).join(",")).split(",").filter((m) => rows[m]?.size);
const isStep = (a) => /^S\d+$/.test(a ?? "");
// outcome of one answer against a key value
function judge(ans, k) {
  if (ans == null) return "missing";
  if (!isStep(ans) && ans !== "none") { return /^D\d+$/.test(ans) ? "wrong" : "abstained"; } // decoy named = wrong; cannot/unparsed = abstained
  if (ans === "none") return k === "none" ? "right" : "abstained";
  return k === ans ? "right" : "wrong";
}
const rules = {
  any2: (w) => { const c = {}; for (const m of readers) { const a = rows[m].get(w); if (isStep(a)) c[a] = (c[a] ?? 0) + 1; } const t = Object.entries(c).find(([, n]) => n >= 2); return t ? t[0] : "cannot"; },
  all: (w) => { const A = readers.map((m) => rows[m].get(w)); return A.length && A.every((a) => isStep(a) && a === A[0]) ? A[0] : "cannot"; },
  "gate+1": (w) => { const g = rows.gate?.get(w); return isStep(g) && readers.some((m) => m !== "gate" && rows[m].get(w) === g) ? g : "cannot"; },
};
const tally = () => ({ right: 0, wrong: 0, abstained: 0, n: 0, by_step: {} });
const add = (T, k, o) => { T.n++; T[o]++; const s = (T.by_step[k] ??= { right: 0, wrong: 0, abstained: 0, n: 0 }); s.n++; s[o]++; };
const result = { answers_file: AF, key_windows: key.size, left_out_cannot_tell: leftOut, readers, scored: {} };
const score = (name, f) => { const T = tally(); for (const [w, k] of key) { const a = f(w); if (a === undefined) continue; const o = judge(a, k); if (o !== "missing") add(T, `${w.split("-")[0]}:${k}`, o); } result.scored[name] = T; };
for (const m of readers) score(m, (w) => (rows[m].has(w) ? rows[m].get(w) : undefined));
for (const [r, f] of Object.entries(rules)) score(`rule:${r}`, f);
const p = (a, b) => (b ? (100 * a / b).toFixed(1).padStart(5) + "%" : "    -");
console.log(`key windows ${key.size} (left out as cannot tell: ${leftOut}); readers: ${readers.join(", ")}`);
console.log("name".padEnd(18), "n".padStart(4), "right".padStart(7), "wrong".padStart(7), "abstain".padStart(8), " | right of answered");
for (const [n, T] of Object.entries(result.scored)) console.log(n.padEnd(18), String(T.n).padStart(4), p(T.right, T.n).padStart(7), p(T.wrong, T.n).padStart(7), p(T.abstained, T.n).padStart(8), " |", p(T.right, T.right + T.wrong));
console.log("\nper key step, case:step (right/wrong/abstained of n)");
const steps = [...new Set([...key].map(([w, k]) => `${w.split("-")[0]}:${k}`))].sort();
for (const [n, T] of Object.entries(result.scored)) console.log(n.padEnd(18), steps.map((s) => { const x = T.by_step[s]; return x ? `${s}:${x.right}/${x.wrong}/${x.abstained} of ${x.n}` : `${s}:-`; }).join("  "));
if (flag("--json")) writeFileSync(flag("--json"), JSON.stringify(result, null, 1) + "\n");
