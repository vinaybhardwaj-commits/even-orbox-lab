#!/usr/bin/env node
// Round 3 G1 step 1: Claude Opus (pool) writes 1-3 yes/no landmark questions for every non-shared (category `other`) step of each list.
// Input to Opus: the step list only (id, name, what the camera shows, confusable), NO operation name. Output must not name the operation or the step.
import { writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { R2, R3, OPUS, llm, parseJson, rj, spent } from "./notepilot3-lib.mjs";
mkdirSync(join(R3, "questions"), { recursive: true });
const system = [
  "You write visual landmark questions for a reader of laparoscopic still frames.",
  "You get a list of surgical steps; for each step marked TARGET, write 1 to 3 yes/no questions about things that are VISIBLE in the picture when that step is under way: a structure, an instrument or device, or an end state. Choose landmarks that separate the target step from the other steps on the list, and from the steps it can be confused with. A step is named only if all its questions are answered yes, so each question must be true for most of the step's duration and not true of every step.",
  "Rules: each question is answerable from the picture alone; it must not name the operation, the step, or the disease; it must not use words such as 'step', 'phase', 'stage', 'operation', 'procedure'. Examples of the form: \"Is a flat synthetic mesh sheet visible?\", \"Are metal clips on a tubular structure visible?\".",
  "Output JSON only: {\"steps\":[{\"id\":\"S<n>\",\"questions\":[\"...\"]}]} with one entry per TARGET step.",
].join("\n");
const jobs = [["C118", "C118.json"], ["C104", "C104.json"], ["C121", "C121.json"], ["C224", "C224.json"], ["decoy-hernia", "decoy-hernia.json"], ["decoy-gynae", "decoy-gynae.json"]];
for (const [k, f] of jobs) {
  const o = join(R3, "questions", `${k}.json`); if (existsSync(o)) continue;
  const L = rj(join(R2, "steplists", f));
  const user = "STEP LIST\n" + L.steps.map((s) => `${s.id}${s.category === "other" ? " [TARGET]" : ""}. ${s.name}\n   Camera shows: ${s.shows}\n   Can be confused with: ${s.confusable}`).join("\n");
  const r = await llm({ system, user, maxTokens: 6000, tag: `questions-${k}`, model: OPUS });
  const j = parseJson(r.text); if (!j) throw new Error("unparsed " + k);
  const targets = L.steps.filter((s) => s.category === "other").map((s) => s.id);
  const got = new Map(j.steps.map((s) => [s.id, s.questions]));
  const missing = targets.filter((t) => !got.get(t)?.length);
  writeFileSync(o, JSON.stringify({ list: k, served: r.served, usd: r.usd, missing, steps: targets.filter((t) => got.get(t)).map((t) => ({ id: t, name: L.steps.find((s) => s.id === t).name, questions: got.get(t).slice(0, 3) })) }, null, 1) + "\n");
  console.log(k, "ok", targets.length, "targets, missing", missing.length, "served", r.served, "spend", spent().toFixed(2));
}
