#!/usr/bin/env node
// Round 2 page: round2/index.html (static) + round2/summary.json. Reads round2/analysis.json, <case>/named-account.json, <case>/score-*/agreement.json, round 1 agreement.json, check/verdicts.json, ledger.jsonl.
// Note statements are the scrubbed statements of round 1 (names, dates, numbers removed). No note file is opened.
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NP, R2, CASES, fmtT } from "./notepilot2-lib.mjs";
const rj = (f) => (existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null);
const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const an = rj(join(R2, "analysis.json"));
const VA = ["covered", "partly", "not in account", "not visible on film by nature"], VB = ["supported", "contradicted", "note silent"];
const led = readFileSync(join(R2, "ledger.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const spend = {}; for (const l of led) { const k = String(l.tag).split("-")[0]; spend[k] = (spend[k] ?? 0) + l.usd; }
const total = led.reduce((n, l) => n + l.usd, 0);
const S = {};
for (const c of CASES) {
  const r1 = rj(join(NP, c, "agreement.json")), a = rj(join(R2, c, "score-named/agreement.json")), b = rj(join(R2, c, "score-named+r1/agreement.json")), pc = rj(join(R2, c, "check/verdicts.json"));
  S[c] = { r1: r1.counts, a: a.counts, b: b.counts, diff: { r1: r1.repeat_run_difference, a: a.repeat_run_difference, b: b.repeat_run_difference }, pc: Object.values(pc).reduce((m, v) => ((m[v] = (m[v] ?? 0) + 1), m), {}) };
}
writeFileSync(join(R2, "summary.json"), JSON.stringify({ per_case: S, spend, total, analysis: an }, null, 1) + "\n");
const cls = (v) => String(v).replace(/ /g, "-");
let h = `<!doctype html><meta charset="utf-8"><title>Note pilot round 2: naming the steps</title><style>body{font:14px system-ui;margin:24px;max-width:1250px}table{border-collapse:collapse;margin:8px 0 24px}td,th{border:1px solid #bbb;padding:3px 8px;text-align:left;vertical-align:top}th{background:#eee}.covered{background:#cfe8cf}.partly{background:#fff1b8}.not-in-account{background:#f6d0d0}.not-visible-on-film-by-nature{background:#ddd}small{color:#555}</style>`;
h += `<h1>Note agreement pilot, round 2: naming the steps (17 Nov 2026)</h1><p>Qwen3-VL (Bedrock direct) reads 12 frames per 60 s window with a step list of the booked operation (list by Claude Opus from the operation name only). Round 1 verdicts and round 2 verdicts use the same scorer and the same note statements (names, dates, numbers removed). Development reference only. A named step is <b>not</b> proof that the step was done: see the decoy table.</p>`;
h += `<h2>Summary: round 1 against round 2</h2><table><tr><th>case</th><th>variant</th>${VA.map((v) => `<th>note: ${v}</th>`).join("")}${VB.map((v) => `<th>claims: ${v}</th>`).join("")}<th>repeat diff (note/claims)</th></tr>`;
for (const c of CASES) for (const [k, nm] of [["r1", "round 1 account"], ["a", "round 2 named account alone"], ["b", "round 2 named + round 1"]]) { const x = S[c][k]; h += `<tr><td>${c}</td><td>${nm}</td>${VA.map((v) => `<td>${x.statements[v]}</td>`).join("")}${VB.map((v) => `<td>${x.claims[v]}</td>`).join("")}<td>${S[c].diff[k].statements} / ${S[c].diff[k].claims}</td></tr>`; }
h += `</table><h2>Decoy table (invention measure) and window counts</h2><table><tr><th>case</th><th>windows read</th><th>with a step</th><th>none of these</th><th>cannot tell</th><th>decoy windows</th><th>non-shared decoy step named (invented)</th><th>shared step named</th><th>invention rate</th><th>by confidence (invented/n)</th><th>true list on the same windows: step named</th><th>repeat: same answer</th><th>pass A named</th></tr>`;
for (const c of CASES) { const r = an[c]; h += `<tr><td>${c}</td><td>${r.main.n}</td><td>${r.main.pct.step} %</td><td>${r.main.pct.none} %</td><td>${r.main.pct.cannot} %</td><td>${r.decoy.windows}</td><td>${r.decoy.invented_nonshared}</td><td>${r.decoy.shared_named}</td><td>${r.decoy.invention_rate_pct} %</td><td>${Object.entries(r.decoy.by_confidence).map(([k, v]) => `${k} ${v.invented}/${v.n}`).join(", ")}</td><td>${Object.values(r.true_on_decoy_windows).reduce((n, v) => n + v.step, 0)}/${r.decoy.windows}</td><td>${r.repeat.same_class_pct} %</td><td>${r.passA.named}/${r.passA.claims}</td></tr>`; }
h += `</table>`;
for (const c of CASES) {
  const na = rj(join(R2, c, "named-account.json")), a = rj(join(R2, c, "score-named/agreement.json")), b = rj(join(R2, c, "score-named+r1/agreement.json")), r1 = rj(join(NP, c, "agreement.json")), pc = rj(join(R2, c, "check/verdicts.json"));
  h += `<h2>${c}</h2><h3>Named account (${na.segments.length} segments; order breaks marked)</h3><table><tr><th>id</th><th>part, time</th><th>step</th><th>confidence</th><th>structures</th><th>instruments</th><th>picture check</th></tr>`;
  for (const s of na.segments) h += `<tr><td>${s.seg_id}</td><td>${s.part}, ${fmtT(s.t_from)}-${fmtT(s.t_to)}</td><td>${s.step_id} ${esc(s.name)}${s.order_break ? " <b>[ORDER BREAK]</b>" : ""}</td><td>${s.confidence}</td><td>${esc(s.structures.join(", "))}</td><td>${esc(s.instruments.join(", "))}</td><td>${pc[s.seg_id] ?? ""}</td></tr>`;
  h += `</table><h3>Note statements, verdicts of round 1 / named alone / named + round 1 (run 1)</h3><table><tr><th>id</th><th>statement</th><th>round 1</th><th>named alone</th><th>named + round 1</th></tr>`;
  r1.statements.forEach((s, i) => { h += `<tr><td>${s.id}</td><td>${esc(s.text)}</td><td class="${cls(s.verdict)}">${s.verdict}</td><td class="${cls(a.statements[i].verdict)}">${a.statements[i].verdict}</td><td class="${cls(b.statements[i].verdict)}">${b.statements[i].verdict}</td></tr>`; });
  h += `</table>`;
}
writeFileSync(join(R2, "index.html"), h + "\n");
console.log(JSON.stringify({ spend, total }), "page written");
const row = (c, k) => { const x = S[c][k]; return [...VA.map((v) => x.statements[v]), ...VB.map((v) => x.claims[v]), `${S[c].diff[k].statements}/${S[c].diff[k].claims}`].join(" | "); };
for (const c of CASES) for (const k of ["r1", "a", "b"]) console.log(c, k, row(c, k));
