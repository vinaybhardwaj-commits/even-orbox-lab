#!/usr/bin/env node
// Converts a build-captions output to the exact schema the app reads (caseId, source, model, clips[{id,file,captions[{t_start_s,t_end_s,text}]}])
// and validates it with scripts/check-captions.mjs rules. Writes nothing into a pack.
// Usage: node scripts/make-show-files.mjs <captions.json> <existing app captions.json (for caseId and clip list)> <out.json> [--clips seconds.json]
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { validateTrack } from "./check-captions.mjs";
const [src, app, out] = process.argv.slice(2);
const a = JSON.parse(readFileSync(src, "utf8")), cur = JSON.parse(readFileSync(app, "utf8"));
const res = { caseId: cur.caseId, source: a.source, model: a.model, clips: cur.clips.map((c) => {
  const m = a.clips.find((x) => x.id === c.id);
  if (!m) throw new Error(`clip ${c.id} missing in ${src}`);
  return { id: c.id, file: c.file, captions: m.captions.map((q) => ({ t_start_s: q.t_start_s, t_end_s: q.t_end_s, text: q.text })) };
}) };
const dur = {};
const mediaDir = process.env.SHOW_MEDIA_DIR;
if (mediaDir) for (const c of res.clips) dur[c.id] = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", `${mediaDir}/${c.file}`]).toString().trim());
const problems = validateTrack(res, dur);
writeFileSync(out, JSON.stringify(res, null, 1) + "\n");
console.log(`${out}: ${res.clips.reduce((n, c) => n + c.captions.length, 0)} cues, ${problems.length} problems`);
problems.forEach((p) => console.log("  " + p));
process.exit(problems.length ? 1 : 0);
