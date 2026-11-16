#!/usr/bin/env node
// V7: three runs of the same film; keep a cue only when at least 2 of the 3 runs have a same-meaning cue
// (start within 5 s and word overlap >= 0.5). Writes <out>/captions.json (same schema) and prints the counts.
// Usage: node scripts/round2-consensus.mjs <run1Dir> <run2Dir> <run3Dir> <outDir>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [d1, d2, d3, out] = process.argv.slice(2);
const runs = [d1, d2, d3].map((d) => JSON.parse(readFileSync(join(d, "captions.json"), "utf8")));
const words = (t) => new Set(t.toLowerCase().replace(/[^a-z ]/g, " ").split(/\s+/).filter(Boolean));
const jac = (x, y) => { const A = words(x), B = words(y); const i = [...A].filter((w) => B.has(w)).length; return i / (A.size + B.size - i || 1); };
const same = (c, d) => Math.abs(c.t_start_s - d.t_start_s) <= 5 && jac(c.text, d.text) >= 0.5;
const res = { ...runs[0], source: "qwen3-vl film read, consensus of 3 runs (2 of 3 agree)", clips: [] };
const stats = [];
for (const clip of runs[0].clips) {
  const pools = runs.map((r) => r.clips.find((c) => c.id === clip.id)?.captions ?? []);
  const cand = pools.flatMap((p, i) => p.map((c) => ({ ...c, run: i })));
  const supported = cand.filter((c) => pools.filter((p, i) => i === c.run || p.some((d) => same(c, d))).length >= 2);
  supported.sort((a, b) => a.t_start_s - b.t_start_s || a.run - b.run);
  const kept = [];
  for (const c of supported) { // one cue per moment: skip a cue that overlaps a kept cue by half its length
    const ov = kept.some((k) => Math.min(k.t_end_s, c.t_end_s) - Math.max(k.t_start_s, c.t_start_s) > 0.5 * (c.t_end_s - c.t_start_s));
    if (!ov) kept.push({ t_start_s: c.t_start_s, t_end_s: c.t_end_s, text: c.text });
  }
  res.clips.push({ id: clip.id, file: clip.file, captions: kept });
  stats.push(`${clip.id}: runs ${pools.map((p) => p.length).join("/")} cues -> ${kept.length} kept`);
}
mkdirSync(out, { recursive: true });
writeFileSync(join(out, "captions.json"), JSON.stringify(res, null, 1) + "\n");
console.log(stats.join("\n"));
