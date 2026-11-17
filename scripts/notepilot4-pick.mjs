#!/usr/bin/env node
// Round 4 picks. (7) picture check: 15 named windows per case, seed 20261118 + case number + 4000 -> round4/check/picks.json + sheets (480 px frames).
// (8) surgeon set: per case 10 named + 5 unnamed windows, seed 20261118 + case number + 5000, 320 px frames -> round4/surgeon/*.jpg + surgeon-picks.json (gate answers kept in the json, shown on the page only behind a control).
import { writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { R2, R4, CASES, rj, shuffled } from "./notepilot4-lib.mjs";
const HERE = dirname(fileURLToPath(import.meta.url)); mkdirSync(join(R4, "check"), { recursive: true }); mkdirSync(join(R4, "surgeon"), { recursive: true });
const an = rj(join(R4, "analysis.json")), picks = [], surg = [];
for (const c of CASES) {
  const tl = an.timeline[c].windows, QM = rj(join(R4, "questions", `map-${c}.json`)), seg = new Map();
  for (const s of rj(join(R4, c, "named-account.json")).segments) for (const w of s.windows) seg.set(w, s);
  const named = tl.filter((w) => w.res === "named"), unnamed = tl.filter((w) => w.res !== "named");
  const L = { true: rj(join(R2, "steplists", `${c}.json`)), decoy: rj(join(R2, "steplists", `decoy-${["C118", "C104"].includes(c) ? "hernia" : "gynae"}.json`)) };
  const wsrc = join(R2, c, "windows.json"), cn = Number(c.slice(1));
  const info = (w) => { const qs = QM.filter((q) => q.list === w.L && q.step === w.st).map((q) => q.text); return { c, idx: w.idx, list: w.L, step: w.st, step_name: L[w.L].steps.find((s) => s.id === w.st).name, questions: qs }; };
  for (const w of shuffled(named, 20261118 + cn + 4000).slice(0, 15)) { const f = join(R4, "check", `${c}-w${String(w.idx).padStart(4, "0")}.jpg`); execFileSync("python3", [join(HERE, "notepilot4-sheet.py"), wsrc, String(w.idx), f, "480"]); picks.push({ ...info(w), sheet: f }); }
  const sw = [...shuffled(named.filter((w) => w.L === "true"), 20261118 + cn + 5000).slice(0, 10).map((w) => ({ w, kind: "named" })), ...shuffled(unnamed, 20261118 + cn + 5001).slice(0, 5).map((w) => ({ w, kind: "unnamed" }))];
  for (const { w, kind } of sw) { const id = `${c}-w${String(w.idx).padStart(4, "0")}`; execFileSync("python3", [join(HERE, "notepilot4-sheet.py"), wsrc, String(w.idx), join(R4, "surgeon", `${id}.jpg`), "320"]); surg.push({ id, c, idx: w.idx, kind, gate: kind === "named" ? info(w).step_name : `no step named (${w.res})`, gate_questions: kind === "named" ? info(w).questions : [] }); }
}
writeFileSync(join(R4, "check", "picks.json"), JSON.stringify(picks, null, 1) + "\n");
writeFileSync(join(R4, "surgeon-picks.json"), JSON.stringify(shuffled(surg, 20261118), null, 1) + "\n");
console.log("picture-check picks", picks.length, picks.reduce((m, p) => ((m[p.c] = (m[p.c] ?? 0) + 1), m), {}), "surgeon", surg.length, surg.reduce((m, p) => ((m[p.c + p.kind] = (m[p.c + p.kind] ?? 0) + 1), m), {}));
