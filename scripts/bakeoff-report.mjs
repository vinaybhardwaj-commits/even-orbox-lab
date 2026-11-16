#!/usr/bin/env node
// Facts about one captions.json (no medical verdict): cue count, mean words, mean gap, cues that name a cavity or organ
// outside the booked field, and agreement of the main steps with a reference read (matches and misses by time).
// Usage: node scripts/bakeoff-report.mjs --qwen captions.json --op lap|blend [--ref reference.json] [--ref-label text] [--clip id]
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const flag = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const OP = flag("--op", "lap");
const stem = (c) => String(c.file ?? c.id).replace(/\.mp4$/, "").replace(/^lc-/, "");

// Words that name a cavity or organ outside the booked field. Word-start match on lower-case text.
export const OUTSIDE = {
  lap: ["mouth", "oral", "intraoral", "tooth\\b", "teeth", "gum", "cheek", "face", "facial", "jawbone", "maxill", "mandib", "skull", "brain", "knee", "joint\\b", "tibia", "femur", "spine", "appendix", "appendic", "uterus", "ovar", "bladder", "kidney", "thyroid", "chest", "thorac", "lung"],
  blend: ["gallbladder", "liver", "abdom", "peritone", "laparoscop", "bowel", "colon", "stomach", "duoden", "cystic", "knee", "brain", "trocar", "pneumoperit", "omentum", "hepat"],
};
// Step classes (keyword -> class). A class names a kind of step; "generic" ones occur everywhere.
export const STEPS = {
  lap: { suction: /suction|aspirat/, grasp: /grasp|retract|forceps|hold/, cautery: /cauter|hook|diathermy|energy|cut|divid/, clip: /\bclip/, suture: /suture|needle|knot|stitch|ligat/, irrigation: /irrigat|lavage|flush/, drain: /\bdrain/, camera: /withdr|camera|scope|clean/, specimen: /bag|specimen|remov|extract/ },
  blend: { suction: /suction|aspirat/, grasp: /forcep|grasp|retract|hold/, drill: /drill|burr|bone/, irrigation: /irrigat|saline|flush|wash/, dissect: /dissect|scissor|cut|incis|elevat/, packing: /pack|gauze|swab|sponge/, suture: /suture|needle|knot|stitch|clos/, cautery: /cauter|diathermy|coagul/, flap: /flap/ },
}[OP];
const GENERIC = new Set(["suction", "grasp"]);
const classesOf = (text) => new Set(Object.entries(STEPS).filter(([, re]) => re.test(text.toLowerCase())).map(([k]) => k));

if (!flag("--qwen")) { /* imported for OUTSIDE and STEPS only */ } else {
const track = JSON.parse(readFileSync(flag("--qwen"), "utf8"));
const refFile = flag("--ref", null);
const ref = refFile ? JSON.parse(readFileSync(refFile, "utf8")) : null;
const only = flag("--clip", null);
const out = [];
for (const clip of track.clips) {
  if (only && clip.id !== only) continue;
  const cues = clip.captions;
  const words = cues.map((c) => c.text.trim().split(/\s+/).length);
  const gaps = cues.slice(1).map((c, i) => c.t_start_s - cues[i].t_end_s);
  const mean = (a) => (a.length ? (a.reduce((x, y) => x + y, 0) / a.length).toFixed(1) : "0");
  const hits = cues.map((c) => ({ c, hit: OUTSIDE[OP].filter((w) => new RegExp("\\b" + w).test(c.text.toLowerCase())) })).filter((x) => x.hit.length);
  out.push(`### ${clip.id}`);
  out.push(`cues ${cues.length}; mean words ${mean(words)}; mean gap ${mean(gaps)} s; cues with outside-field terms ${hits.length}${clip.stub_mismatch ? `; stub mismatch flagged ${clip.stub_mismatch.length}x` : ""}`);
  for (const h of hits) out.push(`  OUTSIDE [${h.hit.join(",")}] ${h.c.t_start_s}-${h.c.t_end_s}: ${h.c.text}`);
  const rc = ref?.clips?.find((r) => stem(r) === stem(clip));
  if (rc) {
    let spec = 0, specHit = 0, all = 0, allHit = 0;
    const misses = [], matches = [];
    for (const r of rc.captions) {
      const rk = classesOf(r.text);
      if (!rk.size) continue;
      const over = cues.filter((c) => c.t_start_s < r.t_end_s && c.t_end_s > r.t_start_s);
      const qk = new Set(over.flatMap((c) => [...classesOf(c.text)]));
      const shared = [...rk].filter((k) => qk.has(k));
      const specific = [...rk].filter((k) => !GENERIC.has(k));
      all++; if (shared.length) allHit++;
      if (specific.length) { spec++; if (specific.some((k) => qk.has(k))) { specHit++; matches.push(`${r.t_start_s}-${r.t_end_s} [${specific.join(",")}]`); } else misses.push(`${r.t_start_s}-${r.t_end_s} [${specific.join(",")}] ref: ${r.text}`); }
    }
    out.push(`agreement with ${flag("--ref-label", "reference")}: any step class ${allHit}/${all}; specific step class (not suction/grasp) ${specHit}/${spec}`);
    out.push(`  matches: ${matches.join("; ") || "none"}`);
    for (const m of misses) out.push(`  MISS ${m}`);
  }
}
console.log(out.join("\n"));
}
