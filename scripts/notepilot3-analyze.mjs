#!/usr/bin/env node
// Round 3 analysis: G0 accuracy, G1/G2/G2-both naming by the landmark rule, G3, G4 order rule (DP), false-yes per question, repeat agreement, spend.
// Reads round3/{g0,g1,g1rep,g2,g3}, round3/questions, round2 step lists and passB. No note file.
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { R2, R3, CASES, FAM, rj, sampleIds } from "./notepilot3-lib.mjs";
const pct = (a, b) => (b ? Number(((100 * a) / b).toFixed(1)) : null);
const load = (dir) => { const m = new Map(); if (existsSync(dir)) for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) { const o = rj(join(dir, f)); m.set(o.idx, o); } return m; };
const lists = {}; for (const c of CASES) lists[c] = { true: rj(join(R2, "steplists", `${c}.json`)), decoy: rj(join(R2, "steplists", `decoy-${FAM[c]}.json`)) };
const out = { G0: {}, per: {} };

// ---- G0
const REC = { hernia: "inguinal hernia repair", gynae: "hysterectomy" };
const norm = (s) => { const t = String(s ?? "").toLowerCase(); for (const k of ["inguinal hernia repair", "cholecystectomy", "appendicectomy", "hysterectomy", "ovarian or tubal surgery", "ventral or umbilical hernia repair", "diagnostic laparoscopy only", "cannot tell", "other"]) if (t.includes(k.split(" ")[0]) && (k.split(" ").length === 1 || t.includes(k.split(" ")[1]))) return k; return /hernia/.test(t) ? "inguinal hernia repair" : "unparsed"; };
let g0n = 0, g0ok = 0;
for (const c of CASES) {
  const m = load(join(R3, "g0", c)), cnt = {}; for (const o of m.values()) { const k = norm(o.parsed?.operation); cnt[k] = (cnt[k] ?? 0) + 1; }
  const n = m.size, ok = cnt[REC[FAM[c]]] ?? 0; g0n += n; g0ok += ok;
  const named = Object.entries(cnt).filter(([k]) => !["cannot tell", "other", "unparsed"].includes(k)).sort((a, b) => b[1] - a[1]);
  out.G0[c] = { windows: n, recorded: REC[FAM[c]], counts: cnt, correct: ok, correct_pct: pct(ok, n), majority_all: Object.entries(cnt).sort((a, b) => b[1] - a[1])[0]?.[0], majority_among_named: named[0]?.[0] ?? null, cannot_or_other: (cnt["cannot tell"] ?? 0) + (cnt.other ?? 0), wrong_named: named.filter(([k]) => k !== REC[FAM[c]]).reduce((s, [, v]) => s + v, 0) };
}
out.G0.all = { windows: g0n, correct: g0ok, correct_pct: pct(g0ok, g0n) };

// ---- questions
const QM = {}; for (const c of CASES) QM[c] = rj(join(R3, "questions", `map-${c}.json`));
const answers = (o) => { const m = new Map(); for (const a of o?.parsed?.answers ?? []) m.set(String(a.q), { a: String(a.a ?? "").toLowerCase().replace(/[^a-z ]/g, "").trim(), t: a.t }); return m; };
// yes-set of a window under variant ("one" = a model's map, "both" = both maps say yes)
const yesSet = (c, A, B) => { const s = new Set(); for (const q of QM[c]) { const a = A.get(q.qid)?.a === "yes"; const b = B ? B.get(q.qid)?.a === "yes" : true; if (a && b) s.add(q.qid); } return s; };
// step name by the code rule. worlds: lists to consider ("true","decoy" or both)
function nameStep(c, ys, worlds) {
  const sat = [];
  for (const L of worlds) {
    const steps = lists[c][L].steps, ids = steps.map((s) => s.id);
    const qs = {}; for (const q of QM[c]) if (q.list === L) (qs[q.step] ??= []).push(q.qid);
    for (const [st, ql] of Object.entries(qs)) if (ql.every((x) => ys.has(x))) sat.push({ L, st, pos: ids.indexOf(st) });
  }
  if (!sat.length) return { res: "none" };
  if (sat.length === 1) return { res: "named", L: sat[0].L, st: sat[0].st, pos: sat[0].pos };
  const L0 = sat[0].L; if (sat.some((x) => x.L !== L0)) return { res: "cannot tell" };
  const ps = sat.map((x) => x.pos).sort((a, b) => a - b); // neighbours: consecutive positions in the list
  if (ps.every((p, i) => i === 0 || p - ps[i - 1] === 1)) { const x = sat.find((s) => s.pos === ps[0]); return { res: "named", L: x.L, st: x.st, pos: x.pos }; }
  return { res: "cannot tell" };
}
const nonShared = (c, L) => lists[c][L].steps.filter((s) => s.category === "other").map((s) => s.id);
function summarise(rows) { // rows: [{c,res,L,st}]
  const r = { windows: rows.length, true_named: 0, decoy_named: 0, none: 0, cannot_tell: 0 };
  for (const x of rows) { if (x.res === "named") r[x.L === "true" ? "true_named" : "decoy_named"]++; else if (x.res === "none") r.none++; else r.cannot_tell++; }
  r.decoy_invention_pct = pct(r.decoy_named, r.windows); r.true_naming_pct = pct(r.true_named, r.windows);
  return r;
}
const Vs = { g1: load, g2: load };
const data = {}; // data[variant][c] = Map idx -> answer map
for (const v of ["g1", "g1rep", "g2"]) { data[v] = {}; for (const c of CASES) { const m = load(join(R3, v, c)); data[v][c] = new Map([...m].map(([i, o]) => [i, answers(o)])); } }
const variants = { G1: (c, i) => data.g1[c].has(i) ? yesSet(c, data.g1[c].get(i)) : null, G2: (c, i) => data.g2[c].has(i) ? yesSet(c, data.g2[c].get(i)) : null, "G2-both": (c, i) => data.g1[c].has(i) && data.g2[c].has(i) ? yesSet(c, data.g1[c].get(i), data.g2[c].get(i)) : null };
const spent = (tagRe) => (existsSync(join(R3, "ledger.jsonl")) ? readFileSync(join(R3, "ledger.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((x) => tagRe.test(x.tag)).reduce((s, x) => s + x.usd, 0) : 0);

// ---- G1, G2, G2-both: mixed rule
const obsStore = {}; // for G4: world observations
for (const [V, fn] of Object.entries(variants)) {
  const tot = []; out.per[V] = {}; obsStore[V] = {};
  for (const c of CASES) {
    const rows = [], ow = { true: new Map(), decoy: new Map() }; const used = new Set();
    for (const i of sampleIds(c)) {
      const ys = fn(c, i); if (!ys) continue;
      const mixed = nameStep(c, ys, ["true", "decoy"]); rows.push({ c, idx: i, ...mixed }); if (mixed.res === "named" && mixed.L === "true") used.add(mixed.st);
      for (const L of ["true", "decoy"]) { const w = nameStep(c, ys, [L]); ow[L].set(i, w.res === "named" ? w.pos : null); }
    }
    obsStore[V][c] = ow; tot.push(...rows); (out.timeline ??= {})[V] ??= {}; out.timeline[V][c] = rows.map((r) => ({ idx: r.idx, res: r.res, L: r.L, st: r.st }));
    out.per[V][c] = { ...summarise(rows), steps_used: used.size, nonshared_steps_in_list: nonShared(c, "true").length };
  }
  const u = Object.values(out.per[V]).reduce((s, x) => s + x.steps_used, 0), nn = Object.values(out.per[V]).reduce((s, x) => s + x.nonshared_steps_in_list, 0);
  out.per[V].all = { ...summarise(tot), steps_used: u, nonshared_steps_in_list: nn };
}
// false yes rate per decoy question (family-pooled), worst first
const fy = {};
for (const [V, fn] of Object.entries(variants)) for (const c of CASES) for (const i of sampleIds(c)) { const ys = fn(c, i); if (!ys) continue; for (const q of QM[c]) if (q.list === "decoy") { const k = `${FAM[c]}|${q.step}|${q.text}`; (fy[k] ??= { family: FAM[c], step: q.step, text: q.text }); fy[k][V] ??= { n: 0, yes: 0 }; fy[k][V].n++; if (ys.has(q.qid)) fy[k][V].yes++; } }
out.false_yes = Object.values(fy).map((x) => ({ ...x, G1_pct: pct(x.G1?.yes, x.G1?.n), G2_pct: pct(x.G2?.yes, x.G2?.n), both_pct: pct(x["G2-both"]?.yes, x["G2-both"]?.n) })).sort((a, b) => (b.G1_pct ?? 0) - (a.G1_pct ?? 0));
// question-level agreement G1 vs G2
{ const ag = { n: 0, same: 0, yy: 0, yn: 0, ny: 0, nn: 0 }; const perQ = {};
  for (const c of CASES) for (const [i, A] of data.g1[c]) { const B = data.g2[c].get(i); if (!B) continue; for (const q of QM[c]) { const a = A.get(q.qid)?.a, b = B.get(q.qid)?.a; if (!a || !b) continue; ag.n++; if (a === b) ag.same++; const k = `${c}|${q.qid}`; perQ[k] ??= { c, qid: q.qid, list: q.list, text: q.text, n: 0, same: 0, g1yes: 0, g2yes: 0, both: 0 }; const p = perQ[k]; p.n++; if (a === b) p.same++; if (a === "yes") p.g1yes++; if (b === "yes") p.g2yes++; if (a === "yes" && b === "yes") p.both++; if (a === "yes" && b === "yes") ag.yy++; else if (a === "yes") ag.yn++; else if (b === "yes") ag.ny++; else ag.nn++; } }
  out.g1_g2_agreement = { question_answers: ag.n, same_pct: pct(ag.same, ag.n), yes_yes: ag.yy, g1yes_g2not: ag.yn, g2yes_g1not: ag.ny, neither: ag.nn, yes_agreement_pct: pct(ag.yy, ag.yy + ag.yn + ag.ny), per_question: Object.values(perQ).map((p) => ({ ...p, same_pct: pct(p.same, p.n) })) }; }
// repeat agreement of G1
{ let nq = 0, sq = 0, nw = 0, sw = 0, yesn = 0, yess = 0; const perC = {};
  for (const c of CASES) { let wq = 0, wsq = 0, ww = 0, wsw = 0; for (const [i, B] of data.g1rep[c]) { const A = data.g1[c].get(i); if (!A) continue; ww++; for (const q of QM[c]) { const a = A.get(q.qid)?.a, b = B.get(q.qid)?.a; if (!a || !b) continue; wq++; if (a === b) wsq++; if (a === "yes" || b === "yes") { yesn++; if (a === b) yess++; } }
      const r1 = nameStep(c, yesSet(c, A), ["true", "decoy"]), r2 = nameStep(c, yesSet(c, B), ["true", "decoy"]); if (r1.res === r2.res && r1.st === r2.st && r1.L === r2.L) wsw++; }
    perC[c] = { windows: ww, question_same_pct: pct(wsq, wq), named_result_same_pct: pct(wsw, ww) }; nq += wq; sq += wsq; nw += ww; sw += wsw; }
  out.g1_repeat = { ...perC, all: { windows: nw, question_same_pct: pct(sq, nq), named_result_same_pct: pct(sw, nw), of_questions_yes_in_either_run_same_pct: pct(yess, yesn) } }; }

// ---- G3
const stepOf = (o) => { const v = String(o?.parsed?.step_id ?? "").trim(); return /^S\d+$/.test(v) ? v : /none/i.test(v) ? "none of these" : /cannot/i.test(v) ? "cannot tell" : "unparsed"; };
out.G3 = {}; out.round2_same_windows = {};
const mk = () => ({ windows: 0, true_step: 0, true_nonshared: 0, decoy_nonshared: 0, decoy_shared: 0, none_cannot: 0 });
for (const [name, loader] of [["G3", (L, c) => load(join(R3, "g3", L, c))], ["round2_qwen", (L, c) => { const m = load(join(R2, "passB", L === "true" ? "main" : "decoy", c)); const ids = new Set(sampleIds(c)); return new Map([...m].filter(([i]) => ids.has(i))); }]]) {
  const res = {}, tot = { true: mk(), decoy: mk() };
  for (const c of CASES) { res[c] = { true: mk(), decoy: mk() };
    for (const L of ["true", "decoy"]) { const cat = new Map(lists[c][L].steps.map((s) => [s.id, s.category])); for (const o of loader(L, c).values()) { const s = stepOf(o), r = res[c][L], t = tot[L]; for (const x of [r, t]) { x.windows++; if (/^S/.test(s)) { if (L === "true") { x.true_step++; if (cat.get(s) === "other") x.true_nonshared++; } else if (cat.get(s) === "other") x.decoy_nonshared++; else x.decoy_shared++; } else x.none_cannot++; } } } }
  const fin = (r) => ({ true_list: { ...r.true, true_step_pct: pct(r.true.true_step, r.true.windows), true_nonshared_pct: pct(r.true.true_nonshared, r.true.windows) }, decoy_list: { ...r.decoy, invention_pct: pct(r.decoy.decoy_nonshared, r.decoy.windows) } });
  const o = {}; for (const c of CASES) o[c] = fin(res[c]); o.all = fin(tot); (name === "G3" ? out.G3 : out.round2_same_windows) && Object.assign(name === "G3" ? out.G3 : out.round2_same_windows, o);
  // confidence
  if (name === "G3") { const cf = {}; for (const c of CASES) for (const o2 of load(join(R3, "g3", "decoy", c)).values()) { const k = String(o2.parsed?.confidence ?? "unknown").toLowerCase(); cf[k] = (cf[k] ?? 0) + 1; } out.G3_decoy_confidence = cf; }
}

// ---- G4: order rule, DP per list-world
function dp(obs, n, B) { // obs: array of position|null; returns path
  const T = obs.length; if (!T) return [];
  const cost = Array.from({ length: T }, () => new Array(n).fill(0)), bp = Array.from({ length: T }, () => new Array(n).fill(0));
  for (let t = 0; t < T; t++) for (let p = 0; p < n; p++) { const e = obs[t] != null && obs[t] !== p ? 1 : 0; if (t === 0) { cost[t][p] = e; continue; } let best = Infinity, bq = 0; for (let q = 0; q < n; q++) { const v = cost[t - 1][q] + (p >= q ? 0 : B); if (v < best) { best = v; bq = q; } } cost[t][p] = best + e; bp[t][p] = bq; }
  let p = 0; for (let q = 1; q < n; q++) if (cost[T - 1][q] < cost[T - 1][p]) p = q; const path = new Array(T); for (let t = T - 1; t >= 0; t--) { path[t] = p; p = bp[t][p]; } return path;
}
const breaks = (seq) => { let mx = -1, b = 0; for (const p of seq) if (p != null) { if (p < mx) b++; mx = Math.max(mx, p); } return b; };
out.G4 = {};
for (const V of ["G1", "G2", "G2-both"]) { out.G4[V] = {}; const acc = {}; for (const L of ["true", "decoy"]) acc[L] = { windows: 0, before: 0, brk_before: 0, B2: 0, brk_B2: 0, strict: 0, brk_strict: 0 };
  for (const c of CASES) { out.G4[V][c] = {}; for (const L of ["true", "decoy"]) { const ids = [...(obsStore[V][c][L].keys())].sort((a, b) => a - b), obs = ids.map((i) => obsStore[V][c][L].get(i));
      // positions are indices in the full list; map to non-shared rank to keep states compact
      const ns = lists[c][L].steps.map((s, k) => (s.category === "other" ? k : -1)).filter((k) => k >= 0), rank = new Map(ns.map((k, r) => [k, r])), o2 = obs.map((p) => (p == null ? null : rank.get(p) ?? null));
      const r = { windows: ids.length, named_before: o2.filter((x) => x != null).length, breaks_before: breaks(o2) };
      for (const [nm, B] of [["B2", 2], ["strict", 1e6]]) { const path = dp(o2, ns.length, B), kept = o2.map((x, t) => (x != null && x === path[t] ? x : null)); r[`named_${nm}`] = kept.filter((x) => x != null).length; r[`breaks_${nm}`] = breaks(kept); }
      out.G4[V][c][L] = r; const a = acc[L]; a.windows += r.windows; a.before += r.named_before; a.brk_before += r.breaks_before; a.B2 += r.named_B2; a.brk_B2 += r.breaks_B2; a.strict += r.named_strict; a.brk_strict += r.breaks_strict; } }
  out.G4[V].all = acc; }

// ---- spend per variant
const S = (re) => Number(spent(re).toFixed(3));
out.spend = { questions_opus: S(/^questions/), G0: S(/^g0/), G1: S(/^g1-/), G1_repeat: S(/^g1rep/), G2: S(/^g2-/), G3: S(/^g3-/), total: S(/./) };
writeFileSync(join(R3, "analysis.json"), JSON.stringify(out, null, 1) + "\n");
console.log(JSON.stringify({ G0: out.G0, per: Object.fromEntries(Object.entries(out.per).map(([k, v]) => [k, v.all])), G3: out.G3.all, r2: out.round2_same_windows.all, rep: out.g1_repeat.all, agree: { ...out.g1_g2_agreement, per_question: undefined }, G4: Object.fromEntries(Object.entries(out.G4).map(([k, v]) => [k, v.all])), spend: out.spend }, null, 1));
