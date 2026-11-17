#!/usr/bin/env node
// Round 2 steps 4-6 analysis: window tables, decoy invention rate, repeat agreement, pass A vs B, named account (+ claim files for the scorer).
// Reads passB/<run>/<case>/*.json, passA.json, steplists/*.json, account.json. No note file. Writes round2/<case>/{named-account.json,named-account.md,claims-named.json,claims-named+r1.json}, round2/analysis.json
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { NP, R2, CASES, fmtT } from "./notepilot2-lib.mjs";
const FAM = { C118: "hernia", C104: "hernia", C121: "gynae", C224: "gynae" };
const rj = (f) => JSON.parse(readFileSync(f, "utf8"));
const load = (run, c) => { const d = join(R2, "passB", run, c); const m = new Map(); if (existsSync(d)) for (const f of readdirSync(d).filter((x) => x.endsWith(".json"))) { const o = rj(join(d, f)); m.set(o.idx, o); } return m; };
const stepOf = (o) => { const v = String(o?.parsed?.step_id ?? "").trim(); return /^S\d+$/.test(v) ? v : /none/i.test(v) ? "none of these" : /cannot/i.test(v) ? "cannot tell" : "unparsed"; };
const conf = (o) => String(o?.parsed?.confidence ?? "").toLowerCase().replace(/[^a-z]/g, "") || "unknown";
const pct = (a, b) => (b ? Number(((100 * a) / b).toFixed(1)) : null);
const all = {};
for (const c of CASES) {
  const T = rj(join(R2, "steplists", `${c}.json`)), D = rj(join(R2, "steplists", `decoy-${FAM[c]}.json`));
  const W = rj(join(R2, c, "windows.json")).windows, main = load("main", c), rep = load("rep", c), dec = load("decoy", c);
  const cnt = (m) => { const v = [...m.values()].map(stepOf); return { n: v.length, step: v.filter((x) => /^S/.test(x)).length, none: v.filter((x) => x === "none of these").length, cannot: v.filter((x) => x === "cannot tell").length, unparsed: v.filter((x) => x === "unparsed").length }; };
  const r = { windows: W.length, main: cnt(main), repeat_run: cnt(rep), decoy_run: cnt(dec) };
  r.main.pct = { step: pct(r.main.step, r.main.n), none: pct(r.main.none, r.main.n), cannot: pct(r.main.cannot, r.main.n) };
  // decoy: invented = a decoy step that is not category `other`-excluded shared; shared = category !== "other"
  const dcat = new Map(D.steps.map((s) => [s.id, s.category])), byConf = {};
  let inv = 0, shared = 0, namedAny = 0;
  for (const o of dec.values()) { const s = stepOf(o), k = conf(o); byConf[k] ??= { n: 0, invented: 0, shared: 0 }; byConf[k].n++; if (/^S/.test(s)) { namedAny++; if (dcat.get(s) === "other") { inv++; byConf[k].invented++; } else if (dcat.has(s)) { shared++; byConf[k].shared++; } } }
  r.decoy = { windows: dec.size, named_any_decoy_step: namedAny, invented_nonshared: inv, shared_named: shared, invention_rate_pct: pct(inv, dec.size), by_confidence: Object.fromEntries(Object.entries(byConf).map(([k, v]) => [k, { ...v, rate_pct: pct(v.invented, v.n) }])) };
  // true-list run on the same windows, same confidence split, for contrast
  const tc = {}; for (const [i] of dec) { const o = main.get(i), k = conf(o); tc[k] ??= { n: 0, step: 0 }; tc[k].n++; if (/^S/.test(stepOf(o))) tc[k].step++; }
  r.true_on_decoy_windows = tc;
  // repeat agreement of pass B (same windows, same list): exact step id, and with none/cannot tell treated as one class
  let both = 0, same = 0, exactAll = 0, ex = 0; const cls = (s) => (/^S/.test(s) ? s : "no step");
  for (const [i, o] of rep) { const m = main.get(i); if (!m) continue; both++; if (stepOf(o) === stepOf(m)) ex++; if (cls(stepOf(o)) === cls(stepOf(m))) same++; if (/^S/.test(stepOf(o)) && /^S/.test(stepOf(m))) exactAll++; }
  r.repeat = { windows: both, same_class_pct: pct(ex, both), same_with_none_cannot_merged_pct: pct(same, both), both_named: exactAll };
  r.repeat.of_both_named_same_step_pct = pct([...rep].filter(([i, o]) => main.get(i) && /^S/.test(stepOf(o)) && stepOf(o) === stepOf(main.get(i))).length, exactAll);
  // pass A vs B
  const A = rj(join(R2, c, "passA.json")); let aNamed = 0, aAgree = 0, aNoB = 0, bNamedClaims = 0, bothNamed = 0;
  for (const cl of A) {
    const ov = W.filter((w) => w.part === cl.part && w.t_from < cl.t_to && w.t_to > cl.t_from).map((w) => stepOf(main.get(w.idx)));
    if (ov.some((s) => /^S/.test(s))) bNamedClaims++;
    if (/^S/.test(cl.step_id)) { aNamed++; if (!ov.length) aNoB++; else if (ov.some((s) => /^S/.test(s))) { bothNamed++; if (ov.includes(cl.step_id)) aAgree++; } }
  }
  r.passA = { claims: A.length, named: aNamed, pct_named: pct(aNamed, A.length), none: A.filter((x) => x.step_id === "none").length, cannot: A.filter((x) => x.step_id === "cannot tell").length, claims_over_a_B_named_window: bNamedClaims, A_named_and_B_named: bothNamed, A_equals_a_B_step_of_overlapping_windows: aAgree, agree_pct_of_both_named: pct(aAgree, bothNamed), A_named_without_B_window: aNoB };
  // named account: runs of >= 2 consecutive windows (same stretch segment, adjacent) with the same step id
  const segs = []; let cur = null; const ws = [...W].sort((a, b) => a.idx - b.idx);
  const flush = () => { if (cur && cur.windows.length >= 2) segs.push(cur); cur = null; };
  for (const w of ws) {
    const o = main.get(w.idx), s = stepOf(o);
    if (!/^S/.test(s)) { flush(); continue; }
    const adj = cur && cur.part === w.part && cur.seg === w.seg && cur.step_id === s && cur.t_to === w.t_from;
    if (!adj) { flush(); cur = { step_id: s, part: w.part, seg: w.seg, t_from: w.t_from, t_to: w.t_to, windows: [], str: {}, ins: {}, conf: [] }; }
    cur.t_to = w.t_to; cur.windows.push(w.idx); cur.conf.push(conf(o));
    for (const x of o.parsed.structures ?? []) cur.str[String(x).toLowerCase()] = (cur.str[String(x).toLowerCase()] ?? 0) + 1;
    for (const x of o.parsed.instruments ?? []) cur.ins[String(x).toLowerCase()] = (cur.ins[String(x).toLowerCase()] ?? 0) + 1;
  }
  flush();
  const idxOf = new Map(T.steps.map((s, i) => [s.id, i])), nameOf = new Map(T.steps.map((s) => [s.id, s.name]));
  const top = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k]) => k);
  const rank = { high: 3, medium: 2, low: 1 }; let maxIdx = -1;
  const named = segs.map((s, i) => { const lowest = s.conf.reduce((m, x) => (rank[x] ?? 0) < (rank[m] ?? 9) ? x : m, "high"); const brk = idxOf.get(s.step_id) < maxIdx; maxIdx = Math.max(maxIdx, idxOf.get(s.step_id));
    return { seg_id: `${c}-R2-${i + 1}`, step_id: s.step_id, name: nameOf.get(s.step_id), part: s.part, t_from: s.t_from, t_to: s.t_to, windows: s.windows, structures: top(s.str), instruments: top(s.ins), confidence: lowest, confidence_by_window: s.conf, order_break: brk }; });
  writeFileSync(join(R2, c, "named-account.json"), JSON.stringify({ case: c, list_operation: T.operation, segments: named }, null, 1) + "\n");
  writeFileSync(join(R2, c, "named-account.md"), `# ${c} named account (pass B, step list of the booked operation)\n\n` + named.map((s) => `- part ${s.part} ${fmtT(s.t_from)}-${fmtT(s.t_to)}  ${s.step_id} ${s.name}  [${s.confidence}${s.order_break ? ", ORDER BREAK" : ""}]  structures: ${s.structures.join(", ") || "-"}; instruments: ${s.instruments.join(", ") || "-"}`).join("\n") + "\n");
  const nclaims = named.map((s) => ({ claim_id: s.seg_id, part: s.part, t_from: s.t_from, t_to: s.t_to, kind: "step", text: `Step: ${s.name}. Structures seen: ${s.structures.join(", ") || "none named"}. Instruments seen: ${s.instruments.join(", ") || "none named"}.` }));
  writeFileSync(join(R2, c, "claims-named.json"), JSON.stringify({ claims: nclaims, model: "qwen3-vl named" }, null, 1) + "\n");
  writeFileSync(join(R2, c, "claims-named+r1.json"), JSON.stringify({ claims: [...nclaims, ...rj(join(NP, c, "account.json")).claims], model: "qwen3-vl named + round 1" }, null, 1) + "\n");
  r.named = { segments: named.length, minutes: Number((named.reduce((n, s) => n + s.t_to - s.t_from, 0) / 60).toFixed(1)), pct_minutes_of_read: pct(named.reduce((n, s) => n + s.t_to - s.t_from, 0), W.reduce((n, w) => n + w.t_to - w.t_from, 0)), order_breaks: named.filter((s) => s.order_break).length, steps_used: new Set(named.map((s) => s.step_id)).size, steps_in_list: T.steps.length };
  all[c] = r;
}
writeFileSync(join(R2, "analysis.json"), JSON.stringify(all, null, 1) + "\n");
console.log(JSON.stringify(all, null, 1));
