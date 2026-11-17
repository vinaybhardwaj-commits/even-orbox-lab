#!/usr/bin/env node
// Round 2 step 1: standard step lists by Claude Opus through the pool. Input of each call: the operation name only.
// Each step gets a `category` from a FIXED enum written in the prompt (rule for "shared" steps, set before any film run):
// shared = port_entry | inspection | haemostasis | wash | port_removal. All other steps are category `other`.
import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { R2, llm, OPUS, parseJson } from "./notepilot2-lib.mjs";
const OPS = { // operation names of survey.tsv (recorded_operation) and the decoy operation of the same access
  C118: ["LAPROSCOPIC BILATERAL INGUINAL HERNIOPLASTY", "hernia"], C104: ["TAPP FOR RIGHT INGUINAL REGION", "hernia"],
  C121: ["LAPROSCOPIC HYSTERECTOMY", "gynae"], C224: ["Total Laparoscopic Hysterectomy + Bilateral Salphingo-oopherectomy", "gynae"],
};
const DECOY = { hernia: "Laparoscopic cholecystectomy", gynae: "Laparoscopic appendicectomy" };
const sys = [
  "You are an experienced laparoscopic surgeon writing the standard step list of one operation, for people who will compare it with film from the laparoscope.",
  "Write 8 to 20 steps in the usual order. For each step give: id (S1, S2, ... in order), name (short), shows (what the camera shows: structures, instruments, the visible end state), confusable (what it can be confused with: other steps or other acts that look alike on camera), and category.",
  "category must be exactly one of: port_entry (placing ports, gas entry, first view in), inspection (survey of the abdomen or pelvis, before or after the main work), haemostasis (checking and stopping bleeding), wash (irrigation and suction of fluid), port_removal (removing ports, release of gas, closure at the ports), other (everything else). Use `other` for every step that belongs to this operation only.",
  "Output JSON only: {\"operation\":\"<name given>\",\"steps\":[{\"id\":\"S1\",\"name\":\"...\",\"shows\":\"...\",\"confusable\":\"...\",\"category\":\"...\"}]}.",
].join("\n");
mkdirSync(join(R2, "steplists"), { recursive: true });
const jobs = [...Object.entries(OPS).map(([c, [op]]) => ({ file: `${c}.json`, op, tag: `steplist-${c}` })), ...Object.entries(DECOY).map(([f, op]) => ({ file: `decoy-${f}.json`, op, tag: `steplist-decoy-${f}` }))];
await Promise.all(jobs.map(async (j) => {
  for (let a = 0; a < 3; a++) {
    const r = await llm({ model: OPUS, system: sys, user: `Operation: ${j.op}`, maxTokens: 6000, tag: j.tag });
    const o = parseJson(r.text);
    if (o?.steps?.length >= 8) { writeFileSync(join(R2, "steplists", j.file), JSON.stringify({ operation: j.op, served: r.served, usd: r.usd, steps: o.steps }, null, 1) + "\n"); console.log(j.file, o.steps.length, "steps", r.served, r.usd.toFixed(3)); return; }
  }
  throw new Error("no valid list: " + j.file);
}));
