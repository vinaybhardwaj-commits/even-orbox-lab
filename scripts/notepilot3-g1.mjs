#!/usr/bin/env node
// Round 3 G1 (Qwen3-VL) / G2 (Claude Sonnet vision via pool): landmark questions per window. No operation name, no step list, no note text.
// Questions of the true list and of the decoy list are mixed and shuffled once per case (fixed seed) under neutral ids Q1..Qn.
// Usage: node notepilot3-g1.mjs <qwen|sonnet> [--rep] [--conc 4]
import { writeFileSync, existsSync, mkdirSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { R3, CASES, FAM, MODEL, qwen, llm, parseJson, pool, sha, spent, windowsOf, framesContent, toParts, rj, shuffled } from "./notepilot3-lib.mjs";
const argv = process.argv.slice(2), WHO = argv[0], REP = argv.includes("--rep"), CONC = argv.includes("--conc") ? Number(argv[argv.indexOf("--conc") + 1]) : 4;
const RUN = (WHO === "qwen" ? "g1" : "g2") + (REP ? "rep" : "");
const system = [
  "You read still frames from laparoscopic film. You are given 12 frames from one minute of one operation (one frame every 5 seconds, each labelled with its second) and a list of yes/no questions about what is visible.",
  "Answer every question from the frames only: `yes` (clearly visible in at least one frame), `no` (not visible in any frame), or `cannot tell` (blur, smoke, out of body, too small to judge). Answering yes without visible evidence is an error; `no` and `cannot tell` are correct answers and are never penalised.",
  "For each yes, give the second (t=N) of the frame where it is seen best.",
  "Output JSON only: {\"answers\":[{\"q\":\"Q1\",\"a\":\"yes|no|cannot tell\",\"t\":<second or null>}]} with one entry for every question.",
].join("\n");
export function buildQs(c) {
  const T = rj(join(R3, "questions", `${c}.json`)), D = rj(join(R3, "questions", `decoy-${FAM[c]}.json`)), items = [];
  for (const s of T.steps) s.questions.forEach((q, k) => items.push({ list: "true", step: s.id, k, text: q }));
  for (const s of D.steps) s.questions.forEach((q, k) => items.push({ list: "decoy", step: s.id, k, text: q }));
  return shuffled(items, 20261118 + Number(c.slice(1))).map((x, i) => ({ ...x, qid: `Q${i + 1}` }));
}
const plog = join(R3, "prompts.jsonl");
for (const c of CASES) {
  const Q = buildQs(c); writeFileSync(join(R3, "questions", `map-${c}.json`), JSON.stringify(Q, null, 1) + "\n");
  const qtext = "QUESTIONS\n" + Q.map((x) => `${x.qid}. ${x.text}`).join("\n") + "\n\nThe 12 frames follow, each preceded by its second within this minute.";
  const out = join(R3, RUN, c); mkdirSync(out, { recursive: true });
  const W = windowsOf(c).filter((_, i) => !REP || i % 2 === 0);
  let done = 0, fail = 0;
  await pool(W, CONC, async (w) => {
    const f = join(out, `w${String(w.idx).padStart(4, "0")}.json`); if (existsSync(f)) return;
    const content = [{ text: qtext }, ...framesContent(w)];
    appendFileSync(plog, JSON.stringify({ variant: RUN, case: c, window: w.idx, chars: system.length + content.reduce((n, x) => n + (x.text?.length ?? 0), 0), images: w.frames.length, sha256: sha(system + "\n" + content.map((x) => x.text ?? "[image]").join("\n")) }) + "\n");
    try {
      let j = null, r;
      for (let a = 0; a < 2 && !(j?.answers?.length); a++) {
        r = WHO === "qwen" ? await qwen({ system, content, maxTokens: 3000, temperature: 0.2, tag: `${RUN}-${c}` })
          : await llm({ system, user: toParts(content), maxTokens: 3000, tag: `${RUN}-${c}`, model: MODEL });
        j = parseJson(r.text);
      }
      writeFileSync(f, JSON.stringify({ idx: w.idx, nq: Q.length, parsed: j, raw: j ? undefined : r.text, usd: r.usd }) + "\n"); done++;
    } catch (e) { fail++; console.error(c, w.idx, e.message); if (/STOP:/.test(e.message)) process.exit(3); }
  });
  console.log(c, RUN, "windows", W.length, "done", done, "fail", fail, "spend", spent().toFixed(2));
}
