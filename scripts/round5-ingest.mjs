#!/usr/bin/env node
// Round 5: rows for the readers that are not API runs.
//   vlm   : raw output of round5-vlm.py -> round5/surgvlm/<case>.jsonl (same row shape as Sonnet)
//   refs  : the existing pipeline output as step answers per window -> round5/gate/<case>.jsonl (round 4 landmark gate after the order rule)
//           and round5/qwen-captions/<case>.jsonl (round 1 Qwen captions, mapped to steps by round 2 pass A, claim overlap)
// No note file is opened.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { homedir } from "node:os";
import { R5, R2, R4, CASES, allWindows, parseJson, toRow, wid, rj } from "./round5-lib.mjs";
const what = process.argv[2];
const lines = (f) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const out = (m, c, rows) => { mkdirSync(join(R5, m), { recursive: true }); writeFileSync(join(R5, m, `${c}.jsonl`), rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "")); };
if (what === "vlm") {
  const W = join(homedir(), "models/round5/qwen25vl-surg"), pin = "nvidia/Qwen2.5-VL-7B-Surg-CholecT50 4-bit nf4, weights index sha256 " + createHash("sha256").update(readFileSync(join(W, "model.safetensors.index.json"))).digest("hex").slice(0, 16);
  for (const c of CASES) {
    const raw = new Map(lines(join(R5, "vlm-raw", `${c}.jsonl`)).map((r) => [r.window, r])), rows = [];
    for (const w of allWindows(c)) { const r = raw.get(wid(c, w.idx)); if (!r) continue; const parsed = parseJson(r.raw); rows.push({ ...toRow({ c, w, parsed, raw: r.raw }), model: pin, model_pinned: pin, prompt_hash: r.prompt_hash, sec: r.sec }); }
    out("surgvlm", c, rows); console.log("surgvlm", c, rows.length, "unparsed", rows.filter((x) => x.answer === "unparsed").length);
  }
}
if (what === "refs") {
  const TL = rj(join(R4, "analysis.json")).timeline;
  for (const c of CASES) {
    const W = allWindows(c), pa = rj(join(R2, c, "passA.json")), gate = new Map(TL[c].windows.map((x) => [x.idx, x]));
    const gRows = [], qRows = [];
    for (const w of W) {
      const g = gate.get(w.idx);
      let answer = "cannot", kind = null, ev = g?.res ?? "missing";
      if (g?.res === "named") { answer = g.L === "true" ? g.st : "D" + g.st.slice(1); kind = g.L; }
      else if (g?.res === "none") answer = "none";
      gRows.push({ window: wid(c, w.idx), case: c, idx: w.idx, answer, answer_kind: kind, confidence: null, evidence: `round 4 landmark gate: ${ev}`, model: "round 4 gate (claude-sonnet-5-5, questions v2, order rule)", model_pinned: "claude-sonnet-5-5", prompt_hash: "see round4/prompts.jsonl" });
      // Qwen captions: claims of the same part overlapping the window; the step with most overlapped seconds wins; else none if any claim says none
      const sec = {}; let anyNone = false;
      for (const cl of pa) { if (cl.part !== w.part) continue; const ov = Math.min(cl.t_to, w.t_to) - Math.max(cl.t_from, w.t_from); if (ov <= 0) continue; if (/^S\d+$/.test(cl.step_id)) sec[cl.step_id] = (sec[cl.step_id] ?? 0) + ov; else if (cl.step_id === "none") anyNone = true; }
      const best = Object.entries(sec).sort((a, b) => b[1] - a[1])[0];
      qRows.push({ window: wid(c, w.idx), case: c, idx: w.idx, answer: best ? best[0] : anyNone ? "none" : "cannot", answer_kind: best ? "true" : null, confidence: null, evidence: best ? `round 1 captions overlapping this minute map to ${best[0]} for ${best[1]} s` : "no caption in this minute maps to a step", model: "round 1 Qwen3-VL captions mapped to steps (round 2 pass A, claude-sonnet-5-5, text only)", model_pinned: "qwen.qwen3-vl-235b-a22b + claude-sonnet-5-5", prompt_hash: "see round2/prompts-passB.jsonl (pass B) and round2 pass A text prompt in notepilot2-passa.mjs" });
    }
    out("gate", c, gRows); out("qwen-captions", c, qRows);
    const named = (r) => r.filter((x) => /^[SD]\d+$/.test(x.answer)).length; console.log(c, "gate named", named(gRows), "qwen named", named(qRows), "of", W.length);
  }
}
