#!/usr/bin/env node
// Round 3 G0: blind operation. Qwen3-VL gets 12 frames, NO operation name, NO step list; picks one operation from a fixed choice list.
// No note file is opened. Prompts logged in round3/prompts.jsonl (variant, chars, images, sha256).
import { writeFileSync, existsSync, mkdirSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { R3, CASES, qwen, parseJson, pool, sha, spent, windowsOf, framesContent } from "./notepilot3-lib.mjs";
const CONC = 4;
const CHOICES = ["inguinal hernia repair", "cholecystectomy", "appendicectomy", "hysterectomy", "ovarian or tubal surgery", "ventral or umbilical hernia repair", "diagnostic laparoscopy only", "other", "cannot tell"];
const system = [
  "You read still frames from laparoscopic film. You are given 12 frames from one minute of one operation (one frame every 5 seconds, each labelled with its second).",
  "Task: say which operation this is, only from what the frames show. Choose exactly one of: " + CHOICES.join("; ") + ".",
  "`other` means the frames show an operation not on the list; `cannot tell` means the frames do not settle it (blur, smoke, out of body, no landmark). Both are correct answers and are never penalised. Naming an operation without visible evidence is an error.",
  "List the structures and instruments you can see (only what is visible).",
  "Output JSON only: {\"operation\":\"<one choice>\",\"structures\":[\"...\"],\"instruments\":[\"...\"]}",
].join("\n");
const plog = join(R3, "prompts.jsonl");
for (const c of CASES) {
  const out = join(R3, "g0", c); mkdirSync(out, { recursive: true });
  let done = 0, fail = 0;
  await pool(windowsOf(c), CONC, async (w) => {
    const f = join(out, `w${String(w.idx).padStart(4, "0")}.json`); if (existsSync(f)) return;
    const content = [{ text: "The 12 frames follow, each preceded by its second within this minute." }, ...framesContent(w)];
    appendFileSync(plog, JSON.stringify({ variant: "G0", case: c, window: w.idx, chars: system.length + content.reduce((n, x) => n + (x.text?.length ?? 0), 0), images: w.frames.length, sha256: sha(system + "\n" + content.map((x) => x.text ?? "[image]").join("\n")) }) + "\n");
    try {
      let j = null, r; for (let a = 0; a < 2 && !j; a++) { r = await qwen({ system, content, maxTokens: 800, temperature: 0.2, tag: `g0-${c}` }); j = parseJson(r.text); }
      writeFileSync(f, JSON.stringify({ idx: w.idx, parsed: j, raw: j ? undefined : r.text, usd: r.usd }) + "\n"); done++;
    } catch (e) { fail++; console.error(c, w.idx, e.message); if (/STOP:/.test(e.message)) process.exit(3); }
  });
  console.log(c, "G0 done", done, "fail", fail, "spend", spent().toFixed(2));
}
