#!/usr/bin/env node
// COPY of build-captions.mjs for the note pilot (new file by rule): only STAGING (own ledger and raw folder) and STOP_AT_USD differ. Regenerate with sed, do not edit by hand.
// Film captions and timed claims for one pack, by the film-narration method, with Qwen3-VL on Bedrock.
// Usage: node scripts/build-captions.mjs <packDir> [--media-dir d] [--tape file.mp4] [--out dir] [--model id]
//        [--route bedrock|pool] [--fps 0.5] [--max-frames 60] [--frame-w 640] [--only clipId] [--tag run]
//        [--stub "other procedure"] [--no-history] [--no-claims] [--dry]
// The model reads frames, never a note. No note field exists in the request builder (scripts/caption-method.mjs).
// Auth: route bedrock uses the AWS profile "bedrock" through scripts/bedrock_converse.py (no key file is opened).
//       route pool uses LLM_POOL_URL and LLM_POOL_TOKEN_FILE (the token is read here and never printed). Alias qwen-vl, not served yet.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, closeSync, copyFileSync, openSync, readSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateTrack } from "./check-captions.mjs";
import { beatsToClaims, buildCuesFromListRequest, buildListRequest, buildRequest, buildSeptA3Request, loadPackFacts, parseJson, parseSections, shiftAndClamp } from "./caption-method.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MODEL = "qwen.qwen3-vl-235b-a22b";
const STAGING = join(homedir(), "eta-data/orbox-staging/film/note-pilot/reader-state");
const PY = process.env.CAPTIONS_PY ?? join(homedir(), ".venvs/captions-qwen/bin/python");
// Bedrock on-demand, ap-south-1, USD per token (aws.amazon.com/bedrock/pricing, read 16 Nov 2026).
const PRICES = { // USD per token
  "qwen.qwen3-vl-235b-a22b": { in: 0.62 / 1e6, out: 3.13 / 1e6, source: "aws.amazon.com/bedrock/pricing, ap-south-1, 16 Nov 2026" },
  "claude-sonnet-5-5": { in: 3 / 1e6, out: 15 / 1e6, source: "pool price used by the old build-captions.mjs" },
  "claude-opus-5-5": { in: 15 / 1e6, out: 75 / 1e6, source: "ASSUMED, not verified; chosen high so the spend limit errs safe" },
};
const PRICE = PRICES[flagEarly("--model", "qwen.qwen3-vl-235b-a22b")] ?? { in: 15 / 1e6, out: 75 / 1e6, source: "ASSUMED default for an unlisted model" };
function flagEarly(n, d) { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; }
const CAP_USD = 40;
const STOP_AT_USD = 30; // note pilot: the reader may use up to 30 of the 40 USD cap; the Sonnet steps keep the rest (own ledger file, shared total)
const MAX_BODY_BYTES = 2_400_000; // raw jpeg bytes per request; base64 makes it about 3.2 MB (measured limit: 90 frames pass, 100 fail)

const args = process.argv.slice(2);
const flag = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const has = (n) => args.includes(n);
const valueFlags = new Set(["--media-dir", "--tape", "--out", "--model", "--route", "--fps", "--max-frames", "--frame-w", "--only", "--tag", "--stub", "--temp", "--variant", "--head"]);
const packDir = args.find((a, i) => !a.startsWith("--") && !valueFlags.has(args[i - 1]));
if (!packDir) { console.error("usage: build-captions.mjs <packDir> [options]; see the header of this file"); process.exit(2); }

const MODEL = flag("--model", DEFAULT_MODEL);
const ROUTE = flag("--route", "bedrock");
const FPS = Number(flag("--fps", "1"));
const MAX_FRAMES = Number(flag("--max-frames", "60"));
const FRAME_W = Number(flag("--frame-w", "640"));
const ONLY = flag("--only", null);
const TAG = flag("--tag", new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19));
const STUB = flag("--stub", null);
const TEMP = Number(flag("--temp", "0.2"));
const VARIANT = Object.fromEntries((flag("--variant", "") || "").split(",").filter(Boolean).map((v) => [v, true])); // v1 v2 v3 v8 x1
const HEAD = flag("--head", null) ? Number(flag("--head")) : null; // use only the first N seconds of each clip
const WITH_HISTORY = !has("--no-history");
const WITH_CLAIMS = !has("--no-claims");
const DRY = has("--dry");
const OUT = flag("--out", packDir);
const RAW = join(STAGING, "raw", TAG);

// ---- transport: one function, one switch ---------------------------------------------------------
async function callModel({ system, content, maxTokens }) {
  if (ROUTE === "bedrock") {
    const input = JSON.stringify({ model_id: MODEL, region: "ap-south-1", profile: "bedrock", system, max_tokens: maxTokens, temperature: TEMP, content });
    for (let attempt = 0; ; attempt++) {
      const p = spawnSync(PY, [join(HERE, "bedrock_converse.py")], { input, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
      let r;
      try { r = JSON.parse(p.stdout); } catch { r = { ok: false, error_code: "HelperFailed", error_message: (p.stderr || "").slice(-300) }; }
      if (r.ok) return { text: r.text, inTok: r.usage.inputTokens ?? 0, outTok: r.usage.outputTokens ?? 0, reasonTok: 0, latencyMs: r.latency_ms, stop: r.stop_reason };
      const retry = /Throttling|ModelTimeout|ServiceUnavailable|InternalServer|ModelNotReady/.test(r.error_code ?? "");
      if (retry && attempt < 4) { await new Promise((ok) => setTimeout(ok, [5, 15, 45, 90][attempt] * 1000)); continue; }
      const e = new Error(`bedrock ${r.error_code}: ${r.error_message}`);
      e.code = r.error_code; e.detail = r.error_message;
      throw e;
    }
  }
  if (ROUTE === "pool") {
    const base = (process.env.LLM_POOL_URL ?? "").trim().replace(/\/+$/, "");
    if (!base || !process.env.LLM_POOL_TOKEN_FILE) throw new Error("set LLM_POOL_URL and LLM_POOL_TOKEN_FILE");
    const token = readFileSync(process.env.LLM_POOL_TOKEN_FILE, "utf8").trim();
    const parts = content.map((c) => (c.text != null ? { type: "text", text: c.text } : { type: "image_url", image_url: { url: `data:image/jpeg;base64,${c.image_b64}` } }));
    const t = Date.now();
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-llm-pool-caller": "orbox-captions-build" },
      body: JSON.stringify({ model: MODEL, max_tokens: maxTokens, ...(MODEL.startsWith("claude") ? {} : { temperature: TEMP }), messages: [{ role: "system", content: system }, { role: "user", content: parts }] }),
    });
    if (!res.ok) { const e = new Error(`pool ${res.status} ${(await res.text()).slice(0, 300)}`); e.code = `pool_${res.status}`; throw e; }
    const d = await res.json();
    return { text: d.choices?.[0]?.message?.content ?? "", inTok: d.usage?.prompt_tokens ?? 0, outTok: d.usage?.completion_tokens ?? 0, reasonTok: d.usage?.completion_tokens_details?.reasoning_tokens ?? 0, latencyMs: Date.now() - t, stop: d.choices?.[0]?.finish_reason };
  }
  throw new Error(`unknown route ${ROUTE}`);
}

// ---- spend ledger ------------------------------------------------------------------------------
mkdirSync(STAGING, { recursive: true });
const ledgerFile = join(STAGING, "ledger.json"); // base: spend before the append-only log started
const ledgerLog = join(STAGING, "ledger.jsonl"); // one line per call; parallel runs cannot overwrite each other
const ledgerRead = () => {
  const base = existsSync(ledgerFile) ? JSON.parse(readFileSync(ledgerFile, "utf8")).usd : 0;
  const log = existsSync(ledgerLog) ? readFileSync(ledgerLog, "utf8").split("\n").filter(Boolean).reduce((n, l) => n + JSON.parse(l).usd, 0) : 0;
  return base + log;
};
function ledgerAdd(usd) { appendFileSync(ledgerLog, JSON.stringify({ usd, tag: TAG, at: new Date().toISOString() }) + "\n"); }

// ---- media -------------------------------------------------------------------------------------
const seconds = (file) => Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]).toString().trim());
const sha256 = (file) => { // streamed: the tape is over 2 GiB
  const h = createHash("sha256"), fd = openSync(file, "r"), buf = Buffer.alloc(1 << 22);
  try { for (let n; (n = readSync(fd, buf, 0, buf.length, null)) > 0;) h.update(buf.subarray(0, n)); } finally { closeSync(fd); }
  return h.digest("hex");
};

/** Splits frames [{t, bytes}] into windows by frame count and by request size. */
function windowsOf(frames) {
  const wins = [];
  let cur = [], size = 0;
  for (const f of frames) {
    if (cur.length && (cur.length >= MAX_FRAMES || size + f.bytes > MAX_BODY_BYTES)) { wins.push(cur); cur = []; size = 0; }
    cur.push(f); size += f.bytes;
  }
  if (cur.length) wins.push(cur);
  return wins;
}

const facts = loadPackFacts(packDir);
const mediaDir = flag("--media-dir", join(packDir, "media/field"));
const inputs = flag("--tape", null)
  ? [{ id: basename(flag("--tape")).replace(/\.mp4$/, ""), file: flag("--tape") }]
  : (existsSync(mediaDir) ? readdirSync(mediaDir) : []).filter((f) => f.endsWith(".mp4")).sort().map((f) => ({ id: f.replace(/\.mp4$/, ""), file: join(mediaDir, f), name: f }));
if (!inputs.length) { console.error("no film in", flag("--tape") ?? mediaDir); process.exit(1); }

mkdirSync(RAW, { recursive: true });
mkdirSync(join(OUT, "derived"), { recursive: true });
const usage = { model: MODEL, route: ROUTE, region: ROUTE === "bedrock" ? "ap-south-1" : null, price_usd_per_token: PRICE, price_source: PRICE.source, fps: FPS, max_frames: MAX_FRAMES, frame_width_px: FRAME_W, temperature: TEMP, with_history: WITH_HISTORY, variant: Object.keys(VARIANT), head_s: HEAD, stub_override: STUB, tag: TAG, date: new Date().toISOString(), calls: [] };
const track = { caseId: facts.caseId, source: "qwen3-vl film read (frames, no note)", model: MODEL, clips: [] };
const claims = [];
const sections = [];
const durations = {};

for (const clip of inputs) {
  if (ONLY && clip.id !== ONLY && clip.name !== ONLY) continue;
  const dur = HEAD ? Math.min(HEAD, seconds(clip.file)) : seconds(clip.file);
  durations[clip.id] = dur;
  const mediaSha = sha256(clip.file);
  const tmp = mkdtempSync(join(tmpdir(), "captions-qwen-"));
  try {
    execFileSync("ffmpeg", ["-v", "error", ...(HEAD ? ["-t", String(HEAD)] : []), "-i", clip.file, "-vf", `fps=${FPS},scale=${FRAME_W}:-2`, "-q:v", "4", join(tmp, "f%05d.jpg")], { maxBuffer: 1 << 26 });
    const files = readdirSync(tmp).filter((f) => f.endsWith(".jpg")).sort();
    const frames = files.map((f, i) => ({ t: i / FPS, path: join(tmp, f), bytes: statSync(join(tmp, f)).size }));
    const wins = windowsOf(frames);
    const cues = [];
    let mismatch = [];
    wins.forEach((w) => { w.start = w[0].t; });
    for (let k = 0; k < wins.length; k++) {
      const w = wins[k];
      const wStart = w.start;
      const wEnd = Math.min(dur, k + 1 < wins.length ? wins[k + 1].start : dur);
      const labelled = w.map((f) => ({ t: Number.isInteger(f.t - wStart) ? f.t - wStart : Number((f.t - wStart).toFixed(1)), b64: readFileSync(f.path).toString("base64") }));
      const part = wins.length > 1 ? `Part ${k + 1} of ${wins.length} of one clip; write cues for this window only.` : "";
      // one model call with its ledger, raw file and usage line
      const call = async (label, req, maxTokens) => {
        if (ledgerRead() >= STOP_AT_USD) { console.error(`spend ${ledgerRead().toFixed(2)} USD reached the stop line ${STOP_AT_USD}`); process.exit(3); }
        let r;
        try { r = await callModel({ system: req.system, content: req.content, maxTokens }); }
        catch (e) {
          writeFileSync(join(RAW, `${clip.id}-w${k}-${label}.error.txt`), `${e.code ?? "error"}\n${e.message}\n`);
          console.error(`STOP ${clip.id} window ${k} ${label}: ${e.message}`);
          writeFileSync(join(RAW, "STOPPED.txt"), `${e.code ?? "error"}\n${e.message}\n`);
          process.exit(4);
        }
        const usd = r.inTok * PRICE.in + r.outTok * PRICE.out;
        ledgerAdd(usd);
        const rawName = `${clip.id}-w${k}-${label}.txt`;
        writeFileSync(join(RAW, rawName), r.text);
        usage.calls.push({ clip: clip.id, window: k, pass: label, window_start_s: wStart, window_end_s: wEnd, frames: labelled.length, input_tokens: r.inTok, output_tokens: r.outTok, reasoning_tokens: r.reasonTok, usd_estimate: Number(usd.toFixed(5)), latency_ms: r.latencyMs, stop_reason: r.stop, media_sha256: mediaSha, raw_output: rawName });
        return r;
      };
      const wsec = wEnd - wStart;
      const addCues = (j) => { if (j.stub_mismatch) mismatch.push({ window: k, text: String(j.stub_mismatch) }); cues.push(...shiftAndClamp(j.cues, wStart, wEnd).cues); };
      if (DRY) { const q = buildRequest({ facts, pass: "captions", frames: labelled, windowSeconds: wsec, partLabel: part, stubOverride: STUB, withHistory: WITH_HISTORY, variant: VARIANT }); console.log(`${clip.id} w${k}: ${q.content.length} blocks (dry)`); continue; }
      if (VARIANT.v8) { // September A3, word for word; the beats become the cues
        const r = await call("v8", buildSeptA3Request({ frames: labelled }), 3500);
        const { beats } = parseSections(r.text);
        addCues({ cues: beats.map((b) => ({ t_start_s: b.s, t_end_s: b.e, text: b.text })) });
      } else if (VARIANT.v1) { // two passes: list what is visible, then write cues from the list
        const l1 = await call("v1-list", buildListRequest({ facts, frames: labelled, windowSeconds: wsec, partLabel: part, variant: VARIANT }), 3500);
        const list = parseJson(l1.text);
        if (!list) { console.error(`${clip.id} w${k}: list reply was not JSON (raw kept)`); }
        else {
          const r = await call("v1-cues", buildCuesFromListRequest({ facts, list, windowSeconds: wsec, stubOverride: STUB, withHistory: WITH_HISTORY, variant: VARIANT }), 3500);
          const j = parseJson(r.text);
          if (j) addCues(j); else console.error(`${clip.id} w${k}: cue reply was not JSON (raw kept)`);
        }
      } else {
        const r = await call("captions", buildRequest({ facts, pass: "captions", frames: labelled, windowSeconds: wsec, partLabel: part, stubOverride: STUB, withHistory: WITH_HISTORY, variant: VARIANT }), 3500);
        const j = parseJson(r.text);
        if (j) addCues(j); else console.error(`${clip.id} w${k}: reply was not JSON (raw kept)`);
      }
      if (WITH_CLAIMS) {
        const r = await call("claims", buildRequest({ facts, pass: "claims", frames: labelled, windowSeconds: wsec, partLabel: part, stubOverride: STUB, withHistory: WITH_HISTORY }), 3000);
        const { sections: sec, beats } = parseSections(r.text);
        sections.push({ clip: clip.id, window: k, window_start_s: wStart, window_end_s: wEnd, sections: sec });
        claims.push(...beatsToClaims(beats, wStart, wEnd, clip.id, claims.filter((c) => c.claim_id.startsWith(clip.id + "-")).length));
      }
    }
    if (DRY) continue;
    // windows were cut in order, so one pass keeps order and no overlap across window edges
    cues.sort((a, b) => a.t_start_s - b.t_start_s);
    for (let i = 1; i < cues.length; i++) if (cues[i].t_start_s < cues[i - 1].t_end_s) cues[i].t_start_s = cues[i - 1].t_end_s;
    const kept = cues.filter((c) => c.t_end_s - c.t_start_s >= 1);
    const entry = { id: clip.id, file: clip.name ?? basename(clip.file), captions: kept };
    if (mismatch.length) entry.stub_mismatch = mismatch;
    track.clips.push(entry);
    const meanWords = kept.length ? (kept.reduce((n, c) => n + c.text.split(/\s+/).length, 0) / kept.length).toFixed(1) : "0";
    console.log(`${clip.id}: ${wins.length} window(s), ${frames.length} frames, ${kept.length} cues, mean ${meanWords} words, mismatch flags ${mismatch.length}`);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}
if (DRY) process.exit(0);

// ---- write ---------------------------------------------------------------------------------------
const atomic = (file, text) => { const t = `${file}.${process.pid}.tmp`; writeFileSync(t, text); renameSync(t, file); };
const target = join(OUT, "captions.json");
if (existsSync(target) && !existsSync(`${target}.before-qwen`)) copyFileSync(target, `${target}.before-qwen`);
atomic(target, JSON.stringify(track, null, 1) + "\n");
if (WITH_CLAIMS) atomic(join(OUT, "derived/film-claims.json"), JSON.stringify({ caseId: facts.caseId, source: "qwen_caption", model: MODEL, claims, sections }, null, 1) + "\n");
const tot = usage.calls.reduce((a, c) => ({ i: a.i + c.input_tokens, o: a.o + c.output_tokens, usd: a.usd + c.usd_estimate, ms: a.ms + c.latency_ms }), { i: 0, o: 0, usd: 0, ms: 0 });
usage.totals = { calls: usage.calls.length, input_tokens: tot.i, output_tokens: tot.o, reasoning_tokens: 0, usd_estimate: Number(tot.usd.toFixed(4)), latency_ms: tot.ms };
atomic(join(OUT, "captions-usage.json"), JSON.stringify(usage, null, 1) + "\n");
const problems = validateTrack(track, durations);
console.log(`wrote ${target}: ${track.clips.reduce((n, c) => n + c.captions.length, 0)} cues, ${claims.length} claims, ${problems.length} check problems, USD ${tot.usd.toFixed(3)}, spend so far USD ${ledgerRead().toFixed(2)}`);
problems.slice(0, 8).forEach((p) => console.log("  " + p));
