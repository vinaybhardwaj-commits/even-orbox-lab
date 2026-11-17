#!/usr/bin/env node
// Round 2 pass B (vision): Qwen3-VL on Bedrock direct reads 12 frames (1 per 5 s) of each 60 s window plus a step list, answers in JSON.
// NO note text in any prompt: this script and notepilot2-lib.mjs open no note file; prompts are logged (chars, sha256, images) in round2/prompts-passB.jsonl.
// Usage: node notepilot2-passb.mjs <case> --list true|decoy --sel all|third --run <name> [--conc 4]
import { readFileSync, writeFileSync, existsSync, mkdirSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { R2, qwen, parseJson, pool, sha, spent } from "./notepilot2-lib.mjs";
const argv = process.argv.slice(2), kase = argv[0], flag = (k, d) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const LIST = flag("--list", "true"), SEL = flag("--sel", "all"), RUN = flag("--run", "main"), CONC = Number(flag("--conc", "4"));
const FAMILY = { C118: "hernia", C104: "hernia", C121: "gynae", C224: "gynae" }[kase];
const L = JSON.parse(readFileSync(join(R2, "steplists", LIST === "decoy" ? `decoy-${FAMILY}.json` : `${kase}.json`), "utf8"));
const stepText = L.steps.map((s) => `${s.id}. ${s.name}\n   Camera shows: ${s.shows}\n   Can be confused with: ${s.confusable}`).join("\n");
const system = [
  "You read still frames from laparoscopic film. You are given 12 frames from one minute of one operation (one frame every 5 seconds, each labelled with its second) and the standard step list of the booked operation.",
  "Task: say which step of the list the minute shows, only if the frames themselves show it. Naming a step without visible evidence is an error. `none of these` (the frames show something that is not on the list) and `cannot tell` (the frames do not settle it: blur, smoke, out of body, no landmark) are correct answers and are never penalised.",
  "If the minute spans two steps, name the one that fills most of it. Name only structures and instruments you can see. Give one sentence of evidence: what in the frames shows the step.",
  "Output JSON only: {\"step_id\":\"S<n>\" or \"none of these\" or \"cannot tell\",\"structures\":[\"...\"],\"instruments\":[\"...\"],\"evidence\":\"one sentence\",\"confidence\":\"high|medium|low\"}",
].join("\n");
const W = JSON.parse(readFileSync(join(R2, kase, "windows.json"), "utf8")).windows.filter((w) => SEL === "all" || w.idx % 3 === 0);
const out = join(R2, "passB", RUN, kase); mkdirSync(out, { recursive: true });
const plog = join(R2, "prompts-passB.jsonl");
let done = 0, fail = 0;
await pool(W, CONC, async (w) => {
  const f = join(out, `w${String(w.idx).padStart(4, "0")}.json`);
  if (existsSync(f)) return;
  const text = `Booked operation: ${L.operation}\n\nSTEP LIST\n${stepText}\n\nThe 12 frames follow, each preceded by its second within this minute.`;
  const content = [{ text }];
  w.frames.forEach((p, i) => { content.push({ text: `t=${w.ts[i] - w.t_from} s` }); content.push({ image_b64: readFileSync(p).toString("base64"), format: "jpeg" }); });
  appendFileSync(plog, JSON.stringify({ run: RUN, case: kase, window: w.idx, list: LIST, chars: system.length + content.reduce((n, c) => n + (c.text?.length ?? 0), 0), images: w.frames.length, sha256: sha(system + "\n" + content.map((c) => c.text ?? `[image ${sha(c.image_b64).slice(0, 12)}]`).join("\n")) }) + "\n");
  try {
    let j = null, r;
    for (let a = 0; a < 2 && !j; a++) { r = await qwen({ system, content, maxTokens: 1200, temperature: 0.2, tag: `passB-${RUN}-${kase}` }); j = parseJson(r.text); }
    writeFileSync(f, JSON.stringify({ idx: w.idx, part: w.part, t_from: w.t_from, t_to: w.t_to, list: LIST, run: RUN, parsed: j, raw: j ? undefined : r.text, usd: r.usd, in: r.inTok, out: r.outTok }) + "\n");
    done++;
  } catch (e) { fail++; console.error(kase, w.idx, e.message); if (/STOP:/.test(e.message)) process.exit(3); }
});
console.log(kase, RUN, LIST, SEL, "windows", W.length, "done", done, "fail", fail, "spend", spent().toFixed(2));
