#!/usr/bin/env node
// Round 4 step 1: landmark questions version 2. Claude Opus (pool) rewrites or drops faulted version-1 questions. Input to Opus: step lists (true + other list of the same access), version-1 questions with their fault flags. No operation name.
// Faults: (a) negative/absence wording (regex flag, Opus decides), (b) true of both lists (Sonnet yes in >=35 % of the case's windows for a true-list question, or same question text under 2+ steps), (c) Sonnet false yes >=10 % on decoy windows (round 3 G2).
// Writes round4/questions/{C118,C104,C121,C224,decoy-hernia,decoy-gynae}.json (v2), keeps v1 in round4/questions/v1/ and a diff in round4/questions/diff.md.
import { writeFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { R2, R3, R4, CASES, FAM, OPUS, llm, parseJson, rj, spent, progress } from "./notepilot4-lib.mjs";
const QD = join(R4, "questions"); mkdirSync(join(QD, "v1"), { recursive: true });
const NEG = /\b(free of|free from|no |not |without|absen|unopened|intact|yet|still (?:covered|uncut|unopened|free)|nothing|none|only a single|rather than|before)\b/i;
// round 3 G2 answers
const ans = (c) => { const m = new Map(), d = join(R3, "g2", c); for (const f of readdirSync(d)) { const o = rj(join(d, f)); m.set(o.idx, new Map((o.parsed?.answers ?? []).map((a) => [String(a.q), String(a.a).toLowerCase().trim()]))); } return m; };
const A = Object.fromEntries(CASES.map((c) => [c, ans(c)])), QM = Object.fromEntries(CASES.map((c) => [c, rj(join(R3, "questions", `map-${c}.json`))]));
const rate = (c, qid) => { let n = 0, y = 0; for (const m of A[c].values()) { if (m.has(qid)) { n++; if (m.get(qid) === "yes") y++; } } return n ? y / n : null; };
// per list: flags per question
const flags = {}; // flags[list][step][k] = {text, neg, yes_rate_own_windows | false_yes_pooled, dup}
for (const c of CASES) { // true lists
  const T = rj(join(R3, "questions", `${c}.json`)), seen = {};
  for (const s of T.steps) for (const q of s.questions) seen[q] = (seen[q] ?? 0) + 1;
  flags[c] = T.steps.map((s) => ({ id: s.id, name: s.name, questions: s.questions.map((q, k) => { const m = QM[c].find((x) => x.list === "true" && x.step === s.id && x.k === k); const r = rate(c, m.qid); return { text: q, negative_wording: NEG.test(q), yes_share_of_all_windows_of_case: r == null ? null : Number(r.toFixed(2)), same_text_under_n_steps: seen[q], faults: [NEG.test(q) ? "a" : null, (r ?? 0) >= 0.35 || seen[q] > 1 ? "b" : null].filter(Boolean) }; }) }));
}
for (const fam of ["hernia", "gynae"]) { // decoy lists: false yes pooled over the family's windows
  const cs = CASES.filter((c) => FAM[c] === fam), D = rj(join(R3, "questions", `decoy-${fam}.json`)), seen = {};
  for (const s of D.steps) for (const q of s.questions) seen[q] = (seen[q] ?? 0) + 1;
  flags[`decoy-${fam}`] = D.steps.map((s) => ({ id: s.id, name: s.name, questions: s.questions.map((q, k) => { let n = 0, y = 0; for (const c of cs) { const m = QM[c].find((x) => x.list === "decoy" && x.step === s.id && x.k === k); for (const w of A[c].values()) if (w.has(m.qid)) { n++; if (w.get(m.qid) === "yes") y++; } }
    const r = n ? y / n : 0; return { text: q, negative_wording: NEG.test(q), false_yes_on_other_operation_windows: Number(r.toFixed(2)), same_text_under_n_steps: seen[q], faults: [NEG.test(q) ? "a" : null, seen[q] > 1 ? "b" : null, r >= 0.1 ? "c" : null].filter(Boolean) }; }) }));
}
const system = [
  "You write visual landmark questions for a reader of laparoscopic still frames (a minute of film, 12 frames). You are shown the step list of one operation (the LIST) and, for cross-checking, the step list of a second operation with the same access (the OTHER list), plus a first version of yes/no questions for the LIST's TARGET steps with fault flags measured on real frames.",
  "Fault a: the question asks for an absence or a negative state (free of, no, not, without, unopened, intact, yet, only a single). Fault b: the question is true of both operations, or the same wording sits under several steps, or the reader said yes in 35 % or more of all windows of the case (it does not separate steps). Fault c: the reader said yes in 10 % or more of windows of the other operation (it invents).",
  "Task: for each TARGET step return 1 to 3 yes/no questions, each about a thing that is PRESENT and VISIBLE in the picture: a structure, an instrument or device, an end state that can be seen (a mesh sheet, a clip applied, a suture line, a specimen bag, a cup around the cervix ...). Keep a version-1 question unchanged when it has no fault. Rewrite a faulted question into a positive, visible-thing question that is true for most of the step's duration and would NOT be true in the OTHER list's operation. Drop a question you cannot repair. A step for which no visible landmark exists (a step that looks like its neighbours, or is judged by touch or by anatomy that is not distinguishable on film) gets an empty list and `not_nameable`: true.",
  "Rules: each question is answerable from the picture alone; no word naming the operation, the step, the disease or the phase (no 'step', 'phase', 'stage', 'operation', 'procedure', 'hernioplasty', 'hysterectomy', 'cholecystectomy', 'appendicectomy' and the like); anatomical structure names and instrument names are allowed; do not ask about an absence; do not use 'before', 'after', 'already', 'still', 'yet' (time words cannot be seen in a frame). Each question is ONE short clause about ONE thing: no 'with ...' or 'while ...' add-ons, no mention of the other side, of what is not there, or of smooth/untouched/closed surroundings; no 'and' joining two requirements.",
  "Output JSON only: {\"steps\":[{\"id\":\"S<n>\",\"not_nameable\":false,\"questions\":[\"...\"],\"change\":\"kept|rewritten|dropped-some|not nameable\"}]} with one entry per TARGET step.",
].join("\n");
const OTHER = { C118: "decoy-hernia", C104: "decoy-hernia", C121: "decoy-gynae", C224: "decoy-gynae" };
const lists = { C118: "C118", C104: "C104", C121: "C121", C224: "C224", "decoy-hernia": "decoy-hernia", "decoy-gynae": "decoy-gynae" };
// the "other" list of a decoy list: the true list of the family's first case
const otherOf = (k) => (k.startsWith("decoy-") ? (k === "decoy-hernia" ? "C118" : "C121") : OTHER[k]);
const fmtList = (L) => L.steps.map((s) => `${s.id}${s.category === "other" ? " [TARGET]" : ""}. ${s.name}\n   Camera shows: ${s.shows}\n   Can be confused with: ${s.confusable}`).join("\n");
const sl = (k) => rj(join(R2, "steplists", `${k}.json`));
let md = "# Landmark questions version 1 -> version 2\n";
const log = { kept: 0, rewritten: 0, dropped: 0, not_nameable: 0, steps: 0 };
for (const k of Object.keys(lists)) {
  const o = join(QD, `${k}.json`), v1 = rj(join(R3, "questions", `${k}.json`));
  writeFileSync(join(QD, "v1", `${k}.json`), JSON.stringify(v1, null, 1) + "\n");
  const L = sl(k), O = sl(otherOf(k) === k ? "C118" : otherOf(k));
  const targets = L.steps.filter((s) => s.category === "other").map((s) => s.id);
  if (!existsSync(o) || process.env.REDO) {
    const user = `LIST\n${fmtList(L)}\n\nOTHER LIST (cross-check only)\n${O.steps.filter((s) => s.category === "other").map((s) => `${s.id}. ${s.name}: ${s.shows}`).join("\n")}\n\nVERSION 1 QUESTIONS WITH MEASURED FLAGS (JSON)\n${JSON.stringify(flags[k])}`;
    let j = null, r, tries = 0, prev = null;
    do {
      r = await llm({ system, user: prev ? user + "\n\nYour previous answer broke these rules, fix them: " + prev : user, maxTokens: 8000, tag: `questions4-${k}`, model: OPUS }); j = parseJson(r.text);
      const bad = []; for (const s of j?.steps ?? []) for (const q of s.questions ?? []) { if (/\b(step|phase|stage|operation|procedure|hernioplast|hysterectom|cholecystectom|appendicectom|before|after|already|still|yet|while|with|opposite|other side|smooth|untouched)\b/i.test(q) || / and /i.test(q)) bad.push(`${s.id}: "${q}" has a forbidden word or a two-part clause`); else if (/\b(free of|free from|without|no |not |absen|unopened|intact|only a single)\b/i.test(q)) bad.push(`${s.id}: "${q}" asks for an absence`); }
      prev = bad.length && tries < 2 ? bad.join("; ") : null; tries++;
    } while (prev);
    if (!j?.steps) throw new Error("unparsed " + k);
    const got = new Map(j.steps.map((s) => [s.id, s]));
    const steps = targets.map((t) => { const g = got.get(t), qs = (g?.questions ?? []).slice(0, 3); const nn = !qs.length || g?.not_nameable; return { id: t, name: L.steps.find((s) => s.id === t).name, not_nameable: !!nn, questions: nn ? [] : qs, change: g?.change ?? "?" }; });
    writeFileSync(o, JSON.stringify({ list: k, version: 2, served: r.served, usd: r.usd, steps }, null, 1) + "\n");
    console.log(k, "ok", steps.length, "targets, not nameable", steps.filter((s) => s.not_nameable).length, "served", r.served, "spend", spent().toFixed(2));
  }
  const v2 = rj(o);
  md += `\n## ${k}\n`;
  for (const s of v2.steps) {
    const old = v1.steps.find((x) => x.id === s.id)?.questions ?? [], fl = flags[k].find((x) => x.id === s.id)?.questions ?? [];
    md += `- ${s.id} ${s.name}${s.not_nameable ? "  **not nameable from film**" : ""}\n`;
    old.forEach((q, i) => { const keep = s.questions.includes(q); md += `  - v1 [${keep ? "kept" : "changed"}${fl[i]?.faults.length ? " faults " + fl[i].faults.join("") : ""}] ${q}\n`; if (keep) log.kept++; else { log.dropped++; } });
    s.questions.filter((q) => !old.includes(q)).forEach((q) => { md += `  - v2 [new] ${q}\n`; log.rewritten++; });
    log.steps++; if (s.not_nameable) log.not_nameable++;
  }
}
writeFileSync(join(QD, "diff.md"), md); writeFileSync(join(QD, "flags.json"), JSON.stringify(flags, null, 1) + "\n");
console.log(JSON.stringify(log));
progress(`questions v2 written; ${JSON.stringify(log)} spend ${spent().toFixed(2)}`);
