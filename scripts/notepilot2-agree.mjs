#!/usr/bin/env node
// Note pilot step 2: agreement between the film account (account.json) and the operative note, text only (Claude Sonnet through the pool).
// Round 2 copy of the round 1 scorer: prompts and logic unchanged (see round2/scorer-diff.txt); statements come from round 1 agreement.json.
// Usage: node notepilot-agree.mjs <case>        stages: split once, then verdict stages A (note->film) and B (film->note) twice, same inputs.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { NP, R2, parseJson, sonnet } from "./notepilot2-lib.mjs";
const kase = process.argv[2], variant = process.argv[3]; // variant: named | named+r1
const dir = join(R2, kase, "score-" + variant); mkdirSync(dir, { recursive: true });
const acc = JSON.parse(readFileSync(join(R2, kase, `claims-${variant}.json`), "utf8"));
const r1 = JSON.parse(readFileSync(join(NP, kase, "agreement.json"), "utf8")); // round 1 statements, already split and scrubbed: the note file is not opened in round 2
const fmt = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.round(s % 60)).padStart(2, "0")}`;
// code scrub on top of the model's: long digit runs, dates, times, phone-like and e-mail-like strings, honorific + name
const scrub = (t) => String(t).replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "[removed]").replace(/\b\d{1,2}[\/.-]\d{1,2}[\/.-]\d{2,4}\b/g, "[date]").replace(/\b\d{1,2}:\d{2}\s?(?:am|pm|hrs?)?\b/gi, "[time]")
  .replace(/\b\d{5,}\b/g, "[number]").replace(/\b(?:dr|mr|mrs|ms|miss|prof)\.?\s+[A-Z][\w-]*(?:\s+[A-Z][\w-]*)?/g, "[name]").trim();
const run = async (system, user, maxTokens, tag) => {
  for (let a = 0; a < 3; a++) { const r = await sonnet({ system, user, maxTokens, tag }); const j = parseJson(r.text); if (j) return { j, usd: r.usd }; }
  throw new Error("reply not JSON three times: " + tag);
};
let usd = 0;
// ---- 1. statements: the same ones round 1 produced (same ids, same text), so the verdicts compare one to one
const statements = r1.statements.map(({ id, group, text }) => ({ id, group, text }));
const claims = acc.claims;
// ---- 2 and 3. verdicts, two identical runs
const VA = ["covered", "partly", "not in account", "not visible on film by nature"];
const VB = ["supported", "contradicted", "note silent"];
const sysA = [
  "You compare an operative note's single statements with a film account written by a picture reader from the film alone. For each note statement give a verdict:",
  "covered = the account states the same act or finding; partly = the account states part of it or a related act; not in account = the film could show it but the account does not state it; not visible on film by nature = anaesthesia, positioning, counts, closure of skin outside the camera, plans, drugs, things no camera inside the body would show.",
  "For covered (and partly) list the claim ids that support it. Judge on meaning, not wording. Be strict: a claim counts only if it states what the statement says.",
  "Output JSON only: {\"verdicts\":[{\"id\":\"<statement id>\",\"verdict\":\"covered|partly|not in account|not visible on film by nature\",\"claims\":[\"<claim id>\"]}]} with one entry per statement, in order.",
].join("\n");
const sysB = [
  "You compare film claims (from a picture reader, film alone) with the single statements of the operative note. For each claim give a verdict:",
  "supported = a note statement states the same thing; contradicted = the note states something that cannot be true together with the claim (other organ, other side, other operation, other instrument class); note silent = the note says nothing about it.",
  "Output JSON only: {\"verdicts\":[{\"id\":\"<claim id>\",\"verdict\":\"supported|contradicted|note silent\"}]} with one entry per claim, in order.",
].join("\n");
const stText = statements.map((s) => `${s.id} [${s.group}] ${s.text}`).join("\n");
const clText = (cs) => cs.map((c) => `${c.claim_id} | part ${c.part} ${fmt(c.t_from)}-${fmt(c.t_to)} | ${c.kind} | ${c.text}`).join("\n");
const runs = [];
for (let r = 1; r <= 2; r++) {
  const a = await run(sysA, `NOTE STATEMENTS:\n${stText}\n\nFILM ACCOUNT CLAIMS:\n${clText(claims)}`, 9000, `agreeA-${kase}-r${r}`); usd += a.usd;
  const bv = [];
  for (let i = 0; i < claims.length; i += 60) {
    const b = await run(sysB, `NOTE STATEMENTS:\n${stText}\n\nFILM CLAIMS:\n${clText(claims.slice(i, i + 60))}`, 6000, `agreeB-${kase}-r${r}`); usd += b.usd; bv.push(...(b.j.verdicts ?? []));
  }
  runs.push({ A: new Map((a.j.verdicts ?? []).map((v) => [v.id, v])), B: new Map(bv.map((v) => [v.id, v])) });
}
const norm = (v, set, d) => (set.includes(v) ? v : d);
const outS = statements.map((s) => { const v = runs.map((r) => r.A.get(s.id)); return { ...s, verdict: norm(v[0]?.verdict, VA, "not in account"), support_claims: v[0]?.claims ?? [], run2_verdict: norm(v[1]?.verdict, VA, "not in account"), run2_support_claims: v[1]?.claims ?? [] }; });
const outC = claims.map((c) => { const v = runs.map((r) => r.B.get(c.claim_id)); return { claim_id: c.claim_id, part: c.part, t_from: c.t_from, t_to: c.t_to, kind: c.kind, text: c.text, verdict: norm(v[0]?.verdict, VB, "note silent"), run2_verdict: norm(v[1]?.verdict, VB, "note silent") }; });
const count = (xs, key, set) => Object.fromEntries(set.map((k) => [k, xs.filter((x) => x[key] === k).length]));
const missing = { statements: statements.filter((s) => !runs[0].A.has(s.id)).length, claims: claims.filter((c) => !runs[0].B.has(c.claim_id)).length };
const diff = { statements: outS.filter((s) => s.verdict !== s.run2_verdict).length, claims: outC.filter((c) => c.verdict !== c.run2_verdict).length };
const result = { case: kase, model: acc.model, statements: outS, claims: outC, counts: { statements: count(outS, "verdict", VA), claims: count(outC, "verdict", VB), n_statements: outS.length, n_claims: outC.length, narrative: outS.filter((s) => s.group === "narrative").length, findings: outS.filter((s) => s.group === "findings").length },
  repeat_run_difference: diff, missing_in_run1: missing, usd: Number(usd.toFixed(3)) };
writeFileSync(join(dir, "agreement.json"), JSON.stringify(result, null, 1) + "\n");
console.log(kase, JSON.stringify({ n: result.counts.n_statements, A: result.counts.statements, B: result.counts.claims, diff, missing, usd: result.usd }));
