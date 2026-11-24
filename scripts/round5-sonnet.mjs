#!/usr/bin/env node
// Round 5 checker 4: Claude Sonnet vision, free naming (round 2 prompt wording, no landmark gate), combined true+decoy list, all windows.
// Usage: node round5-sonnet.mjs [--conc 6] [--only60] [--dry]
import { writeFileSync, appendFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { R5, CASES, allWindows, framesContent, toParts, parseJson, pool, SYSTEM, userText, promptHash, toRow, llm, picks, wid, spent, progress } from "./round5-lib.mjs";
const argv = process.argv.slice(2), CONC = argv.includes("--conc") ? Number(argv[argv.indexOf("--conc") + 1]) : 6, ONLY60 = argv.includes("--only60") || argv.includes("--decoy-only"), DECOY = argv.includes("--decoy-only"), MODE = DECOY ? "decoy" : "mixed", DRY = argv.includes("--dry");
const MODEL = "claude-sonnet-5-5", dir = join(R5, DECOY ? "sonnet-decoyonly" : "sonnet"); mkdirSync(dir, { recursive: true });
const P = picks();
for (const c of CASES) {
  const f = join(dir, `${c}.jsonl`), have = new Set(existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l).window) : []);
  // the 60 picks first, then the rest
  const W = allWindows(c).filter((w) => !have.has(wid(c, w.idx)) && (!ONLY60 || P.has(wid(c, w.idx)))).sort((a, b) => Number(P.has(wid(c, b.idx))) - Number(P.has(wid(c, a.idx))) || a.idx - b.idx);
  if (DRY) { console.log(c, "todo", W.length, "prompt sha", promptHash(c, MODE).slice(0, 12)); continue; }
  let done = 0, fail = 0;
  await pool(W, CONC, async (w) => {
    try {
      const content = [{ text: userText(c, MODE) }, ...framesContent(w)];
      let parsed = null, r;
      for (let a = 0; a < 2 && !parsed; a++) { r = await llm({ system: SYSTEM, user: toParts(content), tag: `sonnet${DECOY ? "-decoyonly" : ""}-${c}` }); parsed = parseJson(r.text); }
      appendFileSync(f, JSON.stringify({ ...toRow({ c, w, parsed, raw: r.text, mode: MODE }), model: r.served ?? MODEL, model_pinned: MODEL, prompt_hash: promptHash(c, MODE), usd: r.usd }) + "\n"); done++;
    } catch (e) { fail++; console.error(c, w.idx, e.message); if (/STOP:/.test(e.message)) process.exit(3); }
  });
  console.log(c, "windows", W.length, "done", done, "fail", fail, "spend", spent().toFixed(2)); progress(`sonnet ${c}: ${W.length} done ${done} fail ${fail} spend ${spent().toFixed(2)}`);
}
