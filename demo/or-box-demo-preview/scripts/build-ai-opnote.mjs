#!/usr/bin/env node
// Builds derived/ai-op-note.json of one case pack: the AI draft of the operative note (steps by the model, every other field by code).
// Run: node scripts/build-ai-opnote.mjs <packDir> [<packDir> ...]   (flags: --no-model writes the caption lines only)
// For staging packs and the two public packs. A live private pack (a folder under orbox-private-cases) is refused: the live copy is read-only.
// Inputs of the model: film claims (PeskaVLP verdicts, ~/eta-data/orbox-staging/film/peska/out/<pack>/film-claims.json, or PESKA_OUT) or the captions of the pack, and the processed room sentences.
// Never read: the hospital OT note, the note seed, the family summary. buildStepsRequest takes step inputs only.
// Model route: LLM_POOL_URL and LLM_POOL_TOKEN_FILE (the token file is read only to build the header, never printed). Replies are cached in /tmp/opnote-cache.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const require = createRequire(import.meta.url);
const root = process.cwd();
export const BUILD = join(tmpdir(), "opnote-build");

/** Compiles the op-note library and loads it; `@/x` resolves into the build. */
export function loadLib() {
  execFileSync("npx", ["tsc", "-p", "scripts/tsconfig.opnote.json", "--outDir", BUILD], { cwd: root, stdio: "inherit" });
  const Module = require("node:module");
  const original = Module._resolveFilename;
  Module._resolveFilename = function (request, ...rest) {
    if (request === "server-only") return require.resolve("./empty.cjs");
    if (request.startsWith("@/")) return original.call(this, join(BUILD, "src", request.slice(2)), ...rest);
    return original.call(this, request, ...rest);
  };
  return {
    compose: require(join(BUILD, "src/lib/op-note/compose.js")),
    hard: require(join(BUILD, "src/lib/op-note/hard.js")),
    guard: require(join(BUILD, "src/lib/op-note/guard.js")),
    request: require(join(BUILD, "src/lib/op-note/request.js")),
    inputs: require(join(BUILD, "src/lib/op-note/inputs.js")),
    read: require(join(BUILD, "src/lib/read-case.js")),
  };
}

export const modelUse = { calls: 0, cached: 0, inTokens: 0, outTokens: 0, served: new Set() };
const CACHE = join(tmpdir(), "opnote-cache");

async function callModel(system, prompt) {
  const model = process.env.OPNOTE_MODEL?.trim() || "sonnet";
  const key = createHash("sha256").update(model + system + prompt).digest("hex");
  const file = join(CACHE, `${key}.json`);
  if (existsSync(file)) { modelUse.cached += 1; const held = JSON.parse(readFileSync(file, "utf8")); if (held.served) modelUse.served.add(held.served); return held; }
  const base = process.env.LLM_POOL_URL?.trim();
  const tokenFile = process.env.LLM_POOL_TOKEN_FILE?.trim();
  if (!base || !tokenFile) throw new Error("LLM_POOL_URL and LLM_POOL_TOKEN_FILE are required");
  const token = readFileSync(tokenFile, "utf8").trim();
  let last;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const res = await fetch(`${base.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        signal: AbortSignal.timeout(120000),
        headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "x-llm-pool-caller": "orbox-opnote" },
        body: JSON.stringify({ model, max_tokens: 3000, messages: [{ role: "system", content: system }, { role: "user", content: prompt }] }),
      });
      if (!res.ok) throw new Error(`model route ${res.status}`);
      const data = await res.json();
      modelUse.calls += 1;
      modelUse.inTokens += data.usage?.prompt_tokens ?? 0;
      modelUse.outTokens += data.usage?.completion_tokens ?? 0;
      const served = data.model ?? model;
      modelUse.served.add(served);
      const held = { text: data.choices?.[0]?.message?.content ?? "", served };
      mkdirSync(CACHE, { recursive: true });
      writeFileSync(file, JSON.stringify(held));
      return held;
    } catch (error) { last = error; await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); }
  }
  throw last;
}

/** The array of {ref,text} in a model reply (fences and prose around it are ignored). Null when there is none. */
export function parseSteps(text) {
  const found = /\[[\s\S]*\]/.exec(text);
  if (!found) return null;
  try { const value = JSON.parse(found[0]); return Array.isArray(value) ? value.filter((item) => item && typeof item === "object").map((item) => ({ ref: String(item.ref ?? ""), kind: item.kind === undefined ? undefined : String(item.kind), text: String(item.text ?? "") })) : null; } catch { return null; }
}

const LIVE = /orbox-private-cases/;

export async function buildOne(lib, packDir, options = {}) {
  const real = realpathSync(resolve(packDir));
  if (LIVE.test(real) || LIVE.test(resolve(packDir))) throw new Error(`${packDir}: a live private pack is never written`);
  const id = basename(real);
  // The pack is read by the app's own reader: a link in a temporary folder makes a staging pack a private case.
  const dir = mkdtempSync(join(tmpdir(), "opnote-pack-"));
  symlinkSync(real, join(dir, id));
  const pub = existsSync(join(root, "public/cases", id, "manifest.json"));
  process.env.ORBOX_PRIVATE_CASES_DIR = dir;
  const pack = await lib.read.readCase(id);
  const claimsPath = join(process.env.PESKA_OUT ?? join(homedir(), "eta-data/orbox-staging/film/peska/out"), id, "film-claims.json");
  let claims = null;
  if (existsSync(claimsPath)) claims = JSON.parse(readFileSync(claimsPath, "utf8")).claims ?? null;
  const gathered = lib.inputs.collectStepInputs(pack, claims);
  let steps = [];
  let stepsBy = "none";
  let refusal = null;
  let served = null;
  if (gathered.inputs.length) {
    // Fallback and default: the input lines themselves. The model's lines replace them only when the guard passes.
    steps = lib.guard.inputLines(gathered.inputs.filter((input) => input.source === "FILM"));
    stepsBy = "captions";
    if (!options.noModel) {
      // Two tries: the second names the reason of the refusal. A reply the guard refuses whole is never shown.
      let why;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const { system, prompt } = lib.request.buildStepsRequest(gathered.inputs, why);
        const reply = await callModel(system, prompt);
        served = reply.served;
        const parsed = parseSteps(reply.text);
        const verdict = parsed ? lib.guard.checkSteps(parsed, gathered.inputs) : { ok: false, reason: "empty", detail: "the reply held no list" };
        if (verdict.ok) { steps = verdict.lines; stepsBy = "model"; refusal = attempt ? `passed on try ${attempt + 1} after: ${refusal}` : null; break; }
        refusal = `${verdict.reason}: ${verdict.detail}`;
        why = refusal;
      }
    }
  }
  const file = { version: 1, built_at: new Date().toISOString(), model: served, steps_by: stepsBy, steps, left_out: gathered.leftOut, counts: {}, sections: [], not_recorded: [], refusal, inputs: { film: gathered.filmCount, heard: gathered.heardCount, not_film_claims: gathered.skipped, claims_file: claims ? true : false } };
  // The whole draft as the screen reads it (hard fields by code, steps from the file).
  const note = lib.compose.operativeNoteFor(pack, { surgeon: null, ai: file, forceAi: true });
  file.sections = note.sections;
  // The required sections still empty, in the words of the "Missing before signing" line (Surgeon, Findings, ...), not section keys.
  file.not_recorded = note.notRecorded;
  const counts = { film: 0, heard: 0, clock: 0, booking: 0, record: 0, monitor: 0 };
  for (const section of note.sections) for (const line of section.lines) {
    const key = { FILM: "film", HEARD: "heard", "ROOM CLOCK": "clock", BOOKING: "booking", RECORD: "record", MONITOR: "monitor" }[line.source];
    if (key) counts[key] += 1; else counts.record += line.source === "OT NOTE" ? 1 : 0;
  }
  file.counts = counts;
  const out = join(real, "derived", "ai-op-note.json");
  if (!options.dry) writeFileSync(out, JSON.stringify(file, null, 1) + "\n");
  return { id, out, public: pub, file };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  const args = process.argv.slice(2);
  const noModel = args.includes("--no-model");
  const dirs = args.filter((arg) => !arg.startsWith("--"));
  if (!dirs.length) { console.error("usage: node scripts/build-ai-opnote.mjs <packDir> [...] [--no-model]"); process.exit(2); }
  const lib = loadLib();
  for (const dir of dirs) {
    const { id, out, file } = await buildOne(lib, dir, { noModel });
    console.log(`${id}: steps by ${file.steps_by} (${file.steps.length} lines), left out ${file.left_out}, counts ${JSON.stringify(file.counts)}${file.refusal ? `, guard: ${file.refusal}` : ""} -> ${out}`);
  }
  console.log(`model calls ${modelUse.calls} (cached ${modelUse.cached}), tokens in ${modelUse.inTokens} out ${modelUse.outTokens}, served by ${[...modelUse.served].join(",") || "none"}`);
}
