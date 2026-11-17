#!/usr/bin/env node
// Note pilot: collects per-case numbers into note-pilot/stats.json and writes note-pilot/index.html (static, no server).
// Reads account.json, agreement.json, read/captions-usage.json, text-ledger.jsonl, check/verdicts.json. Never reads notes.json.
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NP } from "./notepilot-lib.mjs";
const CASES = ["C118", "C104", "C121", "C224"];
const rj = (f) => (existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) : null);
const ledger = existsSync(join(NP, "text-ledger.jsonl")) ? readFileSync(join(NP, "text-ledger.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const fmt = (s) => `${String(Math.floor(s / 3600)).padStart(1, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(Math.round(s % 60)).padStart(2, "0")}`;
const stats = {};
for (const c of CASES) {
  const acc = rj(join(NP, c, "account.json")), ag = rj(join(NP, c, "agreement.json")), us = rj(join(NP, c, "read/captions-usage.json")), ck = rj(join(NP, c, "check/verdicts.json"));
  const frames = existsSync(join(NP, c, "frames")) ? readdirSync(join(NP, c, "frames")).filter((f) => f.endsWith(".jpg")).length : 0;
  const textUsd = ledger.filter((l) => String(l.tag).includes(`-${c}`)).reduce((n, l) => n + l.usd, 0);
  stats[c] = { frames, film_minutes: Number((frames / 60).toFixed(1)), captions: acc?.captions.length ?? null, claims: acc?.claims.length ?? null,
    note_statements: ag?.counts.n_statements ?? null, narrative: ag?.counts.narrative ?? null, findings: ag?.counts.findings ?? null,
    note_verdicts: ag?.counts.statements ?? null, claim_verdicts: ag?.counts.claims ?? null, repeat_diff: ag?.repeat_run_difference ?? null,
    spend: { reader: us?.totals?.usd_estimate ?? null, text: Number(textUsd.toFixed(3)) }, picture_check: ck ? Object.values(ck).reduce((a, [v]) => ((a[v] = (a[v] ?? 0) + 1), a), {}) : null };
}
writeFileSync(join(NP, "stats.json"), JSON.stringify(stats, null, 1) + "\n");
const VA = ["covered", "partly", "not in account", "not visible on film by nature"], VB = ["supported", "contradicted", "note silent"];
let h = `<!doctype html><meta charset="utf-8"><title>Note agreement pilot</title><style>body{font:14px system-ui;margin:24px;max-width:1200px}table{border-collapse:collapse;margin:8px 0 24px}td,th{border:1px solid #bbb;padding:3px 8px;vertical-align:top}th{background:#eee}.covered,.supported{background:#d8f0d8}.partly{background:#fdf0c8}.contradicted{background:#f6d0d0}.not-in-account,.note-silent{background:#f3f3f3}.not-visible-on-film-by-nature{background:#e0e8f6}small{color:#666}</style>`;
h += `<h1>Note agreement pilot (17 Nov 2026)</h1><p>How well a film account written by the film reader agrees with the surgeon's operative note. Development reference only: in production there is no note. Names, dates and hospital numbers are removed from the note statements shown here. The measure cannot tell whether either side is true: see the report.</p>`;
h += `<h2>Summary</h2><table><tr><th>case</th><th>frames</th><th>film min</th><th>captions</th><th>film claims</th><th>note statements</th>${VA.map((v) => `<th>note: ${v}</th>`).join("")}${VB.map((v) => `<th>claims: ${v}</th>`).join("")}<th>repeat diff (note / claims)</th><th>spend USD (reader + text)</th></tr>`;
for (const c of CASES) { const s = stats[c]; h += `<tr><td>${c}</td><td>${s.frames}</td><td>${s.film_minutes}</td><td>${s.captions ?? ""}</td><td>${s.claims ?? ""}</td><td>${s.note_statements ?? ""}</td>${VA.map((v) => `<td>${s.note_verdicts?.[v] ?? ""}</td>`).join("")}${VB.map((v) => `<td>${s.claim_verdicts?.[v] ?? ""}</td>`).join("")}<td>${s.repeat_diff ? s.repeat_diff.statements + " / " + s.repeat_diff.claims : ""}</td><td>${s.spend.reader ?? ""} + ${s.spend.text}</td></tr>`; }
h += `</table>`;
const cls = (v) => v.replace(/ /g, "-");
for (const c of CASES) {
  const ag = rj(join(NP, c, "agreement.json")); h += `<h2>${c}</h2>`;
  if (!ag) { h += `<p>not finished</p>`; continue; }
  h += `<h3>Note statements (first run; second run in brackets when it differs)</h3><table><tr><th>id</th><th>group</th><th>statement</th><th>verdict</th><th>supporting claims</th></tr>`;
  for (const s of ag.statements) h += `<tr><td>${s.id}</td><td>${s.group}</td><td>${esc(s.text)}</td><td class="${cls(s.verdict)}">${s.verdict}${s.run2_verdict !== s.verdict ? ` <small>[run 2: ${s.run2_verdict}]</small>` : ""}</td><td>${(s.support_claims ?? []).join(", ")}</td></tr>`;
  h += `</table><h3>Film claims</h3><table><tr><th>id</th><th>part, time</th><th>kind</th><th>claim</th><th>verdict</th></tr>`;
  for (const x of ag.claims) h += `<tr><td>${x.claim_id}</td><td>${x.part}, ${fmt(x.t_from)}-${fmt(x.t_to)}</td><td>${x.kind}</td><td>${esc(x.text)}</td><td class="${cls(x.verdict)}">${x.verdict}${x.run2_verdict !== x.verdict ? ` <small>[run 2: ${x.run2_verdict}]</small>` : ""}</td></tr>`;
  h += `</table>`;
}
writeFileSync(join(NP, "index.html"), h);
console.log("wrote stats.json and index.html");
