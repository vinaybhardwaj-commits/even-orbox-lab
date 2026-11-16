#!/usr/bin/env node
// Checks captions.json of any pack: shape, timing, word limit, banned words.
// Run: node scripts/check-captions.mjs <packDir> [<packDir> ...]   (default: every pack under ORBOX_PACK_DIRS or the demo-captions cases)
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

// Cue form of the film-narration method: about 10 to 12 words, one cue every 3 to 8 s.
// The builder trims a line over 14 words to 12, so more than 14 words in a saved cue is a fault.
export const MAX_WORDS = 14;
export const MIN_CUE_S = 1; // a cue cut at a window edge can be short
export const MAX_CUE_S = 8;
export const MAX_GAP_S = 8;
const EPS = 0.01;
const BANNED = ["may", "might", "possibly", "possible", "consider", "appears", "appear", "suggests", "suggest", "seems", "seem", "likely", "probably", "perhaps", "surgeon said", "said", "says", "dr", "doctor"];
const PAST = /\b(was|were|has been|have been|had been)\b/i;

/** Returns a list of problem strings for one parsed captions.json; empty means pass. clipSeconds: optional map id -> duration. */
export function validateTrack(track, clipSeconds = {}) {
  const bad = [];
  if (!track || typeof track !== "object") return ["not an object"];
  if (typeof track.caseId !== "string" || !track.caseId) bad.push("caseId missing");
  if (typeof track.source !== "string" || !track.source) bad.push("source missing");
  if (typeof track.model !== "string" || !track.model) bad.push("model missing");
  if (!Array.isArray(track.clips) || !track.clips.length) return [...bad, "clips missing"];
  for (const clip of track.clips) {
    const id = clip?.id;
    if (typeof id !== "string" || !id) { bad.push("clip id missing"); continue; }
    if (typeof clip.file !== "string" || !clip.file) bad.push(`${id}: file missing`);
    if (!Array.isArray(clip.captions)) { bad.push(`${id}: captions missing`); continue; }
    let prevEnd = null;
    clip.captions.forEach((cue, i) => {
      const at = `${id} cue ${i + 1}`;
      const s = cue?.t_start_s, e = cue?.t_end_s, text = cue?.text;
      if (typeof s !== "number" || typeof e !== "number" || !Number.isFinite(s) || !Number.isFinite(e)) return bad.push(`${at}: times are not numbers`);
      if (typeof text !== "string" || !text.trim()) return bad.push(`${at}: text empty`);
      if (s < 0) bad.push(`${at}: starts before 0`);
      if (clipSeconds[id] != null && e > clipSeconds[id] + 0.5) bad.push(`${at}: ends after the clip`);
      const d = e - s;
      if (d < MIN_CUE_S - EPS || d > MAX_CUE_S + EPS) bad.push(`${at}: lasts ${d.toFixed(1)} s, needs ${MIN_CUE_S} to ${MAX_CUE_S}`);
      if (prevEnd != null) {
        if (s < prevEnd - EPS) bad.push(`${at}: overlaps the one before`);
        else if (s - prevEnd > MAX_GAP_S + EPS) bad.push(`${at}: gap of ${(s - prevEnd).toFixed(1)} s before it`);
      } else if (s > MAX_GAP_S + EPS) bad.push(`${at}: first cue starts at ${s.toFixed(1)} s`);
      prevEnd = e;
      const words = text.trim().split(/\s+/);
      if (words.length > MAX_WORDS) bad.push(`${at}: ${words.length} words, limit ${MAX_WORDS}`);
      const lower = ` ${text.toLowerCase().replace(/[^a-z' ]/g, " ")} `;
      for (const w of BANNED) if (lower.includes(` ${w} `)) bad.push(`${at}: banned word "${w}"`);
      if (PAST.test(text)) bad.push(`${at}: not present tense`);
    });
  }
  return bad;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  let dirs = process.argv.slice(2);
  if (!dirs.length) {
    const roots = (process.env.ORBOX_PACK_DIRS ?? join(homedir(), "eta-data/orbox-staging/demo-captions/cases")).split(":").filter(Boolean);
    dirs = roots.flatMap((r) => (existsSync(r) ? readdirSync(r).map((n) => join(r, n)) : [])).filter((d) => existsSync(join(d, "captions.json")));
  }
  let failed = 0;
  for (const dir of dirs) {
    const file = dir.endsWith(".json") ? dir : join(dir, "captions.json");
    if (!existsSync(file)) { console.log(`skip ${dir}: no captions.json`); continue; }
    let track;
    try { track = JSON.parse(readFileSync(file, "utf8")); } catch { console.log(`FAIL ${dir}: not JSON`); failed++; continue; }
    const bad = validateTrack(track);
    const cues = (track.clips ?? []).reduce((n, c) => n + (c.captions?.length ?? 0), 0);
    if (bad.length) { failed++; console.log(`FAIL ${dir}: ${bad.length} problems, ${cues} cues`); bad.slice(0, 12).forEach((b) => console.log(`  ${b}`)); }
    else console.log(`ok ${dir}: ${cues} cues`);
  }
  if (!dirs.length) { console.log("no pack with captions.json found"); failed++; }
  process.exit(failed ? 1 : 0);
}
