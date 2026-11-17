#!/usr/bin/env node
// Round 4 analysis: naming by the landmark rule (G2 rule, mixed questions), order rule G4 (penalty 2), repeat and true-only agreement, named account + claim files for the scorer, spend.
// Reads round4/{g,grep,gtrue}, round4/questions, round2 step lists and windows. No note file.
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { R2, R4, CASES, FAM, NP, rj, sampleIds, allWindows, fmtT } from "./notepilot4-lib.mjs";
const pct = (a, b) => (b ? Number(((100 * a) / b).toFixed(1)) : null);
const load = (dir) => { const m = new Map(); if (existsSync(dir)) for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) { const o = rj(join(dir, f)); m.set(o.idx, o); } return m; };
const answers = (o) => { const m = new Map(); for (const a of o?.parsed?.answers ?? []) m.set(String(a.q), { a: String(a.a ?? "").toLowerCase().replace(/[^a-z ]/g, "").trim(), t: a.t }); return m; };
const lists = {}, QM = {}, D = {};
for (const c of CASES) { lists[c] = { true: rj(join(R2, "steplists", `${c}.json`)), decoy: rj(join(R2, "steplists", `decoy-${FAM[c]}.json`)) }; QM[c] = rj(join(R4, "questions", `map-${c}.json`)); }
const yesSet = (c, A) => new Set(QM[c].filter((q) => A?.get(q.qid)?.a === "yes").map((q) => q.qid));
function nameStep(c, ys, worlds) {
  const sat = [];
  for (const L of worlds) {
    const ids = lists[c][L].steps.map((s) => s.id), qs = {}; for (const q of QM[c]) if (q.list === L) (qs[q.step] ??= []).push(q.qid);
    for (const [st, ql] of Object.entries(qs)) if (ql.every((x) => ys.has(x))) sat.push({ L, st, pos: ids.indexOf(st) });
  }
  if (!sat.length) return { res: "none" };
  if (sat.length === 1) return { res: "named", ...sat[0] };
  if (sat.some((x) => x.L !== sat[0].L)) return { res: "cannot tell" };
  const ps = sat.map((x) => x.pos).sort((a, b) => a - b);
  if (ps.every((p, i) => i === 0 || p - ps[i - 1] === 1)) return { res: "named", ...sat.find((s) => s.pos === ps[0]) };
  return { res: "cannot tell" };
}
const same = (a, b) => a.res === b.res && a.st === b.st && a.L === b.L;
function dp(obs, n, B) {
  const T = obs.length; if (!T) return [];
  const cost = Array.from({ length: T }, () => new Array(n).fill(0)), bp = Array.from({ length: T }, () => new Array(n).fill(0));
  for (let t = 0; t < T; t++) for (let p = 0; p < n; p++) { const e = obs[t] != null && obs[t] !== p ? 1 : 0; if (t === 0) { cost[t][p] = e; continue; } let best = Infinity, bq = 0; for (let q = 0; q < n; q++) { const v = cost[t - 1][q] + (p >= q ? 0 : B); if (v < best) { best = v; bq = q; } } cost[t][p] = best + e; bp[t][p] = bq; }
  let p = 0; for (let q = 1; q < n; q++) if (cost[T - 1][q] < cost[T - 1][p]) p = q; const path = new Array(T); for (let t = T - 1; t >= 0; t--) { path[t] = p; p = bp[t][p]; } return path;
}
const breaks = (seq) => { let mx = -1, b = 0; for (const p of seq) if (p != null) { if (p < mx) b++; mx = Math.max(mx, p); } return b; };
const out = { per: {}, rep: {}, tr: {} }, segsAll = {};
const tot = { windows: 0, true_before: 0, true_after: 0, decoy_before: 0, decoy_after: 0, none: 0, cannot: 0, used: 0, nameable: 0, bb: 0, ba: 0, db: 0, da: 0 };
const rep = { w: 0, namedSame: 0, qn: 0, qs: 0, yesn: 0, yess: 0 }, tr = { w: 0, namedSame: 0, qn: 0, qs: 0, yesn: 0, yess: 0 };
const repPerC = {}, trPerC = {};
for (const c of CASES) {
  const G = load(join(R4, "g", c)), R = load(join(R4, "grep", c)), TT = load(join(R4, "gtrue", c));
  const W = allWindows(c).sort((a, b) => a.idx - b.idx).filter((w) => G.has(w.idx));
  const A = new Map(W.map((w) => [w.idx, answers(G.get(w.idx))]));
  const res = new Map(W.map((w) => [w.idx, nameStep(c, yesSet(c, A.get(w.idx)), ["true", "decoy"])]));
  const rank = {}; for (const L of ["true", "decoy"]) { const ns = lists[c][L].steps.map((s, k) => (s.category === "other" ? k : -1)).filter((k) => k >= 0); rank[L] = { map: new Map(ns.map((k, r) => [k, r])), n: ns.length }; }
  const after = new Map(); // idx -> res after order rule
  const brk = {};
  for (const L of ["true", "decoy"]) {
    const obs = W.map((w) => { const r = res.get(w.idx); return r.res === "named" && r.L === L ? rank[L].map.get(r.pos) ?? null : null; });
    const path = dp(obs, rank[L].n, 2), kept = obs.map((x, t) => (x != null && x === path[t] ? x : null));
    brk[L] = { before: breaks(obs), after: breaks(kept), nb: obs.filter((x) => x != null).length, na: kept.filter((x) => x != null).length };
    W.forEach((w, t) => { if (obs[t] != null && kept[t] == null) after.set(w.idx, { res: "dropped by order rule" }); });
  }
  const final = new Map(W.map((w) => [w.idx, after.get(w.idx) ?? res.get(w.idx)]));
  const nameOf = new Map(lists[c].true.steps.map((s) => [s.id, s.name]));
  const nameable = rj(join(R4, "questions", `${c}.json`)).steps.filter((s) => !s.not_nameable).length;
  const usedSet = new Set(); for (const r of final.values()) if (r.res === "named" && r.L === "true") usedSet.add(r.st);
  const cnt = { windows: W.length, true_named_before: brk.true.nb, true_named_after: brk.true.na, decoy_named_before: brk.decoy.nb, decoy_named_after: brk.decoy.na, none: 0, cannot_tell: 0, steps_used: usedSet.size, nameable_steps: nameable, order_breaks_before: brk.true.before, order_breaks_after: brk.true.after, decoy_breaks_before: brk.decoy.before, decoy_breaks_after: brk.decoy.after };
  for (const r of res.values()) { if (r.res === "none") cnt.none++; else if (r.res === "cannot tell") cnt.cannot_tell++; }
  cnt.true_named_pct = pct(cnt.true_named_after, W.length); cnt.decoy_named_pct_before = pct(cnt.decoy_named_before, W.length); cnt.decoy_named_pct_after = pct(cnt.decoy_named_after, W.length);
  out.per[c] = cnt;
  for (const k of ["windows", "none", "cannot_tell"]) tot[k === "cannot_tell" ? "cannot" : k] += cnt[k];
  tot.true_before += cnt.true_named_before; tot.true_after += cnt.true_named_after; tot.decoy_before += cnt.decoy_named_before; tot.decoy_after += cnt.decoy_named_after; tot.used += cnt.steps_used; tot.nameable += nameable; tot.bb += cnt.order_breaks_before; tot.ba += cnt.order_breaks_after; tot.db += cnt.decoy_breaks_before; tot.da += cnt.decoy_breaks_after;
  // repeat and true-only agreement on the sample
  const ids = new Set(sampleIds(c)); const rp = { w: 0, namedSame: 0, qn: 0, qs: 0, yesn: 0, yess: 0 }, tp = { w: 0, namedSame: 0, qn: 0, qs: 0, yesn: 0, yess: 0 };
  for (const w of W) { if (!ids.has(w.idx)) continue; const a = A.get(w.idx);
    if (R.has(w.idx)) { const b = answers(R.get(w.idx)); rp.w++; if (same(res.get(w.idx), nameStep(c, yesSet(c, b), ["true", "decoy"]))) rp.namedSame++; for (const q of QM[c]) { const x = a.get(q.qid)?.a, y = b.get(q.qid)?.a; if (!x || !y) continue; rp.qn++; if (x === y) rp.qs++; if (x === "yes" || y === "yes") { rp.yesn++; if (x === y) rp.yess++; } } }
    if (TT.has(w.idx)) { const b = answers(TT.get(w.idx)); tp.w++; if (same(nameStep(c, yesSet(c, a), ["true"]), nameStep(c, yesSet(c, b), ["true"]))) tp.namedSame++; for (const q of QM[c]) { if (q.list !== "true") continue; const x = a.get(q.qid)?.a, y = b.get(q.qid)?.a; if (!x || !y) continue; tp.qn++; if (x === y) tp.qs++; if (x === "yes" || y === "yes") { tp.yesn++; if (x === y) tp.yess++; } } } }
  for (const [o, p, T] of [[rep, rp, repPerC], [tr, tp, trPerC]]) { for (const k of Object.keys(p)) o[k] += p[k]; T[c] = { windows: p.w, named_result_same_pct: pct(p.namedSame, p.w), answer_same_pct: pct(p.qs, p.qn), yes_in_either_same_pct: pct(p.yess, p.yesn) }; }
  // named account (after order rule): true-list named windows, adjacent same step, >=2 windows, or 1 window with all landmarks yes in main and repeat
  const segs = []; let cur = null; const flush = () => { if (cur) segs.push(cur); cur = null; };
  for (const w of W) { const r = final.get(w.idx); if (!(r.res === "named" && r.L === "true")) { flush(); continue; }
    if (!(cur && cur.part === w.part && cur.seg === w.seg && cur.st === r.st && cur.t_to === w.t_from)) { flush(); cur = { st: r.st, part: w.part, seg: w.seg, t_from: w.t_from, t_to: w.t_from, windows: [] }; }
    cur.t_to = w.t_to; cur.windows.push(w.idx); }
  flush();
  const qsOf = (st) => QM[c].filter((q) => q.list === "true" && q.step === st);
  const okSingle = (w) => { const r = R.get(w); if (!r) return false; return nameStep(c, yesSet(c, answers(r)), ["true", "decoy"]).st === final.get(w).st && final.get(w).L === "true" && nameStep(c, yesSet(c, answers(r)), ["true", "decoy"]).L === "true"; };
  const winBy = new Map(W.map((w) => [w.idx, w]));
  const account = segs.filter((s) => s.windows.length >= 2 || okSingle(s.windows[0])).map((s, i) => {
    const lm = qsOf(s.st).map((q) => { const times = []; for (const wi of s.windows) { const a = A.get(wi).get(q.qid); if (a?.a === "yes") times.push({ window: wi, t: winBy.get(wi).t_from + (Number(a.t) || 0) }); } return { question: q.text, seen_at: times }; });
    return { seg_id: `${c}-R4-${i + 1}`, step_id: s.st, name: nameOf.get(s.st), part: s.part, t_from: s.t_from, t_to: s.t_to, windows: s.windows, single_window_both_runs: s.windows.length < 2, landmarks: lm, order_break: false };
  });
  let mx = -1; const idxOf = new Map(lists[c].true.steps.map((s, i) => [s.id, i])); for (const s of account) { s.order_break = idxOf.get(s.step_id) < mx; mx = Math.max(mx, idxOf.get(s.step_id)); }
  segsAll[c] = account;
  writeFileSync(join(R4, c + "-named-account.json"), JSON.stringify({ case: c, segments: account }, null, 1) + "\n");
  const cd = join(R4, c); try { readdirSync(cd); } catch { (await import("node:fs")).mkdirSync(cd, { recursive: true }); }
  writeFileSync(join(cd, "named-account.json"), JSON.stringify({ case: c, list_operation: lists[c].true.operation, segments: account }, null, 1) + "\n");
  writeFileSync(join(cd, "named-account.md"), `# ${c} named account (round 4: landmark gate, order rule)\n\n` + account.map((s) => `- part ${s.part} ${fmtT(s.t_from)}-${fmtT(s.t_to)}  ${s.step_id} ${s.name}  windows ${s.windows.length}${s.single_window_both_runs ? " (single, both runs)" : ""}${s.order_break ? ", ORDER BREAK" : ""}\n` + s.landmarks.map((l) => `    - ${l.question}  seen at ${l.seen_at.map((x) => fmtT(x.t)).join(", ") || "-"}`).join("\n")).join("\n") + "\n");
  const claims = account.map((s) => ({ claim_id: s.seg_id, part: s.part, t_from: s.t_from, t_to: s.t_to, kind: "step", text: `Step: ${s.name}. Seen in the frames: ${s.landmarks.map((l) => l.question.replace(/^(Is|Are) /, "").replace(/\?$/, "")).join("; ")}.` }));
  writeFileSync(join(cd, "claims-named.json"), JSON.stringify({ claims, model: "claude sonnet landmark gate" }, null, 1) + "\n");
  writeFileSync(join(cd, "claims-named+r1.json"), JSON.stringify({ claims: [...claims, ...rj(join(NP, c, "account.json")).claims], model: "landmark gate + round 1" }, null, 1) + "\n");
  cnt.segments = account.length; cnt.minutes = Number((account.reduce((n, s) => n + s.t_to - s.t_from, 0) / 60).toFixed(1)); cnt.seg_order_breaks = account.filter((s) => s.order_break).length;
  (out.timeline ??= {})[c] = { windows: W.map((w) => ({ idx: w.idx, part: w.part, t_from: w.t_from, t_to: w.t_to, res: final.get(w.idx).res, L: final.get(w.idx).L, st: final.get(w.idx).st })), segments: account.map((s) => ({ step: s.step_id, name: s.name, part: s.part, t_from: s.t_from, t_to: s.t_to, order_break: s.order_break })) };
}
out.total = { windows: tot.windows, true_named_before: tot.true_before, true_named_after: tot.true_after, true_named_pct: pct(tot.true_after, tot.windows), decoy_named_before: tot.decoy_before, decoy_named_after: tot.decoy_after, decoy_pct_before: pct(tot.decoy_before, tot.windows), decoy_pct_after: pct(tot.decoy_after, tot.windows), none: tot.none, cannot_tell: tot.cannot, steps_used: tot.used, nameable_steps: tot.nameable, order_breaks_before: tot.bb, order_breaks_after: tot.ba, decoy_breaks_before: tot.db, decoy_breaks_after: tot.da };
out.repeat = { per_case: repPerC, all: { windows: rep.w, named_result_same_pct: pct(rep.namedSame, rep.w), answer_same_pct: pct(rep.qs, rep.qn), yes_in_either_same_pct: pct(rep.yess, rep.yesn) } };
out.true_only = { per_case: trPerC, all: { windows: tr.w, named_result_same_pct_true_world: pct(tr.namedSame, tr.w), answer_same_pct: pct(tr.qs, tr.qn), yes_in_either_same_pct: pct(tr.yess, tr.yesn) } };
// question changes
{ const qc = { kept: 0, rewritten_or_new: 0, dropped_v1: 0, not_nameable: 0, steps: 0 };
  for (const k of [...CASES, "decoy-hernia", "decoy-gynae"]) { const v1 = rj(join(R4, "questions", "v1", `${k}.json`)), v2 = rj(join(R4, "questions", `${k}.json`));
    for (const s of v2.steps) { const o = v1.steps.find((x) => x.id === s.id)?.questions ?? []; qc.steps++; if (s.not_nameable) qc.not_nameable++; for (const q of o) { if (s.questions.includes(q)) qc.kept++; else qc.dropped_v1++; } qc.rewritten_or_new += s.questions.filter((q) => !o.includes(q)).length; } }
  out.question_changes = qc; }
// spend
const led = existsSync(join(R4, "ledger.jsonl")) ? readFileSync(join(R4, "ledger.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
const S = (re) => Number(led.filter((x) => re.test(x.tag)).reduce((s, x) => s + x.usd, 0).toFixed(3));
const hours = CASES.reduce((n, c) => n + allWindows(c).reduce((m, w) => m + (w.t_to - w.t_from), 0), 0) / 3600;
out.spend = { questions_opus: S(/^questions/), gate_mixed: S(/^g-/), gate_true_only: S(/^gtrue-/), gate_repeat: S(/^grep-/), scorer: S(/^agree/), total: S(/./) };
out.cost_per_film_hour = { film_hours: Number(hours.toFixed(2)), gate_main_usd_per_hour: Number((out.spend.gate_mixed / hours).toFixed(2)), gate_all_runs_usd_per_hour: Number(((out.spend.gate_mixed + out.spend.gate_true_only + out.spend.gate_repeat) / hours).toFixed(2)) };
writeFileSync(join(R4, "analysis.json"), JSON.stringify(out, null, 1) + "\n");
console.log(JSON.stringify({ ...out, timeline: undefined }, null, 1));
