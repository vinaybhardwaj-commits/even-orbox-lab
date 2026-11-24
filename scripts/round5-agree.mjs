#!/usr/bin/env node
// Round 5: per reader and pairwise agreement -> round5/agreement.json and round5/index.html. No patient names, no note text.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { R5, FAM, CASES, allWindows, picks, wid } from "./round5-lib.mjs";
const NAMES = { "qwen-captions": "Qwen captions mapped to steps (round 1 + pass A)", gate: "Round 4 landmark gate (Sonnet)", sonnet: "Sonnet free naming", surgvlm: "NVIDIA surgical Qwen2.5-VL-7B (cholecystectomy-trained)", gemini: "Gemini (Vertex)" };
const lines = (f) => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const NO_DECOY = new Set(["qwen-captions"]); // never saw a decoy list (pass A mapped to the true list only)
const P = picks(), models = Object.keys(NAMES).filter((m) => CASES.some((c) => existsSync(join(R5, m, `${c}.jsonl`))));
const rows = {}; for (const m of models) { rows[m] = new Map(); for (const c of CASES) for (const r of lines(join(R5, m, `${c}.jsonl`))) rows[m].set(r.window, r); }
export const cls = (a) => (/^S\d+$/.test(a) ? "step" : /^D\d+$/.test(a) ? "decoy" : a === "none" ? "none" : "cannot");
const pct = (a, b) => (b ? Number((100 * a / b).toFixed(1)) : null);
const allIds = CASES.flatMap((c) => allWindows(c).map((w) => wid(c, w.idx)));
const sets = { picks60: allIds.filter((i) => P.has(i)), all: allIds };
const dl = []; for (const c of CASES) dl.push(...lines(join(R5, "sonnet-decoyonly", `${c}.jsonl`)));
// decoy steps that can truly occur in the case film (generic steps shared by all laparoscopic operations): cholecystectomy D1 port entry, D2 survey; appendicectomy D6 adhesiolysis, D13 specimen retrieval, D14 irrigation, D15 haemostasis check
const GENERIC = { hernia: new Set(["D1", "D2"]), gynae: new Set(["D6", "D13", "D14", "D15"]) }; // by decoy family
const isGeneric = (r) => GENERIC[FAM[r.case]].has(r.answer);
const out = { decoy_only_sonnet_picks60: { windows: dl.length, names_decoy_step: dl.filter((r) => cls(r.answer) === "decoy").length, names_decoy_step_pct: pct(dl.filter((r) => cls(r.answer) === "decoy").length, dl.length), names_operation_specific_decoy: dl.filter((r) => cls(r.answer) === "decoy" && !isGeneric(r)).length, names_operation_specific_decoy_pct: pct(dl.filter((r) => cls(r.answer) === "decoy" && !isGeneric(r)).length, dl.length), names_generic_decoy: dl.filter((r) => cls(r.answer) === "decoy" && isGeneric(r)).length, none: dl.filter((r) => r.answer === "none").length, cannot: dl.filter((r) => cls(r.answer) === "cannot").length, round2_qwen3vl_decoy_list_pct: 81, note: "context only: round 2 is a different model (Qwen3-VL) and prompt, not a like-for-like comparison. Generic decoys are steps that can truly occur in the case film (port entry, survey, adhesiolysis, specimen retrieval, irrigation, haemostasis check)." }, models: {}, pairwise: {}, sets: Object.fromEntries(Object.entries(sets).map(([k, v]) => [k, v.length])) };
for (const [sn, ids] of Object.entries(sets)) {
  for (const m of models) {
    const R = ids.map((i) => rows[m].get(i)).filter(Boolean), n = R.length, k = (t) => R.filter((r) => cls(r.answer) === t).length;
    (out.models[m] ??= { name: NAMES[m] })[sn] = { windows: n, names_true_step_pct: pct(k("step"), n), names_decoy_step_pct: NO_DECOY.has(m) ? null : pct(k("decoy"), n), none_pct: pct(k("none"), n), cannot_pct: pct(k("cannot"), n), decoy_share_of_named_pct: NO_DECOY.has(m) ? null : pct(k("decoy"), k("step") + k("decoy")), by_case: Object.fromEntries(CASES.map((c) => { const Rc = R.filter((r) => r.case === c); return [c, { windows: Rc.length, true_named: Rc.filter((r) => cls(r.answer) === "step").length, decoy_named: Rc.filter((r) => cls(r.answer) === "decoy").length }]; })) };
  }
  for (let a = 0; a < models.length; a++) for (let b = a + 1; b < models.length; b++) {
    const A = models[a], B = models[b], both = ids.filter((i) => rows[A].has(i) && rows[B].has(i)); let same = 0, bn = 0, bs = 0, eit = 0;
    for (const i of both) { const x = rows[A].get(i).answer, y = rows[B].get(i).answer, cx = cls(x), cy = cls(y), nx = cx === "step" || cx === "decoy", ny = cy === "step" || cy === "decoy";
      if (x === y || (!nx && !ny)) same++; if (nx || ny) eit++; if (nx && ny) { bn++; if (x === y) bs++; } }
    (out.pairwise[`${A} vs ${B}`] ??= {})[sn] = { windows: both.length, same_answer_pct: pct(same, both.length), either_names_a_step: eit, both_name_a_step: bn, both_name_same_step: bs, same_step_of_both_named_pct: pct(bs, bn), same_step_of_either_named_pct: pct(bs, eit) };
  }
}
writeFileSync(join(R5, "agreement.json"), JSON.stringify(out, null, 1) + "\n");
const dd = out.decoy_only_sonnet_picks60;
const T = (h, rowsH) => `<table><tr>${h.map((x) => `<th>${x}</th>`).join("")}</tr>${rowsH.map((r) => `<tr>${r.map((x) => `<td>${x ?? "-"}</td>`).join("")}</tr>`).join("")}</table>`;
const html = `<!doctype html><meta charset=utf-8><title>Round 5: second-model check</title><style>body{font:15px system-ui;max-width:1000px;margin:2em auto;padding:0 1em}table{border-collapse:collapse;margin:1em 0}td,th{border:1px solid #ccc;padding:4px 8px;text-align:right}td:first-child,th:first-child{text-align:left}</style>
<h1>Round 5: can a second model check Qwen?</h1><p>Every reader saw the same 12 frames per minute. The model readers (gate, Sonnet, surgical VLM) saw the same shuffled list: the case steps plus decoy steps from another operation. The Qwen captions were mapped to the true step list only, so their decoy cell is n/a. No operation name. No note. The surgeon key (60 windows) is not in yet, so this page shows behaviour and agreement, not accuracy.</p>
${["picks60", "all"].map((sn) => `<h2>Per reader, ${sn === "all" ? "all windows" : "the 60 picked windows"}</h2>${T(["reader", "windows", "names a true step %", "names a decoy step %", "none %", "cannot tell %"], models.map((m) => { const o = out.models[m][sn]; return [NAMES[m], o.windows, o.names_true_step_pct, o.names_decoy_step_pct ?? "n/a", o.none_pct, o.cannot_pct]; }))}`).join("")}
${["picks60", "all"].map((sn) => `<h2>Pairs, ${sn === "all" ? "all windows" : "the 60 picked windows"}</h2>${T(["pair", "windows", "same answer %", "either names a step", "both name a step", "same step when both name one"], Object.entries(out.pairwise).map(([k, v]) => [k.split(" vs ").map((x) => NAMES[x]?.split(" (")[0] ?? x).join(" vs "), v[sn].windows, v[sn].same_answer_pct, v[sn].either_names_a_step, v[sn].both_name_a_step, v[sn].both_name_same_step]))}`).join("")}
<h2>Decoy-only test (Sonnet, the 60 picks)</h2><p>With only the other operation's steps on the list, Sonnet named a decoy step in ${dd.names_decoy_step} of ${dd.windows} windows (${dd.names_decoy_step_pct}%). ${dd.names_generic_decoy} of those are generic steps that can truly occur in the case film (port entry, survey, adhesiolysis, specimen retrieval, irrigation, haemostasis check); counting only operation-specific decoys (for example Calot's triangle, mesoappendix) it is ${dd.names_operation_specific_decoy} of ${dd.windows} (${dd.names_operation_specific_decoy_pct}%). For context only: round 2 Qwen3-VL named a decoy in 81% of decoy windows, but that is a different model and prompt, not a like-for-like comparison. The mixed-list decoy rates above are weaker evidence: a real step is on the list to take the answer, so a low decoy rate there does not show a reader resists list-driven naming.</p><p>Same answer counts a step id match, or both readers abstaining (none or cannot tell). Decoy: a step of another operation named by the reader; n/a means the reader never saw a decoy list. The surgical VLM answers list item L01 in 133 of its 147 named windows, so its true and decoy rates measure list order, not the film. In the scorer, any2 ties pick the first step, and a reader answering none against a step key counts as abstained, not wrong.</p>`;
writeFileSync(join(R5, "index.html"), html);
console.log(JSON.stringify(Object.fromEntries(models.map((m) => [m, out.models[m].all])), null, 0).slice(0, 1500));
