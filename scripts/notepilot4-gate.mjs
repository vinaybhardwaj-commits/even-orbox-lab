#!/usr/bin/env node
// Round 4 gate run: landmark questions (version 2) answered by Claude Sonnet vision through the pool. No operation name, no step list, no note text.
// Modes: mixed = true-list and decoy-list questions shuffled together (fixed seed), all 426 windows -> round4/g/<case>
//        rep   = the same, every third window (the 143 sample) -> round4/grep/<case>
//        true  = the true-list questions only (same qids), the 143 sample -> round4/gtrue/<case>
// Usage: node notepilot4-gate.mjs <mixed|rep|true> [--conc 6]
import { writeFileSync, existsSync, mkdirSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { R4, CASES, FAM, MODEL, llm, parseJson, pool, sha, spent, allWindows, sampleIds, framesContent, toParts, rj, shuffled, progress } from "./notepilot4-lib.mjs";
const argv = process.argv.slice(2), MODE = argv[0], CONC = argv.includes("--conc") ? Number(argv[argv.indexOf("--conc") + 1]) : 6;
const RUN = { mixed: "g", rep: "grep", true: "gtrue" }[MODE]; if (!RUN) throw new Error("mode");
const system = [
  "You read still frames from laparoscopic film. You are given 12 frames from one minute of one operation (one frame every 5 seconds, each labelled with its second) and a list of yes/no questions about what is visible.",
  "Answer every question from the frames only: `yes` (clearly visible in at least one frame), `no` (not visible in any frame), or `cannot tell` (blur, smoke, out of body, too small to judge). Answering yes without visible evidence is an error; `no` and `cannot tell` are correct answers and are never penalised.",
  "For each yes, give the second (t=N) of the frame where it is seen best.",
  "Output JSON only: {\"answers\":[{\"q\":\"Q1\",\"a\":\"yes|no|cannot tell\",\"t\":<second or null>}]} with one entry for every question.",
].join("\n");
export function buildQs(c) {
  const T = rj(join(R4, "questions", `${c}.json`)), D = rj(join(R4, "questions", `decoy-${FAM[c]}.json`)), items = [];
  for (const s of T.steps) s.questions.forEach((q, k) => items.push({ list: "true", step: s.id, k, text: q }));
  for (const s of D.steps) s.questions.forEach((q, k) => items.push({ list: "decoy", step: s.id, k, text: q }));
  return shuffled(items, 20261118 + Number(c.slice(1))).map((x, i) => ({ ...x, qid: `Q${i + 1}` }));
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const plog = join(R4, "prompts.jsonl");
  for (const c of CASES) {
    const Qall = buildQs(c); writeFileSync(join(R4, "questions", `map-${c}.json`), JSON.stringify(Qall, null, 1) + "\n");
    const Q = MODE === "true" ? Qall.filter((q) => q.list === "true") : Qall;
    const qtext = "QUESTIONS\n" + Q.map((x) => `${x.qid}. ${x.text}`).join("\n") + "\n\nThe 12 frames follow, each preceded by its second within this minute.";
    const out = join(R4, RUN, c); mkdirSync(out, { recursive: true });
    const ids = new Set(sampleIds(c)), W = allWindows(c).filter((w) => MODE === "mixed" || ids.has(w.idx));
    let done = 0, fail = 0;
    await pool(W, CONC, async (w) => {
      const f = join(out, `w${String(w.idx).padStart(4, "0")}.json`); if (existsSync(f)) return;
      const content = [{ text: qtext }, ...framesContent(w)];
      appendFileSync(plog, JSON.stringify({ variant: RUN, case: c, window: w.idx, chars: system.length + content.reduce((n, x) => n + (x.text?.length ?? 0), 0), images: w.frames.length, sha256: sha(system + "\n" + content.map((x) => x.text ?? "[image]").join("\n")) }) + "\n");
      try {
        let j = null, r;
        for (let a = 0; a < 2 && !(j?.answers?.length); a++) { r = await llm({ system, user: toParts(content), maxTokens: 3000, tag: `${RUN}-${c}`, model: MODEL }); j = parseJson(r.text); }
        writeFileSync(f, JSON.stringify({ idx: w.idx, nq: Q.length, parsed: j, raw: j ? undefined : r.text, usd: r.usd }) + "\n"); done++;
      } catch (e) { fail++; console.error(c, w.idx, e.message); if (/STOP:/.test(e.message)) process.exit(3); }
    });
    console.log(c, RUN, "windows", W.length, "done", done, "fail", fail, "spend", spent().toFixed(2));
    progress(`${RUN} ${c}: windows ${W.length} done ${done} fail ${fail} spend ${spent().toFixed(2)}`);
  }
}
