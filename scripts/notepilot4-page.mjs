#!/usr/bin/env node
// Round 4 page + scoring table. Reads round4/analysis.json, scorer outputs of rounds 1, 2, 4 (counts only), check/verdicts.json. Writes round4/index.html and round4/scoring-table.md. Shows no note statements.
import { writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { NP, R2, R4, CASES, rj, fmtT } from "./notepilot4-lib.mjs";
const an = rj(join(R4, "analysis.json")), esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const row = (label, f) => { if (!existsSync(f)) return null; const a = rj(f), s = a.counts.statements, k = a.counts.claims; return { label, cov: s.covered, part: s.partly, nia: s["not in account"], nv: s["not visible on film by nature"], sup: k.supported, con: k.contradicted, sil: k["note silent"], d: `${a.repeat_run_difference.statements} / ${a.repeat_run_difference.claims}` }; };
const rows = [], sum = {}; const add = (r) => { if (!r) return; rows.push(r); const g = r.label.replace(/^C\d+ /, "all "); sum[g] ??= { label: g, cov: 0, part: 0, nia: 0, nv: 0, sup: 0, con: 0, sil: 0, dn: 0, dc: 0 }; const t = sum[g]; for (const k of ["cov", "part", "nia", "nv", "sup", "con", "sil"]) t[k] += r[k]; const [a, b] = r.d.split(" / ").map(Number); t.dn += a; t.dc += b; };
for (const c of CASES) { add(row(`${c} round 1`, join(NP, c, "agreement.json"))); add(row(`${c} r2 named alone`, join(R2, c, "score-named", "agreement.json"))); add(row(`${c} r2 named + r1`, join(R2, c, "score-named+r1", "agreement.json"))); add(row(`${c} r4 named alone`, join(R4, c, "score-named", "agreement.json"))); add(row(`${c} r4 named + r1`, join(R4, c, "score-named+r1", "agreement.json"))); }
const all = Object.values(sum).map((t) => ({ ...t, d: `${t.dn} / ${t.dc}` }));
const th = "<tr><th></th><th>covered</th><th>partly</th><th>not in account</th><th>not visible</th><th>claims supported</th><th>contradicted</th><th>silent</th><th>repeat diff note / claims</th></tr>";
const tr = (r) => `<tr><td>${r.label}</td><td>${r.cov}</td><td>${r.part}</td><td>${r.nia}</td><td>${r.nv}</td><td>${r.sup}</td><td>${r.con}</td><td>${r.sil}</td><td>${r.d}</td></tr>`;
const order = (a) => a.sort((x, y) => x.label.replace(/^\w+ /, "").localeCompare(y.label.replace(/^\w+ /, "")));
const md = ["| | covered | partly | not in account | not visible | claims supported | contradicted | silent | repeat diff note / claims |", "|---|---|---|---|---|---|---|---|---|", ...[...rows, ...all].map((r) => `| ${r.label} | ${r.cov} | ${r.part} | ${r.nia} | ${r.nv} | ${r.sup} | ${r.con} | ${r.sil} | ${r.d} |`)].join("\n");
writeFileSync(join(R4, "scoring-table.md"), md + "\n");
// timelines
const col = (st) => `hsl(${(Number(st.slice(1)) * 47) % 360},60%,62%)`;
const tl = CASES.map((c) => { const T = an.timeline[c], W = T.windows, tmax = Math.max(...W.map((w) => w.t_to)); const seg = rj(join(R4, c, "named-account.json")).segments;
  const parts = [...new Set(W.map((w) => w.part))].sort((a, b) => a - b);
  const bar = parts.map((p) => { const ws = W.filter((w) => w.part === p), end = Math.max(...ws.map((w) => w.t_to)); return `<div style="font-size:12px">part ${p} (${fmtT(end)})</div><div style="position:relative;height:22px;background:#eee;width:${Math.max(120, end / 6)}px;margin-bottom:4px">${ws.map((w) => w.res === "named" ? `<div title="${w.L} ${w.st}" style="position:absolute;left:${w.t_from / 6}px;width:${(w.t_to - w.t_from) / 6}px;height:22px;background:${w.L === "true" ? col(w.st) : "#d33"};opacity:${seg.some((s) => s.windows.includes(w.idx)) ? 1 : 0.35}"></div>` : w.res === "dropped by order rule" ? `<div title="dropped by order rule" style="position:absolute;left:${w.t_from / 6}px;width:${(w.t_to - w.t_from) / 6}px;height:5px;background:#888"></div>` : "").join("")}</div>`; }).join("");
  return `<h3>${c}</h3>${bar}<ul>${seg.map((s) => `<li>part ${s.part} ${fmtT(s.t_from)}-${fmtT(s.t_to)} ${s.step_id} ${esc(s.name)} (${s.windows.length} window${s.windows.length > 1 ? "s" : ""})${s.landmarks.map((l) => `<br><small>${esc(l.question)} seen at ${l.seen_at.map((x) => fmtT(x.t)).join(", ") || "-"}</small>`).join("")}</li>`).join("")}</ul>`; }).join("");
const P = an.per, t = an.total;
const caseRow = (f) => CASES.map((c) => `<td>${f(P[c])}</td>`).join("") + `<td>${f(t, true)}</td>`;
const ver = existsSync(join(R4, "check", "verdicts.json")) ? rj(join(R4, "check", "verdicts.json")) : [];
const vc = (k) => ver.reduce((m, v) => ((m[v[k]] = (m[v[k]] ?? 0) + 1), m), {});
const html = `<!doctype html><meta charset="utf-8"><title>note pilot round 4</title><style>body{font:14px system-ui;max-width:1200px;margin:20px auto}td,th{border:1px solid #ccc;padding:3px 8px;text-align:right}th{background:#f3f3f3}</style>
<h1>Note pilot round 4: landmark gate over all 426 windows</h1>
<h2>Summary</h2><table><tr><th></th>${CASES.map((c) => `<th>${c}</th>`).join("")}<th>all</th></tr>
<tr><td>windows</td>${caseRow((p) => p.windows)}</tr>
<tr><td>true steps named before order rule</td>${caseRow((p) => p.true_named_before)}</tr>
<tr><td>true steps named after order rule</td>${caseRow((p) => `${p.true_named_after} (${p.true_named_pct ?? t.true_named_pct} %)`)}</tr>
<tr><td>decoy steps named before / after</td>${caseRow((p) => `${p.decoy_named_before} / ${p.decoy_named_after}`)}</tr>
<tr><td>steps used of nameable</td>${caseRow((p) => `${p.steps_used} of ${p.nameable_steps}`)}</tr>
<tr><td>order breaks before / after</td>${caseRow((p) => `${p.order_breaks_before} / ${p.order_breaks_after}`)}</tr>
<tr><td>segments (named account)</td>${CASES.map((c) => `<td>${P[c].segments}</td>`).join("")}<td>${CASES.reduce((n, c) => n + P[c].segments, 0)}</td></tr></table>
<p>Repeat (143 windows): named result same ${an.repeat.all.named_result_same_pct} %, answers same ${an.repeat.all.answer_same_pct} %. True-only run against mixed run: named result same ${an.true_only.all.named_result_same_pct_true_world} %, answers same ${an.true_only.all.answer_same_pct} %. Spend USD ${an.spend.total}; gate USD ${an.cost_per_film_hour.gate_main_usd_per_hour} per film hour (all gate runs ${an.cost_per_film_hour.gate_all_runs_usd_per_hour}).</p>
<p>Picture check (${ver.length} named windows): landmarks ${JSON.stringify(vc("landmarks"))}; fit ${JSON.stringify(vc("fit"))}.</p>
<h2>Scoring against the note (counts only)</h2><table>${th}${[...rows, ...all].map(tr).join("")}</table>
<h2>Named account on a time line (1 px = 6 s; colour = step, red = decoy step, faded = window not in a segment, grey bar = dropped by order rule)</h2>${tl}`;
writeFileSync(join(R4, "index.html"), html); console.log(md);
