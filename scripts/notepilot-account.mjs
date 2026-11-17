#!/usr/bin/env node
// Note pilot step 1c: merge one case's captions into a film account (claims). Input: the captions of the reader and nothing else
// (no note, no record fields, not even the operation name). One Sonnet call per case. This file never reads notes.json.
// Usage: node notepilot-account.mjs <case>
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NP, parseJson, sonnet } from "./notepilot-lib.mjs";
const kase = process.argv[2];
const dir = join(NP, kase);
const track = JSON.parse(readFileSync(join(dir, "read/captions.json"), "utf8"));
const caps = [];
for (const clip of track.clips) {
  const m = /^p(\d+)_s(\d+)_t(\d+)$/.exec(clip.id); if (!m) throw new Error("clip id " + clip.id);
  const part = Number(m[1]), t0 = Number(m[3]);
  for (const c of clip.captions) caps.push({ part, t_from: t0 + c.t_start_s, t_to: t0 + c.t_end_s, text: c.text });
}
caps.sort((a, b) => a.part - b.part || a.t_from - b.t_from);
caps.forEach((c, i) => { c.id = "c" + (i + 1); });
const fmt = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(Math.round(s % 60)).padStart(2, "0")}`;
const system = [
  "You write a factual account of a surgical film from timed captions written by a picture reader. You have only the captions: no note, no record, no operation name.",
  "Merge neighbouring captions into claims. A claim is one statement of what the film shows. Kinds: step (an act of the operation), instrument (an instrument or device named as in use or placed), finding (an anatomical or pathological finding seen), event (bleeding, camera out of the body, smoke, view lost, change of scope).",
  "Rules: use only what the captions say; do not add organs, names of operations, diagnoses or steps the captions do not state; keep the captions' uncertainty (say 'uncertain' where they do). Keep wording plain. One claim covers at most about 3 minutes. Cover the whole film; do not drop findings or events.",
  "Output JSON only: {\"claims\":[{\"t_from\":<seconds>,\"t_to\":<seconds>,\"part\":<part number>,\"kind\":\"step|instrument|finding|event\",\"text\":\"...\",\"caption_ids\":[\"c1\",...]}]}. Times are seconds inside the part file, copied from the captions. A claim must not span two parts.",
].join("\n");
// blocks of about 120 captions (a call that merges a whole case did not answer within 25 minutes); never split inside a part's block boundary
const BLOCK = 120, blocks = [];
for (let i = 0; i < caps.length; i += BLOCK) blocks.push(caps.slice(i, i + BLOCK));
const rawClaims = []; let usd = 0, served = null;
for (let b = 0; b < blocks.length; b++) {
  const user = "Captions (id, part, time in part file, text):\n" + blocks[b].map((c) => `${c.id} | part ${c.part} | ${fmt(c.t_from)}-${fmt(c.t_to)} (${c.t_from}-${c.t_to}s) | ${c.text}`).join("\n");
  let j = null;
  for (let attempt = 0; attempt < 2 && !j?.claims; attempt++) {
    const r = await sonnet({ system, user, maxTokens: 6000, tag: `account-${kase}-b${b + 1}` });
    usd += r.usd; served = r.served ?? served; j = parseJson(r.text);
    if (!j?.claims) writeFileSync(join(dir, `account.raw-b${b + 1}.txt`), r.text);
  }
  if (!j?.claims) { console.error(`block ${b + 1} reply not JSON twice; raw kept`); process.exit(5); }
  rawClaims.push(...j.claims);
  console.log(`block ${b + 1}/${blocks.length}: ${j.claims.length} claims`);
}
const j = { claims: rawClaims };
const r = { usd, served };
const byId = new Map(caps.map((c) => [c.id, c]));
const claims = j.claims.map((c, i) => {
  const ids = (c.caption_ids ?? []).filter((x) => byId.has(x));
  const w = ids.map((x) => byId.get(x));
  return { claim_id: `${kase}-A${i + 1}`, part: c.part ?? w[0]?.part ?? null, t_from: c.t_from, t_to: c.t_to, kind: ["step", "instrument", "finding", "event"].includes(c.kind) ? c.kind : "event",
    text: String(c.text), caption_ids: ids, caption_windows: w.map((x) => [x.part, x.t_from, x.t_to]) };
}).sort((a, b) => a.part - b.part || a.t_from - b.t_from);
claims.forEach((c, i) => { c.claim_id = `${kase}-A${i + 1}`; });
writeFileSync(join(dir, "account.json"), JSON.stringify({ case: kase, model: r.served ?? "claude-sonnet-5-5", captions: caps, claims }, null, 1) + "\n");
writeFileSync(join(dir, "account.md"), `# Film account ${kase}\n\n` + claims.map((c) => `- [part ${c.part}, ${fmt(c.t_from)}-${fmt(c.t_to)}] (${c.kind}) ${c.text}  {${c.claim_id}}`).join("\n") + "\n");
console.log(`${kase}: ${caps.length} captions, ${claims.length} claims, USD ${r.usd.toFixed(3)}, served by ${r.served}`);
