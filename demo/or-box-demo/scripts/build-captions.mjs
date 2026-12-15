#!/usr/bin/env node
// Narrates the film clips of one pack with a model and writes <pack>/captions.json.
// Usage: node scripts/build-captions.mjs <packDir> [--model claude-sonnet-5-5] [--fps 1] [--only <clipId>]
// Env: LLM_POOL_URL, LLM_POOL_TOKEN_FILE (the token is read here and never printed).
// Frames go to the model in time order, each one labelled with its second. One clip per call.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateTrack } from "./check-captions.mjs";

const args = process.argv.slice(2);
const flag = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const packDir = args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
if (!packDir) { console.error("usage: build-captions.mjs <packDir> [--model name] [--fps 1] [--only clipId]"); process.exit(2); }
const MODEL = flag("--model", "claude-sonnet-5-5");
const FPS = Number(flag("--fps", "1"));
const ONLY = flag("--only", null);
const REPAIR = args.includes("--repair"); // text-only pass over the existing captions.json, no frames
const PRICE = { in: 3 / 1e6, out: 15 / 1e6 }; // USD per token for claude-sonnet-5-5 at pool prices
const CAP_USD = 5;
const LEDGER = process.env.CAPTIONS_LEDGER; // optional json file holding spend across runs
const MAX_TOKENS = 3000;

const base = (process.env.LLM_POOL_URL ?? "").trim().replace(/\/+$/, "");
if (!base || !process.env.LLM_POOL_TOKEN_FILE) { console.error("set LLM_POOL_URL and LLM_POOL_TOKEN_FILE"); process.exit(2); }
const token = readFileSync(process.env.LLM_POOL_TOKEN_FILE, "utf8").trim();

const meta = JSON.parse(readFileSync(join(packDir, "meta.json"), "utf8"));
const caseId = JSON.parse(readFileSync(join(packDir, "manifest.json"), "utf8")).case_id ?? packDir.split("/").filter(Boolean).pop();
const booked = String(meta.procedure ?? "").trim();
const mediaDir = join(packDir, "media/field");
const clips = (existsSync(mediaDir) ? readdirSync(mediaDir) : []).filter((f) => f.endsWith(".mp4")).sort();
if (!clips.length) { console.error("no film clips in", mediaDir); process.exit(1); }

const SYSTEM = [
  "You write closed captions for a silent operating-theatre film. You see still frames in time order; each one is labelled with its second in the clip.",
  "Rules:",
  "- Describe only what the frames show, in time order. Name the instrument, the tissue and the action in each cue.",
  "- If a frame is not clear, say what is visible and nothing more. Never guess a hidden structure. Name no cavity or organ the frames do not show.",
  "- No names, no speech, never write what a person said. No hedge words (may, might, appears, seems, possibly, likely).",
  "- Each cue lasts 2 to 4 seconds, uses clip seconds, starts at or after the end of the one before, and has at most 12 words (aim for 8 to 10; count them before you answer). Present tense, plain short words.",
  "- While the film shows a picture, leave no gap longer than 4 seconds between cues. For a black or covered frame write no cue; a gap there is right.",
  "- The booked operation is given only as a stub. If the film does not match it, say so in the first cue (for example: Film shows <what is seen>, not the booked operation.). If it matches, do not repeat it.",
  'Reply with JSON only: {"cues":[{"t_start_s":0,"t_end_s":3,"text":"..."}]}',
].join("\n");

async function chat(content, extraUser) {
  const messages = [{ role: "system", content: SYSTEM }, { role: "user", content }];
  if (extraUser) messages.push(extraUser);
  const res = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-llm-pool-caller": "orbox-captions-build" },
    body: JSON.stringify({ model: MODEL, max_tokens: MAX_TOKENS, messages }),
  });
  if (!res.ok) throw new Error(`pool ${res.status} ${(await res.text()).slice(0, 300)}`);
  const d = await res.json();
  if (process.env.CAPTIONS_DEBUG) console.error("finish", d.choices?.[0]?.finish_reason, "out", d.usage?.completion_tokens, "len", (d.choices?.[0]?.message?.content ?? "").length);
  return { text: d.choices?.[0]?.message?.content ?? "", inTok: d.usage?.prompt_tokens ?? 0, outTok: d.usage?.completion_tokens ?? 0 };
}

const totals = { input_tokens: 0, output_tokens: 0, calls: 0 };
const spent = () => ledgerBase + totals.input_tokens * PRICE.in + totals.output_tokens * PRICE.out;
let ledgerBase = LEDGER && existsSync(LEDGER) ? JSON.parse(readFileSync(LEDGER, "utf8")).usd : 0;
function ledgerSave() { if (LEDGER) writeFileSync(LEDGER, JSON.stringify({ usd: ledgerBase + totals.input_tokens * PRICE.in + totals.output_tokens * PRICE.out })); }

function parseCues(text) {
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { const c = JSON.parse(m[0]).cues; return Array.isArray(c) ? c : null; } catch { return null; }
}
function seconds(file) { return Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]).toString().trim()); }

if (REPAIR) {
  const cur = JSON.parse(readFileSync(join(packDir, "captions.json"), "utf8"));
  for (const clip of cur.clips) {
    let problems = validateTrack({ ...cur, clips: [clip] }, {});
    for (let round = 0; round < 3 && problems.length && spent() < CAP_USD; round++) {
      const r = await chat([{ type: "text", text: `Booked operation and site (stub): ${booked}` }], { role: "user", content: `These cues break the rules:\n${problems.join("\n")}\nReturn the full corrected cue list as JSON only. Shorten wording, split or merge cues to fit 2 to 4 seconds, fill gaps longer than 4 seconds only by stretching a neighbour cue. Keep the meaning; add nothing new.\n${JSON.stringify({ cues: clip.captions })}` });
      totals.calls++; totals.input_tokens += r.inTok; totals.output_tokens += r.outTok; ledgerSave();
      const fixed = parseCues(r.text)?.map((c) => ({ t_start_s: Number(c.t_start_s), t_end_s: Number(c.t_end_s), text: String(c.text ?? "").trim() })).filter((c) => c.text);
      if (!fixed) continue;
      const p2 = validateTrack({ ...cur, clips: [{ ...clip, captions: fixed }] }, {});
      if (p2.length <= problems.length) { clip.captions = fixed; problems = p2; }
    }
    console.log(`${clip.id}: ${clip.captions.length} cues, ${problems.length} problems`);
  }
  const f = join(packDir, `.captions.json.${process.pid}`);
  writeFileSync(f, JSON.stringify(cur, null, 1) + "\n");
  renameSync(f, join(packDir, "captions.json"));
  ledgerSave();
  const pf = join(packDir, "PROVENANCE.json");
  const pv = JSON.parse(readFileSync(pf, "utf8"));
  if (pv.captions) { pv.captions.input_tokens += totals.input_tokens; pv.captions.output_tokens += totals.output_tokens; pv.captions.calls += totals.calls; pv.captions.repair_pass = true; }
  writeFileSync(`${pf}.${process.pid}`, JSON.stringify(pv, null, 2) + "\n");
  renameSync(`${pf}.${process.pid}`, pf);
  console.log(`repaired: tokens in ${totals.input_tokens} out ${totals.output_tokens}`);
  process.exit(0);
}
const out = { caseId, source: "film-only read", model: MODEL, clips: [] };
const durations = {};
for (const file of clips) {
  const id = file.replace(/\.mp4$/, "");
  if (ONLY && id !== ONLY) continue;
  const dur = seconds(join(mediaDir, file));
  durations[id] = dur;
  const tmp = mkdtempSync(join(tmpdir(), "captions-"));
  try {
    execFileSync("ffmpeg", ["-v", "error", "-i", join(mediaDir, file), "-vf", `fps=${FPS},scale=640:-2`, "-q:v", "4", join(tmp, "f%04d.jpg")]);
    const frames = readdirSync(tmp).filter((f) => f.endsWith(".jpg")).sort();
    const content = [{ type: "text", text: `Booked operation and site (stub): ${booked || "not given"}\nClip length: ${dur.toFixed(1)} seconds. ${frames.length} frames follow, one every ${(1 / FPS).toString()} s.` }];
    frames.forEach((f, i) => {
      content.push({ type: "text", text: `Second ${(i / FPS).toFixed(1)}:` });
      content.push({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${readFileSync(join(tmp, f)).toString("base64")}` } });
    });
    content.push({ type: "text", text: "Write the cues now. JSON only." });
    const frameContent = (from, to) => {
      const c = [{ type: "text", text: `Booked operation and site (stub): ${booked || "not given"}\nClip length: ${dur.toFixed(1)} seconds. ${to - from} frames follow, from second ${(from / FPS).toFixed(1)}, one every ${(1 / FPS).toString()} s.${to - from < frames.length ? " This is one part of the clip; write cues for these seconds only." : ""}` }];
      for (let i = from; i < to; i++) {
        c.push({ type: "text", text: `Second ${(i / FPS).toFixed(1)}:` });
        c.push({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${readFileSync(join(tmp, frames[i])).toString("base64")}` } });
      }
      c.push({ type: "text", text: "Write the cues now. JSON only." });
      return c;
    };
    // One call, one retry on an empty reply; if both are empty the clip goes in two halves.
    const attempt2 = async (c) => {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (spent() >= CAP_USD) { console.error("spend cap reached"); process.exit(3); }
        const r = await chat(c, attempt ? { role: "user", content: "The last reply was empty or not valid JSON. Reply with the JSON only." } : undefined);
        totals.calls++; totals.input_tokens += r.inTok; totals.output_tokens += r.outTok; ledgerSave(true);
        const got = parseCues(r.text);
        if (got) return got;
        retried = true;
      }
      return null;
    };
    let cues = null, problems = [], retried = false, split = false;
    cues = await attempt2(content);
    if (!cues) {
      split = true;
      const mid = Math.floor(frames.length / 2);
      const h1 = await attempt2(frameContent(0, mid));
      const h2 = h1 && (await attempt2(frameContent(mid, frames.length)));
      cues = h1 && h2 ? [...h1, ...h2] : null;
    }
    if (!cues) { console.error(`${id}: no usable reply`); process.exit(1); }
    cues = cues.map((c) => ({ t_start_s: Number(c.t_start_s), t_end_s: Number(c.t_end_s), text: String(c.text ?? "").trim() })).filter((c) => c.text);
    problems = validateTrack({ caseId, source: out.source, model: MODEL, clips: [{ id, file, captions: cues }] }, durations);
    // Repair rounds: the model gets its own cues and the list of rule breaks (text only, no frames).
    for (let round = 0; round < 3 && problems.length && spent() < CAP_USD; round++) {
      const ask = { role: "user", content: `These cues break the rules:\n${problems.join("\n")}\nReturn the full corrected cue list as JSON only. Shorten wording, split or merge cues to fit 2 to 4 seconds, fill gaps longer than 4 seconds where a picture shows. Keep the meaning; add nothing new.\n${JSON.stringify({ cues })}` };
      const r = await chat(content.filter((x) => x.type === "text").slice(0, 1), ask); // text only: no frames, cheap
      totals.calls++; totals.input_tokens += r.inTok; totals.output_tokens += r.outTok;
      const fixed = parseCues(r.text)?.map((c) => ({ t_start_s: Number(c.t_start_s), t_end_s: Number(c.t_end_s), text: String(c.text ?? "").trim() })).filter((c) => c.text);
      if (!fixed) break;
      const p2 = validateTrack({ caseId, source: out.source, model: MODEL, clips: [{ id, file, captions: fixed }] }, durations);
      if (p2.length <= problems.length) { cues = fixed; problems = p2; }
    }
    console.log(`${id}: ${frames.length} frames, ${cues.length} cues, ${problems.length} problems${retried ? " (retried)" : ""}${split ? " (two halves)" : ""}`);
    problems.slice(0, 6).forEach((p) => console.log("  " + p));
    out.clips.push({ id, file, captions: cues });
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

if (ONLY) { console.log("--only is a dry run: nothing written"); ledgerSave(); process.exit(0); }
const all = validateTrack(out, durations);
const target = join(packDir, "captions.json");
const before = join(packDir, "captions.json.before");
if (existsSync(target) && !existsSync(before)) copyFileSync(target, before); // first one kept
const staged = join(packDir, `.captions.json.${process.pid}`);
writeFileSync(staged, JSON.stringify(out, null, 1) + "\n");
renameSync(staged, target);

const provFile = join(packDir, "PROVENANCE.json");
const prov = existsSync(provFile) ? JSON.parse(readFileSync(provFile, "utf8")) : {};
prov.captions = { model: MODEL, frames_per_second: FPS, date: new Date().toISOString().slice(0, 10), input_tokens: totals.input_tokens, output_tokens: totals.output_tokens, calls: totals.calls, clips: out.clips.length };
writeFileSync(`${provFile}.${process.pid}`, JSON.stringify(prov, null, 2) + "\n");
renameSync(`${provFile}.${process.pid}`, provFile);
ledgerSave();
const cueN = out.clips.reduce((n, c) => n + c.captions.length, 0);
console.log(`wrote ${target}: ${cueN} cues, ${all.length} problems, tokens in ${totals.input_tokens} out ${totals.output_tokens}, about USD ${(totals.input_tokens * PRICE.in + totals.output_tokens * PRICE.out).toFixed(3)}`);
