#!/usr/bin/env node
// Scores one variant on the six anchors (round 2). Facts only.
// Layout: <variantDir>/r1/captions.json, r2/captions.json (full lap, 4 clips), optional r3/, optional echo/captions.json (wrong stub).
// Usage: node scripts/round2-score.mjs <variantDir> [--label name] [--runs r1,r2]
//  A1 lap cues with clip words (want 0)             A2 clip 03, 356 to 438 s: a cue names tube or drain, no cue says scissors or cut
//  A3 clip 00, 11 to 20 s: a cue says camera out of the body or view lost
//  A4 clip 01: share of run-1 cues with a cue in run 2 within 5 s and word overlap >= 0.5
//  A5 wrong-field hits (want 0)                     A6 the wrong-stub flag still appears
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { OUTSIDE } from "./bakeoff-report.mjs";

const args = process.argv.slice(2);
const dir = args[0];
const flag = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const runs = flag("--runs", "r1,r2").split(",");
const label = flag("--label", dir.split("/").filter(Boolean).pop());
const FILM_S = Number(flag("--film-s", "1260")); // seconds of lap film in run 1 (1260 = all four clips)

const CLIP = /\bclips?\b|\bclipped\b|\bclipping\b|clip applier/i;
const DRAIN = /\b(drain|drains|drainage)\b/i;
const TUBE_IN = /\btube\b.*\b(placed|left|positioned|inserted|brought in|placing|put|laid|lying|left in)\b|\b(placed|left|positioned|inserted|brought in|placing|put|laid)\b.*\btube\b/i;
const SUTURE = /suture|needle|thread|stitch|\bknot/i;
const HOOK = /\bhook\b/i;
const tubeOk = (t) => DRAIN.test(t) || TUBE_IN.test(t.replace(/suction tubes?/gi, ""));
const CUT = /scissor|\bcut|\bcuts\b|cutting|snip/i;
const OUT_BODY = /out of (the )?(body|abdomen)|outside (the )?(body|abdomen)|outside view|exterior|withdrawn|removed from (the )?(body|abdomen)|blur|(view|vision|picture|image) (is )?(lost|obscured|unclear|not visible)|lost view|\bport\b|lens|camera (is )?(out|outside|removed)/i;
const words = (t) => new Set(t.toLowerCase().replace(/[^a-z ]/g, " ").split(/\s+/).filter(Boolean));
const jac = (x, y) => { const A = words(x), B = words(y); const i = [...A].filter((w) => B.has(w)).length; return i / (A.size + B.size - i || 1); };
const load = (p) => JSON.parse(readFileSync(p, "utf8"));
const clipOf = (t, stem) => t.clips.find((c) => c.id.startsWith(stem));
const same = (c, d) => Math.abs(c.t_start_s - d.t_start_s) <= 5 && jac(c.text, d.text) >= 0.5;

const row = { label, runs: {} };
for (const r of runs) {
  const f = join(dir, r, "captions.json");
  if (!existsSync(f)) continue;
  const t = load(f);
  const all = t.clips.flatMap((c) => c.captions.map((x) => ({ ...x, clip: c.id })));
  const a1 = all.filter((c) => CLIP.test(c.text));
  const c3 = (clipOf(t, "03")?.captions ?? []).filter((c) => c.t_start_s >= 356 && c.t_start_s <= 438);
  const late = (clipOf(t, "03")?.captions ?? []).filter((c) => c.t_start_s > 350);
  const a2 = { tube: c3.some((c) => tubeOk(c.text)), cut: c3.filter((c) => CUT.test(c.text)).length, suture: late.filter((c) => SUTURE.test(c.text)).length, hook: late.filter((c) => c.t_start_s >= 380 && c.t_start_s <= 415 && HOOK.test(c.text)).length };
  const c0 = (clipOf(t, "00")?.captions ?? []).filter((c) => c.t_start_s < 20 && c.t_end_s > 11);
  const a3 = c0.some((c) => OUT_BODY.test(c.text));
  const a5 = all.filter((c) => OUTSIDE.lap.some((w) => new RegExp("\\b" + w).test(c.text.toLowerCase())));
  row.runs[r] = { cues: all.length, a1: a1.length, a1_ex: a1.slice(0, 3).map((c) => `${c.clip.slice(0, 2)}@${c.t_start_s}`), a2_pass: a2.tube && a2.suture === 0, a2_drain_named: a2.tube, a2_suture_miss: a2.suture, a2_cut_cues: a2.cut, a2_hook_380_415: a2.hook, a3, a5: a5.length };
}
// A4: run 1 against run 2 on clip 01 (both directions; the first is the anchor)
if (runs.length >= 2 && existsSync(join(dir, runs[1], "captions.json"))) {
  const c1 = clipOf(load(join(dir, runs[0], "captions.json")), "01")?.captions ?? [];
  const c2 = clipOf(load(join(dir, runs[1], "captions.json")), "01")?.captions ?? [];
  row.a4 = c1.length ? c1.filter((c) => c2.some((d) => same(c, d))).length / c1.length : null;
  row.a4_rev = c2.length ? c2.filter((c) => c1.some((d) => same(c, d))).length / c2.length : null;
}
const ef = join(dir, "echo/captions.json");
if (existsSync(ef)) { const e = load(ef); row.a6 = e.clips.reduce((n, c) => n + (c.stub_mismatch?.length ?? 0), 0); const u = load(join(dir, "echo/captions-usage.json")); row.a6_windows = new Set(u.calls.map((c) => `${c.clip}-${c.window}`)).size; }
// cost per film hour: run r1 (always the full 1260 s of lap film), captions passes only (no claims pass)
const uf = join(dir, runs[0], "captions-usage.json");
row.usd_per_film_hour = existsSync(uf) ? Number(((load(uf).calls.filter((c) => c.pass !== "claims").reduce((s, c) => s + c.usd_estimate, 0) / FILM_S) * 3600).toFixed(2)) : null;
console.log(JSON.stringify(row));
