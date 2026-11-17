#!/usr/bin/env node
// Picture-check picks: per case 10 named windows (G1; G2-both) and 10 decoy-list yes answers (G1; G2-both), fixed seed 20261118 + case number. Writes round3/check/picks.json and sheets.
import { writeFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { dirname } from "node:path"; import { fileURLToPath } from "node:url";
import { R2, R3, CASES, rj, sampleIds, shuffled, FAM } from "./notepilot3-lib.mjs";
const HERE = dirname(fileURLToPath(import.meta.url)); mkdirSync(join(R3, "check"), { recursive: true });
const ld = (v, c) => { const m = new Map(); const d = join(R3, v, c); for (const f of readdirSync(d)) { const o = rj(join(d, f)); m.set(o.idx, new Map((o.parsed?.answers ?? []).map((a) => [String(a.q), String(a.a).toLowerCase().trim()]))); } return m; };
const picks = [];
for (const c of CASES) {
  const QM = rj(join(R3, "questions", `map-${c}.json`)), A = ld("g1", c), B = ld("g2", c), L = { true: rj(join(R2, "steplists", `${c}.json`)), decoy: rj(join(R2, "steplists", `decoy-${FAM[c]}.json`)) };
  const ys = (i, both) => new Set(QM.filter((q) => A.get(i)?.get(q.qid) === "yes" && (!both || B.get(i)?.get(q.qid) === "yes")).map((q) => q.qid));
  const named = (i, both) => { const y = ys(i, both), sat = []; for (const lst of ["true", "decoy"]) { const qs = {}; for (const q of QM) if (q.list === lst) (qs[q.step] ??= []).push(q.qid); for (const [st, ql] of Object.entries(qs)) if (ql.every((x) => y.has(x))) sat.push({ lst, st, qs: ql }); } return sat.length === 1 ? sat[0] : null; };
  for (const [V, both] of [["G1", false], ["G2-both", true]]) {
    const ids = sampleIds(c).filter((i) => A.has(i) && B.has(i));
    const nm = shuffled(ids.filter((i) => named(i, both)), 20261118 + Number(c.slice(1))).slice(0, 10).map((i) => { const n = named(i, both); return { kind: "named", V, c, idx: i, list: n.lst, step: n.st, step_name: L[n.lst].steps.find((s) => s.id === n.st).name, questions: n.qs.map((q) => QM.find((x) => x.qid === q).text) }; });
    const dy = []; for (const i of ids) for (const q of QM) if (q.list === "decoy" && ys(i, both).has(q.qid)) dy.push({ kind: "decoy-yes", V, c, idx: i, qid: q.qid, step: q.step, question: q.text });
    picks.push(...nm, ...shuffled(dy, 20261118 + Number(c.slice(1)) + 7).slice(0, 10));
    picks.at(-1); }
}
const w = new Map(); for (const c of CASES) w.set(c, join(R2, c, "windows.json"));
const seen = new Set(); for (const p of picks) { const f = join(R3, "check", `${p.c}-w${String(p.idx).padStart(4, "0")}.jpg`); p.sheet = f; if (!seen.has(f)) { seen.add(f); execFileSync("python3", [join(HERE, "notepilot3-sheet.py"), w.get(p.c), String(p.idx), f]); } }
writeFileSync(join(R3, "check", "picks.json"), JSON.stringify(picks, null, 1) + "\n");
console.log("picks", picks.length, "sheets", seen.size, picks.reduce((m, p) => ((m[`${p.V}-${p.kind}`] = (m[`${p.V}-${p.kind}`] ?? 0) + 1), m), {}));
