#!/usr/bin/env node
// Facts about two runs of the same clip: cue counts, cues with identical text, and the cues that differ (paired by time overlap).
// Usage: node scripts/compare-runs.mjs A/captions.json B/captions.json [--terms "regex"] [--list 12]
import { readFileSync } from "node:fs";
const [fa, fb] = process.argv.slice(2).filter((a) => !a.startsWith("--") && !/^(regex|\d+)$/.test(a)).slice(0, 2);
const flag = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; };
const terms = flag("--terms", null) && new RegExp(flag("--terms"), "i");
const LIST = Number(flag("--list", "12"));
const a = JSON.parse(readFileSync(fa, "utf8")).clips[0], b = JSON.parse(readFileSync(fb, "utf8")).clips[0];
const norm = (t) => t.toLowerCase().replace(/[^a-z ]/g, "").trim();
const words = (t) => new Set(norm(t).split(/\s+/));
const jac = (x, y) => { const A = words(x), B = words(y); const i = [...A].filter((w) => B.has(w)).length; return i / (A.size + B.size - i || 1); };
const ov = (c, d) => Math.max(0, Math.min(c.t_end_s, d.t_end_s) - Math.max(c.t_start_s, d.t_start_s));
let same = 0; const diffs = [];
for (const c of a.captions) {
  const best = b.captions.reduce((m, d) => (ov(c, d) > (m ? ov(c, m) : 0) ? d : m), null);
  if (best && norm(best.text) === norm(c.text)) same++; else diffs.push({ c, best, sim: best ? jac(c.text, best.text) : 0 });
}
console.log(`A ${a.captions.length} cues, B ${b.captions.length} cues; A cues with the same text in B at the same time: ${same}; differ: ${diffs.length}`);
const meanSim = diffs.length ? (diffs.reduce((n, d) => n + d.sim, 0) / diffs.length).toFixed(2) : "-";
console.log(`differing pairs: mean word overlap ${meanSim}; pairs with overlap under 0.3: ${diffs.filter((d) => d.sim < 0.3).length}`);
if (terms) for (const [n, t] of [["A", a], ["B", b]]) { const h = t.captions.filter((c) => terms.test(c.text)); console.log(`${n}: ${h.length} cues match /${flag("--terms")}/`); h.slice(0, 6).forEach((c) => console.log(`   ${c.t_start_s}: ${c.text}`)); }
diffs.sort((x, y) => x.sim - y.sim).slice(0, LIST).forEach((d) => console.log(`  ${d.c.t_start_s}-${d.c.t_end_s} A: ${d.c.text}\n     B: ${d.best ? d.best.text : "(no cue)"}  [${d.sim.toFixed(2)}]`));
if (a.stub_mismatch || b.stub_mismatch) { console.log(`A mismatch flags ${a.stub_mismatch?.length ?? 0}, B ${b.stub_mismatch?.length ?? 0}`); (b.stub_mismatch ?? a.stub_mismatch ?? []).slice(0, 3).forEach((m) => console.log(`   w${m.window}: ${m.text}`)); }
