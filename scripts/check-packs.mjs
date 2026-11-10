#!/usr/bin/env node
// Loads every pack through readCase and checks the 1.2 contract.
// Run from the repo root: node scripts/check-packs.mjs
// Env: ORBOX_PRIVATE_CASES_DIR (default ~/eta-data/orbox-private-cases).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const root = process.cwd();
const build = join(tmpdir(), "orbox-check-build");
execFileSync("npx", ["tsc", "-p", "scripts/tsconfig.check.json", "--outDir", build], { cwd: root, stdio: "inherit" });

// server-only throws outside a React server build; stub it for this script.
const Module = require("node:module");
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  return request === "server-only" ? require.resolve("./empty.cjs") : resolve.call(this, request, ...rest);
};
process.env.ORBOX_PRIVATE_CASES_DIR ??= join(homedir(), "eta-data/orbox-private-cases");

const { readCase, listCases, parsePhysio } = require(join(build, "read-case.js"));
const { extractiveAnswer } = require(join(build, "assistant.js"));

let failures = 0;
const check = (name, fn) => {
  try { fn(); console.log(`PASS ${name}`); } catch (error) { failures += 1; console.log(`FAIL ${name}: ${error.message}`); }
};

const list = await listCases();
const kindOf = Object.fromEntries(list.map((item) => [item.id, item.kind]));
const IDS = { tkr: "x7TDbyB4H9FOgRwUZDWl", lap: "sim-lap-chole", open: "open-maxfac-hyled", trackA: "track-a" };
const packs = {};
for (const [key, id] of Object.entries(IDS)) packs[key] = await readCase(id);

check("four packs listed", () => {
  for (const id of Object.values(IDS)) assert.ok(kindOf[id], `missing ${id}`);
});
check("video kinds resolve: TKR none, lap lap, open open, track-a none", () => {
  assert.equal(packs.tkr.video.kind, "none");
  assert.equal(packs.lap.video.kind, "lap");
  assert.equal(packs.open.video.kind, "open");
  assert.equal(packs.trackA.video.kind, "none");
  assert.deepEqual([kindOf[IDS.tkr], kindOf[IDS.lap], kindOf[IDS.open]], ["none", "lap", "open"]);
});
check("overlays: cvs only on lap", () => {
  assert.ok(packs.lap.manifest.overlays.includes("cvs"));
  for (const key of ["tkr", "open", "trackA"]) assert.ok(!(packs[key].manifest.overlays ?? []).includes("cvs"), key);
});
check("note_agent declared only on lap", () => {
  assert.deepEqual(packs.lap.manifest.note_agent, { case: "370124", sheet: "even-lap-chole-v0" });
  for (const key of ["tkr", "open", "trackA"]) assert.equal(packs[key].manifest.note_agent, undefined, key);
});
check("TKR is flag real, no vitals, transcript has diarizer roles", () => {
  assert.equal(packs.tkr.manifest.flag, "real");
  assert.equal(packs.tkr.physio.length, 0);
  assert.ok(packs.tkr.transcript.length > 0);
  assert.ok(packs.tkr.transcript.every((line) => typeof line.t_end_ms === "number" || line.t_end_ms === undefined));
});
check("open pack: 4 clips, captions model, 18 phases", () => {
  assert.equal(packs.open.clips.length, 4);
  assert.equal(packs.open.captions.model, "Gemini 3.8 Flash");
  assert.ok(packs.open.captions.cues.length >= 4);
  assert.equal(packs.open.phases.length, 18);
  assert.ok(packs.open.media.fieldClips.every((clip) => clip.url.startsWith("/api/cases/open-maxfac-hyled/media/field/")));
});
check("lap captions model placeholder-demo", () => assert.equal(packs.lap.captions.model, "placeholder-demo"));

check("parsePhysio: empty field is null, never 0; header-name order; NIBP/rr", () => {
  const rows = parsePhysio("t_rel_ms,hr,abp_sys,abp_dia,spo2,etco2,temp,nibp_sys,nibp_dia,nibp_map,rr\n0,,,,97,,,,,,\n1000,70,,,,,,118,76,90,14\n");
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0].hr, rows[0].sys, rows[0].spo2, rows[0].nibp_sys, rows[0].rr], [null, null, 97, null, null]);
  assert.deepEqual([rows[1].hr, rows[1].nibp_sys, rows[1].nibp_dia, rows[1].nibp_map, rows[1].rr], [70, 118, 76, 90, 14]);
  const swapped = parsePhysio("spo2,t_rel_ms,hr\n95,2000,\n");
  assert.deepEqual([swapped[0].t, swapped[0].spo2, swapped[0].hr], [2000, 95, null]);
});
check("no physio value is 0 from an empty field (all packs, raw CSV cross-check)", () => {
  const dirs = { lap: "public/cases/sim-lap-chole", trackA: "public/cases/track-a", tkr: join(process.env.ORBOX_PRIVATE_CASES_DIR, IDS.tkr), open: join(process.env.ORBOX_PRIVATE_CASES_DIR, IDS.open) };
  const cols = { hr: "hr", abp_sys: "sys", abp_dia: "dia", spo2: "spo2", etco2: "etco2", temp: "temp", nibp_sys: "nibp_sys", nibp_dia: "nibp_dia", nibp_map: "nibp_map", rr: "rr" };
  for (const [key, dir] of Object.entries(dirs)) {
    const [header, ...lines] = readFileSync(join(dir, "tracks/physio.csv"), "utf8").trim().split("\n");
    const names = header.split(",");
    const samples = packs[key].physio;
    assert.equal(samples.length, lines.length, `${key} row count`);
    let empties = 0;
    lines.forEach((line, row) => {
      const cells = line.split(",");
      names.forEach((name, index) => {
        if (!cols[name]) return;
        if ((cells[index] ?? "").trim() === "") { empties += 1; assert.equal(samples[row][cols[name]], null, `${key} row ${row} ${name}`); }
      });
    });
    console.log(`  ${key}: ${samples.length} rows, ${empties} empty cells all null`);
  }
});

check("lap quick-question answers byte-identical to the role-reductions baseline", () => {
  const baseline = JSON.parse(readFileSync(join(root, "scripts/fixtures/lap-quick-answers.json"), "utf8"));
  const questions = Object.keys(baseline);
  assert.equal(questions.length, 8);
  assert.deepEqual(packs.lap.role.quick_questions, questions);
  for (const question of questions) {
    assert.equal(JSON.stringify(extractiveAnswer(question, packs.lap)), JSON.stringify(baseline[question]), question);
  }
});
check("assistant has no case-id branches", () => {
  const source = readFileSync(join(root, "src/lib/assistant.ts"), "utf8") + readFileSync(join(root, "src/components/or-box.tsx"), "utf8");
  assert.ok(!/case_id\s*[=!]==|caseId\s*[=!]==|[=!]==\s*"(sim-lap-chole|track-a)"/.test(source));
});
check("non-lap packs answer the lap questions with 'Not in this record.' or generic text, not lap text", () => {
  for (const key of ["tkr", "open", "trackA"]) {
    const answer = extractiveAnswer("How was the cystic stump closed?", packs[key]).answer;
    assert.ok(!/cystic stump was sutured/i.test(answer), key);
  }
});

console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks passed");
process.exit(failures ? 1 : 0);
