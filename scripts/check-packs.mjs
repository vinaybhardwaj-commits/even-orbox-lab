#!/usr/bin/env node
// Loads every pack through readCase and checks the 1.2 contract.
// Run from the repo root: node scripts/check-packs.mjs
// Env: ORBOX_PRIVATE_CASES_DIR (default ~/eta-data/orbox-private-cases).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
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
// Private packs plus the monitor-only test pack (when present), linked into one temporary folder.
const MONITOR_SRC = join(homedir(), "eta-data/ot3-casepack/test-monitor-20261110");
const privateBase = process.env.ORBOX_PRIVATE_CASES_DIR;
const linked = mkdtempSync(join(tmpdir(), "orbox-check-private-"));
for (const name of existsSync(privateBase) ? readdirSync(privateBase) : []) symlinkSync(join(privateBase, name), join(linked, name));
if (existsSync(MONITOR_SRC)) symlinkSync(MONITOR_SRC, join(linked, "test-monitor-20261110"));
process.env.ORBOX_PRIVATE_CASES_DIR = linked;

const { readCase, listCases, parsePhysio } = require(join(build, "read-case.js"));
const { extractiveAnswer, GENERIC_QUESTIONS } = require(join(build, "assistant.js"));
const { latestVital, latestArterial, tracePath } = require(join(build, "physio.js"));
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
if (existsSync(MONITOR_SRC)) packs.monitor = await readCase("test-monitor-20261110");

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
const xy = (t, v) => [t, v];
const starts = (d) => (d.match(/M/g) ?? []).length;
const lines = (d) => (d.match(/L/g) ?? []).length;
check("O1 trace: lifts only across a local gap > max(30 s, 3x median of the 5 spacings before)", () => {
  const rows = [];
  for (let t = 0; t <= 50000; t += 1000) rows.push(sample(t, { hr: 70 }));
  for (let t = 150000; t <= 200000; t += 1000) rows.push(sample(t, { hr: 71 }));
  const d = tracePath(rows, "hr", xy);
  assert.equal(starts(d), 2, "one M per side of the 100 s hole");
  assert.equal(lines(d), rows.length - 2);
  const nearly = [...rows.slice(0, 51), ...rows.slice(51).map((r) => ({ ...r, t: r.t - 70000 }))]; // 29 s hole
  assert.equal(starts(tracePath(nearly, "hr", xy)), 1, "a gap under 30 s is not a gap");
});
check("O1 trace: mixed cadence (1 s rows then 10 s rows) stays one continuous line", () => {
  const rows = [];
  for (let t = 0; t < 120000; t += 1000) rows.push(sample(t, { hr: 80 }));
  for (let t = 120000; t <= 600000; t += 10000) rows.push(sample(t, { hr: 90 }));
  const d = tracePath(rows, "hr", xy);
  assert.equal(starts(d), 1, d.slice(0, 60));
  assert.equal(lines(d), rows.length - 1);
});
check("O1 trace: an isolated valid sample is a dot; a cuff-only row does not lift the other pens", () => {
  const rows = [];
  for (let t = 0; t <= 10000; t += 1000) rows.push(sample(t, { hr: 70 }));
  rows.push(sample(100000, { hr: 75 }));
  for (let t = 300000; t <= 310000; t += 1000) rows.push(sample(t, { hr: 70 }));
  const d = tracePath(rows, "hr", xy);
  assert.equal(starts(d), 3, d);
  assert.ok(/M100000\.0,75\.0h0/.test(d), `lone sample is a dot: ${d}`);
  const cuff = [];
  for (let t = 0; t <= 60000; t += 5000) cuff.push(sample(t, t === 30000 ? { nibp_sys: 120, nibp_dia: 80 } : { hr: 70, spo2: 97 }));
  assert.equal(starts(tracePath(cuff, "hr", xy)), 1, "cuff-only row between close neighbours");
  assert.equal(starts(tracePath(cuff, "spo2", xy)), 1);
  const single = tracePath([sample(5000, { hr: 70 })], "hr", xy);
  assert.ok(/h0/.test(single));
});
check("O1 real packs: monitor and open traces lift only at real holes", () => {
  for (const key of ["lap", "open", "trackA", "monitor"]) {
    const rows = packs[key]?.physio ?? [];
    if (rows.length < 3) continue;
    const d = tracePath(rows, "hr", xy);
    const valid = rows.filter((r) => r.hr !== null);
    if (!valid.length) continue;
    const bigGaps = valid.slice(1).filter((r, i) => r.t - valid[i].t > 120000).length;
    assert.ok(starts(d) >= bigGaps + 1, `${key} ${starts(d)} runs for ${bigGaps} big gaps`);
    assert.ok(starts(d) <= valid.length, key);
  }
});
check("F3 caption model line: never names a placeholder, unnamed model stated", () => {
  assert.equal(captionModelLine("Gemini 3.8 Flash"), "Captions · Gemini 3.8 Flash");
  for (const value of [null, undefined, "  ", "placeholder-demo", "Placeholder-Demo", "placeholder"]) {
    assert.equal(captionModelLine(value), null, String(value));
  }
  for (const key of ["lap", "open"]) assert.ok(!/placeholder/i.test(packs[key].captions?.model ?? ""), key);
});
check("F3 source: captions need film at the playhead", () => {
  const source = readFileSync(join(root, "src/components/or-box.tsx"), "utf8");
  assert.ok(/captionsAvailable = [^;]*playableFilmAt\(pack, playhead, failedUrl\) !== null/.test(source));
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
check("F5 status labels are absent from the UI source; manifest.flag stays in data", () => {
  const source = readFileSync(join(root, "src/components/or-box.tsx"), "utf8") + readFileSync(join(root, "src/lib/captions.ts"), "utf8");
  for (const text of ["SIMULATED", "PSEUDONYMIZED", "REAL CASE", "REAL FILM", "CASE PACKAGE", "NO FILM IN THIS DROP", "not run on this film", "not verified by a surgeon", "Film read by", "Chat is not part of the chart", "Answers only from this case record"]) {
    assert.ok(!source.includes(text), text);
  }
  assert.ok(!/function Banner\b|<Banner\b/.test(source));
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
check("O3 empty or whitespace text_en counts as absent: assistant uses the original", () => {
  const base = packs.tkr;
  const mk = (text_en) => ({ ...base, events: [], clips: [], timeline: [], watchlist: [], handoff: { summary: "", actions: [] }, meta: { ...base.meta, medications: [] },
    transcript: [{ id: "e1", t_rel_ms: 60000, role: "speaker_0", text: "original wound line", text_en, flags: [] }] });
  for (const empty of ["", "   ", "\n"]) {
    const a = extractiveAnswer("original wound line", mk(empty));
    assert.ok(a.answer.includes("original wound line"), JSON.stringify(empty));
    assert.ok(a.citations[0].label.includes("original wound line"), JSON.stringify(empty));
  }
  const source = readFileSync(join(root, "src/components/or-box.tsx"), "utf8");
  assert.ok(!/\.text_en \?\? /.test(source) && !/\.text_en \?\? /.test(readFileSync(join(root, "src/lib/assistant.ts"), "utf8")));
});
check("O4 hidden-flag dot title names no camera", () => {
  const source = readFileSync(join(root, "src/components/or-box.tsx"), "utf8");
  assert.ok(source.includes('data-flag="hidden"') && source.includes('title="Capture note"'));
  assert.ok(!/Capture note: /.test(source));
});
check("O2 source: a clip that failed to load is no film", () => {
  const source = readFileSync(join(root, "src/components/or-box.tsx"), "utf8");
  assert.ok(/playableFilmAt\(pack, playhead, failedUrl\)/.test(source) && /film\.url !== failedUrl/.test(source));
});

// ---- generic Night questions answered from pack data
const MISS = "Not in this record.";
const rich = {
  ...packs.tkr,
  meta: { ...packs.tkr.meta, drain: "Not in this pack", medications: [] },
  events: [
    { id: "p1", t_start: 1000, t_end: 2000, kind: "process", label: "Surgical Time Out", note: "Time out recorded." },
    { id: "d1", t_start: 3000, t_end: 4000, kind: "device", label: "Monitor alarm", note: "Alarm sounded on the monitor." },
    { id: "g1", t_start: 5000, t_end: 6000, kind: "capture_gap", label: "Capture gap", note: "Capture gap of 40 s." },
  ],
  clips: [], timeline: [], watchlist: [], handoff: { summary: "", actions: [] },
  transcript: [
    { id: "x1", t_rel_ms: 7000, role: "speaker_0", text: "रक्त", text_en: "blood loss is about two hundred", flags: [] },
    { id: "x2", t_rel_ms: 8000, role: "speaker_1", text: "put the drain in now", flags: [] },
    { id: "x3", t_rel_ms: 9000, role: "speaker_1", text: "give the antibiotic dose", flags: [] },
  ],
};
check("generic Night questions: each answered with citations from a synthetic pack", () => {
  assert.equal(GENERIC_QUESTIONS.length, 6);
  const ids = {};
  for (const q of GENERIC_QUESTIONS) {
    const a = extractiveAnswer(q, rich);
    assert.notEqual(a.answer, MISS, q);
    assert.ok(a.citations.length > 0, q);
    ids[q] = a.citations.map((c) => c.artefact_id);
  }
  assert.deepEqual(ids["Was a Time Out done?"], ["p1"]);
  assert.deepEqual(ids["Any alarms?"], ["d1"]);
  assert.deepEqual(ids["Any capture gaps?"], ["g1"]);
  assert.deepEqual(ids["What was said about blood loss?"], ["x1"]);
  assert.deepEqual(ids["What was said about the drain?"], ["x2"]);
  assert.deepEqual(ids["What antibiotics were mentioned?"], ["x3"]);
  const bare = { ...rich, events: [], transcript: [] };
  for (const q of GENERIC_QUESTIONS) assert.deepEqual([extractiveAnswer(q, bare).answer, extractiveAnswer(q, bare).citations.length], [MISS, 0], q);
});
for (const key of ["tkr", "monitor"]) {
  check(`generic Night questions on the ${key} pack: an answer with citations or the exact miss`, () => {
    if (!packs[key]) { console.log("  (monitor pack not on this machine; skipped)"); return; }
    for (const q of GENERIC_QUESTIONS) {
      const a = extractiveAnswer(q, packs[key]);
      assert.ok(a.answer === MISS ? a.citations.length === 0 : a.answer.length > 0 && a.citations.length > 0, `${key}: ${q}`);
    }
  });
}

console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks passed");
process.exit(failures ? 1 : 0);
