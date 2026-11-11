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
const { latestVital, latestArterial, gapLimitMs, tracePath } = require(join(build, "physio.js"));
const { captionModelLine } = require(join(build, "captions.js"));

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
check("lap captions model matches its own source field (Gemini 3.8 Flash)", () => {
  assert.equal(packs.lap.captions.model, "Gemini 3.8 Flash");
  assert.equal(packs.lap.captions.source, "gemini-3.8-flash");
});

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

// ---- fix1 checks
const sample = (t, over = {}) => ({ t, hr: null, sys: null, dia: null, spo2: null, etco2: null, temp: null, nibp_sys: null, nibp_dia: null, nibp_map: null, rr: null, ...over });
const MIN = 60000;
check("F1 continuous vitals: never from the future, nothing older than 30 s", () => {
  // rows every 5 s to 15:00, then a hole, then rows again from 35:00
  const rows = [];
  for (let t = 0; t <= 15 * MIN; t += 5000) rows.push(sample(t, { hr: 70, spo2: 98, etco2: 35, sys: 110, dia: 70 }));
  for (let t = 35 * MIN; t <= 36 * MIN; t += 5000) rows.push(sample(t, { hr: 72, spo2: 97, etco2: 34, sys: 112, dia: 72 }));
  for (const key of ["hr", "spo2", "etco2"]) {
    assert.equal(latestVital(rows, 25 * MIN, key), null, `${key} mid-hole`);
    assert.equal(latestVital(rows, 35 * MIN - 1000, key), null, `${key} just before resume must not read the future`);
    assert.notEqual(latestVital(rows, 15 * MIN + 20000, key), null, `${key} 20 s after last sample`);
    assert.equal(latestVital(rows, 15 * MIN + 31000, key), null, `${key} 31 s after last sample`);
  }
  assert.equal(latestVital(rows, 35 * MIN, "hr"), 72);
  assert.equal(latestVital(rows, 35 * MIN + 2000, "hr"), 72);
  assert.equal(latestArterial(rows, 25 * MIN), null);
  assert.deepEqual(latestArterial(rows, 35 * MIN + 1000), { sys: 112, dia: 72 });
  assert.equal(latestVital([sample(10000, { hr: 80 })], 5000, "hr"), null, "only a future sample exists");
  assert.equal(latestVital([sample(0, { hr: 0 })], 1000, "hr"), 0, "a real 0 stays 0");
});
check("F1 NIBP rule unchanged: still last cuff within 20 min (source rule intact)", () => {
  const source = readFileSync(join(root, "src/components/or-box.tsx"), "utf8");
  assert.ok(/20 \* 60000/.test(source) && /lastNibp/.test(source));
  assert.ok(!/sampleAt/.test(source), "nearest-sample lookup must be gone");
});
check("F2 trace lifts the pen across gaps > 3x median spacing and at nulls", () => {
  const rows = [];
  for (let t = 0; t <= 50000; t += 1000) rows.push(sample(t, { hr: 70 }));
  for (let t = 150000; t <= 200000; t += 1000) rows.push(sample(t, { hr: 71 }));
  assert.equal(gapLimitMs(rows), 3000);
  const d = tracePath(rows, "hr", gapLimitMs(rows), (t, v) => [t, v]);
  assert.equal((d.match(/M/g) ?? []).length, 2, "one M per side of the hole");
  assert.equal((d.match(/L/g) ?? []).length, rows.length - 2);
  const withNull = rows.map((r, i) => (i === 10 ? { ...r, hr: null } : r));
  assert.equal((tracePath(withNull, "hr", gapLimitMs(withNull), (t, v) => [t, v]).match(/M/g) ?? []).length, 3, "null lifts the pen");
  const small = rows.slice(0, 51).map((r, i) => (i === 25 ? { ...r, t: r.t + 2900 } : r)).sort((a, b) => a.t - b.t);
  assert.equal((tracePath(small, "hr", gapLimitMs(small), (t, v) => [t, v]).match(/M/g) ?? []).length, 1, "a gap under 3x is not a gap");
});
check("F2 real packs: gaps in the continuous trace are lifted", () => {
  for (const key of ["lap", "open", "trackA"]) {
    const rows = packs[key].physio;
    if (rows.length < 3) continue;
    const limit = gapLimitMs(rows);
    const gaps = rows.slice(1).filter((r, i) => r.t - rows[i].t > limit).length;
    const starts = (tracePath(rows, "hr", limit, (t, v) => [t, v]).match(/M/g) ?? []).length;
    assert.ok(starts >= gaps + 1 || rows.every((r) => r.hr === null), `${key} starts ${starts} gaps ${gaps}`);
  }
});
check("F3 caption model line: never names a placeholder, unnamed model stated", () => {
  assert.equal(captionModelLine("Gemini 3.8 Flash"), "Film read by Gemini 3.8 Flash · not verified by a surgeon");
  assert.equal(captionModelLine(null), "Film read by an unnamed model · not verified by a surgeon");
  assert.equal(captionModelLine(undefined), "Film read by an unnamed model · not verified by a surgeon");
  assert.equal(captionModelLine("  "), "Film read by an unnamed model · not verified by a surgeon");
  for (const value of ["placeholder-demo", "Placeholder-Demo", "placeholder"]) {
    const line = captionModelLine(value);
    assert.equal(line, "Placeholder captions · no model read this film");
    assert.ok(!/placeholder-demo/i.test(line));
  }
  for (const key of ["lap", "open"]) assert.ok(!/placeholder/i.test(packs[key].captions?.model ?? ""), key);
});
check("F3 source: captions need film at the playhead", () => {
  const source = readFileSync(join(root, "src/components/or-box.tsx"), "utf8");
  assert.ok(/captionsAvailable = [^;]*filmAt\(pack, playhead\) !== null/.test(source));
  assert.ok(/caption && activeMedia/.test(source));
});
check("F4 lap role.json carries the three role-reductions strings; other packs stay generic", () => {
  const role = packs.lap.role;
  assert.equal(role.night_rail.pac, "ASA 2 · airway, allergies, comorbidities not in pack");
  assert.equal(role.what_changed_subtitle, "Three source-linked changes for receive");
  for (const k of ["airway", "allergies", "comorbidities"]) assert.equal(role.pac[k], "PAC · not in this pack");
  for (const key of ["tkr", "open", "trackA"]) {
    assert.ok(!packs[key].role?.what_changed_subtitle && !packs[key].role?.night_rail?.pac, key);
  }
});
check("F5 banner/film word follow manifest.flag only", () => {
  const source = readFileSync(join(root, "src/components/or-box.tsx"), "utf8");
  assert.ok(!/availability\.mediaField\s*\?/.test(source) && !/flag === "pseudonymized" \|\| pack\.availability/.test(source));
  assert.ok(/"SIMULATED FILM"/.test(source) && /flag === "simulated" \? "SIMULATED"/.test(source));
  assert.deepEqual([packs.lap.manifest.flag, packs.trackA.manifest.flag, packs.tkr.manifest.flag, packs.open.manifest.flag], ["simulated", "pseudonymized", "real", "real"]);
});
check("F9 typecheck script runs typegen first", () => {
  const scripts = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).scripts;
  assert.ok(/^next typegen\s*&&\s*tsc/.test(scripts.typecheck));
});
check("text_en: night citations use it when present, original otherwise", () => {
  const base = packs.tkr;
  const line = { id: "t1", t_rel_ms: 60000, role: "speaker_0", text: "नमस्ते घाव", text_en: "hello wound", flags: [] };
  const plain = { id: "t2", t_rel_ms: 90000, role: "speaker_1", text: "plain english wound" };
  const pack = { ...base, events: [], clips: [], timeline: [], watchlist: [], transcript: [line, plain], handoff: { summary: "", actions: [] }, meta: { ...base.meta, medications: [] } };
  const a = extractiveAnswer("hello wound", pack);
  assert.ok(a.answer.includes("hello wound") && !a.answer.includes("नमस्ते"), a.answer);
  assert.ok(a.citations[0].label.includes("hello wound"), a.citations[0]?.label);
  const b = extractiveAnswer("plain english wound", pack);
  assert.ok(b.answer.includes("plain english wound"));
});

console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks passed");
process.exit(failures ? 1 : 0);
