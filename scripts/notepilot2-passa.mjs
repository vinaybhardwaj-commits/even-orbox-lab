#!/usr/bin/env node
// Round 2 pass A (text only): Claude Sonnet maps each claim of the round 1 account.json to a step id (true list) or `none` or `cannot tell`,
// from the claim text and the step list only. Reads account.json and steplists/<case>.json. No note file is opened.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NP, R2, sonnet, parseJson, pool } from "./notepilot2-lib.mjs";
const kase = process.argv[2];
const L = JSON.parse(readFileSync(join(R2, "steplists", `${kase}.json`), "utf8"));
const claims = JSON.parse(readFileSync(join(NP, kase, "account.json"), "utf8")).claims;
const stepText = L.steps.map((s) => `${s.id}. ${s.name}: ${s.shows}`).join("\n");
const system = [
  "You map claims from a film account to the steps of a standard step list. Use only the claim text and the step list.",
  "For each claim give `step_id` (S<n>) if the claim states an act or view that belongs to that step, `none` if it belongs to no step of the list, `cannot tell` if the claim is too generic or ambiguous to place (for example a bare view of tissue, or an instrument without an act). Do not guess: `none` and `cannot tell` are correct answers.",
  "Output JSON only: {\"maps\":[{\"id\":\"<claim id>\",\"step_id\":\"S<n>|none|cannot tell\"}]} one entry per claim, in order.",
].join("\n");
const blocks = []; for (let i = 0; i < claims.length; i += 60) blocks.push(claims.slice(i, i + 60));
const res = await pool(blocks, 3, async (b, k) => {
  for (let a = 0; a < 3; a++) { const r = await sonnet({ system, user: `OPERATION: ${L.operation}\nSTEP LIST\n${stepText}\n\nCLAIMS\n${b.map((c) => `${c.claim_id} | ${c.kind} | ${c.text}`).join("\n")}`, maxTokens: 6000, tag: `passA-${kase}` }); const j = parseJson(r.text); if (j?.maps) return j.maps; }
  throw new Error("pass A not JSON " + kase + " block " + k);
});
const m = new Map(res.flat().map((x) => [x.id, x.step_id]));
const ids = new Set(L.steps.map((s) => s.id));
const out = claims.map((c) => { const v = m.get(c.claim_id); return { claim_id: c.claim_id, part: c.part, t_from: c.t_from, t_to: c.t_to, step_id: ids.has(v) ? v : v === "none" ? "none" : "cannot tell", missing: !m.has(c.claim_id) }; });
writeFileSync(join(R2, kase, "passA.json"), JSON.stringify(out, null, 1) + "\n");
const n = out.length, c = (f) => out.filter(f).length;
console.log(kase, "claims", n, "step", c((x) => ids.has(x.step_id)), "none", c((x) => x.step_id === "none"), "cannot tell", c((x) => x.step_id === "cannot tell"), "missing", c((x) => x.missing));
