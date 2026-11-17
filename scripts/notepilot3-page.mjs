#!/usr/bin/env node
// Round 3 page: summary table, per-question false-yes table, per case time line of the best variant (G2). Reads analysis.json, check/verdicts.json. No note text.
import { writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { R2, R3, CASES, rj, windowsOf, fmtT } from "./notepilot3-lib.mjs";
const a = rj(join(R3, "analysis.json")), vf = join(R3, "check", "verdicts.json"), V = existsSync(vf) ? rj(vf) : [];
const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const vc = (Vn, kind) => { const x = V.filter((v) => v.V === Vn && v.kind === kind); const n = (k) => x.filter((v) => v.verdict === k).length; return x.length ? `${n("yes")} yes / ${n("no")} no / ${n("cannot tell")} cannot (of ${x.length})` : "-"; };
const row = (cells) => "<tr>" + cells.map((c) => `<td>${c}</td>`).join("") + "</tr>";
const p = (v) => (v == null ? "-" : v + " %");
const G = a.per, g3 = a.G3.all, r2 = a.round2_same_windows.all, rp = a.g1_repeat.all;
let h = `<!doctype html><meta charset=utf-8><title>Note pilot round 3</title><style>body{font:14px system-ui;margin:24px;max-width:1200px}table{border-collapse:collapse;margin:12px 0}td,th{border:1px solid #bbb;padding:4px 8px;text-align:left;vertical-align:top}th{background:#eee}.bar{position:relative;height:18px;background:#f2f2f2;width:900px;margin:2px 0}.bar i{position:absolute;top:0;height:18px;opacity:.85}</style><h1>Note pilot round 3: naming gated by evidence</h1><p>143 sample windows, 4 cases. No note text on this page.</p>`;
h += `<h2>Summary (143 windows)</h2><table><tr><th>variant</th><th>decoy invention (non-shared decoy step named)</th><th>true naming (non-shared true step named)</th><th>repeat agreement</th><th>picture check: named</th><th>picture check: decoy-list yes</th><th>spend USD</th></tr>`;
h += row(["round 2 (Qwen, same windows, reference)", p(r2.decoy_list.invention_pct), p(r2.true_list.true_nonshared_pct) + ` (any step ${r2.true_list.true_step_pct} %)`, "88 % (round 2 repeat)", "15/40 yes (round 2)", "-", "-"]);
h += row(["G0 blind operation (Qwen)", "-", "-", "-", "-", "-", a.spend.G0]);
h += row(["G1 landmarks, Qwen", p(G.G1.all.decoy_invention_pct), p(G.G1.all.true_naming_pct), `named result same ${rp.named_result_same_pct} %, question answer same ${rp.question_same_pct} % (${rp.windows} windows)`, vc("G1", "named"), vc("G1", "decoy-yes"), (a.spend.G1 + a.spend.G1_repeat).toFixed(2) + " (incl. repeat)"]);
h += row(["G2 landmarks, Sonnet vision", p(G.G2.all.decoy_invention_pct), p(G.G2.all.true_naming_pct), "not run", "not in brief (G2-both only)", "-", a.spend.G2]);
h += row(["G2-both (both say yes)", p(G["G2-both"].all.decoy_invention_pct), p(G["G2-both"].all.true_naming_pct), "-", vc("G2-both", "named"), vc("G2-both", "decoy-yes"), "0 (from G1 + G2)"]);
h += row(["G3 round 2 prompt, Sonnet", p(g3.decoy_list.invention_pct), p(g3.true_list.true_nonshared_pct) + ` (any step ${g3.true_list.true_step_pct} %)`, "not run", "-", "-", a.spend.G3]);
for (const Vn of ["G1", "G2", "G2-both"]) { const t = a.G4[Vn].all; h += row([`G4 order rule on ${Vn} (penalty 2)`, p(((100 * t.decoy.B2) / t.decoy.windows).toFixed(1)), p(((100 * t.true.B2) / t.true.windows).toFixed(1)), "-", `order breaks true list ${t.true.brk_before} -> ${t.true.brk_B2}`, `decoy named ${t.decoy.before} -> ${t.decoy.B2}; breaks ${t.decoy.brk_before} -> ${t.decoy.brk_B2}`, "0 (code)"]); }
h += `</table><p>G0: correct operation in ${a.G0.all.correct} of ${a.G0.all.windows} windows (${a.G0.all.correct_pct} %). Opus questions USD ${a.spend.questions_opus}. Total spend USD ${a.spend.total}.</p>`;
h += `<h2>G0 per case</h2><table><tr><th>case</th><th>recorded</th><th>answers</th><th>correct</th></tr>` + CASES.map((c) => row([c, a.G0[c].recorded, esc(JSON.stringify(a.G0[c].counts)), `${a.G0[c].correct}/${a.G0[c].windows}`])).join("") + `</table>`;
h += `<h2>Per case, per variant</h2><table><tr><th>variant</th><th>case</th><th>true named</th><th>decoy named</th><th>none</th><th>cannot tell</th></tr>` + ["G1", "G2", "G2-both"].flatMap((Vn) => CASES.map((c) => row([Vn, c, G[Vn][c].true_named, G[Vn][c].decoy_named, G[Vn][c].none, G[Vn][c].cannot_tell]))).join("") + `</table>`;
h += `<h2>False yes per decoy-list question (worst first by Qwen)</h2><table><tr><th>family</th><th>step</th><th>question</th><th>G1 yes %</th><th>G2 yes %</th><th>both %</th></tr>` + a.false_yes.map((x) => row([x.family, x.step, esc(x.text), x.G1_pct, x.G2_pct, x.both_pct])).join("") + `</table>`;
h += `<h2>Time line of the best variant (G2, Sonnet landmarks)</h2><p>Green = true-list step, red = decoy step, grey = none or cannot tell. One cell per sampled window (every third window).</p>`;
for (const c of CASES) { const W = new Map(windowsOf(c).map((w) => [w.idx, w])), tl = a.timeline.G2[c]; h += `<h3>${c}</h3><table><tr><th>window</th><th>time (part)</th><th>result</th></tr>` + tl.map((r) => { const w = W.get(r.idx); return `<tr style="background:${r.res === "named" ? (r.L === "true" ? "#d6f0d6" : "#f6d0d0") : "#f2f2f2"}"><td>${r.idx}</td><td>p${w.part} ${fmtT(w.t_from)}-${fmtT(w.t_to)}</td><td>${r.res === "named" ? `${r.L} ${r.st}` : r.res}</td></tr>`; }).join("") + `</table>`; }
writeFileSync(join(R3, "index.html"), h + "\n"); console.log("page written");
