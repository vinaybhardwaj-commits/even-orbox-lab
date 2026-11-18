#!/usr/bin/env node
// Loads every pack through readCase and checks the 1.2 contract.
// Run from the repo root: node scripts/check-packs.mjs
// Env: ORBOX_PACK_DIRS (colon-separated pack folders; default ORBOX_PRIVATE_CASES_DIR, else ~/eta-data/orbox-private-cases).
// Every pack found is loaded; checks are chosen by what a pack holds (film, ventilator columns, alarm priorities, a note seed),
// never by its id. A pack folder name seen twice is linked once; the later one is linked as <name>.2.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { makeWavePack } from "./fixtures/make-wave-pack.mjs";

const require = createRequire(import.meta.url);
const root = process.cwd();
/** The source of the viewer's screens: or-box.tsx and, since the trace, alarm, ventilator and blended time line moved, src/components/timeline/*.tsx, and since the film player moved, src/components/film/*. */
const uiSource = () => [readFileSync(join(root, "src/components/or-box.tsx"), "utf8"), ...["timeline", "film"].flatMap((dir) => readdirSync(join(root, "src/components", dir)).sort().map((name) => readFileSync(join(root, "src/components", dir, name), "utf8")))].join("\n");
const build = join(tmpdir(), "orbox-check-build");
execFileSync("npx", ["tsc", "-p", "scripts/tsconfig.check.json", "--outDir", build], { cwd: root, stdio: "inherit" });

// server-only throws outside a React server build; stub it for this script.
const Module = require("node:module");
const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  return request === "server-only" ? require.resolve("./empty.cjs") : resolve.call(this, request, ...rest);
};
const packDirs = (process.env.ORBOX_PACK_DIRS ?? process.env.ORBOX_PRIVATE_CASES_DIR ?? join(homedir(), "eta-data/orbox-private-cases")).split(":").filter(Boolean);
// Private packs plus the monitor-only test pack (when present), linked into one temporary folder.
const MONITOR_SRC = join(homedir(), "eta-data/ot3-casepack/test-monitor-20261110");
const linked = mkdtempSync(join(tmpdir(), "orbox-check-private-"));
for (const dir of packDirs) {
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    if (!existsSync(join(dir, name, "manifest.json"))) continue;
    let as = name;
    for (let n = 2; existsSync(join(linked, as)) || (() => { try { return Boolean(readlinkSync(join(linked, as))); } catch { return false; } })(); n += 1) as = `${name}.${n}`;
    symlinkSync(join(dir, name), join(linked, as));
  }
}
if (existsSync(MONITOR_SRC)) symlinkSync(MONITOR_SRC, join(linked, "test-monitor-20261110"));
symlinkSync(join(process.cwd(), "scripts/fixtures/role-pack"), join(linked, "role-fixture"));
makeWavePack(join(linked, "wave-fixture")); // FIXTURE: synthetic contract-1.5 waves, only in this temporary folder
process.env.ORBOX_PRIVATE_CASES_DIR = linked;

const { resolveVideo } = require(join(build, "read-case.js"));
const { readCase, listCases, parsePhysio, parseAlarms, parseInops, parseDeviceStates, alarmLabel, cellNumber, parseMilestones, parseNoteSeed } = require(join(build, "read-case.js"));
const { lastValueWindow, roomClock: roomClockOf0 } = require(join(build, "milestones.js"));
const roomClockOf = (pack, t) => roomClockOf0(pack, t, true);
const { cleanRows: cleanRowsOf } = require(join(build, "vitals.js"));
const { hasVentilator, modeRuns, modeAt, differingPulse, lastRecorded, ventAtEnd, clusterAlarms, alarmCounts, isAlarmEcho } = require(join(build, "vent.js"));
const { extractiveAnswer, GENERIC_QUESTIONS } = require(join(build, "assistant.js"));
const { latestVital, latestArterial, tracePath } = require(join(build, "physio.js"));
const { captionModelLine } = require(join(build, "captions.js"));
const { speechBase } = require(join(build, "speech-base.js"));
const { alarmProse, alarmProseDeep } = require(join(build, "label.js"));
const { readWaveIndex, readWaveChunk } = require(join(build, "waves.js"));
const { orderChannels, defaultChannels } = require(join(build, "wave-types.js"));
const { hasKinds, isClinical, kindWord, topicLabel, speakerLabel, speakerPrefix, nowLine } = require(join(build, "transcript.js"));

let failures = 0;
const check = (name, fn) => {
  try { fn(); console.log(`PASS ${name}`); } catch (error) { failures += 1; console.log(`FAIL ${name}: ${error.message}`); }
};

// R13: an SpO2 is a probe off the finger when its pulse differs from the nearest ECG heart rate within 60 s by more than 30 per minute.
const withProbeRule = (rows) => rows.map((r) => {
  if (r.spo2 === null || r.pulse === null) return r;
  let best = null;
  for (const o of rows) if (o.hr !== null && Math.abs(o.t - r.t) <= 60000 && (best === null || Math.abs(o.t - r.t) < Math.abs(best.t - r.t))) best = o;
  return best && Math.abs(best.hr - r.pulse) > 30 ? { ...r, spo2: null } : r;
});
const list = await listCases();
const kindOf = Object.fromEntries(list.map((item) => [item.id, item.kind]));
// Every pack the folders hold, by folder id. Nothing below names one.
const all = {};
for (const item of list) all[item.id] = await readCase(item.id);
const folderOf = (id) => (list.find((item) => item.id === id)?.private ? join(linked, id) : join(root, "public/cases", id));
const sheetOf = (pack) => pack.manifest.note_agent?.sheet;
// The regression checks below were written for four kinds of pack. Each is found by what it holds:
// tkr = a timeline-only pack with the TKR note sheet; lap = a lap film pack; open = an open film pack with the facial-repair sheet;
// trackA = a public timeline-only pack with no note agent. A check that needs one throws a plain message when it is absent.
const find = (what, pred) => Object.values(all).find(pred) ?? new Proxy({}, { get: () => { throw new Error(`no pack with: ${what}`); } });
const packs = {
  tkr: find("timeline only + note sheet even-tkr-v0", (pack) => pack.video.kind === "none" && sheetOf(pack) === "even-tkr-v0"),
  lap: find("lap film", (pack) => pack.video.kind === "lap"),
  open: find("open film + note sheet even-open-facial-repair-v0", (pack) => pack.video.kind === "open" && sheetOf(pack) === "even-open-facial-repair-v0"),
  trackA: find("public, timeline only, no note agent", (pack) => pack.video.kind === "none" && !pack.manifest.note_agent && list.find((item) => item.id === pack.manifest.case_id)?.private === false),
};
packs.fixture = all["role-fixture"];
if (existsSync(MONITOR_SRC)) packs.monitor = all["test-monitor-20261110"];
const idOf = (pack) => list.find((item) => all[item.id] === pack)?.id;

check("packs listed: every pack found is listed with a label and a video kind", () => {
  assert.ok(list.length >= 4, `only ${list.length} packs`);
  for (const item of list) assert.ok(item.label && ["none", "lap", "open"].includes(item.kind), item.id);
});
check("video kinds resolve from the manifest and the clips", () => {
  assert.equal(packs.tkr.video.kind, "none");
  assert.equal(packs.lap.video.kind, "lap");
  assert.equal(packs.open.video.kind, "open");
  assert.equal(packs.trackA.video.kind, "none");
  assert.deepEqual([kindOf[idOf(packs.tkr)], kindOf[idOf(packs.lap)], kindOf[idOf(packs.open)]], ["none", "lap", "open"]);
});
check("overlays: cvs only on lap", () => {
  assert.ok(packs.lap.manifest.overlays.includes("cvs"));
  for (const key of ["tkr", "open", "trackA"]) assert.ok(!(packs[key].manifest.overlays ?? []).includes("cvs"), key);
});
const SHEET_IDS = { tkr: "even-tkr-v0", open: "even-open-facial-repair-v0" };
const sheetSlots = (file) => JSON.parse(readFileSync(join(root, "lib/note-agent", file), "utf8")).slots;
check("note_agent: lap declares its sheet; track-a none; TKR and open declare theirs exactly when they carry a seed", () => {
  assert.deepEqual(packs.lap.manifest.note_agent, { case: "370124", sheet: "even-lap-chole-v0" });
  assert.equal(packs.lap.noteSeed, null, "lap has no seed");
  assert.equal(packs.trackA.manifest.note_agent, undefined);
  assert.equal(packs.trackA.noteSeed, null);
  for (const key of ["tkr", "open"]) {
    const declared = packs[key].manifest.note_agent;
    assert.equal(Boolean(declared), Boolean(packs[key].noteSeed), `${key}: sheet and seed go together`);
    if (declared) {
      assert.equal(declared.sheet, SHEET_IDS[key]);
      assert.equal(packs[key].noteSeed.sheet, SHEET_IDS[key]);
    }
  }
});
check("new beat sheets: slot lists from the brief plus the slots the required elements need, same schema as the lap sheet; a question only where the sheet says it", () => {
  for (const [file, id, want] of [
    ["tkr-beat-sheet.json", "even-tkr-v0", ["indication_side", "anaesthesia", "antibiotic_txa", "tourniquet", "approach", "findings", "bone_cuts", "implant", "cement", "extra_procedures", "blood_loss", "drain", "closure", "dressing", "complications", "postop_plan", "surgeon_assistants", "postop_diagnosis", "specimens", "counts"]],
    ["open-facial-repair-beat-sheet.json", "even-open-facial-repair-v0", ["indication_wound", "anaesthesia_airway", "antibiotic", "exploration", "debridement_irrigation", "bone_dental", "mucosal_repair", "deep_repair", "skin_closure", "packing_drain", "blood_loss", "complications", "postop_plan", "surgeon_assistants", "procedure_performed", "postop_diagnosis", "specimens", "implants", "counts"]],
  ]) {
    const sheet = JSON.parse(readFileSync(join(root, "lib/note-agent", file), "utf8"));
    assert.equal(sheet.id, id);
    assert.deepEqual(sheet.slots.map((slot) => slot.id), want);
    for (const slot of sheet.slots) {
      assert.ok(slot.label && slot.open_q && Array.isArray(slot.listen) && slot.listen.length, slot.id);
      assert.equal(typeof slot.vlp, "boolean");
      assert.ok(slot.mouth.say === null || (slot.mouth.say.endsWith("?") && slot.mouth.allowed_if !== "never"), `${slot.id}: a question and its allowance go together`);
    }
    assert.ok(Array.isArray(sheet.stt_keyterms) && sheet.policy.max_gap_questions_per_session === 3);
  }
});
check("note seed: a missing or malformed file is no seed; a bad item is dropped; the case still loads", () => {
  assert.equal(parseNoteSeed(null), null);
  for (const bad of ["{", "[]", "null", '{"sheet":1,"items":[]}', '{"sheet":"even-tkr-v0"}', '{"sheet":"even-tkr-v0","items":{}}']) assert.equal(parseNoteSeed(bad), null, bad);
  const seed = parseNoteSeed(JSON.stringify({ sheet: "even-tkr-v0", items: [
    { slot: "drain", text: " No drain. ", source: "ot_note", t_rel_ms: null },
    { slot: "drain", text: "x", source: "generated", t_rel_ms: null },
    { slot: "drain", text: "", source: "heard", t_rel_ms: 1 },
    { slot: "drain", text: "x", source: "film", t_rel_ms: "5" },
    { slot: 3, text: "x", source: "film", t_rel_ms: 5 },
  ] }));
  assert.deepEqual(seed.items, [{ slot: "drain", text: "No drain.", source: "ot_note", t_rel_ms: null }]);
  const fixture = parseNoteSeed(readFileSync(join(root, "scripts/fixtures/note-seed-conflict.json"), "utf8"));
  assert.ok(fixture && fixture.items.length > 8);
});
for (const key of ["tkr", "open"]) {
  if (!packs[key].noteSeed) continue;
  check(`${key} seed: items sit on sheet slots with a cite time where the source is heard or film`, () => {
    const seed = packs[key].noteSeed;
    const file = key === "tkr" ? "tkr-beat-sheet.json" : "open-facial-repair-beat-sheet.json";
    const ids = new Set(sheetSlots(file).map((slot) => slot.id));
    for (const item of seed.items) {
      assert.ok(ids.has(item.slot), item.slot);
      assert.ok(["ot_note", "heard", "film", "monitor", "none"].includes(item.source));
      if (["heard", "film", "monitor"].includes(item.source)) assert.ok(Number.isFinite(item.t_rel_ms) && item.t_rel_ms >= 0 && item.t_rel_ms <= packs[key].manifest.clock.duration_ms, `${item.slot} cite time`);
      assert.ok(!/generated|simulated|unverified/i.test(item.text));
    }
    if (key === "tkr") {
      assert.ok(seed.items.length > 8);
      const values = new Set(seed.items.filter((item) => item.slot === "blood_loss" && item.value).map((item) => item.value.toLowerCase()));
      assert.equal(values.size, 1, "blood loss carries the recorded value only; an expectation is not a value (the two-value reconcile is kept in its fixture, N3)");
      assert.ok(seed.items.some((item) => item.source === "heard") && seed.items.some((item) => item.source === "ot_note"));
    } else {
      assert.ok(seed.items.filter((item) => item.source === "film").length >= 5, "film sentences");
    }
  });
}
check("TKR is flag real, monitor rows and alarms from the device log, transcript has diarizer roles", () => {
  assert.equal(packs.tkr.manifest.flag, "real");
  assert.ok(packs.tkr.physio.length > 1000);
  assert.ok(packs.tkr.alarms.length >= 2);
  assert.ok(packs.tkr.transcript.length > 0);
  assert.ok(packs.tkr.transcript.every((line) => typeof line.t_end_ms === "number" || line.t_end_ms === undefined));
});
check("open pack: 4 clips, captions model, at least 18 phases", () => {
  assert.equal(packs.open.clips.length, 4);
  assert.match(packs.open.captions.model, /\S/, "the open pack names the model that wrote its captions");
  assert.ok(packs.open.captions.cues.length >= 4);
  assert.ok(packs.open.phases.length >= 18, `${packs.open.phases.length} phases`);
  assert.ok(packs.open.media.fieldClips.every((clip) => clip.url.startsWith(`/api/cases/${idOf(packs.open)}/media/field/`)));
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
  const cols = { hr: "hr", abp_sys: "sys", abp_dia: "dia", spo2: "spo2", etco2: "etco2", temp: "temp", nibp_sys: "nibp_sys", nibp_dia: "nibp_dia", nibp_map: "nibp_map", rr: "rr" };
  for (const k of ["pulse", "pi", "fico2", "n2o_et", "vent_mode", "vent_state", "ppeak", "pplat", "pmean", "peep", "vt_insp", "vt_exp", "mv", "ie", "compl", "resist", "fio2", "vent_rate"]) cols[k] = k;
  for (const [key, pack] of Object.entries(all)) {
    if (!existsSync(join(folderOf(key), "tracks/physio.csv"))) continue;
    const [header, ...lines] = readFileSync(join(folderOf(key), "tracks/physio.csv"), "utf8").trim().split("\n");
    const names = header.split(",");
    const samples = pack.physio;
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
  const source = readFileSync(join(root, "src/lib/assistant.ts"), "utf8") + uiSource();
  assert.ok(!/case_id\s*[=!]==|caseId\s*[=!]==|[=!]==\s*"(sim-lap-chole|track-a)"/.test(source));
});
check("non-lap packs answer the lap questions with 'Not in the record.' or generic text, not lap text", () => {
  for (const key of ["tkr", "open", "trackA"]) {
    const answer = extractiveAnswer("How was the cystic stump closed?", packs[key]).answer;
    assert.ok(!/cystic stump was sutured/i.test(answer), key);
  }
});

// ---- fix1 checks
const sample = (t, over = {}) => ({ t, hr: null, sys: null, dia: null, spo2: null, etco2: null, temp: null, nibp_sys: null, nibp_dia: null, nibp_map: null, rr: null, pulse: null, pi: null, fico2: null, n2o_et: null, vent_mode: null, vent_state: null, ppeak: null, pplat: null, pmean: null, peep: null, vt_insp: null, vt_exp: null, mv: null, ie: null, compl: null, resist: null, fio2: null, vent_rate: null, ...over });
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
  const source = uiSource();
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
  const source = uiSource();
  assert.ok(/captionsAvailable = [^;]*playableFilmAt\(pack, playhead, failedUrl\) !== null/.test(source));
  assert.ok(/caption && activeMedia/.test(source));
});
check("F4 lap role.json carries the three role-reductions strings; other packs stay generic", () => {
  const role = packs.lap.role;
  assert.equal(role.night_rail.pac, "ASA 2 · airway, allergies, comorbidities not in pack");
  assert.equal(role.what_changed_subtitle, "Three source-linked changes for receive");
  for (const k of ["airway", "allergies", "comorbidities"]) assert.equal(role.pac[k], "Not in this pack");
  for (const key of ["trackA"]) {
    assert.ok(!packs[key].role?.what_changed_subtitle && !packs[key].role?.night_rail?.pac, key);
  }
});
check("F5 status labels are absent from the UI source; manifest.flag stays in data", () => {
  const source = uiSource() + readFileSync(join(root, "src/lib/captions.ts"), "utf8");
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
  const source = uiSource();
  assert.ok(!/\.text_en \?\? /.test(source) && !/\.text_en \?\? /.test(readFileSync(join(root, "src/lib/assistant.ts"), "utf8")));
});
check("O4 hidden-flag dot title names no camera", () => {
  const source = uiSource();
  assert.ok(source.includes('data-flag="hidden"') && source.includes('title="Note"'));
  assert.ok(!/Capture note/i.test(source));
});
check("O2 source: a clip that failed to load is no film", () => {
  const source = uiSource();
  assert.ok(/playableFilmAt\(pack, playhead, failedUrl\)/.test(source) && /film\.url !== failedUrl/.test(source));
});

// ---- generic Night questions answered from pack data
const MISS = "Not in the record.";
const rich = {
  ...packs.tkr,
  role: null,
  alarms: [],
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
  assert.equal(GENERIC_QUESTIONS.length, 5);
  const ids = {};
  for (const q of GENERIC_QUESTIONS) {
    const a = extractiveAnswer(q, rich);
    assert.notEqual(a.answer, MISS, q);
    assert.ok(a.citations.length > 0, q);
    ids[q] = a.citations.map((c) => c.artefact_id);
  }
  assert.deepEqual(ids["Was a Time Out done?"], ["p1"]);
  assert.deepEqual(ids["Any alarms?"], ["d1"]);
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
      // A pack-authored answer may carry no citation (a fact from the operation note); anything else must.
      const authored = Object.keys(packs[key].role?.answers ?? {}).length > 0;
      assert.ok(a.answer === MISS ? a.citations.length === 0 : a.answer.length > 0 && (authored || a.citations.length > 0), `${key}: ${q}`);
    }
  });
}

// ---- clinical view: A transcript tags, B role data, C monitor rows and alarms, D verdict items
check("A TKR transcript: every line tagged; clinical lines counted; helpers agree", () => {
  const lines = packs.tkr.transcript;
  assert.ok(hasKinds(lines));
  const kinds = new Set(["clinical", "coordination", "teaching", "social", "noise", "untagged"]);
  assert.ok(lines.every((line) => kinds.has(line.kind)), "every line carries a known kind");
  const clinical = lines.filter((line) => line.kind === "clinical");
  assert.ok(clinical.length > 0 && clinical.length < lines.length);
  assert.equal(lines.filter(isClinical).length, clinical.length);
  assert.ok(clinical.every((line) => kindWord(line) === null));
  assert.equal(kindWord({ kind: "social" }), "social");
  assert.equal(kindWord({ kind: "untagged" }), null);
  assert.equal(kindWord({}), null);
  assert.ok(!hasKinds(packs.trackA.transcript ?? []) || packs.trackA.transcript.every((line) => line.kind), "track-a is either untagged or fully tagged");
  assert.equal(topicLabel("positioning_prep"), "positioning prep");
});
check("A packs with no kind field are not tagged", () => {
  assert.equal(hasKinds([{ id: "a" }, { id: "b" }]), false);
  assert.equal(hasKinds([{ id: "a" }, { id: "b", kind: "noise" }]), true);
});
check("B TKR role.json: every section the views draw is present and resolves to events", () => {
  const { role, events } = packs.tkr;
  // orders may be empty or null (the blended pack places none): then the card is simply not drawn
  for (const key of ["orders_placed", "orders_now"]) assert.ok(role[key] == null || Array.isArray(role[key]), key);
  for (const key of ["pacu_watch", "what_changed", "room_record", "quick_questions"]) assert.ok(role[key]?.length > 0, key);
  for (const key of ["what_changed_subtitle", "safety_record"]) assert.ok(role[key], key);
  for (const key of ["pac", "night_rail"]) assert.ok(role[key] == null || typeof role[key] === "object", key); // a pack may hold neither: the card is then not drawn
  const ids = new Set(events.map((item) => item.id));
  for (const row of [...role.what_changed, ...role.room_record]) assert.ok(ids.has(row.event_id), row.event_id);
  for (const id of role.pacu_watch_event_ids ?? []) assert.ok(ids.has(id), id);
  assert.ok(packs.tkr.clips.length > 0 && packs.tkr.clips.every((clip) => !clip.media_filename));
});
check("B open role.json: every section the views draw is present and resolves to events; field clips exist on disk", () => {
  const { role, events } = packs.open;
  // orders may be empty or null (the blended pack places none): then the card is simply not drawn
  for (const key of ["orders_placed", "orders_now"]) assert.ok(role[key] == null || Array.isArray(role[key]), key);
  for (const key of ["pacu_watch", "what_changed", "room_record", "quick_questions"]) assert.ok(role[key]?.length > 0, key);
  for (const key of ["what_changed_subtitle", "safety_record"]) assert.ok(role[key], key);
  for (const key of ["pac", "night_rail"]) assert.ok(role[key] == null || typeof role[key] === "object", key); // a pack may hold neither: the card is then not drawn
  const ids = new Set(events.map((item) => item.id));
  for (const row of [...role.what_changed, ...role.room_record]) assert.ok(ids.has(row.event_id), row.event_id);
  for (const id of role.pacu_watch_event_ids ?? []) assert.ok(ids.has(id), id);
  assert.ok(packs.open.media.fieldClips.length > 0 && packs.open.media.fieldClips.every((clip) => clip.available));
});
check("B pack-authored answers: by question text, by topic, before the generic rules", () => {
  const base = { ...packs.tkr, events: [{ id: "e1", t_start: 1000, t_end: 2000, kind: "process", label: "Step", note: "n" }], clips: [], timeline: [], watchlist: [], alarms: [], transcript: [], handoff: { summary: "", actions: [] },
    role: { answers: { "Why was the case long?": { text: "Two knees.", citations: ["e1"] }, "Another one?": { text: "From elsewhere.", citations: [{ t_start: 5, t_end: 9, artefact_id: "ext-1", label: "elsewhere" }] }, blood_loss: { answer: "About 500 mL.", event_ids: [] } } } };
  const a = extractiveAnswer("why was the case LONG?", base);
  assert.equal(a.answer, "Two knees.");
  assert.deepEqual(a.citations.map((c) => c.artefact_id), ["e1"]);
  const b = extractiveAnswer("Another one?", base);
  assert.deepEqual(b.citations.map((c) => c.artefact_id), ["ext-1"]);
  assert.equal(extractiveAnswer("What was said about blood loss?", base).answer, "About 500 mL.");
  const dangling = { ...base, role: { answers: { "Ghost?": { text: "x", citations: ["nope"] } } } };
  assert.equal(extractiveAnswer("Ghost?", dangling).answer, MISS);
  const tkrOrders = extractiveAnswer("What are the orders for tonight?", packs.tkr);
  assert.ok(/^Orders now: /.test(tkrOrders.answer), tkrOrders.answer);
  const both = extractiveAnswer("How much blood was lost and was a drain placed?", packs.tkr).answer;
  assert.ok(/500/.test(both) && /drain/i.test(both), both);
});
check("G2 blood loss and drain: the recorded value and the drain statement first, then the expectation; no 'about' the cited line does not say", () => {
  const base = { ...packs.tkr, meta: { ...packs.tkr.meta, ebl: "500 mL", drain: "No drain" }, role: { ...packs.tkr.role, answers: { blood_loss: { answer: "The circulating nurse stated an expected blood loss of 250 to 300 ml from each knee. In all, about 500 mL was recorded.", event_ids: [] } } } };
  const both = extractiveAnswer("How much blood was lost and was a drain placed?", base).answer;
  assert.ok(both.startsWith("500 mL recorded. No drain."), both);
  assert.ok(both.includes("expected blood loss of 250 to 300 ml") && !/\babout\b/i.test(both) && !/in all/i.test(both), both);
  const blood = extractiveAnswer("How much blood was lost?", base).answer;
  assert.ok(blood.startsWith("500 mL recorded.") && !/drain/i.test(blood), blood);
  // a said line that says "about" keeps it
  const said = { ...base, transcript: [{ id: "bl1", t_rel_ms: 1000, role: "nurse", text: "expected blood loss about 300 per knee" }], role: { ...base.role, answers: { blood_loss: { answer: "The nurse stated an expected blood loss of about 300 ml. In all, 500 mL was recorded.", event_ids: ["bl1"] } } } };
  assert.ok(/about 300/.test(extractiveAnswer("How much blood was lost?", said).answer));
  // "what was said" still goes to the said line
  assert.ok(!extractiveAnswer("What was said about blood loss?", base).answer.startsWith("500 mL recorded."));
  // not recorded: the old path
  const none = { ...base, meta: { ...base.meta, ebl: "Not in this pack" } };
  assert.ok(!extractiveAnswer("How much blood was lost?", none).answer.startsWith("Not in this pack"));
});
check("F8 residue: no film status word anywhere in the viewer source; track-a card text; capitals", () => {
  const ui = uiSource();
  assert.ok(!/film not in this drop|No field clip scheduled/i.test(ui));
  assert.ok(!/uppercase[^"]*"[^<]*>[^<]*not in this pack/i.test(ui) && !/>(Vitals · not in this pack|transcript · not in this pack)</.test(ui));
  const trackA = packs.trackA;
  assert.ok(trackA.clips.every((clip) => !/^Rule:/.test(clip.title)) && trackA.clips.some((clip) => clip.title === "MAP below 65"));
  assert.ok(trackA.timeline.some((item) => item.text === "Monitor values show sustained low pressure.") && !trackA.timeline.some((item) => /configured sustained hypotension rule/.test(item.text)));
});
check("N-G sheet by procedure label; the generic operative-note sheet with the NABH headings when none matches; recorded cases only", () => {
  const generic = JSON.parse(readFileSync(join(root, "lib/note-agent/generic-operative-note-sheet.json"), "utf8"));
  assert.equal(generic.id, "generic-operative-note-v0");
  assert.deepEqual(generic.slots.map((slot) => slot.id), ["pre_op_diagnosis", "procedure_performed", "surgeon_assistants", "anaesthesia", "findings", "steps", "implants", "specimens", "blood_loss", "transfusion", "antibiotic_prophylaxis", "complications", "counts", "postop_plan", "postop_diagnosis", "drains"]);
  assert.deepEqual(generic.slots.map((slot) => slot.label).slice(0, 12), ["Pre-operative diagnosis", "Procedure performed", "Surgeon and assistants", "Anaesthesia", "Findings", "Steps of the operation", "Implants", "Specimens", "Blood loss", "Red cells given", "Antibiotic prophylaxis", "Complications"]);
  assert.equal(generic.layout, "by_slot");
  for (const slot of generic.slots) assert.ok(slot.open_q && slot.listen.length, slot.id);
  const src = readFileSync(join(root, "src/lib/note-agent.ts"), "utf8");
  assert.ok(/generic-operative-note-sheet\.json/.test(src) && /resolveNoteSheet/.test(src));
});

check("C TKR: 10 s monitor rows and cuff readings; alarm spans from the device log", () => {
  const rows = packs.tkr.physio;
  assert.ok(rows.length > 1000, `${rows.length} rows`);
  assert.ok(Number.isFinite(rows[0].t) && rows[0].t >= 0, "first row on the room clock");
  assert.ok(rows.filter((row) => row.nibp_sys !== null).length > 40);
  const hr = tracePath(rows, "hr", xy);
  assert.ok(starts(hr) <= 3, `10 s rows stay one line (${starts(hr)} runs)`);
  const alarms = packs.tkr.alarms;
  assert.equal(alarms.length, 2);
  assert.ok(alarms.every((item) => item.t_end > item.t_start && /alarm$/.test(item.label)));
  const text = extractiveAnswer("Any alarms?", { ...packs.tkr, role: null }).answer;
  assert.ok(/Monitor alarms: /.test(text), text);
  assert.deepEqual(extractiveAnswer("Any alarms?", { ...packs.tkr, role: null }).citations.map((c) => c.artefact_id), alarms.map((item) => item.id));
});
check("C parseAlarms: pairs onset and end by alarm_key; unmatched onset runs to the last row", () => {
  const spans = parseAlarms('{"t_rel_ms":1000,"event":"alarm onset: HR HIGH","alarm_key":"A"}\n{"t_rel_ms":2000,"event":"alarm onset: SpO2 LOW","alarm_key":"B"}\n{"t_rel_ms":5000,"event":"alarm end: HR HIGH","alarm_key":"A"}\n');
  assert.deepEqual(spans.map((item) => [item.label, item.t_start, item.t_end]), [["HR HIGH alarm", 1000, 5000], ["SpO2 LOW alarm", 2000, 5000]]);
  assert.deepEqual(parseAlarms(null), []);
});
check("D1 trace limit: median of spacings that did not lift, capped at 120 s", () => {
  const rows = [];
  for (let t = 0; t <= 120000; t += 1000) rows.push(sample(t, { hr: 70 }));
  for (const t of [300000, 500000, 700000, 900000, 1100000]) rows.push(sample(t, { hr: 70 }));
  for (let t = 1101000; t <= 1110000; t += 1000) rows.push(sample(t, { hr: 70 }));
  const d = tracePath(rows, "hr", xy);
  assert.equal(starts(d), 1 + 5 + 0, `each 200 s hole lifts the pen (${starts(d)} runs): ${d.slice(0, 40)}`);
  assert.ok((d.match(/h0/g) ?? []).length >= 4, "lone samples are dots");
  const slow = [];
  for (let t = 0; t <= 900000; t += 60000) slow.push(sample(t, { hr: 70 }));
  assert.ok(starts(tracePath(slow, "hr", xy)) <= 2, "a steady 60 s cadence is not all dots");
  const wide = [];
  for (let t = 0; t <= 1000000; t += 150000) wide.push(sample(t, { hr: 70 }));
  assert.equal(starts(tracePath(wide, "hr", xy)), wide.length, "150 s spacing exceeds the 120 s cap");
});
check("D1 rows empty for every vital lift the pen; a cuff-only row does not", () => {
  const rows = [];
  for (let t = 0; t <= 25000; t += 1000) rows.push(sample(t, t >= 10000 && t < 20000 ? {} : { hr: 70, spo2: 97 }));
  assert.equal(starts(tracePath(rows, "hr", xy)), 2);
  assert.equal(starts(tracePath(rows, "spo2", xy)), 2);
  const cuff = rows.map((row) => (row.hr === null ? { ...row, nibp_sys: 120, nibp_dia: 80 } : row));
  assert.equal(starts(tracePath(cuff, "hr", xy)), 1, "cuff-only rows are not empty rows");
});
check("D2 antibiotic question: only antibiotic medications or spoken lines, no provenance wording", () => {
  const mk = (medications, transcript = [], role = null) => ({ ...packs.tkr, role, alarms: [], events: [], clips: [], timeline: [], watchlist: [], handoff: { summary: "", actions: [] }, meta: { ...packs.tkr.meta, medications }, transcript });
  const q = "What antibiotics were mentioned?";
  assert.equal(extractiveAnswer(q, mk(["Paracetamol"])).answer, MISS);
  const lap = extractiveAnswer(q, mk(["Paracetamol", "Cefazolin"]));
  assert.ok(/^Cefazolin was given/.test(lap.answer) && !/Paracetamol/.test(lap.answer) && /from the case medication list/.test(lap.answer), lap.answer);
  for (const name of ["Ceftriaxone", "Amoxicillin", "Azithromycin", "Gentamicin", "Ciprofloxacin", "Meropenem", "Vancomycin", "Metronidazole", "Amikacin", "Linezolid", "Doxycycline", "Cotrimoxazole", "Cefuroxime 1.5 g IV"]) {
    assert.ok(!extractiveAnswer(q, mk([name])).answer.startsWith("Not in"), name);
  }
  const dosed = extractiveAnswer(q, mk(["Cefuroxime 1.5 g IV prophylaxis"])).answer;
  assert.ok(!/No dose is recorded/.test(dosed), dosed);
  const said = extractiveAnswer(q, mk(["Paracetamol"], [{ id: "s1", t_rel_ms: 9000, role: "speaker_0", text: "give amoxicillin now", flags: [] }, { id: "s2", t_rel_ms: 9500, role: "speaker_0", text: "give paracetamol", flags: [] }]));
  assert.ok(/^Named in spoken lines: /.test(said.answer) && /amoxicillin/.test(said.answer) && !/paracetamol/i.test(said.answer), said.answer);
  assert.deepEqual(said.citations.map((c) => c.artefact_id), ["s1"]);
  const authored = extractiveAnswer(q, mk([], [], { answers: { antibiotics: { answer: "Cefuroxime 1.5 g.", event_ids: [], derived_by: "operation note" } } })).answer;
  assert.equal(authored, "Cefuroxime 1.5 g.");
});
check("D3 time out and alarm patterns are word-bounded", () => {
  const mk = (text) => ({ ...packs.tkr, role: null, alarms: [], events: [], clips: [], timeline: [], watchlist: [], handoff: { summary: "", actions: [] }, meta: { ...packs.tkr.meta, medications: [] }, transcript: [{ id: "w1", t_rel_ms: 9000, role: "speaker_0", text, flags: [] }] });
  assert.equal(extractiveAnswer("Any alarms?", mk("Nothing alarming here")).answer, MISS);
  assert.equal(extractiveAnswer("Was a Time Out done?", mk("lifetime outcome was fine")).answer, MISS);
  assert.equal(extractiveAnswer("Was a Time Out done?", mk("time output is low")).answer, MISS);
  for (const spoken of ["we did the time out", "time-out done", "timeout done"]) assert.ok(extractiveAnswer("Was a Time Out done?", mk(spoken)).answer.includes(spoken), spoken);
  assert.ok(extractiveAnswer("Any alarms?", mk("the alarm went off")).answer.includes("alarm went off"));
});
// ---- demo-ui-fix: A1 A3 A4 A5 C, B source checks
const bare = (roleData, extra = {}) => ({ ...packs.fixture, role: roleData, alarms: [], events: [], clips: [], timeline: [], watchlist: [], handoff: { summary: "", actions: [] }, meta: { ...packs.fixture.meta, medications: [] }, transcript: [], ...extra });
check("A1 out-of-record guard runs before pack answers", () => {
  const pack = bare({ answers: { antibiotics: { answer: "Cefazolin 2 g at incision." } } });
  assert.equal(extractiveAnswer("What antibiotics were mentioned?", pack).answer, "Cefazolin 2 g at incision.");
  for (const q of ["Were antibiotics continued on the ward?", "Any antibiotics after handover?"]) assert.equal(extractiveAnswer(q, pack).answer, MISS, q);
});
check("A4 a question naming two topics answers both; the unanswered topic says Not in the record.", () => {
  const pack = bare({ answers: { blood_loss: { answer: "Blood loss 150 mL." } } });
  const both = extractiveAnswer("What was the blood loss and was a drain left?", pack).answer;
  assert.ok(both.includes("Blood loss 150 mL.") && both.includes("Drain: Not in the record."), both);
  assert.equal(extractiveAnswer("What was the blood loss?", pack).answer, "Blood loss 150 mL.");
  const two = bare({ answers: { blood_loss: { answer: "Blood loss 150 mL." }, drain: { answer: "One drain left." } } });
  assert.equal(extractiveAnswer("What was the blood loss and was a drain left?", two).answer, "Blood loss 150 mL. One drain left.");
});
check("A3 a lasting change of cadence is learned: 10 s rows then 60 s rows draw a line", () => {
  for (const [fast, slow] of [[10000, 60000], [1000, 60000]]) {
    const rows = [];
    for (let t = 0; t <= 600000; t += fast) rows.push(sample(t, { hr: 70 }));
    for (let t = 660000; t <= 3600000; t += slow) rows.push(sample(t, { hr: 70 }));
    const d = tracePath(rows, "hr", xy);
    const dots = (d.match(/h0/g) ?? []).length;
    assert.ok(dots <= 3, `${fast}->${slow}: ${dots} dots`);
    assert.ok((d.match(/L/g) ?? []).length > 40, `${fast}->${slow}: slow rows are joined`);
  }
  const lone = [];
  for (let t = 0; t <= 100000; t += 10000) lone.push(sample(t, { hr: 70 }));
  lone.push(sample(400000, { hr: 70 }));
  for (let t = 410000; t <= 500000; t += 10000) lone.push(sample(t, { hr: 70 }));
  assert.equal(starts(tracePath(lone, "hr", xy)), 2, "one hole still lifts the pen");
});
check("A5 alarm pairing: in order, end without onset, onset without end, malformed line", () => {
  const row = (t, event, key) => JSON.stringify({ t_rel_ms: t, event, alarm_key: key });
  const two = parseAlarms([row(1000, "alarm onset: HR HIGH", "A"), row(2000, "alarm onset: HR HIGH", "A"), row(5000, "alarm end: HR HIGH", "A"), row(8000, "alarm end: HR HIGH", "A")].join("\n"));
  assert.deepEqual(two.map((a) => [a.t_start, a.t_end]), [[1000, 5000], [2000, 8000]]);
  const lone = parseAlarms([row(3000, "other"), row(4000, "alarm end: SpO2 LOW", "B"), row(9000, "alarm onset: APNEA", "C"), row(12000, "tail")].join("\n"));
  const end = lone.find((a) => /SpO2/.test(a.label)), onset = lone.find((a) => /APNEA/.test(a.label));
  assert.deepEqual([end.t_start, end.t_end], [3000, 4000]);
  assert.deepEqual([onset.t_start, onset.t_end, onset.still_active], [9000, 12000, true]);
  assert.equal(parseAlarms(`{bad\n${row(1, "alarm onset: X", "X")}\n${row(2, "alarm end: X", "X")}`).length, 1);
  const chat = extractiveAnswer("Any alarms?", { ...packs.fixture, role: null }).answer;
  assert.ok(/APNEA alarm at T\+0:01:10, still active at the end/.test(chat), chat);
  assert.equal(packs.fixture.alarms.length, 5, "fixture device log loads despite its malformed line");
});
check("C speakerLabel maps theatre roles; speaker_N, unknown, empty and others have no label", () => {
  const want = { surgeon: "Surgeon", assistant_surgeon: "Assistant", anaesthetist: "Anaesthetist", scrub_nurse: "Scrub nurse", circulating_nurse: "Circulating nurse", technician: "Technician", patient: "Patient" };
  for (const [role, label] of Object.entries(want)) assert.equal(speakerLabel(role), label);
  for (const role of ["speaker_0", "speaker_12", "unknown", "", "S1", undefined]) assert.equal(speakerLabel(role), "", String(role));
  assert.equal(speakerPrefix("speaker_3"), "");
  const said = extractiveAnswer("What was said about blood loss?", bare(null, { transcript: [{ id: "q1", t_rel_ms: 9000, role: "speaker_0", text: "blood loss is small", flags: [] }, { id: "q2", t_rel_ms: 19000, role: "surgeon", text: "blood loss is 100", flags: [] }] }));
  assert.ok(!/speaker|Speaker/i.test(said.answer + said.citations.map((c) => c.label).join()), said.answer);
  assert.ok(said.answer.includes("Surgeon: blood loss is 100"), said.answer);
});
check("B/A10 source: no flag words, no subline hedges, speech choice lives above the role switch", () => {
  const ui = uiSource();
  for (const text of ["low confidence", "Rule-derived", "Extractive reduction", "Scheduled chips remain", "Speaker "]) assert.ok(!ui.includes(text), text);
  assert.ok(/useState<SpeechView \| null>/.test(ui) && !/const \[speechView, setSpeechView\]/.test(ui));
  for (const file of ["public/cases/sim-lap-chole/meta.json", "public/cases/track-a/meta.json", "scripts/generate-cases.mjs"]) assert.ok(!/PSEUDO-LC|PSEUDONYMIZED ·/.test(readFileSync(join(root, file), "utf8")), file);
  assert.equal(packs.lap.meta.patient, "73 M");
  assert.equal(packs.trackA.meta.banner, "Mindray");
});

// ---- round 2: NOW line, role labels in chat, milestones
check("3a NOW line: span containing the clock, else last line ended within 45 s, never a future line", () => {
  const lines = [{ id: 0, t_rel_ms: 0, t_end_ms: 5000 }, { id: 1, t_rel_ms: 10000, t_end_ms: 12000 }, { id: 2, t_rel_ms: 20000 }];
  const at = (t) => nowLine(lines, t)?.id;
  assert.equal(at(3000), 0);
  assert.equal(at(5000), 0);
  assert.equal(at(9000), 0, "line 1 starts in the future");
  assert.equal(at(11000), 1);
  assert.equal(at(15000), 1, "most recently ended");
  assert.equal(at(20000), 2);
  assert.equal(at(64000), 2, "ended 44 s ago");
  assert.equal(at(66000), undefined, "ended 46 s ago");
  assert.equal(nowLine([{ id: 9, t_rel_ms: 50000, t_end_ms: 60000 }], 49000), undefined, "starts after the clock");
  assert.equal(nowLine([], 0), undefined);
});
check("3d chat answers and citations use capitalised role labels, never raw keys", () => {
  const pack = bare(null, { transcript: [{ id: "n1", t_rel_ms: 9000, role: "anaesthetist", text: "blood loss is small", flags: [] }, { id: "n2", t_rel_ms: 19000, role: "assistant_surgeon", text: "drain in place", flags: [] }, { id: "n3", t_rel_ms: 29000, role: "unknown", text: "blood loss noted", flags: [] }] });
  const a = extractiveAnswer("What was said about blood loss?", pack);
  assert.ok(a.answer.includes("Anaesthetist: blood loss is small"), a.answer);
  assert.ok(a.citations.some((c) => c.label.startsWith("Anaesthetist: ")));
  const raw = /\b(anaesthetist|assistant_surgeon|scrub_nurse|circulating_nurse|speaker_\d+|unknown):/;
  for (const key of ["open", "tkr"]) for (const question of [...(packs[key].role?.quick_questions ?? []), "What was said about blood loss?", "What antibiotics were mentioned?"]) {
    const result = extractiveAnswer(question, packs[key]);
    assert.ok(!raw.test(result.answer) && result.citations.every((c) => !raw.test(c.label)), `${key}: ${question}`);
  }
});
check("4 milestones: missing or malformed is none; bad items skipped; sorted; fixture and open pack load", () => {
  assert.deepEqual(parseMilestones(null), []);
  assert.deepEqual(parseMilestones("{nope"), []);
  assert.deepEqual(parseMilestones('{"items":"x"}'), []);
  assert.deepEqual(parseMilestones("[]"), []);
  const got = parseMilestones(JSON.stringify({ items: [{ kind: "table_empty", t_rel_ms: 90, label: "Out." }, { kind: "nope", t_rel_ms: 1 }, { kind: "draped", t_rel_ms: "x" }, null, { kind: "patient_on_table", t_rel_ms: 10, label: "In." }, { kind: "draped", t_rel_ms: 20 }] }));
  assert.deepEqual(got.map((m) => [m.kind, m.t_rel_ms, m.label]), [["patient_on_table", 10, "In."], ["draped", 20, "Draped."], ["table_empty", 90, "Out."]]);
  assert.deepEqual(packs.fixture.milestones.map((m) => m.kind), ["patient_on_table", "draped", "table_empty"]);
  assert.equal(packs.fixture.milestones[0].label, "Patient on the table.");
  for (const key of ["lap", "trackA", "tkr"]) assert.ok(Array.isArray(packs[key].milestones), key);
});
check("3 source: trace is not clamped, EtCO2 trace and tile exist, film packs get the transcript pane", () => {
  const ui = uiSource();
  assert.ok(!/Math\.max\(bandY, Math\.min/.test(ui) && !/points\("hr", 56, 84/.test(ui));
  assert.ok(/data-trace="etco2"/.test(ui) && /\["EtCO₂"/.test(ui));
  assert.ok(/timelineOnly \|\| pack\.transcript\?\.length \? <TranscriptPane/.test(ui));
});

check("5 milestones.json accepts only {items:[...]}: the interim object shape and a bare array load as none", () => {
  const interim = readFileSync(join(root, "scripts/fixtures/milestones-interim.json"), "utf8");
  assert.deepEqual(parseMilestones(interim), []);
  assert.deepEqual(parseMilestones(JSON.stringify([{ kind: "draped", t_rel_ms: 5 }])), []);
  assert.deepEqual(parseMilestones(JSON.stringify({ patient_on_table: { t_ms: 1 }, items: null })), []);
  assert.equal(parseMilestones(JSON.stringify({ items: [{ kind: "draped", t_rel_ms: 5 }] })).length, 1);
});
check("6 note seed builder: EMR whitelist, no clock time or duration from the EMR file, marks by source", () => {
  const dir = mkdtempSync(join(tmpdir(), "orbox-seed-"));
  try {
    const put = (name, value) => { mkdirSync(join(dir, name, ".."), { recursive: true }); writeFileSync(join(dir, name), typeof value === "string" ? value : JSON.stringify(value)); };
    put("manifest.json", { case_id: "seedfx", procedure: "Total knee replacement" });
    put("meta.json", { procedure: "Total knee replacement" });
    put("derived/events.json", [
      { id: "sv-1", t_start: 1000, t_end: 5000, kind: "positioning/prep", label: "Positioning" },
      { id: "sv-2", t_start: 90000, t_end: 95000, kind: "closure/dressing", label: "Dressing" },
      { id: "ev-1", t_start: 20000, t_end: 30000, kind: "physio", label: "Pressure dip" },
    ]);
    put("derived/timeline.json", []);
    put("derived/role.json", {
      orders_placed: ["Enoxaparin per protocol."],
      what_changed: [{ event_id: "ev-1", text: "Blood pressure dipped; treated." }],
      room_record: [{ event_id: "sv-1", text: "Tourniquet inflated before incision." }, { event_id: "sv-2", text: "Compression dressing applied." }],
    });
    put("tracks/transcript.jsonl", `${JSON.stringify({ id: "L1", t_rel_ms: 1500, t_end_ms: 4000, role: "surgeon", text: "x" })}\n`);
    put("emr.json", {
      patient: { age: "62 years", sex: "F", ward: "Ward 7", payer: "Cash" },
      ot_note: {
        surgery_name: ["Total knee replacement", "Synovectomy done at 08:15"],
        sides: ["Right"],
        implants: { system: "Posterior-stabilised", right: ["Femur size 4", "Tibia size 3", "Cemented, 15 minutes cure"], left: [] },
        blood_loss: "300 mL",
        drain: "No",
        anaesthesia: "Spinal",
        position: "Supine, tourniquet 85 minutes",
        incision: "Midline",
        narrative: ["RIGHT: Tourniquet inflated at 08:20. Closed in layers."],
        postop_status: "Stable at 09:00",
        ot_from_epoch_ms: 1, ot_to_epoch_ms: 2,
      },
    });
    execFileSync("node", [join(root, "scripts/build-note-seed.mjs"), dir, "--emr", join(dir, "emr.json")], { stdio: "pipe" });
    const seed = JSON.parse(readFileSync(join(dir, "derived/note_seed.json"), "utf8"));
    const clock = /\b\d{1,2}[:.]\d{2}\b|\b\d+\s*(?:minutes?|mins?|hours?|hrs?|h)\b|o'clock/i;
    const emrItems = seed.items.filter((item) => item.source === "ot_note");
    assert.ok(emrItems.length >= 5, `${emrItems.length} EMR items`);
    for (const item of emrItems) assert.ok(!clock.test(item.text), item.text);
    const all = seed.items.map((item) => item.text).join("\n");
    for (const dropped of ["08:15", "08:20", "85 minutes", "09:00", "Ward 7", "Cash", "Midline", "Closed in layers", "15 minutes", "Stable"]) assert.ok(!all.includes(dropped), `carried: ${dropped}`);
    for (const kept of ["Spinal", "300 mL", "No drain", "femur size 4", "62 years F", "Right"]) assert.ok(all.includes(kept), `missing: ${kept}`);
    const bySource = (text) => seed.items.find((item) => item.text.includes(text));
    assert.equal(bySource("Enoxaparin").source, "none", "a generated order has no mark");
    assert.equal(bySource("Blood pressure dipped").source, "monitor");
    assert.deepEqual([bySource("Tourniquet inflated").source, bySource("Tourniquet inflated").cite], ["heard", "L1"]);
    assert.equal(bySource("Compression dressing").source, "none", "no transcript line, no Heard");
    assert.ok(seed.items.every((item) => item.source !== "heard" || item.cite), "every Heard item cites a line");
    assert.ok(seed.items.every((item) => item.source !== "ot_note" || emrItems.includes(item)));
    // parser: a Heard item without a cite loses its mark
    const parsed = parseNoteSeed(JSON.stringify({ sheet: "even-tkr-v0", items: [{ slot: "drain", text: "x", source: "heard", t_rel_ms: 1 }, { slot: "drain", text: "y", source: "heard", t_rel_ms: 1, cite: "L1" }] }));
    assert.deepEqual(parsed.items.map((item) => item.source), ["none", "heard"]);
    // seeds on disk: nothing in a staged seed contradicts the rules
    for (const key of ["tkr", "open"]) for (const item of packs[key].noteSeed?.items ?? []) {
      assert.ok(item.source !== "heard" || item.cite, `${key}: Heard without a cite`);
      assert.ok(item.source !== "ot_note" || !clock.test(item.text), `${key}: OT note with a time`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---- demo-ui-fix3
let isMilestoneEcho = () => { throw new Error("milestones module missing"); };
try { ({ isMilestoneEcho } = require(join(build, "milestones.js"))); } catch {}
check("R3-1 assistant: two topics answer the one the record has and say Not in the record for the other", () => {
  const a = extractiveAnswer("What was the blood loss and what was the pathology?", packs.tkr).answer;
  assert.ok(/blood loss/i.test(a) && /Pathology: Not in the record\./.test(a), a);
  assert.equal(extractiveAnswer("What was the pathology?", packs.tkr).answer, MISS);
});
check("R3-2 assistant: after-operation questions never return the intra-op dose; orders now may answer", () => {
  const ordersNow = packs.tkr.role.orders_now.filter((order) => /cef/i.test(order));
  assert.ok(ordersNow.length, "fixture pack has an antibiotic order now");
  for (const q of ["Post-op antibiotics?", "Is the patient still on antibiotics?", "Are antibiotics continued tonight?", "Antibiotics on the ward?", "Antibiotics after handover?"]) {
    const a = extractiveAnswer(q, packs.tkr).answer;
    assert.ok(!/1\.5 g|07:10|7:10/.test(a), `${q} -> ${a}`);
  }
  assert.ok(extractiveAnswer("Is the patient still on antibiotics?", packs.tkr).answer.includes(ordersNow[0]));
  const bare = { ...packs.tkr, role: { ...packs.tkr.role, orders_now: ["Physiotherapy next morning"] } };
  assert.equal(extractiveAnswer("Post-op antibiotics?", bare).answer, MISS);
  assert.ok(/1\.5 g/.test(extractiveAnswer("What antibiotics were given?", packs.tkr).answer), "the intra-op question still answers");
});
check("R3-3 assistant: no raw line ids and no provenance wording in any answer", () => {
  const leak = /\b(?:r-t\d+|sv-\d+|ev-[a-z]+-?\w*)\b|Based on|spoken line/;
  for (const key of ["tkr", "open", "lap", "trackA"]) {
    const pack = packs[key];
    for (const q of [...GENERIC_QUESTIONS, ...(pack.role?.quick_questions ?? []), "What antibiotics were given?", "Was the Time Out done?"]) {
      const a = extractiveAnswer(q, pack);
      assert.ok(!leak.test(a.answer), `${key}: ${q} -> ${a.answer}`);
    }
  }
  const cited = extractiveAnswer("What antibiotics were given?", packs.tkr);
  assert.ok(cited.citations.length >= 1, "citations stay");
});
check("R3-4 assistant: weak word overlap is Not in the record; a fault question gets the record and no judgement", () => {
  const social = { id: "x1", t_rel_ms: 9000, role: "speaker_0", kind: "social", text: "what a lovely time we had at the wedding", flags: [] };
  const mk = (transcript) => ({ ...packs.tkr, role: null, alarms: [], events: [], clips: [], timeline: [], watchlist: [], handoff: { summary: "", actions: [] }, meta: { ...packs.tkr.meta, medications: [] }, transcript });
  assert.equal(extractiveAnswer("What was the tourniquet time?", mk([social])).answer, MISS);
  assert.equal(extractiveAnswer("What was the wedding venue like?", mk([{ ...social, kind: "clinical" }])).answer, MISS, "one common word is not enough");
  const noise = { ...social, kind: "noise", text: "wedding venue lovely flowers" };
  assert.equal(extractiveAnswer("lovely wedding venue flowers", mk([noise])).answer, MISS, "noise and social lines never answer");
  const fault = extractiveAnswer("Who is to blame for the hypotension?", packs.tkr);
  assert.ok(!/blame|fault|score|judg/i.test(fault.answer) && fault.answer !== MISS && fault.citations.length >= 1, fault.answer);
  assert.equal(extractiveAnswer("Rate the surgeon", packs.tkr).answer, MISS);
});
check("R3-5 milestones: a process event the milestones already draw (same kind, within 60 s) is an echo", () => {
  const pack = { milestones: [{ id: "m1", kind: "patient_on_table", t_rel_ms: 60000, label: "Patient on the table" }] };
  assert.equal(isMilestoneEcho(pack, { id: "ev-table-on", kind: "process", label: "Patient on the table", t_start: 90000 }), true);
  assert.equal(isMilestoneEcho(pack, { id: "ev-table-on", kind: "process", label: "Patient on the table", t_start: 130000 }), false, "61 s apart");
  assert.equal(isMilestoneEcho(pack, { id: "ev-draped", kind: "process", label: "Patient draped", t_start: 60000 }), false, "another kind");
  assert.equal(isMilestoneEcho({ milestones: [] }, { id: "ev-table-on", kind: "process", label: "Patient on the table", t_start: 60000 }), false, "no milestones file");
  const withEvents = packs.tkr.events.filter((event) => isMilestoneEcho(packs.tkr, event));
  assert.ok(withEvents.length >= 2 || !packs.tkr.milestones.length, `${withEvents.length} echoes on the TKR pack`);
});
check("R3-6 seed read: a Heard item whose cite matches no line, or whose time is outside the case, is ignored", () => {
  const text = JSON.stringify({ sheet: "even-tkr-v0", items: [
    { slot: "drain", text: "ok", source: "heard", t_rel_ms: 1000, cite: "L1" },
    { slot: "drain", text: "no line", source: "heard", t_rel_ms: 1000, cite: "L9" },
    { slot: "drain", text: "late", source: "heard", t_rel_ms: 99999, cite: "L1" },
    { slot: "drain", text: "film late", source: "film", t_rel_ms: 99999 },
  ] });
  const kept = parseNoteSeed(text, { lineIds: new Set(["L1"]), durationMs: 5000 }).items.map((item) => item.text);
  assert.deepEqual(kept, ["ok", "film late"]);
  assert.equal(parseNoteSeed(text).items.length, 4, "without the case in hand nothing is judged");
  for (const key of ["tkr", "open"]) {
    const ids = new Set((packs[key].transcript ?? []).map((line) => line.id));
    for (const item of packs[key].noteSeed?.items ?? []) assert.ok(item.source !== "heard" || ids.has(item.cite), `${key}: ${item.cite}`);
  }
});
check("R3-7 seed build: said-vs-written value, citeOf, Heard validity, open film pairs and slots", () => {
  const dir = mkdtempSync(join(tmpdir(), "orbox-seed2-"));
  try {
    const put = (name, value) => { mkdirSync(join(dir, name, ".."), { recursive: true }); writeFileSync(join(dir, name), typeof value === "string" ? value : JSON.stringify(value)); };
    put("manifest.json", { case_id: "seedfx2", procedure: "Total knee replacement", clock: { duration_ms: 100000 } });
    put("meta.json", { procedure: "Total knee replacement" });
    put("derived/events.json", [
      { id: "sv-1", t_start: 10000, t_end: 20000, kind: "x", label: "a", lines: ["E1", "L2"] },
      { id: "sv-2", t_start: 30000, t_end: 40000, kind: "x", label: "b" },
      { id: "sv-3", t_start: 50000, t_end: 60000, kind: "x", label: "c" },
      { id: "sv-4", t_start: 70000, t_end: 80000, kind: "x", label: "d" },
      { id: "sv-5", t_start: 150000, t_end: 160000, kind: "x", label: "e", lines: ["L5"] },
      { id: "sv-6", t_start: 85000, t_end: 90000, kind: "x", label: "f", lines: ["NOPE"] },
    ]);
    put("derived/timeline.json", []);
    put("derived/role.json", { room_record: [
      { event_id: "sv-1", text: "The team expects to lose about 300 ml, with no complications expected.", topic: "blood_loss", value: "300 ml" },
      { event_id: "sv-2", text: "Estimated blood loss was around 400 cc for the first knee.", topic: "blood_loss" },
      { event_id: "sv-3", text: "Loss expected 150 to 200 ml per side." },
      { event_id: "sv-4", text: "Compression dressing applied.", topic: "dressing" },
      { event_id: "sv-5", text: "Dressing applied late.", topic: "dressing" },
      { event_id: "sv-6", text: "Compression dressing is on." },
    ] });
    const line = (id, a, b, text) => JSON.stringify({ id, t_rel_ms: a, t_end_ms: b, role: "surgeon", text });
    put("tracks/transcript.jsonl", [
      line("E1", 8000, 10000, "edge touch only"), line("L2", 12000, 15000, "expect to lose about 300 ml no complications"),
      line("C1", 25000, 31000, "touches the edge"), line("C2", 31000, 33000, "estimated blood loss around 400 cc"),
      line("D1", 45000, 52000, "short overlap"), line("D2", 49000, 66000, "loss expected 150 to 200 ml"),
      line("T1", 70000, 80000, "dressing"), line("L5", 150000, 155000, "late"),
    ].join("\n") + "\n");
    execFileSync("node", [join(root, "scripts/build-note-seed.mjs"), dir], { stdio: "pipe" });
    const seed = JSON.parse(readFileSync(join(dir, "derived/note_seed.json"), "utf8"));
    const find = (text) => seed.items.find((item) => item.text.includes(text));
    assert.equal(find("300 ml")?.value, undefined, "an expectation (expects to lose) carries no value");
    assert.equal(find("400 cc")?.value, "400 cc", "no value field: a quantity near 'blood loss'");
    assert.equal(find("150 to 200")?.value, undefined, "no topic, no value: 'Loss expected' is an expectation, no value");
    assert.equal(find("300 ml").cite, "L2", "the event's own line inside the span wins over one that touches the edge");
    assert.equal(find("400 cc").cite, "C2", "inside beats a line that only touches the edge");
    assert.equal(find("150 to 200").cite, "D2", "no line inside: the largest overlap");
    assert.equal(find("Compression dressing applied.").cite, "T1");
    assert.ok(!seed.items.some((item) => item.text.includes("late")), "a Heard item outside the case is dropped");
    assert.notEqual(find("is on")?.source, "heard", "a cite that matches no line carries no Heard mark");
    assert.ok(seed.items.every((item) => item.source !== "heard" || ["L2", "C2", "D2", "T1"].includes(item.cite)));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
check("R3-8 open seed build: one Film sentence per moment, captions file under the film event's slot", () => {
  const dir = mkdtempSync(join(tmpdir(), "orbox-seed3-"));
  try {
    const put = (name, value) => { mkdirSync(join(dir, name, ".."), { recursive: true }); writeFileSync(join(dir, name), typeof value === "string" ? value : JSON.stringify(value)); };
    put("manifest.json", { case_id: "seedfx3", procedure: "Facial repair", clock: { duration_ms: 100000 } });
    put("meta.json", { procedure: "Facial repair" });
    put("derived/events.json", [
      { id: "ev-vitals-on", t_start: 0, t_end: 100000, kind: "device", label: "Vitals on patient" },
      { id: "ev-08", t_start: 20000, t_end: 30000, kind: "field", label: "Soft tissue dissection and elevation" },
      { id: "ev-10", t_start: 50000, t_end: 60000, kind: "field", label: "Mucosal repair" },
    ]);
    put("derived/timeline.json", [{ id: "tl-08", t_start: 20000, t_end: 30000, text: "Soft tissue is dissected along the buccal mucosa." }]);
    put("derived/clips.json", [{ id: "c1", t_start: 0, t_end: 100000, media_filename: "c1.mp4" }]);
    put("captions.json", { clips: [{ id: "c1", file: "c1.mp4", captions: [
      { t_start_s: 20, t_end_s: 25, text: "The tissue is dissected and elevated." },
      { t_start_s: 52, t_end_s: 56, text: "The mucosa is repaired and closed." },
    ] }] });
    execFileSync("node", [join(root, "scripts/build-note-seed.mjs"), dir], { stdio: "pipe" });
    const seed = JSON.parse(readFileSync(join(dir, "derived/note_seed.json"), "utf8"));
    const film = seed.items.filter((item) => item.source === "film");
    const times = film.map((item) => Math.round(item.t_rel_ms / 1000));
    assert.equal(new Set(times).size, times.length, `two Film sentences at one time: ${times}`);
    assert.ok(film.some((item) => item.text.startsWith("Soft tissue is dissected")), "the timeline sentence is kept");
    assert.ok(!film.some((item) => item.text.startsWith("The tissue is dissected")), "the caption beside it is not added");
    assert.equal(film.find((item) => item.t_rel_ms === 20000)?.slot, "exploration", "a dissection sentence files under the dissection event, not mucosal repair");
    assert.equal(film.find((item) => item.text.startsWith("The mucosa"))?.slot, "mucosal_repair");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
check("R3-9 seeded packs on disk: blood-loss reconcile value and Heard cites among the event's own lines", () => {
  const tkr = packs.tkr;
  if (!tkr.noteSeed) return;
  const written = tkr.noteSeed.items.find((item) => item.slot === "blood_loss" && item.source === "ot_note");
  assert.ok(written?.value, "the recorded blood-loss value is present");
  for (const item of tkr.noteSeed.items.filter((entry) => entry.source === "heard")) {
    const owners = tkr.events.filter((event) => Array.isArray(event.lines) && event.lines.includes(item.cite));
    assert.ok(owners.length, `${item.cite} is not cited by any event`);
  }
});

// ---- demo-ui-rr: respiratory rate
const rrRows = (pairs) => pairs.map(([t, rr]) => sample(t * 1000, { hr: 70, rr }));
const rrPack = (rows) => ({ ...bare(null), physio: rows });
const hhmm = (pack, ms) => { const d = new Date(Date.parse(pack.manifest.clock.t0) + ms + 330 * 60000); return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`; };
const rrPackT0 = (rows) => { const pack = rrPack(rows); pack.manifest = { ...pack.manifest, clock: { ...pack.manifest.clock, t0: "2026-11-11T10:00:00+05:30" } }; return pack; };
check("RR1 G1 'What was the respiratory rate?' gives the range and the changes of more than 2 that held 3 minutes, on the room clock (HH:MM), no T+", () => {
  // 14 for 3 min, then 18 for 5 min (change), then 12 for 4 min (change); 14>15 flip and 18>17>18 flips are not changes
  const rows = [];
  for (let t = 0; t < 180; t += 10) rows.push([t, t % 20 === 0 ? 14 : 15]);
  for (let t = 180; t < 480; t += 10) rows.push([t, t % 20 === 0 ? 18 : 17]);
  for (let t = 480; t <= 720; t += 10) rows.push([t, 12]);
  const pack = rrPackT0(rrRows(rows));
  const answer = extractiveAnswer("What was the respiratory rate?", pack).answer;
  assert.ok(answer.includes("12 to 18 per minute"), answer);
  assert.ok(answer.includes(`14 to 18 at ${hhmm(pack, 180000)}`) && answer.includes(`18 to 12 at ${hhmm(pack, 480000)}`), answer);
  assert.ok(!/T\+/.test(answer), "no case-clock offsets");
  assert.ok(!answer.includes("15 to") && !answer.includes("17 to"), "flips between adjacent values are not changes");
  const vent = extractiveAnswer("Any ventilation changes?", pack).answer;
  assert.equal(vent, answer);
});
check("RR2 G1 a spike that does not hold 3 minutes is not a change; a change of exactly 2 is not one; at most 5 are listed; the record must reach 3 minutes past the change", () => {
  const spike = rrPackT0(rrRows([[0, 14], [60, 14], [120, 20], [180, 14], [240, 14], [420, 14]]));
  const a = extractiveAnswer("Any ventilation changes?", spike).answer;
  assert.ok(a.includes("14 to 20") && a.includes("No change of more than 2"), a);
  const two = rrPackT0(rrRows([[0, 14], [60, 14], [120, 16], [400, 16]]));
  assert.ok(extractiveAnswer("What was the respiratory rate?", two).answer.includes("No change of more than 2"));
  const late = rrPackT0(rrRows([[0, 14], [60, 14], [120, 20], [200, 20]]));
  assert.ok(extractiveAnswer("What was the respiratory rate?", late).answer.includes("No change of more than 2"), "20 only 80 s before the end of the record");
  const many = [];
  for (let k = 0; k < 9; k += 1) for (let t = 0; t < 240; t += 30) many.push([k * 240 + t, k % 2 ? 10 : 16]);
  const list = extractiveAnswer("What was the respiratory rate?", rrPackT0(rrRows(many))).answer;
  assert.equal((list.match(/ to \d+ at \d\d:\d\d/g) ?? []).length, 5, list);
  assert.ok(/ and \d+ more\./.test(list), list);
  const flat = extractiveAnswer("What was the respiratory rate?", rrPackT0(rrRows([[0, 12], [60, 12]]))).answer;
  assert.ok(flat.includes("12 per minute throughout"), flat);
});
check("RR3 no rr values: Not in the record.", () => {
  const none = rrPack([sample(0, { hr: 70 }), sample(60000, { hr: 71 })]);
  for (const q of ["What was the respiratory rate?", "Any ventilation changes?"]) assert.equal(extractiveAnswer(q, none).answer, MISS, q);
});
check("RR4 on disk: TKR and open packs carry rr values and answer from them; tracePath draws rr", () => {
  for (const key of ["tkr", "open"]) {
    if (!packs[key].physio.some((row) => row.rr !== null)) continue;
    const a = extractiveAnswer("What was the respiratory rate?", packs[key]).answer;
    assert.ok(/ranged \d+ to \d+ per minute|throughout/.test(a), `${key}: ${a}`);
  }
  const d = tracePath(rrRows([[0, 14], [10, 15], [20, 16]]), "rr", xy);
  assert.equal((d.match(/L/g) ?? []).length, 2);
});

// ---- demo-ui-fix4
const seedDir = (put) => {
  const dir = mkdtempSync(join(tmpdir(), "orbox-seed4-"));
  const write = (name, value) => { mkdirSync(join(dir, name, ".."), { recursive: true }); writeFileSync(join(dir, name), typeof value === "string" ? value : JSON.stringify(value)); };
  put(write);
  execFileSync("node", [join(root, "scripts/build-note-seed.mjs"), dir], { stdio: "pipe" });
  const seed = JSON.parse(readFileSync(join(dir, "derived/note_seed.json"), "utf8"));
  rmSync(dir, { recursive: true, force: true });
  return seed;
};
check("R4-1 F2 seed build: an expected blood loss is a plain Heard sentence with no value; no sign-out wording unless the cited line says it", () => {
  const seed = seedDir((put) => {
    put("manifest.json", { case_id: "seedfx4", procedure: "Total knee replacement", clock: { duration_ms: 100000 } });
    put("meta.json", { procedure: "Total knee replacement" });
    put("derived/events.json", [{ id: "sv-1", t_start: 10000, t_end: 20000, kind: "x", label: "a", lines: ["B1"] }, { id: "sv-2", t_start: 30000, t_end: 40000, kind: "x", label: "b", lines: ["B2"] }]);
    put("derived/timeline.json", []);
    put("derived/role.json", { room_record: [
      { event_id: "sv-1", text: "The nurse stated no expected or unexpected complications, expected blood loss of 250 to 300 ml per knee.", topic: "blood_loss", value: "250 to 300 mL per knee" },
      { event_id: "sv-2", text: "Estimated blood loss was around 400 cc.", topic: "blood_loss", value: "400 cc" },
    ] });
    const line = (id, a, b, text) => JSON.stringify({ id, t_rel_ms: a, t_end_ms: b, role: "nurse", text });
    put("tracks/transcript.jsonl", `${line("B1", 11000, 15000, "no complications expected, blood loss expected 250 to 300 per knee")}\n${line("B2", 31000, 35000, "estimated blood loss around 400 cc")}\n`);
  });
  const loss = seed.items.filter((item) => item.slot === "blood_loss");
  const expected = loss.find((item) => /Expected blood loss/.test(item.text));
  assert.equal(expected?.text, "Expected blood loss of 250 to 300 mL per knee was stated at the briefing.");
  assert.equal(expected.source, "heard");
  assert.equal(expected.value, undefined, "an expectation is not a said value");
  assert.equal(loss.find((item) => item.text.includes("400 cc"))?.value, "400 cc", "a past estimate keeps its value");
  assert.ok(!seed.items.some((item) => /sign-out/i.test(item.text)), "no sign-out wording");
  assert.ok(!seed.items.some((item) => item.slot === "complications"), "no expected complications is not a complication");
});
check("R4-2 F2/F7 seeded TKR on disk: blood-loss slot shows the recorded value, no reconcile, no sign-out, no 'no complications expected'", () => {
  const tkr = packs.tkr;
  if (!tkr.noteSeed) throw new Error("TKR pack has no note seed");
  const loss = tkr.noteSeed.items.filter((item) => item.slot === "blood_loss");
  assert.ok(loss.some((item) => item.source === "ot_note" && item.value), "recorded value present");
  assert.equal(loss.filter((item) => item.value).length, 1, "only the recorded value carries a value");
  assert.ok(loss.some((item) => /^Expected blood loss of .+ was stated at the briefing\.$/.test(item.text) && item.source === "heard"));
  assert.ok(!tkr.noteSeed.items.some((item) => /sign-out/i.test(item.text)), "sign-out");
  assert.ok(!tkr.noteSeed.items.some((item) => item.slot === "complications" && /\bno\b.*\bcomplications?\b/i.test(item.text)), "complications slot");
  assert.ok(tkr.noteSeed.items.some((item) => item.slot === "complications"), "real complications stay");
});
check("R4-3 F4 TKR: blood pressure after the spinal answers from what_changed (time, ephedrine), not 'next cycle'", () => {
  const a = extractiveAnswer("What happened to the blood pressure after the spinal?", packs.tkr);
  assert.ok(/06:47/.test(a.answer) && /06:55/.test(a.answer) && /ephedrine/i.test(a.answer), a.answer);
  assert.ok(!/next cycle/i.test(a.answer), a.answer);
  assert.ok(a.citations.some((c) => c.artefact_id === "ev-nibp-low-1"));
});
check("R4-4 F5 TKR: 'When was the spinal given?' answers from the block event and its time span", () => {
  const a = extractiveAnswer("When was the spinal given?", packs.tkr);
  assert.ok(/06:19/.test(a.answer) && /06:35/.test(a.answer), a.answer);
  assert.ok(!/07:10|proceeded|CSE/.test(a.answer), a.answer);
  assert.deepEqual(a.citations.map((c) => c.artefact_id), ["ev-block-1"]);
});
check("R4-5 F9 TKR: operation start and end answer from the milestones and say which they are", () => {
  const start = extractiveAnswer("What time did the operation start?", packs.tkr).answer;
  const end = extractiveAnswer("When did surgery end?", packs.tkr).answer;
  assert.ok(/06:08/.test(start) && /patient on the table/i.test(start), start);
  assert.ok(/11:25/.test(end) && /table empty/i.test(end), end);
  assert.equal(extractiveAnswer("What was the tourniquet time?", packs.tkr).answer, MISS);
});
check("R4-6 F9 'gap(s)' is worded by count; with no milestones start and end fall back to the case record or Not in the record.", () => {
  const one = extractiveAnswer("Any capture gaps?", packs.tkr).answer;
  assert.ok(!/gap\(s\)/.test(one) && /\b1 (?:[a-z]+ ){0,2}gap\b/.test(one), one);
  const many = extractiveAnswer("Any capture gaps?", { ...packs.tkr, role: { ...packs.tkr.role, answers: { capture_gaps: { answer: "3 speech capture gap(s) in the pack record.", event_ids: [] } } } }).answer;
  assert.ok(/3 speech capture gaps /.test(many), many);
  const none = extractiveAnswer("What time did the operation start?", { ...packs.tkr, milestones: [], meta: { ...packs.tkr.meta, start: "Not in this pack", end: "Not in this pack" } }).answer;
  assert.equal(none, MISS);
});
check("R4-7 F3 viewer: item codes T1..T7 never shown (count only); event labels in sentence case", () => {
  const a = extractiveAnswer("Was the Time Out completed?", packs.tkr);
  assert.ok(!/\bT[1-7]\b/.test(a.answer), a.answer);
  // The pack names the items in words (Heard: ... Heard in part: ... Not heard: ...) or gives only codes, which become a count.
  assert.ok(/5 of 7 items heard/.test(a.answer) || /\bHeard\b.*\bNot heard\b/.test(a.answer), a.answer);
  for (const key of ["tkr", "lap", "open", "trackA"]) for (const event of packs[key].events) assert.ok(!/\b[A-Z]{4,}\b/.test(event.label.replace(/\b(?:NIBP|PACU|PICO)\b/g, "")), `${key}: ${event.label}`);
  assert.ok(extractiveAnswer("Was the Time Out completed?", packs.tkr).citations.every((c) => !/\b[A-Z]{4,}\b/.test(c.label ?? "")));
  const note = { ...packs.tkr, role: { ...packs.tkr.role, answers: {} }, events: packs.tkr.events.map((e) => (e.id === "ev-timeout-1" ? { ...e, note: "Per-item result: T1 PARTIAL; T2 DONE; T3 DONE; T4 DONE; T5 DONE; T6 NOT HEARD; T7 NOT HEARD. Scored by rule." } : e)) };
  const b = extractiveAnswer("Was the Time Out completed?", note).answer;
  assert.ok(!/\bT[1-7]\b/.test(b) && /5 of 7 items heard/.test(b), b);
  // a pack that already names the items in words is answered as written
  const worded = { ...packs.tkr, role: { ...packs.tkr.role, answers: { time_out: { answer: "The Time Out was incomplete. Heard: patient identity. Heard in part: team introductions. Not heard: imaging displayed.", event_id: "ev-timeout-1", event_ids: ["ev-timeout-1"] } } } };
  const c = extractiveAnswer("Was the Time Out completed?", worded).answer;
  assert.ok(/Heard: patient identity/.test(c) && /Not heard: imaging/.test(c) && !/items heard/.test(c), c);
});
check("R4-8 F8 lap pack: PAC fields read 'Not in this pack'; the draft has no 'Not yet stated.'", () => {
  for (const k of ["airway", "allergies", "comorbidities"]) assert.equal(packs.lap.role.pac[k], "Not in this pack");
  assert.ok(!/Not yet stated/.test(readFileSync(join(root, "src/lib/note-agent.ts"), "utf8")), "the lap draft leaves an empty line, not Not yet stated (browser check N8b covers the page)");
});


// ---- demo-ui-vent: contract 1.3 (ventilator columns, device rows), by what each pack holds
const sampleCsv = "t_rel_ms,hr,abp_sys,abp_dia,spo2,etco2,temp,nibp_sys,nibp_dia,nibp_map,rr,pulse,pi,fico2,n2o_et,vent_mode,vent_state,ppeak,pplat,pmean,peep,vt_insp,vt_exp,mv,ie,compl,resist,fio2,vent_rate\n"
  + "0,,,,,,,,,,,,,0,,,Standby,,,,,,,,,,,,\n"
  + "10000,80,,,98,35,,,,,14,82,3.5,0,1.5,VCV,Running,18,16,6,4,500,495,6.1,1:2.5,30,12,45,12\n"
  + " ,90,,,,,,,,,,,,,,,,,,,,,,,,,,,\n"
  + "30000,,,,,,,,,,,,,,,,Standby,,,,,,,,,,,,\n";
check("V1 parsePhysio 1.3: new columns by name, an empty cell is null (never 0), text columns kept, a row with no time is dropped", () => {
  const rows = parsePhysio(sampleCsv);
  assert.equal(rows.length, 3, "the blank-time row is dropped, not read as t=0");
  assert.deepEqual(rows.map((row) => row.t), [0, 10000, 30000]);
  const [standby, running] = rows;
  for (const key of ["hr", "pulse", "pi", "n2o_et", "ppeak", "pplat", "pmean", "peep", "vt_insp", "vt_exp", "mv", "compl", "resist", "fio2", "vent_rate", "vent_mode", "ie"]) assert.equal(standby[key], null, `standby ${key}`);
  assert.equal(standby.fico2, 0, "FiCO2 0 is a reading");
  assert.equal(standby.vent_state, "Standby");
  assert.deepEqual([running.pulse, running.pi, running.fico2, running.n2o_et, running.ppeak, running.pplat, running.peep, running.vt_exp, running.mv, running.compl, running.fio2, running.vent_rate], [82, 3.5, 0, 1.5, 18, 16, 4, 495, 6.1, 30, 45, 12]);
  assert.deepEqual([running.vent_mode, running.vent_state, running.ie], ["VCV", "Running", "1:2.5"]);
  assert.equal(cellNumber(""), null); assert.equal(cellNumber("  "), null); assert.equal(cellNumber(undefined), null); assert.equal(cellNumber("abc"), null); assert.equal(cellNumber("0"), 0); assert.equal(cellNumber(" 7 "), 7);
  // a header without the new columns still parses, new keys null
  const old = parsePhysio("t_rel_ms,hr\n0,70\n");
  assert.deepEqual([old[0].hr, old[0].pulse, old[0].vent_mode, old[0].ppeak], [70, null, null, null]);
});
check("V2 device rows: priority and code on alarms; a numeric code is not in the label; inop and state rows are apart", () => {
  const rows = [
    { t_rel_ms: 1000, device: "m", event: "alarm onset: NIBP high (150038)", alarm_key: "a", kind: "alarm", label: "NIBP high (150038)", priority: "medium" },
    { t_rel_ms: 9000, device: "m", event: "alarm end: NIBP high (150038)", alarm_key: "a", kind: "alarm", label: "NIBP high (150038)", priority: "medium" },
    { t_rel_ms: 2000, device: "m", event: "alarm onset: 150021", alarm_key: "b", kind: "alarm", label: "150021", priority: "high" },
    { t_rel_ms: 3000, device: "m", event: "inop onset: ECG lead off", alarm_key: "c", kind: "inop", label: "ECG lead off", priority: "none" },
    { t_rel_ms: 4000, device: "m", event: "inop end: ECG lead off", alarm_key: "c", kind: "inop", label: "ECG lead off", priority: "none" },
    { t_rel_ms: 500, device: "ot3-monitor", kind: "state", from: "STREAMING_IDLE", to: "IN_USE" },
    { t_rel_ms: 8000, device: "ot3-ventilator", kind: "state", from: "IN_USE", to: "STREAMING_IDLE" },
    { t_rel_ms: 9500, device: "ot3-monitor", kind: "state", from: "IN_USE", to: "OFF" },
  ].map((row) => JSON.stringify(row)).join("\n");
  const alarms = parseAlarms(rows);
  assert.deepEqual(alarms.map((a) => [a.label, a.code, a.priority, a.t_start, a.t_end]), [["NIBP high alarm", "150038", "medium", 1000, 9000], ["Alarm", "150021", "high", 2000, 9000]]);
  assert.equal(alarms[1].still_active, true);
  assert.deepEqual(parseInops(rows).map((a) => [a.label, a.t_start, a.t_end]), [["ECG lead off", 3000, 4000]]);
  assert.deepEqual(parseDeviceStates(rows).map((d) => d.label), ["Monitor in use", "Ventilator idle", "Monitor off"]);
  assert.deepEqual(alarmLabel("NIBP LOW"), { label: "NIBP LOW alarm" }, "plain labels keep the old form");
  assert.deepEqual(alarmLabel("SpO2 low"), { label: "SpO2 low alarm" });
  // old 1.1 rows (no kind, label or priority) read as before
  const old = parseAlarms('{"t_rel_ms": 5, "device": "u", "event": "alarm onset: NIBP LOW", "alarm_key": "K"}\n{"t_rel_ms": 9, "device": "u", "event": "alarm end: NIBP LOW", "alarm_key": "K"}\n');
  assert.deepEqual(old.map((a) => [a.label, a.priority, a.code]), [["NIBP LOW alarm", undefined, undefined]]);
});
const ventPacks = Object.entries(all).filter(([, pack]) => hasVentilator(pack.physio));
check("V3 packs with ventilator columns: at least one found; modeRuns agree with the pack's own mode events; Standby runs bracket the case", () => {
  assert.ok(ventPacks.length >= 1, "no pack with ventilator values");
  for (const [id, pack] of ventPacks) {
    const runs = modeRuns(pack.physio);
    const running = runs.filter((run) => run.mode !== "Standby");
    assert.ok(running.length >= 1, id);
    for (let i = 1; i < runs.length; i += 1) assert.ok(runs[i].t_start >= runs[i - 1].t_end - 1, `${id}: runs overlap`);
    for (const run of runs) assert.ok(run.t_end > run.t_start && run.t_end <= pack.manifest.clock.duration_ms + 20000, `${id}: ${run.mode}`);
    // every ventilator mode event the pack carries matches a run start (the contract's 60 s rule is the same)
    const events = pack.events.filter((event) => /^Ventilator mode/i.test(event.label));
    for (const event of events) assert.ok(running.some((run) => Math.abs(run.t_start - event.t_start) <= 11000), `${id}: event ${event.label} at ${event.t_start} has no run`);
    assert.equal(running.length, events.length, `${id}: ${running.length} runs vs ${events.length} mode events`);
    console.log(`  ${id}: ${running.map((run) => run.mode).join(" > ")}`);
  }
});
check("V3b modeRuns rules: a run under 60 s is no change; Standby is a run; the last run is kept; a frame gap over 30 s splits", () => {
  const rows = parsePhysio("t_rel_ms,vent_mode,vent_state,ppeak\n" + [
    ...Array.from({ length: 10 }, (_, i) => `${i * 10000},,Standby,`),
    ...Array.from({ length: 8 }, (_, i) => `${100000 + i * 10000},Manual,Running,5`),
    ...Array.from({ length: 3 }, (_, i) => `${180000 + i * 10000},VCV,Running,15`),
    ...Array.from({ length: 8 }, (_, i) => `${210000 + i * 10000},Manual,Running,6`),
    ...Array.from({ length: 12 }, (_, i) => `${290000 + i * 10000},VCV,Running,15`),
    `${410000},SIMV+PS,Running,12`,
  ].join("\n") + "\n");
  const runs = modeRuns(rows);
  assert.deepEqual(runs.map((run) => run.mode), ["Standby", "Manual", "VCV", "SIMV+PS"], "the 30 s VCV blip is absorbed; the single last frame is kept");
  assert.equal(runs[1].t_start, 100000);
  assert.equal(runs[2].t_start, 290000);
  assert.equal(runs[3].t_start, 410000);
  assert.equal(modeAt(rows, 105000), "Manual");
  assert.equal(modeAt(rows, 45000), "Standby");
  assert.equal(modeAt(rows, 600000), null, "older than 30 s is no mode");
  assert.deepEqual(modeRuns([]), []);
  assert.equal(hasVentilator(parsePhysio("t_rel_ms,hr\n0,70\n")), false);
  assert.equal(hasVentilator(rows), true);
});
check("V4 pulse beside HR only when they differ by more than 5; last recorded values with times; ventilator at the end", () => {
  const rows = parsePhysio("t_rel_ms,hr,spo2,pulse,nibp_sys,nibp_dia,etco2,rr,vent_mode,vent_state\n0,80,98,80,,,,,Manual,Running\n10000,82,98,76,,,,,Manual,Running\n20000,82,98,75,120,70,33,14,Manual,Running\n30000,,,,,,,,,Standby\n");
  assert.equal(differingPulse(rows, 5000), null, "equal");
  assert.deepEqual(differingPulse(rows, 12000), { hr: 82, pulse: 76 }, "82 vs 76 differ by 6");
  assert.deepEqual(differingPulse(rows, 10000), { hr: 82, pulse: 76 });
  assert.deepEqual(differingPulse(rows, 20000), { hr: 82, pulse: 75 }, "the current row is the latest one with both");
  assert.equal(differingPulse(parsePhysio("t_rel_ms,hr,pulse\n0,80,85\n"), 0), null, "exactly 5 is not more than 5");
  assert.equal(differingPulse(parsePhysio("t_rel_ms,hr,pulse\n0,,85\n"), 0), null, "hr missing");
  assert.equal(differingPulse(rows, 100000), null, "older than 30 s");
  const last = lastRecorded(rows);
  assert.deepEqual(last.map((item) => [item.label, item.text, item.t]), [["HR", "82", 20000], ["SpO₂", "98%", 20000], ["NIBP", "120/70", 20000], ["EtCO₂", "33", 20000], ["RR", "14", 20000]]);
  assert.deepEqual(ventAtEnd(rows), { mode: "Manual", since: 0, standbySince: 30000 });
  assert.equal(ventAtEnd(parsePhysio("t_rel_ms,hr\n0,70\n")), null);
});
check("V5 alarm clusters: overlapping or near marks merge into one chip with a count; priority is the highest; singles stay singles", () => {
  const mk = (id, a, b, priority) => ({ id, t_start: a, t_end: b, label: id, priority });
  const clusters = clusterAlarms([mk("a", 0, 5000, "low"), mk("b", 4000, 9000, "high"), mk("c", 200000, 201000, "medium"), mk("d", 50000, 52000, "none")], 10000);
  assert.deepEqual(clusters.map((c) => [c.items.length, c.priority]), [[2, "high"], [1, "none"], [1, "medium"]]);
  assert.deepEqual(clusters[0].items.map((i) => i.id), ["a", "b"]);
  assert.deepEqual(clusterAlarms([], 1000), []);
  assert.equal(clusterAlarms([{ id: "x", t_start: 0, t_end: 1, label: "x" }], 10)[0].priority, undefined, "no priority in the rows, none claimed");
  assert.deepEqual(alarmCounts([mk("a", 0, 1), mk("a", 5, 6), mk("b", 7, 8)]).map((c) => [c.label, c.count]), [["a", 2], ["b", 1]]);
  assert.equal(isAlarmEcho([mk("a", 1000, 5000)], { kind: "physio", t_start: 1500, t_end: 5200 }), true);
  assert.equal(isAlarmEcho([mk("a", 1000, 5000)], { kind: "process", t_start: 1000, t_end: 5000 }), false);
  assert.equal(isAlarmEcho([mk("a", 1000, 5000)], { kind: "physio", t_start: 9000, t_end: 9500 }), false);
});
check("V6 packs with device rows: alarm count equals the onset rows; technical notices stay out of alarms; no bare code in a label", () => {
  let seen = 0;
  for (const [id] of Object.entries(all)) {
    const file = join(folderOf(id), "tracks/devices.jsonl");
    if (!existsSync(file)) continue;
    const rows = readFileSync(file, "utf8").split("\n").filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
    const onsets = rows.filter((row) => /^alarm onset:/.test(row.event ?? "")).length;
    const inopOnsets = rows.filter((row) => /^inop onset:/.test(row.event ?? "")).length;
    const pack = all[id];
    const orphanEnds = pack.alarms.filter((alarm) => alarm.t_start === rows.find((row) => /^(alarm|inop) /.test(row.event ?? ""))?.t_rel_ms && !alarm.still_active).length;
    assert.ok(pack.alarms.length >= onsets && pack.alarms.length <= onsets + orphanEnds + 2, `${id}: ${pack.alarms.length} alarms vs ${onsets} onsets`);
    assert.ok(pack.inops.length >= inopOnsets, `${id}: inops`);
    assert.ok(pack.alarms.every((alarm) => !/\(\d{3,}\)|\b\d{4,}\b/.test(alarm.label)), `${id}: a bare code is in a label`);
    assert.ok(!pack.alarms.some((alarm) => /lead off|sensor off|no pulse$/i.test(alarm.label) && rows.some((row) => row.kind === "inop" && row.label && alarm.label.startsWith(row.label))), `${id}: an inop in alarms`);
    assert.equal(pack.deviceStates.length, rows.filter((row) => row.kind === "state").length, `${id}: state rows`);
    if (rows.some((row) => row.kind === "alarm")) { assert.ok(pack.alarms.every((alarm) => alarm.priority), `${id}: priorities`); seen += 1; }
  }
  assert.ok(seen >= 1, "no pack with 1.3 alarm rows");
});
check("V7 Night chat from the rows: ventilator modes and changes, peak airway pressure, lowest SpO2, alarms by label with counts, the table times", () => {
  assert.ok(ventPacks.length >= 1);
  for (const [id, pack] of ventPacks) {
    const csv = readFileSync(join(folderOf(id), "tracks/physio.csv"), "utf8").trim().split("\n");
    const head = csv[0].split(",");
    const col = (name) => head.indexOf(name);
    const values = (name) => csv.slice(1).map((line) => line.split(",")[col(name)]).filter((cell) => cell !== "" && cell !== undefined).map(Number);
    const peak = Math.max(...values("ppeak"));
    const rawPeakRow = csv.slice(1).find((line) => Number(line.split(",")[col("ppeak")]) === peak);
    const a = extractiveAnswer("What was the peak airway pressure?", pack);
    assert.ok(a.answer.includes(`${peak} cmH2O`), `${id}: ${a.answer}`);
    assert.ok(a.citations.length === 1 && Math.abs(a.citations[0].t_start + 5000 - Number(rawPeakRow.split(",")[0])) < 1, `${id}: citation at the peak row`);
    const low = Math.min(...withProbeRule(pack.physio).map((r) => r.spo2).filter((v) => v !== null && v >= 50));
    const b = extractiveAnswer("What was the lowest SpO2?", pack);
    assert.ok(b.answer.includes(`${low}%`), `${id}: ${b.answer}`);
    const runs = modeRuns(pack.physio).filter((run) => run.mode !== "Standby");
    const v = extractiveAnswer("How was the patient ventilated?", pack);
    for (const run of runs) assert.ok(v.answer.includes(run.mode), `${id}: ${run.mode} in ${v.answer}`);
    const changes = runs.filter((run, i) => i > 0 && run.mode !== runs[i - 1].mode).length;
    assert.ok(new RegExp(`changed ${changes} ${changes === 1 ? "time" : "times"}|no change`).test(v.answer), `${id}: ${v.answer}`);
    assert.ok(/\b\d\d:\d\d:\d\d\b/.test(v.answer), `${id}: times on the room clock`);
    const mode = extractiveAnswer("What were the ventilator modes and when did they change?", pack);
    assert.equal(mode.answer, v.answer);
    // alarms by label with counts equal the rows
    const counts = {};
    for (const alarm of pack.alarms) counts[alarm.label] = (counts[alarm.label] ?? 0) + 1;
    const al = extractiveAnswer("Any alarms?", pack);
    assert.ok(al.answer.startsWith(`${pack.alarms.length} alarms:`), `${id}: ${al.answer.slice(0, 80)}`);
    for (const [label, n] of Object.entries(counts)) assert.ok(al.answer.includes(`${label} ${n}`), `${id}: "${label} ${n}" in ${al.answer}`);
    assert.ok(!/\(\d{3,}\)/.test(al.answer), `${id}: no bare code in the alarm answer`);
    assert.ok(al.citations.length >= 1 && al.citations.every((c) => c.t_end >= c.t_start));
    // the table
    const on = pack.milestones.find((m) => m.kind === "patient_on_table");
    const off = pack.milestones.find((m) => m.kind === "table_empty");
    const t = extractiveAnswer("When did the patient come onto the table and when did they leave it?", pack);
    if (on || off) {
      if (on) assert.ok(/came onto the table at \d\d:\d\d:\d\d/.test(t.answer), `${id}: ${t.answer}`);
      if (off) assert.ok(/table was empty from \d\d:\d\d:\d\d/.test(t.answer), `${id}: ${t.answer}`);
    }
  }
});
check("V7b the row answers fall back where the rows are missing: no ventilator rows, the old answers stay; a pack without 1.3 alarm rows keeps its authored alarm answer", () => {
  const plain = { ...packs.tkr, physio: packs.tkr.physio.map((row) => ({ ...row, ppeak: null, vent_mode: null, vent_state: null })) };
  assert.equal(extractiveAnswer("What was the peak airway pressure?", plain).answer === "Not in the record." || !/cmH2O/.test(extractiveAnswer("What was the peak airway pressure?", plain).answer), true);
  assert.ok(!/ventilator mode changed/i.test(extractiveAnswer("How was the patient ventilated?", plain).answer));
  const tkrAlarm = extractiveAnswer("Any alarms?", packs.tkr).answer;
  assert.ok(!/^\d+ alarms:/.test(tkrAlarm) || packs.tkr.alarms.some((alarm) => alarm.priority), tkrAlarm);
});
check("V8 case list: private packs in manifest order (by the clock start), labelled with their procedure; no id is named", () => {
  const privateItems = list.filter((item) => item.private);
  const starts = privateItems.map((item) => Date.parse(JSON.parse(readFileSync(join(folderOf(item.id), "manifest.json"), "utf8")).clock.t0));
  assert.deepEqual(starts, [...starts].sort((a, b) => a - b), "private packs are listed by start time");
  assert.ok(list.findIndex((item) => item.private) > list.findLastIndex((item) => !item.private) || !list.some((item) => item.private), "public packs first");
  for (const item of privateItems) {
    const meta = JSON.parse(readFileSync(join(folderOf(item.id), "meta.json"), "utf8"));
    // R93: the label names no camera maker.
    const written = meta.case_label?.trim() || JSON.parse(readFileSync(join(folderOf(item.id), "manifest.json"), "utf8")).procedure;
    assert.equal(item.label, written.replace(/\b(?:mindray\s+)?hy-?led\s+light camera\b/gi, "Operation light camera"), item.id);
    assert.ok(!/Mindray|HyLED/i.test(item.label), `${item.id}: the label names a maker`);
  }
});
check("V9 the viewer reads no pack id: no id in src (except the public default list), check-packs names none", () => {
  const src = [uiSource(), readFileSync(join(root, "src/app/page.tsx"), "utf8"), readFileSync(join(root, "src/lib/vent.ts"), "utf8")].join("\n");
  assert.ok(!/x7TDbyB4H9FOgRwUZDWl|open-maxfac-hyled|ot3-2026/.test(src));
  assert.ok(!/useState\("sim-lap-chole"\)|readCase\("sim-lap-chole"\)/.test(src), "the first listed pack opens, not a named one");
  const self = readFileSync(join(root, "scripts/check-packs.mjs"), "utf8");
  assert.ok(!/const IDS\s*=/.test(self) && !/readCase\("(x7TD|open-max|sim-lap|track-a)/.test(self));
});

const NOTE_FILES = { "even-tkr-v0": "tkr-beat-sheet.json", "even-open-facial-repair-v0": "open-facial-repair-beat-sheet.json", "generic-operative-note-v0": "generic-operative-note-sheet.json", "even-lap-chole-v0": "lap-chole-beat-sheet.json" };
const readSheet = (file) => JSON.parse(readFileSync(join(root, "lib/note-agent", file), "utf8"));
check("NP-1 sheets are complete in lib/note-agent: extra slots, spoken lines, never-ask list, dictation order and cap live in each sheet file; every spoken question sits on a real slot, is short, ends in a question mark and is not on the never-ask list", () => {
  assert.ok(!existsSync(join(root, "src/lib/note-agent/sheet-extras.json")), "no second source of truth for the sheets");
  const REQUIRED = ["Surgeon and assistants", "Anaesthetist and type of anaesthesia", "Pre-operative diagnosis", "Post-operative diagnosis", "Procedure performed", "Findings", "Specimens sent", "Implants with identifiers", "Estimated blood loss", "Complications", "Counts correct", "Drains", "Post-operative instructions", "Date and time", "Signature"];
  for (const [id, file] of Object.entries(NOTE_FILES)) {
    const sheet = readSheet(file);
    assert.equal(sheet.id, id);
    const ids = sheet.slots.map((slot) => slot.id);
    assert.equal(new Set(ids).size, ids.length, `${id}: a slot twice`);
    if (id === "even-lap-chole-v0") { assert.ok(sheet.slots.filter((slot) => slot.mouth.say).length >= 10); continue; }
    assert.equal(sheet.policy.max_gap_questions_per_session, 3, `${id}: the cap`);
    const spoken = sheet.slots.filter((slot) => slot.mouth.say);
    assert.ok(spoken.length >= 8, `${id}: questions`);
    for (const slot of spoken) {
      assert.ok(slot.mouth.say.length <= 70 && slot.mouth.say.endsWith("?"), `${id}/${slot.id}: ${slot.mouth.say}`);
      assert.ok(!sheet.policy.never_mouth.includes(slot.id), `${id}: ${slot.id} is never asked`);
      assert.ok(!/\b(?:patient|name|uhid|phone)\b/i.test(slot.mouth.say), slot.mouth.say);
      assert.ok(sheet.policy.mouth_priority.includes(slot.id), `${id}: ${slot.id} has a place in the dictation order`);
    }
    for (const slot of sheet.slots.filter((item) => !item.mouth.say)) assert.equal(slot.mouth.allowed_if, "never", `${id}/${slot.id}: no question, no allowance`);
    for (const slotId of [...sheet.policy.never_mouth, ...sheet.policy.mouth_priority]) assert.ok(ids.includes(slotId), `${id}: ${slotId}`);
    assert.equal(new Set(sheet.policy.mouth_priority).size, sheet.policy.mouth_priority.length);
    // The order a surgeon dictates: team and anaesthesia first, instructions last.
    const order = sheet.policy.mouth_priority;
    assert.equal(order[0], "surgeon_assistants", `${id}: team first`);
    assert.ok(/^anaesthesia/.test(order[1]), `${id}: anaesthesia second`);
    assert.equal(order.at(-1), "postop_plan", `${id}: instructions last`);
    assert.ok(order.indexOf("postop_diagnosis") > order.indexOf("complications"), `${id}: post-operative diagnosis late`);
    for (const need of ["surgeon_assistants", "postop_diagnosis", "specimens", "counts"]) assert.ok(ids.includes(need), `${id}: ${need}`);
  }
  // The required elements: one file, mapped to slots per sheet, marked unsourced; the screen never says where the names come from.
  const nabh = JSON.parse(readFileSync(join(root, "lib/note-agent/nabh-elements.json"), "utf8"));
  assert.equal(nabh.source, "unsourced");
  assert.deepEqual(nabh.elements.map((item) => item.element).sort(), [...REQUIRED].sort());
  assert.deepEqual(Object.keys(nabh.sheets).sort(), Object.keys(NOTE_FILES).sort());
  for (const [id, file] of Object.entries(NOTE_FILES)) {
    const ids = new Set(readSheet(file).slots.map((slot) => slot.id));
    for (const [element, cover] of Object.entries(nabh.sheets[id])) {
      assert.ok(nabh.elements.some((item) => item.id === element && !item.by), `${id}: ${element}`);
      assert.ok(cover.slots.length, `${id}/${element}`);
      for (const slot of cover.slots) assert.ok(ids.has(slot), `${id}: ${element} names ${slot}`);
      if (cover.match) new RegExp(cover.match, "i");
    }
    if (id !== "even-lap-chole-v0") for (const item of nabh.elements.filter((entry) => !entry.by)) assert.ok(nabh.sheets[id][item.id], `${id}: ${item.element} is covered`);
  }
  assert.ok(["Surgeon and assistants", "Post-operative diagnosis", "Counts correct"].every((name) => nabh.elements.some((item) => item.element === name && !nabh.sheets["even-lap-chole-v0"][item.id])), "lap has no slot for these; they are reported, never listed empty");
});
check("NP-2 speech route voices only the say lines of the sheets, refuses the rest before it looks at the key; the route takes the lines from one list", () => {
  const route = readFileSync(join(root, "src/app/api/note-agent/speech/route.ts"), "utf8");
  assert.ok(/speakableLines\(\)\.has\(text\)/.test(route) && !/beat-sheet\.json/.test(route));
  assert.ok(route.indexOf("speakableLines") < route.indexOf("ELEVENLABS_API_KEY"), "the text is checked before the key");
  const extras = readFileSync(join(root, "src/lib/note-agent/extras.ts"), "utf8");
  assert.ok(/allSheets\(\)/.test(extras) && !/sheet-extras/.test(extras) && !/lap-chole-beat-sheet/.test(extras), "the lines come from the sheets themselves");
});
check("NP-3 the stale copy src/lib/note-agent/lap-chole-beat-sheet.json is gone and nothing names it; the viewer and the checks read the sheets from lib/note-agent", () => {
  assert.ok(!existsSync(join(root, "src/lib/note-agent/lap-chole-beat-sheet.json")));
  const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? (entry.name === "node_modules" || entry.name === ".next" ? [] : walk(join(dir, entry.name))) : [join(dir, entry.name)]);
  for (const file of [...walk(join(root, "src")), ...walk(join(root, "scripts")).filter((name) => !name.endsWith("check-packs.mjs"))].filter((name) => /\.(?:tsx?|mjs|json)$/.test(name))) {
    assert.ok(!/src\/lib\/note-agent\/lap-chole|\.\/lap-chole-beat-sheet/.test(readFileSync(file, "utf8")), file);
  }
});
check("NP-4 build-note-seed can seed the added slots (specimens, counts) because it reads the complete sheets", () => {
  const dir = mkdtempSync(join(tmpdir(), "orbox-seed-"));
  mkdirSync(join(dir, "derived"), { recursive: true });
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ case_id: "seed-fixture", clock: { t0: "2026-11-11T08:00:00Z", duration_ms: 3600000 }, flag: "simulated", procedure: "Total knee replacement", sources: [], offsets: {} }));
  writeFileSync(join(dir, "meta.json"), JSON.stringify({ procedure: "Total knee replacement" }));
  writeFileSync(join(dir, "derived/role.json"), JSON.stringify({ orders_placed: ["Specimen sent for histopathology.", "Swab and needle counts are correct."] }));
  execFileSync("node", ["scripts/build-note-seed.mjs", dir], { cwd: root, stdio: "pipe" });
  const seed = JSON.parse(readFileSync(join(dir, "derived/note_seed.json"), "utf8"));
  const slots = seed.items.map((item) => item.slot);
  assert.ok(slots.includes("specimens") && slots.includes("counts"), slots.join());
  rmSync(dir, { recursive: true, force: true });
});
check("NP-5 N8: ELEVENLABS_BASE_URL is honoured only for 127.0.0.1 or outside production, in both speech routes", () => {
  const was = [process.env.ELEVENLABS_BASE_URL, process.env.NODE_ENV];
  const base = (url, mode) => { process.env.ELEVENLABS_BASE_URL = url; process.env.NODE_ENV = mode; return speechBase(); };
  try {
    assert.equal(base("http://127.0.0.1:43931/", "production"), "http://127.0.0.1:43931");
    for (const stray of ["https://example.org", "http://localhost:43931", "http://127.0.0.1.evil.example", "http://[::1]:1", "ftp://127.0.0.1", "not a url", "http://user@evil.example/"]) assert.equal(base(stray, "production"), "https://api.elevenlabs.io", stray);
    assert.equal(base("https://stand-in.example", "development"), "https://stand-in.example");
    assert.equal(base("", "production"), "https://api.elevenlabs.io");
  } finally { [process.env.ELEVENLABS_BASE_URL, process.env.NODE_ENV] = was; if (was[0] === undefined) delete process.env.ELEVENLABS_BASE_URL; }
  for (const route of ["speech", "speech-token"]) {
    const source = readFileSync(join(root, `src/app/api/note-agent/${route}/route.ts`), "utf8");
    assert.ok(/speechBase\(\)/.test(source) && !/process\.env\.ELEVENLABS_BASE_URL/.test(source), route);
  }
});
const proseDir = mkdtempSync(join(tmpdir(), "orbox-prose-"));
{
  const pack = join(proseDir, "code-prose");
  execFileSync("cp", ["-r", join(root, "scripts/fixtures/role-pack"), pack]);
  const events = JSON.parse(readFileSync(join(pack, "derived/events.json"), "utf8"));
  events[0].note = "NIBP high (150038) alarm, medium priority, lasted 12 s.";
  writeFileSync(join(pack, "derived/events.json"), JSON.stringify(events));
  writeFileSync(join(pack, "derived/role.json"), JSON.stringify({ what_changed: [{ event_id: events[0].id, text: "NIBP high (150038) alarm, medium priority, at 12:04." }] }));
  symlinkSync(pack, join(linked, "code-prose"));
}
const proseRead = await readCase("code-prose");
check("NP-6 G7: pack prose that names an alarm loses its bracketed device code, as the alarm lane's label does; no pack shows one in events, clips or the role prose", () => {
  assert.equal(alarmProse("NIBP high (150038) alarm, medium priority"), "NIBP high alarm, medium priority");
  assert.equal(alarmProse("Pressure 120 over 80 (stable)"), "Pressure 120 over 80 (stable)");
  // N19: a clinical number in brackets is not a device code. Only alarm prose, or a number in the device-code range (six digits starting 1), loses it.
  for (const kept of ["Blood loss (500) mL", "Estimated blood loss (1500) mL", "Swab count (120) correct", "Fluid (250) mL given"]) assert.equal(alarmProse(kept), kept, kept);
  assert.equal(alarmProse("Alarm (900) acknowledged"), "Alarm acknowledged", "a bracketed number in alarm prose is a code");
  assert.equal(alarmProse("Event code (150038) logged"), "Event code logged", "a number in the device-code range is a code even outside alarm prose");
  assert.deepEqual(alarmProseDeep({ a: ["ABP mean (150039) low"], b: 3 }), { a: ["ABP mean low"], b: 3 });
  assert.ok(!JSON.stringify([proseRead.events, proseRead.clips, proseRead.role]).match(/\(1\d{5}\)/), "a code reached the pack the viewer reads");
  assert.match(proseRead.role.what_changed[0].text, /^NIBP high alarm, medium priority/);
  assert.match(proseRead.events[0].note, /^NIBP high alarm, medium priority, lasted 12 s\./);
  for (const [id, item] of Object.entries(all)) assert.ok(!JSON.stringify([item.events, item.clips, item.role]).match(/\(1\d{5}\)/), id);
  rmSync(proseDir, { recursive: true, force: true });
});
check("NP-7 G11 G12: the film cards print no clip source and the film has no caption model line", () => {
  const src = uiSource();
  assert.ok(!/\{clip\.source\}/.test(src), "a clip's source id is not printed");
  assert.ok(!/captionModelLine|data-caption-model/.test(src), "no caption model line");
});

check("NP-8 N22 N23: abp_map is read from the rows and shown beside sys/dia; PACU last recorded and Night answer arterial pressure and the lowest and highest blood pressure from the rows (arterial where the pack has it, else the cuff), never from an alarm", () => {
  const rows = parsePhysio("t_rel_ms,abp_sys,abp_dia,abp_map,hr\n1000,120,70,87,80\n2000,,,,81\n3000,95,50,65,82\n");
  assert.deepEqual([rows[0].sys, rows[0].dia, rows[0].abp_map], [120, 70, 87]);
  assert.equal(rows[1].abp_map, null, "an empty cell is missing, never 0");
  assert.equal(latestArterial(rows, 3500).map, 65);
  assert.deepEqual(latestArterial(rows, 3500), { sys: 95, dia: 50, map: 65 });
  const withArterial = Object.entries(all).filter(([, pack]) => pack.physio.some((row) => row.sys !== null && row.dia !== null));
  const cuffOnly = Object.entries(all).filter(([, pack]) => pack.manifest.flag === "real" && !pack.physio.some((row) => row.sys !== null) && pack.physio.some((row) => row.nibp_sys !== null && row.nibp_dia !== null));
  for (const [id, pack] of withArterial) {
    const arterial = pack.physio.filter((row) => row.sys !== null && row.dia !== null);
    const last = arterial[arterial.length - 1];
    const shown = lastRecorded(pack.physio).find((item) => item.label === "ABP");
    assert.ok(shown, `${id}: last recorded has the arterial pressure`);
    assert.ok(shown.text.startsWith(`${last.sys}/${last.dia}`) && (last.abp_map === null || shown.text.includes(`(${last.abp_map})`)), `${id}: ${shown.text}`);
    assert.equal(shown.t, last.t);
    // The artefact rule of contract 1.4 (a flush or a zeroing is not a pressure) and single-bucket spikes are left out, as the pack's own answers do.
    const ibp = (pack.inops ?? []).filter((span) => /ibp|arterial|\babp\b|invasive|transducer/i.test(span.label));
    const real = arterial.filter((row) => !ibp.some((span) => row.t >= span.t_start && row.t <= span.t_end) && !(row.abp_map !== null && (row.abp_map >= 190 || row.abp_map < 30)) && row.sys <= 250 && row.dia <= 180 && row.dia >= 25 && row.sys > row.dia)
      .filter((row, at, list) => { const a = list[at - 1], b = list[at + 1]; if (!a || !b || row.t - a.t > 30000 || b.t - row.t > 30000) return true; const sp = (k) => (row[k] - a[k]) * (row[k] - b[k]) > 0 && Math.abs(row[k] - a[k]) > 40 && Math.abs(row[k] - b[k]) > 40; return !(sp("sys") || sp("dia")); });
    const low = real.reduce((best, row) => (row.sys < best.sys ? row : best));
    const high = real.reduce((best, row) => (row.sys > best.sys ? row : best));
    const ask = (q) => extractiveAnswer(q, pack).answer;
    assert.ok(ask("What was the arterial pressure?").includes(`${low.sys}/${low.dia}`) && ask("What was the arterial pressure?").includes(`${high.sys}/${high.dia}`), `${id}: arterial pressure answered from the rows`);
    assert.ok(ask("What was the lowest blood pressure?").includes(`${low.sys}/${low.dia}`) && !/alarm/i.test(ask("What was the lowest blood pressure?")), `${id}: ${ask("What was the lowest blood pressure?")}`);
    assert.ok(ask("What was the highest blood pressure?").includes(`${high.sys}/${high.dia}`), id);
    if (low.abp_map !== null) assert.ok(ask("What was the lowest blood pressure?").includes(`mean ${low.abp_map}`), `${id}: the mean beside sys/dia`);
  }
  for (const [id, pack] of cuffOnly) {
    const cuff = pack.physio.filter((row) => row.nibp_sys !== null && row.nibp_dia !== null);
    const low = cuff.reduce((best, row) => (row.nibp_sys < best.nibp_sys ? row : best));
    assert.ok(extractiveAnswer("What was the lowest blood pressure?", pack).answer.includes(`${low.nibp_sys}/${low.nibp_dia}`), `${id}: the cuff rows answer when there is no arterial line`);
    assert.equal(extractiveAnswer("What was the arterial pressure?", pack).answer, "Not in the record.", `${id}: no arterial line, no arterial pressure`);
  }
});


// ---- demo-noteprop addendum 5 (N27-N35, the reviewer's scenarios from r4)
const { createJiti } = await import("jiti");
const jiti = createJiti(import.meta.url, { alias: { "@": join(root, "src") } });
const answerLib = await jiti.import(join(root, "src/lib/note-agent/answer.ts"));
const replyLib = await jiti.import(join(root, "src/lib/note-agent/reply.ts"));
const extrasLib = await jiti.import(join(root, "src/lib/note-agent/extras.ts"));
const noteLib = await jiti.import(join(root, "src/lib/note-agent.ts"));
const genericSheet = JSON.parse(readFileSync(join(root, "lib/note-agent/generic-operative-note-sheet.json"), "utf8"));
const slotOf = (id) => genericSheet.slots.find((slot) => slot.id === id);
const asked = (id) => extrasLib.markAsked(extrasLib.startState("r5", genericSheet, null, []), slotOf(id));

for (const [id, text] of [["drains", "Yes please, suction."], ["drains", "Yeah yeah, carry on."], ["drains", "No, not yet."], ["drains", "Nahi pata."], ["drains", "Nobody told me."], ["counts", "Yes, go ahead."], ["counts", "No, not yet."], ["counts", "Nahi pata."], ["counts", "Sister is still counting."], ["counts", "Not done yet, wait."], ["surgeon_assistants", "Ask Dr Rao."], ["surgeon_assistants", "Sister, suction please."], ["surgeon_assistants", "Nahi pata."], ["anaesthesia", "Ask the anaesthesia team."], ["anaesthesia", "Nahi pata, baad mein."], ["blood_loss", "Ask anaesthesia, they measured."], ["blood_loss", "No, not yet."], ["drains", "No idea, ask the resident."]]) {
  const verdict = answerLib.rulesAnswer("q", slotOf(id), text);
  check(`R5-1 rules do not file "${text}" under ${id}`, () => assert.equal(verdict.answer, false));
}
for (const [id, text] of [["drains", "No drain was placed."], ["drains", "Yes, one drain."], ["drains", "Haan ji, ek drain."], ["counts", "Haan ji, sahi hai."], ["counts", "Counts correct, two times."], ["surgeon_assistants", "Dr Sharma aur Dr Nair."], ["anaesthesia", "Spinal tha."], ["blood_loss", "Half a litre."], ["blood_loss", "Not much, maybe 50 ml."]]) {
  check(`R5-1 rules still file the answer "${text}" under ${id}`, () => assert.equal(answerLib.rulesAnswer("q", slotOf(id), text).answer, true));
}
await (async () => {
  const savedKey = process.env.JEV_API_KEY, savedClass = process.env.NOTE_ANSWER_CLASSIFIER, savedFetch = globalThis.fetch;
  const call = async (noul, text = "Dr Mehra assisted.", mode = "ok") => {
    const seen = [];
    globalThis.fetch = async (url, init) => { seen.push({ url: String(url), init }); if (mode === "throw") throw new Error("down"); if (mode === "slow") await new Promise((resolve, reject) => { const t = setTimeout(resolve, 3000); init.signal.addEventListener("abort", () => { clearTimeout(t); reject(Object.assign(new Error("aborted"), { name: "AbortError" })); }); }); return new Response(JSON.stringify({ model: "jev-latest", answers: { w3: { type: "noul", noul } }, usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200 }); };
    const verdict = await answerLib.jevAnswer("Who assisted?", slotOf("surgeon_assistants"), text);
    return { verdict, seen };
  };
  try {
    process.env.JEV_API_KEY = "test-key-not-real"; delete process.env.NOTE_ANSWER_CLASSIFIER;
    check("R5-1 jev is the default classifier when JEV_API_KEY is set, rules when it is not", () => { assert.equal(answerLib.classifierName(), "jev"); delete process.env.JEV_API_KEY; assert.equal(answerLib.classifierName(), "rules"); process.env.JEV_API_KEY = "test-key-not-real"; });
    const hit = await call(0.95);
    check("R5-1 jev: one call with state {question, element, reply}, wording w3, Bearer key; P(yes) >= 0.9 files", () => {
      assert.equal(hit.seen.length, 1); assert.equal(hit.seen[0].url, "https://api.typesafe.ai/v1/systemone");
      const body = JSON.parse(hit.seen[0].init.body);
      assert.deepEqual(Object.keys(body.state).sort(), ["element", "question", "reply"]); assert.equal(body.state.element, "surgeon_assistants");
      assert.deepEqual(Object.keys(body.questions), ["w3"]); assert.equal(body.questions.w3.type, "noul"); assert.equal(body.model, "jev-latest");
      assert.equal(hit.seen[0].init.headers.authorization, "Bearer test-key-not-real");
      assert.equal(hit.verdict.answer, true);
    });
    const below = await call(0.89);
    check("R5-1 jev: P(yes) 0.89 does not file", () => assert.equal(below.verdict.answer, false));
    const down = await call(0.99, "Ask Dr Rao.", "throw");
    check("R5-1 jev: an error falls back to the rules (a request is no answer)", () => assert.equal(down.verdict.answer, false));
    const fallbackAnswer = await call(0.1, "Dr Mehra and Dr Kulkarni.", "throw");
    check("R5-1 jev: an error falls back to the rules (a real answer is filed)", () => assert.equal(fallbackAnswer.verdict.answer, true));
    const started = Date.now();
    const slow = await call(0.99, "Dr Mehra assisted.", "slow");
    check("R5-1 jev: a call slower than 2.5 s is dropped and the rules decide", () => { assert.ok(Date.now() - started < 2900, `${Date.now() - started} ms`); assert.equal(slow.verdict.answer, true); });
    const pure = await call(0.99, "Okay, give me two minutes.");
    check("R5-1 jev: a plain time request spends no call", () => { assert.equal(pure.seen.length, 0); assert.equal(pure.verdict.answer, false); });
  } finally {
    globalThis.fetch = savedFetch; if (savedKey === undefined) delete process.env.JEV_API_KEY; else process.env.JEV_API_KEY = savedKey;
    if (savedClass === undefined) delete process.env.NOTE_ANSWER_CLASSIFIER; else process.env.NOTE_ANSWER_CLASSIFIER = savedClass;
  }
})();
await (async () => {
  const rules = answerLib.rulesAnswer;
  for (const [id, text] of [["drains", "One drain on the left, I'll check the size later."], ["surgeon_assistants", "Dr Rao assisted, I don't remember the scrub nurse."], ["anaesthesia", "GA with ETT, not sure about the tube size."]]) {
    const kind = await replyLib.classifyReply(genericSheet, asked(id), text, async (q, e, r) => rules(q, e, r));
    check(`R5-2 N32 a true answer with a stall phrase inside is kept (dictation, not dropped): ${id}`, () => assert.equal(kind, "dictation"));
  }
  for (const [id, text] of [["drains", "Nahi pata."], ["counts", "No, not yet."], ["surgeon_assistants", "Ask Dr Rao."], ["anaesthesia", "Not sure, let me check with the team."]]) {
    const kind = await replyLib.classifyReply(genericSheet, asked(id), text, async (q, e, r) => rules(q, e, r));
    check(`R5-2 N32 a bare stall or a request is still nothing for the note: ${text}`, () => assert.equal(kind, "filler"));
  }
})();

check("R5-3 N28 N33 spoken spans: a volume alone is never Blood loss; transfusion and the antibiotic have their own elements", () => {
  const generic = Object.entries(all).filter(([, pack]) => pack.manifest.note_agent === undefined || true).filter(([, pack]) => extrasLib.resolveSheet(pack.manifest)?.sheet.id === "generic-operative-note-v0");
  assert.ok(generic.length || !Object.keys(all).length, "a pack on the generic sheet");
  assert.ok(slotOf("transfusion") && slotOf("antibiotic_prophylaxis"), "the generic sheet has a transfusion and an antibiotic element");
  assert.ok(!slotOf("postop_plan").listen.includes("antibiotic"), "the antibiotic is not offered under Post-op plan");
  assert.ok(!slotOf("blood_loss").listen.some((term) => /^m?l$/i.test(term)), "units alone do not place a span");
  for (const [id, pack] of generic) {
    const resolved = extrasLib.resolveSheet(pack.manifest);
    const candidates = extrasLib.buildCandidates(resolved.sheet, pack.noteSeed, pack.transcript, pack.events, extrasLib.recordFacts(pack.manifest, pack.meta));
    for (const candidate of candidates.filter((item) => item.slot === "blood_loss")) assert.ok(/blood|bleed|loss|\bebl\b/i.test(candidate.text) || /blood ?loss|haemostasis/i.test(pack.events.find((event) => `v${event.id}` === candidate.id)?.kind ?? ""), `${id}: ${candidate.text}`);
    for (const candidate of candidates.filter((item) => /transfus|\bprbc\b|\bprpc\b|bags/i.test(item.text) && item.id.startsWith("v"))) assert.equal(candidate.slot, "transfusion", `${id}: ${candidate.text}`);
    for (const candidate of candidates.filter((item) => /antibiotic/i.test(item.text))) assert.notEqual(candidate.slot, "postop_plan", `${id}: ${candidate.text}`);
    const said = extrasLib.saidBloodLoss(pack.manifest, pack.noteSeed, pack.transcript, pack.events, extrasLib.recordFacts(pack.manifest, pack.meta));
    const bloodLine = candidates.filter((item) => item.slot === "blood_loss" && item.source !== "monitor" && /\d\s*(?:ml|l|litres?|liters?|cc)\b/i.test(item.text));
    assert.equal(Boolean(said), bloodLine.some((item) => !/expected|anticipated|estimated/i.test(item.text)), `${id}: the header EBL is only a said blood loss, never an IV order or an expected figure`);
  }
  for (const [id, pack] of Object.entries(all)) {
    const said = extrasLib.saidBloodLoss(pack.manifest, pack.noteSeed, pack.transcript, pack.events, extrasLib.recordFacts(pack.manifest, pack.meta));
    if (said) assert.ok(!pack.events.some((event) => event.lines?.length && /\b(?:expected|anticipated)\b/i.test(event.label) && said.value && event.label.includes(said.value.split(" ")[0]) && !/\b(blood|bleed)/i.test(event.label.replace(/expected|anticipated/gi, ""))), `${id}: an expected figure`);
  }
});

check("R5-4 N29 N30 N31 chat: the pack's own answers first; artefact rule; MAP from the mean; transfusion from transfusion events, never the blood loss", () => {
  for (const [id, pack] of Object.entries(all)) {
    const answers = pack.role?.answers ?? {};
    const ask = (q) => extractiveAnswer(q, pack).answer;
    for (const key of Object.keys(answers).filter((k) => /\?$/.test(k) && /pressure/i.test(k))) assert.equal(ask(key), answers[key].text ?? answers[key].answer, `${id}: ${key} reads the pack`);
    const hi = answers["Highest blood pressure?"]; const lo = answers["Lowest blood pressure?"];
    if (hi) { const want = (hi.text ?? hi.answer).match(/\d+\/\d+ \(mean \d+\)/)[0]; for (const q of ["Highest arterial pressure?", "What was the highest BP?", "highest blood pressure"]) if (!/arterial/.test(q) || /arterial/.test(hi.text ?? hi.answer)) assert.ok(ask(q).includes(want), `${id}: ${q} -> ${ask(q)}`); }
    if (lo) { const want = (lo.text ?? lo.answer).match(/\d+\/\d+ \(mean \d+\)/)[0]; assert.ok(ask("What was the lowest BP?").includes(want), id); }
    if (pack.physio.some((row) => row.abp_map !== null || row.nibp_map !== null)) {
      const map = ask("What was the MAP?");
      assert.ok(/mean/i.test(map) && /\d\d:\d\d:\d\d/.test(map) && !/alarm|limit|priority|Respiration|diastolic high/i.test(map), `${id}: ${map}`);
    }
    const transfused = ask("How much blood was transfused?");
    if (answers.transfusion) assert.equal(transfused, answers.transfusion.text ?? answers.transfusion.answer, `${id}: from the pack`);
    else assert.ok(!/blood loss|\brecorded\b|\bEBL\b/i.test(transfused), `${id}: ${transfused}`);
    assert.equal(ask("Was blood transfused?").includes("500 mL"), false, id);
  }
});

check("R5-5 the clock total is the patient window (on the table to table empty), not the capture span", () => {
  const { patientWindowMs } = require(join(build, "milestones.js"));
  for (const [id, pack] of Object.entries(all)) {
    const on = pack.milestones.find((item) => item.kind === "patient_on_table"); const off = [...pack.milestones].reverse().find((item) => item.kind === "table_empty");
    if (on && off && off.t_rel_ms > on.t_rel_ms) assert.equal(patientWindowMs(pack), off.t_rel_ms - on.t_rel_ms, id); else assert.equal(patientWindowMs(pack), null, id);
  }
  const src = uiSource();
  assert.ok(/timecode\(patientWindowMs\(pack\) \?\? duration\)/.test(src), "the player shows the patient window as its total");
});

check("R5-6 owner rule: no status phrase is drawn for a fact the pack does not hold (the views omit it)", () => {
  // The waveform strip belongs to another lane; its one overlay line is left out of this check.
  const text = uiSource().split("\n").filter((line) => !line.includes("bg-black/70 px-2 py-1")).join("\n");
  for (const phrase of ["Not in this pack", "NONE IN THIS PACK", "none in this pack", "None in pack\"", "No source spans", "No clinical lines in this pack", "Closed captions not in this pack"]) assert.ok(!text.includes(phrase), `or-box.tsx: ${phrase}`);
  assert.ok(!/Nothing in the record|nothing in the record/.test(readFileSync(join(root, "src/components/note-proposals.tsx"), "utf8")));
});

await (async () => {
  const { mkdtempSync: mk, readdirSync: ls, rmSync: rm } = await import("node:fs");
  const dir = mk(join(tmpdir(), "np5-store-"));
  process.env.ORBOX_NOTE_STORE_DIR = dir; delete process.env.DATABASE_URL;
  const store = await jiti.import(join(root, "src/lib/note-agent-store.ts"));
  const real = store.noteFileOps.read; let failures2 = 0, code = "EMFILE";
  try {
    const state = noteLib.emptyState ? noteLib.emptyState("r5-store", genericSheet, null) : { caseId: "r5-store" };
    await store.saveSession("r5-store", { state, committedText: "", commits: 0 }, null);
    const before = ls(dir).sort().join();
    store.noteFileOps.read = async (...args) => { if (failures2 > 0) { failures2 -= 1; const error = new Error(code); error.code = code; throw error; } return real(...args); };
    failures2 = 2;
    const loaded = await store.loadSession("r5-store");
    check("R5-7 N35 a transient read error (EMFILE) is retried and the note opens", () => { assert.ok(loaded); assert.equal(ls(dir).sort().join(), before, "nothing moved, no marker"); });
    failures2 = 99; code = "EBUSY";
    let threw = null; try { await store.loadSession("r5-store"); } catch (error) { threw = error; }
    check("R5-7 N35 a read error that does not pass fails the request in plain words, and never moves the file or leaves a marker", () => { assert.ok(threw && /try again/i.test(threw.message), String(threw)); assert.equal(ls(dir).sort().join(), before); });
    failures2 = 0; store.noteFileOps.read = real;
    const again = await store.loadSession("r5-store");
    check("R5-7 N35 after the error the note opens again as it was", () => assert.ok(again));
  } catch (error) { check("R5-7 N35 store", () => { throw error; }); } finally { store.noteFileOps.read = real; delete process.env.ORBOX_NOTE_STORE_DIR; rm(dir, { recursive: true, force: true }); }
})();

// ---- contract 1.5 waveform track: every pack that holds tracks/waves is checked by what it holds (the synthetic fixture always)
const waveIds = Object.keys(all).filter((id) => existsSync(join(folderOf(id), "tracks/waves/index.json")));
check("W1 a wave pack follows contract 1.5: index fields, chunk names, sizes of rate*60 int16 samples, minutes inside the channel's span, nothing else in the folder", () => {
  assert.ok(waveIds.includes("wave-fixture"), "the fixture is found");
  for (const id of waveIds) {
    const dir = join(folderOf(id), "tracks/waves");
    const index = JSON.parse(readFileSync(join(dir, "index.json"), "utf8"));
    assert.equal(index.contract, "1.5"); assert.equal(index.chunk_s, 60); assert.equal(index.missing, -32768); assert.equal(index.dtype, "int16le");
    assert.ok(index.channels.length > 0, id);
    const seen = new Set();
    for (const c of index.channels) {
      assert.match(c.id, /^[a-z][a-z0-9_]{0,23}$/, `${id} ${c.id}`);
      assert.ok(!seen.has(c.id), `${id}: duplicate ${c.id}`); seen.add(c.id);
      assert.ok(["ecg", "pleth", "abp", "co2", "resp", "other"].includes(c.group), `${id} ${c.id} group`);
      assert.ok(c.label && c.rate_hz > 0 && Number.isFinite(c.scale) && c.scale !== 0 && Number.isFinite(c.offset), `${id} ${c.id}`);
      assert.ok(c.t1_rel_ms > c.t0_rel_ms, `${id} ${c.id} span`);
      assert.ok(c.display_min === null || Number.isFinite(c.display_min)); assert.ok(c.display_max === null || Number.isFinite(c.display_max));
      assert.ok(Number.isInteger(c.rate_hz * 60), `${id} ${c.id}: rate*60 must be whole`);
      const files = existsSync(join(dir, c.id)) ? readdirSync(join(dir, c.id)) : [];
      assert.ok(files.length > 0, `${id} ${c.id}: no chunks`);
      for (const f of files) {
        assert.match(f, /^\d{5}\.bin$/, `${id} ${c.id}/${f}`);
        const minute = Number(f.slice(0, 5));
        assert.ok(minute >= Math.floor(c.t0_rel_ms / 60000) && minute <= Math.floor((c.t1_rel_ms - 1) / 60000), `${id} ${c.id}/${f} outside the span`);
        assert.equal(readFileSync(join(dir, c.id, f)).length, c.rate_hz * 60 * 2, `${id} ${c.id}/${f} size`);
      }
    }
    for (const entry of readdirSync(dir)) assert.ok(entry === "index.json" || seen.has(entry), `${id}: stray ${entry}`);
  }
});
check("W2 rows are ordered ECG leads (II, I, III, aVR, aVL, aVF, V), pleth, arterial, CO2, respiration, others; the default rows are II, V, pleth, arterial, CO2, respiration", () => {
  const ids = (list) => list.map((c) => c.id);
  const fixture = JSON.parse(readFileSync(join(folderOf("wave-fixture"), "tracks/waves/index.json"), "utf8")).channels;
  const shuffled = [...fixture].reverse();
  assert.deepEqual(ids(orderChannels(shuffled)), ["ecg_ii", "ecg_i", "ecg_iii", "ecg_avr", "ecg_avl", "ecg_avf", "ecg_v", "pleth", "abp", "co2", "resp"]);
  assert.deepEqual(ids(defaultChannels(shuffled)), ["ecg_ii", "ecg_v", "pleth", "abp", "co2", "resp"]);
  const noAbp = shuffled.filter((c) => c.id !== "abp" && c.id !== "resp");
  assert.deepEqual(ids(defaultChannels(noAbp)), ["ecg_ii", "ecg_v", "pleth", "co2"], "absent channels are simply not rows");
  const withCvp = [...shuffled, { ...fixture[0], id: "cvp", label: "CVP", group: "other" }];
  assert.deepEqual(ids(orderChannels(withCvp)).slice(7), ["pleth", "abp", "cvp", "co2", "resp"], "CVP follows the arterial row");
  assert.ok(!ids(defaultChannels(withCvp)).includes("cvp"), "CVP is for the opened view: a few minutes of data must not push CO2 down");
  const other = [...shuffled, { ...fixture[0], id: "temp_w", group: "other" }];
  assert.equal(ids(orderChannels(other)).at(-1), "temp_w");
  assert.ok(!ids(defaultChannels(other)).includes("temp_w"), "others are not default rows");
});
const checkAsync = async (name, fn) => { try { await fn(); console.log(`PASS ${name}`); } catch (error) { failures += 1; console.log(`FAIL ${name}: ${error.message}`); } };
await checkAsync("W3 the server readers return the file bytes and refuse odd names and links out of the pack", async () => {
  const id = "wave-fixture";
  const index = await readWaveIndex(id);
  assert.equal(index.channels.length, 11);
  const bytes = await readWaveChunk(id, "ecg_ii", "00001");
  assert.ok(bytes.equals(readFileSync(join(folderOf(id), "tracks/waves/ecg_ii/00001.bin"))));
  for (const [c, k] of [["ecg_ii", "00000.bin"], ["ecg_ii", "../index"], ["..", "00000"], ["ecg_v", "00001"], ["ecg_ii", "1"], ["ECG_II", "00000"], ["manifest", "00000"]]) assert.equal(await readWaveChunk(id, c, k), null, `${c}/${k}`);
  assert.equal(await readWaveIndex("role-fixture"), null);
  assert.equal(await readWaveIndex("../wave-fixture"), null);
});

// ---- viewer-rc: every meta and role field may be null or absent; nothing throws and nothing is invented from it
check("NL1 null meta and null role lists: the assistant answers every topic without throwing, prints no null/undefined and invents no drug or drain", () => {
  const base = { ...packs.open, meta: { ...packs.open.meta, asa: null, ebl: null, neuro: null, drain: null, medications: null, start: null, end: null, patient: null, team: null }, role: { ...packs.open.role, orders_placed: null, orders_now: null } };
  const bare = { ...base, events: [], clips: [], timeline: [], watchlist: [], alarms: [], transcript: [], noteSeed: null, handoff: { summary: "", actions: [] }, role: { orders_placed: null, orders_now: null } };
  for (const q of ["What was the ASA?", "What antibiotics were given?", "What are the orders now?", "Was a drain placed?", "How much blood was lost?", "When did the case start and end?", "What medications were given?", "Anything else?"]) {
    const a = extractiveAnswer(q, bare);
    assert.ok(!/\bnull\b|undefined/i.test(a.answer), `${q}: ${a.answer}`);
    assert.ok(!/was given\./.test(a.answer) && !/^No drain/i.test(a.answer), `${q}: ${a.answer}`);
  }
  const absent = { ...base, meta: { case_label: base.meta.case_label, banner: base.meta.banner, procedure: base.meta.procedure, date: base.meta.date }, role: {} };
  for (const q of ["What was the ASA?", "What antibiotics were given?", "What are the orders now?"]) extractiveAnswer(q, absent);
});

// ---- viewer-rc-2: last recorded and plain vital questions follow the pack rule (bounds, 5 in-window minutes, artefact rule), room-clock times
const BOUND = { spo2: [50, 100], hr: [30, 250], pulse: [30, 250], etco2: [10, 100], rr: [4, 60], nsys: [50, 260], ndia: [20, 160], sys: [40, 260], dia: [15, 140], map: [25, 170] };
const inb = (v, [lo, hi]) => v !== null && v !== undefined && v >= lo && v <= hi;
const clock = (pack, ms) => { const d = new Date(Date.parse(pack.manifest.clock.t0) + ms + 330 * 60000); return d.toISOString().slice(11, 19); };
const t0Offset = (pack) => /\+05:30$/.test(pack.manifest.clock.t0);
const recordedPacks = Object.entries(all).filter(([, pack]) => pack.physio.length > 20 && t0Offset(pack) && pack.manifest.flag === "real");
check("LR1 R1 'Last recorded' takes only the last 5 minutes inside the patient window, inside the plausibility bounds; no EtCO2 2, no SpO2 from a probe-off bucket; a value older than the window is not shown", () => {
  assert.ok(recordedPacks.length > 0, "no recorded pack");
  for (const [id, pack] of recordedPacks) {
    const off = [...pack.milestones].reverse().find((m) => m.kind === "table_empty");
    const on = pack.milestones.find((m) => m.kind === "patient_on_table");
    const end = off ? off.t_rel_ms : pack.physio.at(-1).t;
    const start = Math.max(end - 300000, on ? on.t_rel_ms : -Infinity);
    const inWin = withProbeRule(pack.physio).filter((r) => r.t >= start && r.t <= end);
    const shown = Object.fromEntries(lastRecorded(pack.physio, lastValueWindow(pack)).map((item) => [item.label, item]));
    const expect = (label, pick) => { const row = [...inWin].reverse().find(pick); if (!row) assert.equal(shown[label], undefined, `${id}: ${label} must not be shown (nothing valid in the window)`); else { assert.ok(shown[label], `${id}: ${label} missing`); assert.equal(shown[label].t, row.t, `${id}: ${label} time`); } };
    expect("HR", (r) => inb(r.hr, BOUND.hr));
    expect("SpO₂", (r) => inb(r.spo2, BOUND.spo2) && !(r.pulse !== null && !inb(r.pulse, BOUND.pulse)));
    expect("EtCO₂", (r) => inb(r.etco2, BOUND.etco2));
    expect("RR", (r) => inb(r.rr, BOUND.rr));
    expect("NIBP", (r) => inb(r.nibp_sys, BOUND.nsys) && inb(r.nibp_dia, BOUND.ndia) && r.nibp_dia < r.nibp_sys);
    expect("ABP", (r) => inb(r.sys, BOUND.sys) && inb(r.dia, BOUND.dia) && r.dia < r.sys && (r.abp_map === null || inb(r.abp_map, BOUND.map)));
    for (const item of Object.values(shown)) assert.ok(item.t >= start && item.t <= end, `${id}: ${item.label} outside the window`);
    const labels = Object.keys(shown);
    if (labels.includes("ABP")) assert.equal(labels[0], "ABP", `${id}: arterial first`);
    const et = shown["EtCO₂"]; if (et) assert.ok(Number(et.text) >= 10, `${id}: EtCO2 ${et.text}`);
  }
});
check("LR2 R1 the pack's value is gone: a probe-off SpO2, an EtCO2 below 10 and a value older than 5 minutes are not 'last recorded' (synthetic rows)", () => {
  const rows = parsePhysio("t_rel_ms,hr,spo2,pulse,etco2,rr\n0,70,97,70,35,14\n60000,72,96,72,34,14\n400000,,99,24,2,\n420000,,,,2,\n");
  const shown = lastRecorded(rows, { start: 120000, end: 420000 });
  assert.deepEqual(shown, [], "nothing valid in the last 5 minutes: nothing is shown");
  const some = lastRecorded(rows, { start: 0, end: 420000 }).map((item) => [item.label, item.t]);
  assert.deepEqual(some, [["HR", 60000], ["SpO₂", 60000], ["EtCO₂", 60000], ["RR", 60000]]);
});
const VQ = [["BP", "bp"], ["What was the BP?", "bp"], ["BP range?", "bp"], ["blood pressure", "bp"], ["What was the blood pressure?", "bp"], ["What was the heart rate?", "hr"], ["Heart rate?", "hr"], ["HR range?", "hr"], ["SpO2", "spo2"], ["What was the saturation?", "spo2"], ["What was the EtCO2?", "etco2"], ["What was the respiratory rate?", "rr"], ["Temperature?", "temp"]];
check("VQ1 R2 plain vital-sign questions are answered from the rows: lowest, highest and last with room-clock times, bounds applied; never an alarm or a spoken line", () => {
  assert.ok(recordedPacks.length > 0);
  for (const [id, pack] of recordedPacks) {
    const clean = withProbeRule(pack.physio).map((r) => ({ ...r, spo2: inb(r.spo2, BOUND.spo2) && !(r.pulse !== null && !inb(r.pulse, BOUND.pulse)) ? r.spo2 : null, hr: inb(r.hr, BOUND.hr) ? r.hr : null, etco2: inb(r.etco2, BOUND.etco2) ? r.etco2 : null, rr: inb(r.rr, BOUND.rr) ? r.rr : null }));
    const art = pack.physio.filter((r) => inb(r.sys, BOUND.sys) && inb(r.dia, BOUND.dia) && r.dia < r.sys);
    for (const [q, kind] of VQ) {
      const a = extractiveAnswer(q, pack).answer;
      assert.ok(!/alarm/i.test(a) && !/^(Anaesthetist|Surgeon|Circulating nurse|Scrub nurse|Assistant):/.test(a), `${id} ${q}: ${a}`);
      if (kind === "bp") {
        if (!art.length && !pack.physio.some((r) => r.nibp_sys !== null)) { assert.equal(a, "Not in the record."); continue; }
        assert.ok(/Lowest \d+\/\d+/.test(a) && /highest \d+\/\d+/.test(a) && /last \d+\/\d+/.test(a), `${id} ${q}: ${a}`);
        assert.equal((a.match(/\d\d:\d\d:\d\d/g) ?? []).length, 5, `${id} ${q}: room-clock times: ${a}`);
        assert.ok(art.length ? /^Arterial pressure/.test(a) : /^Cuff pressure/.test(a), `${id} ${q}: which pressure: ${a}`);
        continue;
      }
      const key = kind === "temp" ? "temp" : kind;
      const values = clean.filter((r) => r[key] !== null && r[key] !== undefined).map((r) => r[key]);
      if (!values.length) { assert.equal(a, "Not in the record.", `${id} ${q}`); continue; }
      const last = values.at(-1);
      assert.ok(a.includes(`${Math.min(...values)}`) && a.includes(`${Math.max(...values)}`), `${id} ${q}: ${a}`);
      assert.ok(new RegExp(`last ${String(last).replace(".", "\\.")}\\b`).test(a), `${id} ${q}: last ${last}: ${a}`);
      assert.ok((a.match(/\d\d:\d\d:\d\d/g) ?? []).length >= 3, `${id} ${q}: times: ${a}`);
    }
  }
});
check("VQ2 R4 one arterial start time in every answer: the first accepted arterial reading", () => {
  const withArt = recordedPacks.filter(([, pack]) => pack.physio.some((r) => r.sys !== null));
  assert.ok(withArt.length > 0);
  for (const [id, pack] of withArt) {
    const first = pack.physio.find((r) => inb(r.sys, BOUND.sys) && inb(r.dia, BOUND.dia) && r.dia < r.sys && (r.abp_map === null || inb(r.abp_map, BOUND.map)));
    const want = clock(pack, first.t);
    for (const q of ["What was the arterial pressure?", "Blood pressure range?", "What was the BP?", "MAP?", "What was the mean arterial pressure?", "Arterial pressure?"]) {
      const a = extractiveAnswer(q, pack).answer;
      assert.ok(a.includes(`recorded from ${want} to`), `${id} ${q}: wanted ${want}: ${a}`);
    }
  }
});
check("DR1 R10 'Any drain?' is answered from facts or says the record does not hold it; never a spoken question with a speaker prefix", () => {
  for (const [id, pack] of Object.entries(all)) {
    if (pack.video?.kind === "none" && !pack.transcript?.length) continue;
    for (const q of ["Any drain?", "Was a drain placed?", "Is there a drain?"]) {
      const a = extractiveAnswer(q, pack).answer;
      assert.ok(!/^(Anaesthetist|Surgeon|Circulating nurse|Scrub nurse|Assistant|Technician):/.test(a) && !/\?\s*$/.test(a), `${id} ${q}: ${a}`);
    }
  }
});
await checkAsync("WS1 R12 a channel's span is its real data: first and last minute files present, not the index's whole case", async () => {
  for (const id of waveIds) {
    const dir = join(folderOf(id), "tracks/waves");
    const raw = JSON.parse(readFileSync(join(dir, "index.json"), "utf8"));
    const served = await readWaveIndex(id);
    for (const c of served.channels) {
      const minutes = readdirSync(join(dir, c.id)).map((f) => Number(f.slice(0, 5))).sort((a, b) => a - b);
      assert.ok(c.t0_rel_ms >= minutes[0] * 60000 && c.t0_rel_ms < (minutes[0] + 1) * 60000, `${id} ${c.id} t0 ${c.t0_rel_ms}`);
      assert.ok(c.t1_rel_ms > minutes.at(-1) * 60000 && c.t1_rel_ms <= (minutes.at(-1) + 1) * 60000, `${id} ${c.id} t1 ${c.t1_rel_ms}`);
      const r = raw.channels.find((x) => x.id === c.id);
      assert.ok(c.t0_rel_ms >= r.t0_rel_ms && c.t1_rel_ms <= r.t1_rel_ms, `${id} ${c.id}: never wider than the index`);
    }
  }
});
check("MK0 video.masks: a manifest list is used, a bad rect is dropped, the viewer table serves the open facial repair film, other cases have none", () => {
  const m = (extra, id = "x") => ({ case_id: id, video: { kind: "open", label: "", camera: "", ...extra } });
  assert.deepEqual(resolveVideo(m({ masks: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.1 }, { x: 0.9, y: 0.2, w: 0.3, h: 0.1 }, { x: "a" }] }), []).masks, [{ x: 0.1, y: 0.2, w: 0.3, h: 0.1 }]);
  assert.deepEqual(resolveVideo(m({ masks: [{ x: 0.1, y: 0.2, w: 0.3, h: 0.1 }] }, "open-maxfac-hyled"), []).masks, [{ x: 0.1, y: 0.2, w: 0.3, h: 0.1 }], "a manifest list wins over the table");
  const table = resolveVideo(m({}, "open-maxfac-hyled"), []).masks;
  assert.ok(table && table[0].x < 708 / 900 && table[0].x + table[0].w > 876 / 900 && table[0].y < 48 / 720 && table[0].y + table[0].h > 63 / 720, "the table rect covers x 708-876, y 48-63 of 900x720");
  assert.equal(resolveVideo(m({}, "other-case"), []).masks, undefined);
});

// ---- demo-scores: post-operative risk (RS1..)
let risk = null;
try { risk = require(join(build, "risk.js")); } catch { /* the checks below fail without it */ }
const need = () => { assert.ok(risk, "src/lib/risk.ts is built"); return risk; };
const MINUTE = 60000;
const physioRow = (t, extra) => ({ t, hr: null, sys: null, dia: null, abp_map: null, spo2: null, etco2: null, temp: null, nibp_sys: null, nibp_dia: null, nibp_map: null, rr: null, pulse: null, pi: null, fico2: null, n2o_et: null, vent_mode: null, vent_state: null, ppeak: null, pplat: null, pmean: null, peep: null, vt_insp: null, vt_exp: null, mv: null, ie: null, compl: null, resist: null, fio2: null, vent_rate: null, ...extra });
const synth = (over = {}) => ({
  manifest: { case_id: "x", clock: { t0: "2026-11-11T08:00:00+05:30", duration_ms: 3 * 3600000 }, flag: "real", procedure: "x", sources: [], offsets: {} },
  meta: { case_label: "x", banner: "", procedure: "x", date: "", ...(over.meta ?? {}) },
  milestones: over.milestones ?? [{ id: "m1", kind: "patient_on_table", t_rel_ms: 0, label: "" }, { id: "m2", kind: "table_empty", t_rel_ms: 120 * MINUTE, label: "" }],
  physio: over.physio ?? [],
  noteSeed: over.noteSeed ?? null,
  transcript: null, events: [],
});
check("RS1 SAS table edges: blood loss 100/101/600/601/1000/1001, MAP 39/40/54/55/69/70, heart rate 55/56/65/66/75/76/85/86", () => {
  const { eblPoints, mapPoints, hrPoints, sas } = need();
  assert.deepEqual([100, 101, 600, 601, 1000, 1001].map(eblPoints), [3, 2, 2, 1, 1, 0]);
  assert.deepEqual([39, 40, 54, 55, 69, 70].map(mapPoints), [0, 1, 1, 2, 2, 3]);
  assert.deepEqual([55, 56, 65, 66, 75, 76, 85, 86].map(hrPoints), [4, 3, 3, 2, 2, 1, 1, 0]);
  assert.deepEqual(sas(100, 70, 55), { ebl: 3, map: 3, hr: 4, total: 10 });
  assert.equal(sas(1001, 39, 86).total, 0);
});
check("RS2 SASA = SAS + (6 - ASA) x 2 for ASA 1-5; no ASA, 0 or 6 gives none", () => {
  const { sasa } = need();
  assert.deepEqual([1, 2, 3, 4, 5].map((asa) => sasa(7, asa)), [17, 15, 13, 11, 9]);
  assert.equal(sasa(0, 5), 2);
  assert.equal(sasa(10, 1), 20);
  for (const bad of [null, 0, 6, 2.5]) assert.equal(sasa(7, bad), null, String(bad));
});
check("RS3 mSAS edges 180/181/300/301/420/421/480/481 minutes, floor at 0", () => {
  const { durationPoints, msas } = need();
  assert.deepEqual([180, 181, 300, 301, 420, 421, 480, 481].map(durationPoints), [0, 1, 1, 2, 2, 3, 3, 4]);
  assert.equal(msas(8, 181), 7);
  assert.equal(msas(8, 481), 4);
  assert.equal(msas(3, 481), 0);
  assert.equal(msas(1, 600), 0);
});
check("RS4 band edges: 10, 9 | 8, 7 | 6, 5 | 4, 0; only the published figures", () => {
  const { band, bandWords } = need();
  assert.deepEqual([10, 9, 8, 7, 6, 5, 4, 0].map((value) => band(value).range), ["9-10", "9-10", "7-8", "7-8", "5-6", "5-6", "0-4", "0-4"]);
  assert.equal(band(9).complication.percent, 3.6);
  assert.equal(band(4).complication.percent, 58.6);
  assert.equal(band(7).complication, undefined);
  assert.equal(band(7).icu, undefined);
  assert.equal(band(9).icu, undefined);
  assert.deepEqual([6, 5, 4, 3, 2, 0].map((value) => band(value).icu.odds), [2.6, 2.6, 4.4, 4.4, 14.4, 14.4]);
  assert.match(bandWords(band(1)), /^Surgical Apgar Score 0-4: major complication or death within 30 days 58\.6 %$/);
  assert.ok(!/odds|Sobol|Gawande/.test(bandWords(band(1))));
  assert.ok(!/estimat|approx|demo|prelim/i.test([0, 3, 5, 7, 9].map((value) => bandWords(band(value))).join(" ")));
});
check("RS5 ASA parse: 'ASA 2', 'II', 2, 'ASA III', '3E' read; 'Not in this pack', ASA 6, text, nothing do not", () => {
  const { parseAsa } = need();
  assert.deepEqual(["ASA 2", "II", 2, "ASA III", "3E", "asa iv", "5", "ASA V", "I"].map(parseAsa), [2, 2, 2, 3, 3, 4, 5, 5, 1]);
  for (const bad of ["Not in this pack", "ASA 6", 6, 0, "", null, undefined, "ASA is unknown", "VI"]) assert.equal(parseAsa(bad), null, String(bad));
});
check("RS6 blood loss text: mL, cc, litres; an expected loss and a bare word are not a loss", () => {
  const { parseEblMl } = need();
  assert.deepEqual(["500 mL", "1.2 litres", "1 L", "150cc", "Blood loss 300 ml.", "250"].map(parseEblMl), [500, 1200, 1000, 150, 300, 250]);
  for (const bad of ["Not in this pack", "expected blood loss of 250 to 300 mL", "minimal", "", null]) assert.equal(parseEblMl(bad), null, String(bad));
});
check("RS7 source order: our signed note beats the hospital's note seed beats meta.ebl; an unsigned draft ranks below the hospital note and above anaesthesia, speech, fill", () => {
  const { resolveInputs } = need();
  const seed = { sheet: "x", items: [{ slot: "blood_loss", text: "Blood loss 400 mL.", source: "ot_note", t_rel_ms: null, value: "400 mL" }, { slot: "blood_loss", text: "Expected blood loss 900 mL.", source: "heard", t_rel_ms: 1, cite: "r-1" }] };
  const full = synth({ meta: { ebl: "350 mL", anaesthesia: { ebl: "250 mL" }, fill: { ebl_ml: 150 } }, noteSeed: seed });
  const saved = { lines: [{ slot: "findings", text: "x" }, { slot: "blood_loss", text: "Blood loss 450 mL." }], picks: {} };
  const ebl = (pack, ctx) => { const e = resolveInputs(pack, ctx).ebl; return e && [e.ml, e.source]; };
  assert.deepEqual(ebl(full, { saved: { ...saved, signed: true }, spoken: "1.2 litres" }), [450, "surgeon_note"], "signed: the surgeon's note first");
  assert.deepEqual(ebl(full, { saved, spoken: "1.2 litres" }), [400, "ot_note"], "unsigned draft: the hospital's note (round 7)");
  assert.deepEqual(ebl(full, { spoken: "1.2 litres" }), [400, "ot_note"]);
  assert.deepEqual(ebl(synth({ meta: { anaesthesia: { ebl: "250 mL" }, fill: { ebl_ml: 150 } } }), { saved, spoken: "1.2 litres" }), [450, "surgeon_draft"], "unsigned draft, no hospital note: the draft, above anaesthesia and speech");
  assert.deepEqual(ebl(synth({ meta: { ebl: "350 mL", anaesthesia: { ebl: "250 mL" }, fill: { ebl_ml: 150 } } }), { spoken: "1.2 litres" }), [350, "ot_note"]);
  assert.deepEqual(ebl(synth({ meta: { ebl: "Not in this pack", anaesthesia: { ebl: "250 mL" }, fill: { ebl_ml: 150 } } }), { spoken: "1.2 litres" }), [250, "anaesthesia"]);
  assert.deepEqual(ebl(synth({ meta: { ebl: null, fill: { ebl_ml: 150 } } }), { spoken: "1.2 litres" }), [1200, "heard"]);
  assert.deepEqual(ebl(synth({ meta: { fill: { ebl_ml: 150 } } }), {}), [150, "fill"]);
  assert.equal(ebl(synth({ meta: { ebl: "Not in this pack" } }), {}), null);
  assert.deepEqual(ebl(full, { saved: { lines: [{ slot: "blood_loss", text: "Blood loss 100 mL." }, { slot: "blood_loss", text: "Blood loss 700 mL." }], picks: { blood_loss: 0 }, signed: true } }), [100, "surgeon_note"], "the picked sentence of the signed note");
});
check("RS8 ASA: the record before the fill; a record that does not parse falls to the fill; none gives none", () => {
  const { resolveInputs } = need();
  const asa = (meta) => resolveInputs(synth({ meta }), {}).asa;
  assert.deepEqual(asa({ asa: "ASA 2", fill: { asa: 3 } }), { value: 2, source: "record" });
  assert.deepEqual(asa({ asa: "Not in this pack", fill: { asa: 3 } }), { value: 3, source: "fill" });
  assert.deepEqual(asa({ asa: null, fill: { asa: 4 } }), { value: 4, source: "fill" });
  assert.equal(asa({ asa: null }), null);
});
check("RS9 lowest MAP and HR: 5-minute block medians; one flushed arterial sample does not move the lowest; a block under 2 readings is skipped", () => {
  const { resolveInputs, riskFor } = need();
  const rows = [];
  for (let i = 0; i < 40; i += 1) rows.push(physioRow(i * 30000 + 1000, { hr: 80, sys: 120, dia: 70, abp_map: 85 }));
  const base = resolveInputs(synth({ physio: rows }), {});
  assert.deepEqual([base.map.value, base.map.kind, base.hr.value], [85, "arterial", 80]);
  const flushed = rows.map((r, i) => (i === 11 ? { ...r, sys: 200, dia: 30, abp_map: 26, hr: 31 } : r));
  const one = resolveInputs(synth({ physio: flushed }), {});
  assert.deepEqual([one.map.value, one.hr.value], [85, 80], "a single low sample sets neither");
  // A sustained low block does: 5 minutes of 52 / 58 bpm starting at 10:00 into the window.
  const sustained = rows.map((r, i) => (i >= 20 && i < 30 ? { ...r, abp_map: 52, hr: 58 } : r));
  const low = resolveInputs(synth({ physio: sustained }), {});
  assert.deepEqual([low.map.value, low.hr.value, low.map.t, low.hr.t], [52, 58, 10 * MINUTE, 10 * MINUTE]);
  // A block that holds one reading is skipped for arterial and heart rate.
  const sparse = [physioRow(1000, { hr: 80, sys: 120, dia: 70, abp_map: 85 }), physioRow(31000, { hr: 80, sys: 120, dia: 70, abp_map: 85 }), physioRow(5 * MINUTE + 1000, { hr: 40, sys: 90, dia: 40, abp_map: 45 })];
  const skipped = resolveInputs(synth({ physio: sparse }), {});
  assert.deepEqual([skipped.map.value, skipped.hr.value], [85, 80]);
  // Cuff only: one reading is enough; rows outside the window and out-of-bounds values are not used.
  const cuff = [physioRow(1000, { nibp_sys: 110, nibp_dia: 60, nibp_map: 72 }), physioRow(8 * MINUTE, { nibp_sys: 90, nibp_dia: 50, nibp_map: 58 }), physioRow(130 * MINUTE, { nibp_sys: 60, nibp_dia: 30, nibp_map: 40 })];
  const cuffed = resolveInputs(synth({ physio: cuff }), {});
  assert.deepEqual([cuffed.map.value, cuffed.map.kind, cuffed.map.t], [58, "cuff", 5 * MINUTE]);
  assert.equal(riskFor(synth({ physio: cuff }), {}).sas, null, "no blood loss and no heart rate: no SAS");
  assert.equal(resolveInputs(synth({ physio: [physioRow(1000, { hr: 12 }), physioRow(31000, { hr: 12 })] }), {}).hr, null, "heart rate under 30 is an artefact");
  assert.equal(resolveInputs(synth({ physio: rows, milestones: [] }), {}).minutes, null, "no table marks: no duration");
});
check("RS10 duration is the patient window; the whole score of a synthetic case adds up", () => {
  const { riskFor } = need();
  const rows = [];
  for (let i = 0; i < 400; i += 1) rows.push(physioRow(i * 30000 + 1000, { hr: 70, sys: 110, dia: 60, abp_map: 77 }));
  const pack = synth({ physio: rows, meta: { ebl: "500 mL", asa: "II" }, milestones: [{ id: "a", kind: "patient_on_table", t_rel_ms: 10 * MINUTE, label: "" }, { id: "b", kind: "table_empty", t_rel_ms: 200 * MINUTE, label: "" }] });
  const r = riskFor(pack, {});
  assert.equal(r.inputs.minutes, 190);
  assert.deepEqual([r.sas.total, r.sasa, r.msas, r.durationPoints, r.band.range], [7, 15, 6, 1, "7-8"]);
});
check("RS11 every slot-layout sheet asks for the blood loss: a slot with a question, in the dictation order, not on the never-ask list, mapped to Estimated blood loss (the lap sheet has no slot layout; its baseline is guarded by F4 and N8)", () => {
  const nabh = JSON.parse(readFileSync(join(root, "lib/note-agent/nabh-elements.json"), "utf8"));
  for (const [id, file] of Object.entries(NOTE_FILES)) {
    if (id === "even-lap-chole-v0") continue;
    const sheet = readSheet(file);
    const slot = sheet.slots.find((item) => item.id === "blood_loss");
    assert.ok(slot && slot.mouth.say && slot.mouth.say.endsWith("?"), `${id}: question`);
    assert.ok(sheet.policy.mouth_priority.includes("blood_loss") && !sheet.policy.never_mouth.includes("blood_loss"), id);
    assert.deepEqual(nabh.sheets[id].ebl.slots, ["blood_loss"], id);
  }
});
check("RS12 packs: the risk block can be built for every pack that has rows; inputs are numbers; the score adds up", () => {
  const { riskFor } = need();
  let seen = 0;
  for (const pack of Object.values(all)) {
    if (!pack.physio.length) continue;
    seen += 1;
    const r = riskFor(pack, {});
    if (r.inputs.map) assert.ok(Number.isFinite(r.inputs.map.value) && r.inputs.map.t >= 0);
    if (r.sas) assert.equal(r.sas.total, r.sas.ebl + r.sas.map + r.sas.hr);
    if (r.sas && r.sasa !== null) assert.equal(r.sasa, r.sas.total + (6 - r.inputs.asa.value) * 2);
  }
  assert.ok(seen >= 1);
});
check("RS13 a pack's fill is read by the viewer but never named on screen; meta.fill and meta.anaesthesia are the only new fields", () => {
  const ui = uiSource();
  assert.ok(!/>[^<>{}]*\bfill\b[^<>{}]*</i.test(ui.slice(ui.indexOf("function RiskBlock"), ui.indexOf("function LastRecorded"))), "no text 'fill' in the block");
  const script = readFileSync(join(root, "scripts/apply-fill.mjs"), "utf8");
  assert.ok(/before-fill/.test(script) && /kind: "fill"/.test(script) && !/unlink|rmSync|rm\(/.test(script), "backup kept, provenance written, nothing deleted");
});

// ---- demo-scores: Wanderer 2013 unplanned ICU (WM1..)
let wm = null;
try { wm = require(join(build, "wanderer.js")); } catch { /* the checks below fail without it */ }
const wmNeed = () => { assert.ok(wm, "src/lib/wanderer.ts is built"); return wm; };
const close = (a, b, eps, what) => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} vs ${b}`);
check("WM1 all-zero inputs with age 0 give 1/(1+e^7.193) = 0.000751", () => {
  const { logit, probability } = wmNeed();
  close(logit({}), -7.193, 1e-12, "logit");
  assert.equal(probability(logit({})).toPrecision(3), "0.000751"); // 0.0007513 at 4 s.f.: the brief's 0.000751 is 3 s.f.
});
check("WM2 hand case: age 60, ASA 3, arterial line, average HR 80, 2 MAP episodes, 240 min: logit -2.087, p 0.1104", () => {
  const { logit, probability } = wmNeed();
  const value = logit({ age: 60, asa: 3, arterialLine: true, heartRate: 80, mapEpisodes: 2, length: 240 });
  close(value, -2.087, 1e-9, "logit");
  assert.equal(probability(value).toFixed(4), "0.1104");
});
check("WM3 each coefficient alone moves the logit by exactly its value (count terms by 1, per-unit terms by 1)", () => {
  const { logit, BETA } = wmNeed();
  const base = logit({});
  const one = { eryUnits: 1, norepinephrine: true, epinephrine: true, vasopressin: true, centralLine: true, arterialLine: true, arterialDelay: true, heartRate: 1, mapEpisodes: 1, labs: true, spo2Fio2: true, asa: 1, emergency: true, age: 1, highRisk: true, length: 1 };
  assert.deepEqual(Object.keys(BETA).sort(), Object.keys(one).sort());
  for (const key of Object.keys(BETA)) close(logit({ [key]: one[key] }) - base, BETA[key], 1e-12, key);
  assert.deepEqual(BETA, { eryUnits: 0.092, norepinephrine: 0.917, epinephrine: 2.295, vasopressin: 0.845, centralLine: 0.718, arterialLine: 1.983, arterialDelay: 0.183, heartRate: 0.018, mapEpisodes: 0.018, labs: 0.414, spo2Fio2: 0.401, asa: 0.409, emergency: 1.699, age: -0.005, highRisk: 0.362, length: 0.003 });
  assert.equal(wm.CONSTANT, -7.193);
});
check("WM4 MAP episodes: 6-minute blocks, median of cuff and invasive values together, blocks under 65 counted", () => {
  const { mapEpisodes } = wmNeed();
  const at = (minute, v) => ({ t: minute * MINUTE, v });
  // block 0 (0-6): 60, 60, 80 -> median 60 (episode); block 1 (6-12): 64, 66 -> 65 (not); block 2 (12-18): 64 (episode); block 3 empty; block 4 (24-30): 50, 90 -> 70 (not)
  const rows = [at(0, 60), at(2, 60), at(5, 80), at(6, 64), at(11, 66), at(12, 64), at(24, 50), at(29, 90)];
  assert.equal(mapEpisodes(rows, 0), 2);
  assert.equal(mapEpisodes([at(5.9, 60), at(6, 60)], 0), 2, "the 6-minute edge starts a new block");
  assert.equal(mapEpisodes([at(0, 64), at(1, 65), at(2, 65)], 0), 0, "median 65 is not under 65");
  assert.equal(mapEpisodes([], 0), 0);
});
check("WM5 SpO2/FiO2: 5-minute blocks, each needs 3 SpO2 and 3 FiO2 values, ratio in percent, lowest block", () => {
  const { lowestSpo2Fio2 } = wmNeed();
  const series = (minutes, v) => minutes.map((m) => ({ t: m * MINUTE, v }));
  const ok = lowestSpo2Fio2(series([0, 1, 2], 97), series([0, 1, 2], 50), 0);
  assert.equal(ok.ratio.toFixed(2), "1.94");
  assert.equal(lowestSpo2Fio2(series([0, 1], 97), series([0, 1, 2], 50), 0), null, "two SpO2 values");
  assert.equal(lowestSpo2Fio2(series([0, 1, 2], 97), series([0, 1], 50), 0), null, "two FiO2 values");
  const two = lowestSpo2Fio2([...series([0, 1, 2], 97), ...series([5, 6, 7], 90)], [...series([0, 1, 2], 50), ...series([5, 6, 7], 100)], 0);
  assert.deepEqual([two.ratio, two.t], [0.9, 5 * MINUTE]);
  assert.ok(lowestSpo2Fio2(series([0, 1, 2], 95), series([0, 1, 2], 100), 0).ratio < 1);
});
check("WM6 statements: 'noradrenaline started' sets norepinephrine; 'no pressors needed', a plan or a negation does not; adrenaline in a local mix does not; blood units count", () => {
  const { givenDrug, givenBlood, labsSent, centralLineStated } = wmNeed();
  const u = (...texts) => texts.map((text) => ({ text, source: "heard", t: null }));
  assert.ok(givenDrug(u("Noradrenaline started at five mics."), "norepinephrine"));
  assert.ok(givenDrug(u("we have put the patient on norad"), "norepinephrine"));
  assert.ok(givenDrug(u("Give a bolus of vasopressin"), "vasopressin"));
  assert.ok(givenDrug(u("adrenaline given, two ml"), "epinephrine"));
  assert.equal(givenDrug(u("no pressors needed"), "norepinephrine"), null);
  assert.equal(givenDrug(u("no noradrenaline needed"), "norepinephrine"), null);
  assert.equal(givenDrug(u("keep noradrenaline ready if the pressure drops"), "norepinephrine"), null);
  assert.equal(givenDrug(u("noradrenaline started"), "epinephrine"), null, "noradrenaline is not adrenaline");
  assert.equal(givenDrug(u("lignocaine with adrenaline given for infiltration"), "epinephrine"), null);
  assert.equal(givenDrug(u("pledgets soaked in adrenaline are in"), "epinephrine"), null);
  assert.equal(givenBlood(u("two units of blood given")).value, 2);
  assert.equal(givenBlood(u("one unit PRBC started"), ).value, 1);
  assert.equal(givenBlood(u("one unit PRBC started", "3 units of packed cells were transfused")).value, 3);
  assert.equal(givenBlood(u("blood loss about 500 ml")), null);
  assert.equal(givenBlood(u("no blood transfusion needed")), null);
  assert.ok(labsSent(u("ABG sent")));
  assert.equal(labsSent(u("we may send an ABG")), null);
  assert.ok(labsSent(u("Has my ABG report come?")), "asking for a lab result shows it was sent (r17)");
  assert.equal(labsSent(u("Should we send an ABG?")), null, "a plan is not a statement");
  assert.equal(labsSent(u("gas flow is done")), null, "anaesthetic gas is not a blood gas");
  assert.ok(centralLineStated(u("central line already in situ")));
  assert.equal(centralLineStated(u("no central line")), null);
});
check("WM7 packs: the model runs on every pack with rows; the probability is between 0 and 1; a drug nobody states is listed, never guessed", () => {
  const { wandererFor } = wmNeed();
  let seen = 0;
  for (const pack of Object.values(all)) {
    if (!pack.physio.length) continue;
    seen += 1;
    if (pack.meta.record?.age_years < 16) { assert.equal(wandererFor(pack, {}), null); continue; } // the model is for adults
    const w = wandererFor(pack, {});
    if (w.ageMissing) { assert.equal(w.percent, "Age not in this record"); continue; } // no age, no probability (r17)
    assert.ok(w.p > 0 && w.p < 1 && Number.isFinite(w.logit), pack.manifest.case_id);
    assert.ok(/^\d+\.\d %$/.test(w.percent), w.percent);
    for (const label of ["Norepinephrine given", "Epinephrine given", "Vasopressin given", "Red cell units", "Intra-operative labs"]) {
      const input = w.inputs.find((item) => item.label === label);
      assert.equal(input.held, !(input.text === ""), label);
    }
    assert.deepEqual(w.notHeld, w.inputs.filter((item) => !item.held).map((item) => item.label));
  }
  assert.ok(seen >= 1);
  const synthetic = (extra) => ({ ...synth({ physio: [physioRow(1000, { hr: 70 }), physioRow(31000, { hr: 70 })], ...extra }), pack: null });
  const noStatement = wandererFor(synthetic({}), {});
  assert.deepEqual(noStatement.inputs.filter((i) => ["norepinephrine", "epinephrine", "vasopressin", "eryUnits", "labs"].includes(i.key)).map((i) => i.held), [false, false, false, false, false]);
  const said = { ...synthetic({}), transcript: [{ id: "t1", t_rel_ms: 5000, role: "x", text: "Noradrenaline started" }] };
  const w = wandererFor(said, {});
  assert.equal(w.terms.norepinephrine, true);
  assert.equal(w.inputs.find((i) => i.key === "norepinephrine").source, "heard");
  close(w.logit - wandererFor(synthetic({}), {}).logit, wm.BETA.norepinephrine, 1e-12, "only that term moved");
  assert.equal(wandererFor(synthetic({}), { cvp: true }).terms.centralLine, true);
});
check("WM8 service table and age: neurosurgery is high risk; FESS, knee and facial repair are not; '34 M' and '78 F' are ages, a name is not", () => {
  const { serviceOf } = require(join(build, "risk.js"));
  const { ageOf } = wmNeed();
  assert.deepEqual([serviceOf("Craniotomy").highRisk, serviceOf("FESS").highRisk, serviceOf("Right Total Knee Replacement using Medial Pivot Knee System").highRisk, serviceOf("Facial trauma reconstruction / cheek and oral commissure repair").highRisk, serviceOf("Laparoscopic cholecystectomy").highRisk], [true, false, false, false, true]);
  assert.equal(serviceOf("Something unmapped"), null);
  assert.deepEqual(["34 M", "78 F", "45 y/F", "Test Patient A", "Test Patient B", null].map(ageOf), [34, 78, 45, null, null, null]);
});

// ---- demo-scores rc3
const PQ = ["How was the pressure?", "Pressure range?", "Pressure?", "What was the pressure?", "BP trend?", "Hypotension?", "Hypotensive?", "Was there low pressure?", "blood pressure trend", "What was the last pressure?"];
check("RC3-1 R16 'pressure' alone, BP trend and hypotension are answered from the rows (arterial else cuff), never with an alarm of another kind; hypotension adds the 5-minute blocks with a median mean pressure under 65", () => {
  assert.ok(recordedPacks.length > 0);
  for (const [id, pack] of recordedPacks) {
    const art = pack.physio.some((r) => inb(r.sys, BOUND.sys) && inb(r.dia, BOUND.dia) && r.dia < r.sys);
    const cuff = pack.physio.some((r) => r.nibp_sys !== null);
    for (const q of PQ) {
      const a = extractiveAnswer(q, pack).answer;
      assert.ok(!/alarm/i.test(a) && !/^(Anaesthetist|Surgeon|Circulating nurse|Scrub nurse|Assistant):/.test(a), `${id} ${q}: ${a}`);
      if (!art && !cuff) { assert.match(a, /^Not in the record\./, `${id} ${q}: ${a}`); continue; }
      assert.ok(/Lowest \d+\/\d+/.test(a) && /highest \d+\/\d+/.test(a) && /last \d+\/\d+/.test(a), `${id} ${q}: ${a}`);
      assert.ok((a.match(/\d\d:\d\d:\d\d/g) ?? []).length >= 5, `${id} ${q}: times: ${a}`);
      assert.ok(art ? /^Arterial pressure/.test(a) : /^Cuff pressure/.test(a), `${id} ${q}: which pressure: ${a}`);
      if (/hypotens|low pressure/i.test(q)) assert.match(a, /(\d+ blocks? of 5 minutes had a median (?:arterial|cuff) mean pressure under 65, starting at \d\d:\d\d:\d\d|No block of 5 minutes had a median (?:arterial|cuff) mean pressure under 65)/, `${id} ${q}: ${a}`);
      else assert.ok(!/blocks? of 5 minutes/.test(a), `${id} ${q}`);
    }
    // Other pressures keep their own answers.
    assert.ok(!/^Arterial pressure|^Cuff pressure/.test(extractiveAnswer("What was the peak airway pressure?", pack).answer), `${id}: airway pressure is not blood pressure`);
  }
});
check("RC3-2 'Pulse rate?' names the ECG heart rate and adds the SpO2 pulse rate where the rows hold it", () => {
  for (const [id, pack] of recordedPacks) {
    const a = extractiveAnswer("Pulse rate?", pack).answer;
    if (pack.physio.some((r) => inb(r.hr, BOUND.hr))) assert.ok(/^ECG heart rate/.test(a), `${id}: ${a}`);
    if (pack.physio.some((r) => inb(r.hr, BOUND.hr)) && pack.physio.some((r) => inb(r.pulse, BOUND.pulse))) assert.ok(/SpO2 pulse rate/.test(a), `${id}: ${a}`);
    assert.ok(!/alarm/i.test(a), `${id}: ${a}`);
  }
});
check("RC3-3 R13 an SpO2 whose pulse is 30+ per minute from the nearest ECG heart rate is dropped (Last recorded, Night answers, the risk rows); a close pulse is kept; synthetic rows", () => {
  const { cleanRows } = require(join(build, "vitals.js"));
  const rows = parsePhysio("t_rel_ms,hr,spo2,pulse\n0,160,,\n30000,,93,107\n100000,80,97,81\n300000,,95,75\n330000,,95,70\n");
  const out = cleanRows(rows);
  assert.deepEqual(out.map((r) => r.spo2), [null, null, 97, 95, 95], "93 (pulse 107 vs HR 160) goes; 95 with no heart rate within 60 s stays; 97 stays");
  // 31 apart goes, 30 apart stays; the nearest heart rate decides, not an earlier one
  const edge = cleanRows(parsePhysio("t_rel_ms,hr,spo2,pulse\n0,100,98,131\n10000,100,98,130\n100000,60,98,80\n"));
  assert.deepEqual(edge.map((r) => r.spo2), [null, 98, 98]);
  for (const [id, pack] of recordedPacks) {
    const sp = cleanRows(pack.physio).filter((r) => r.spo2 !== null && r.pulse !== null);
    const hr = pack.physio.filter((r) => r.hr !== null);
    for (const r of sp) {
      const near = hr.reduce((b, o) => (Math.abs(o.t - r.t) < Math.abs((b?.t ?? Infinity) - r.t) ? o : b), null);
      if (near && Math.abs(near.t - r.t) <= 60000) assert.ok(Math.abs(near.hr - r.pulse) <= 30, `${id}: SpO2 ${r.spo2} at ${r.t} with pulse ${r.pulse} vs HR ${near.hr}`);
    }
  }
  const fess = recordedPacks.find(([, pack]) => pack.meta.procedure === "FESS");
  if (fess) {
    const [, pack] = fess;
    const sp = cleanRows(pack.physio).filter((r) => r.spo2 !== null);
    assert.equal(Math.min(...sp.map((r) => r.spo2)), 96, "FESS lowest SpO2 is 96");
    assert.equal(roomClockOf(pack, sp.reduce((b, r) => (r.spo2 < b.spo2 ? r : b)).t), "15:56:04");
    assert.ok(!sp.some((r) => roomClockOf(pack, r.t) === "17:41:44"), "17:41:44 is gone");
    assert.ok(!/at 17:41:44/.test(lastRecorded(pack.physio, lastValueWindow(pack)).find((i) => i.label === "SpO₂")?.text ?? "") );
    assert.ok(/Lowest SpO2 was 96% at 15:56:04/.test(extractiveAnswer("Lowest SpO2?", pack).answer), extractiveAnswer("Lowest SpO2?", pack).answer);
  }
});
check("RC3-4 R14 role labels: the three surfaces carry one name each and no T+20 or 02:00; the pack prose is not touched", () => {
  const ui = uiSource();
  assert.ok(!/T\+20 receive|Night review|PACU · receive|Night · 02:00/.test(ui));
  assert.ok(/const ROLES: Role\[\] = \["Surgeon note", "Handover", "Case history"\]/.test(ui));
});
check("RC3-5 R15 the 1 mV mark is drawn in a gutter left of the plot, outside the clip the trace uses", () => {
  const src = readFileSync(join(root, "src/components/wave-strip.tsx"), "utf8");
  assert.ok(/const MARK_W = \d+/.test(src) && /const x0 = LABEL_W \+ MARK_W/.test(src));
  const at = src.indexOf("Calibration mark");
  const mark = src.slice(at, src.indexOf("if (valued)", at));
  assert.ok(/ctx\.rect\(LABEL_W, top, MARK_W, rh\)/.test(mark) && /const mx = LABEL_W/.test(mark) && !/x0/.test(mark.slice(0, mark.indexOf("ctx.save();\n      ctx.beginPath();\n      ctx.rect(x0"))), "the mark uses the gutter, not the plot");
});

// ---- demo-scores: hospital record tier (RR1..)
const art = (map, hr) => ({ hr, sys: map + 25, dia: map - 15, abp_map: map });
const recordRows = (map = 60, hr = 73, n = 460) => Array.from({ length: n }, (_, i) => physioRow(i * 30000 + 1000, art(map, hr)));
const WINDOW = [{ id: "a", kind: "patient_on_table", t_rel_ms: 0, label: "" }, { id: "b", kind: "table_empty", t_rel_ms: 225 * MINUTE, label: "" }];
const withRecord = (record, extra = {}) => synth({ physio: recordRows(), milestones: WINDOW, ...extra, meta: { procedure: "Craniotomy", ...(extra.meta ?? {}), record } });
const ICU_RECORD = { age_years: 50, asa: 3, asa_source: "PAC, 11 Nov 2026 11:11", ebl_ml: 1800, ebl_source: "OT note, final 11 Nov 2026 21:51", rbc_units: 2, rbc_source: "OT note", icu_planned: true, after: { icu_transfer_at: "2026-11-11T22:59:41+05:30", ward: "ICU", bed: "Bed 2 (ICU)", reason: "Special Care" } };
check("RR1 blood loss source order: signed note, meta.record, unsigned draft, meta.ebl, meta.anaesthesia, speech, fill; the mark follows the record's own source", () => {
  const { resolveInputs } = need();
  const meta = { ebl: "500 mL", anaesthesia: { ebl: "400 mL" }, fill: { ebl_ml: 150 } };
  const saved = { lines: [{ slot: "blood_loss", text: "Blood loss 700 mL." }] };
  const pick = (extra, context) => { const e = resolveInputs(withRecord(ICU_RECORD, { meta: { ...meta, ...extra } }), context).ebl; return e && [e.ml, e.source]; };
  assert.deepEqual(pick({}, { saved: { ...saved, signed: true }, spoken: "1.2 litres" }), [700, "surgeon_note"], "signed: above the record");
  assert.deepEqual(pick({}, { saved, spoken: "1.2 litres" }), [1800, "ot_note"], "unsigned draft: below the record (round 7)");
  assert.deepEqual(pick({}, { spoken: "1.2 litres" }), [1800, "ot_note"]);
  assert.deepEqual(resolveInputs(withRecord({ ...ICU_RECORD, ebl_source: "PAC, 11 Nov" }), {}).ebl.source, "pac");
  const bare = (m, context) => { const e = resolveInputs(synth({ physio: recordRows(), milestones: WINDOW, meta: m }), context).ebl; return e && [e.ml, e.source]; };
  assert.deepEqual(bare(meta, { spoken: "1.2 litres" }), [500, "ot_note"]);
  assert.deepEqual(bare({ anaesthesia: { ebl: "400 mL" }, fill: { ebl_ml: 150 } }, { spoken: "1.2 litres" }), [400, "anaesthesia"]);
  assert.deepEqual(bare({ fill: { ebl_ml: 150 } }, { spoken: "1.2 litres" }), [1200, "heard"]);
  assert.deepEqual(bare({ fill: { ebl_ml: 150 } }, {}), [150, "fill"]);
  const asa = resolveInputs(withRecord(ICU_RECORD, { meta: { asa: "ASA 2", fill: { asa: 1 } } }), {}).asa;
  assert.deepEqual([asa.value, asa.mark], [3, "pac"]);
});
check("RR2 record blood loss 1800 mL scores 0 points; the SAS of a pressure-60, heart-rate-73 case stays 4 with or without the record", () => {
  const { riskFor } = need();
  const r = riskFor(withRecord(ICU_RECORD, { meta: { fill: { asa: 2 } } }), { spoken: "1.2 litres" });
  assert.deepEqual([r.inputs.ebl.ml, r.inputs.ebl.source, r.sas.ebl, r.sas.total, r.sasa], [1800, "ot_note", 0, 4, 10]);
  const heard = riskFor(synth({ physio: recordRows(), milestones: WINDOW, meta: { procedure: "Craniotomy" } }), { spoken: "1.2 litres" });
  assert.deepEqual([heard.inputs.ebl.source, heard.sas.total], ["heard", 4]);
});
check("RR3 a planned ICU case keeps the Wanderer figure computed from its inputs (age, ASA, red cells from the record), adds the planned fact and the transfer; the ICU answer orders planned, transfer, figure, SAS, SASA", () => {
  const { wandererFor, BETA, CONSTANT, probability } = wmNeed();
  const { riskFor, riskAnswer } = need();
  const pack = withRecord(ICU_RECORD);
  const w = wandererFor(pack, { cvp: true });
  assert.ok(w, "figure present");
  const t = w.terms;
  assert.deepEqual([t.eryUnits, t.asa, t.age, t.arterialLine, t.centralLine, t.highRisk, t.length], [2, 3, 50, true, true, true, 225]);
  const hand = CONSTANT + 2 * BETA.eryUnits + BETA.centralLine + BETA.arterialLine + t.heartRate * BETA.heartRate + t.mapEpisodes * BETA.mapEpisodes + 3 * BETA.asa - 0.005 * 50 + BETA.highRisk + 225 * BETA.length + (t.spo2Fio2 ? BETA.spo2Fio2 : 0);
  close(w.logit, hand, 1e-9, "logit");
  close(w.logit, -7.193 + 0.184 + 0.718 + 1.983 + 73 * 0.018 + t.mapEpisodes * 0.018 + 1.227 - 0.25 + 0.362 + 0.675, 1e-9, "hand logit");
  assert.equal(w.percent, `${(probability(hand) * 100).toFixed(1)} %`);
  assert.ok(!w.notHeld.includes("Red cell units") && !w.notHeld.includes("Age") && !w.notHeld.includes("ASA class"));
  const risk = riskFor(pack, { cvp: true });
  assert.ok(risk.icuPlanned);
  const text = riskAnswer(pack, risk, "icu", "BETWEEN.");
  assert.ok(/^ICU admission was planned before surgery\. ICU, Bed 2 from 22:59\. BETWEEN\. Surgical Apgar Score 4 of 10.*Surgical Apgar Score with ASA \d+ of 20/.test(text), text);
  const ui = readFileSync(join(root, "src/components/handover/handover-surface.tsx"), "utf8");
  assert.ok(/ICU admission planned before surgery/.test(ui) && /scores\.icu &&/.test(ui), "planned line is added; the figure is not hidden");
});
check("RR4 under 16: no SAS, SASA, mSAS, band or Wanderer; the inputs held; the aged line; no fill value; same in the answers", () => {
  const { riskFor, riskAnswer } = need();
  const pack = withRecord({ age_years: 10, sex: "M" }, { meta: { procedure: "FESS", patient: "Test Patient A", fill: { ebl_ml: 150, asa: 2 } } });
  const r = riskFor(pack, {});
  assert.deepEqual([r.sas, r.sasa, r.msas, r.band, r.childAge, r.inputs.ebl], [null, null, null, null, 10, null]);
  assert.equal(wmNeed().wandererFor(pack, {}), null);
  const text = riskAnswer(pack, r, "icu");
  assert.ok(/^Patient aged 10\. Adult scores not applied\. Lowest MAP \(5-minute median\) 60 mmHg at .*lowest heart rate \(5-minute median\) 73 per minute at .*225 minutes on the table\.$/.test(text), text);
  assert.ok(!/Surgical Apgar|SASA|%|150/.test(text));
  assert.equal(riskFor(withRecord({ age_years: 34 }), {}).childAge, null);
  assert.equal(riskFor(withRecord({ age_years: 99 }, { meta: { patient: "12 M" } }), {}).childAge, 12, "the pack's own age comes first");
  for (const pk of Object.values(all)) { if (pk.meta.record?.age_years < 16) { const q = riskFor(pk, {}); assert.deepEqual([q.sas, q.sasa, q.msas, q.band], [null, null, null, null]); } }
});
check("RR5 the knee (no record) is unchanged: SAS 7, SASA 15, mSAS 5, Wanderer 1.2 %", () => {
  const { riskFor } = need();
  const knee = Object.values(all).find((pk) => pk.meta.ebl === "500 mL" && pk.meta.asa === "ASA 2" && pk.physio.length && !pk.meta.record);
  if (!knee) return; // no such pack in this run
  const r = riskFor(knee, {});
  assert.deepEqual([r.sas.total, r.sasa, r.msas], [7, 15, 5]);
  assert.equal(wmNeed().wandererFor(knee, {}).percent, "1.2 %");
});
check("RR6 the transfer line is room-clock time; the date shows only when it is not the case date; the Night 'where' question answers it", () => {
  const { afterLine } = need();
  assert.equal(afterLine(withRecord(ICU_RECORD)), "ICU, Bed 2 from 22:59");
  assert.equal(afterLine(withRecord({ after: { icu_transfer_at: "2026-11-12T02:10:00+05:30", ward: "ICU", bed: "Bed 2 (ICU)" } })), "ICU, Bed 2 from 12 Nov 02:10");
  assert.equal(afterLine(withRecord({ after: { icu_transfer_at: "2026-11-11T17:29:41Z", ward: "ICU", bed: "Bed 2 (ICU)" } })), "ICU, Bed 2 from 22:59");
  assert.equal(afterLine(withRecord({ age_years: 10 })), null);
  const base = Object.values(all).find((pk) => pk.physio.length && pk.manifest.flag === "real");
  if (!base) return;
  const pack = { ...base, manifest: { ...base.manifest, clock: { ...base.manifest.clock, t0: "2026-11-11T17:57:29+05:30" } }, meta: { ...base.meta, record: ICU_RECORD } };
  for (const q of ["Where is the patient now?", "Where did the patient go after surgery?", "Is the patient going to ICU?"]) {
    const a = extractiveAnswer(q, pack).answer;
    assert.ok(/ICU, Bed 2 from 22:59/.test(a), `${q}: ${a}`);
  }
});
check("RR7 the drain question is answered from meta.record.drain with the OT note named; blood loss asked answers the record value", () => {
  const base = Object.values(all).find((pk) => pk.physio.length && pk.manifest.flag === "real");
  if (!base) return;
  const pack = { ...base, meta: { ...base.meta, record: { ...ICU_RECORD, drain: "Subgaleal Romovac suction drain, 10G", drain_source: "OT note" } } };
  assert.equal(extractiveAnswer("Was a drain left in?", pack).answer, "Subgaleal Romovac suction drain, 10G (OT note).");
  assert.ok(/^1800 mL recorded\./.test(extractiveAnswer("What was the blood loss?", pack).answer), extractiveAnswer("What was the blood loss?", pack).answer);
});
check("RR8 apply-record.mjs: writes meta.record and records, keeps the first meta.json.before-record, leaves meta.fill, deletes nothing", () => {
  const script = readFileSync(join(root, "scripts/apply-record.mjs"), "utf8");
  assert.ok(/before-record/.test(script) && /kind: "record"/.test(script) && !/unlink|rmSync|rm\(/.test(script) && !/\.fill\b/.test(script.replace(/meta\.fill is not touched/g, "")));
});

// ---- demo-scores: r17 (RT1..)
const sentencesU = (text, source = "heard") => text.split(/(?<=[.!?;])\s+/).map((part, i) => ({ text: part, source, t: i }));
check("RT1 the six transcript statements are counted (blood 2, noradrenaline, labs); local adrenaline and 12 negatives are not", () => {
  const { givenBlood, givenDrug, labsSent } = wmNeed();
  const blood = ["We are giving two, sir, one more is reserved, that is in the blood bank itself.", "Keep it, man. In the AC, bad pass has happened, two bags have gone on, 1.5. One more PRPC."];
  for (const line of blood) assert.ok(givenBlood(sentencesU(line)), line);
  assert.equal(givenBlood(sentencesU(blood.join(" "))).value, 2, "the largest count, not the sum of repeats");
  assert.equal(givenBlood(sentencesU("Two bags have gone on. We are giving two. Three units given. Two units given.")).value, 3);
  assert.equal(givenDrug(sentencesU("Blood also disconnected, see. Take all the items and let's connect, except norad and apply."), "norepinephrine"), null, "r22: an exclusion is not a statement of giving");
  assert.ok(givenDrug(sentencesU("Noradrenaline is running at 5."), "norepinephrine"));
  assert.ok(labsSent(sentencesU("Has my ABG report come?")));
  assert.ok(labsSent(sentencesU("Thank you all. I got one APG. Got two. Okay.")));
  assert.ok(labsSent(sentencesU("The Hb result is back.")));
  assert.equal(givenDrug(sentencesU("Lignocaine with adrenaline was infiltrated and the pledget soaked."), "epinephrine"), null);
  const negatives = ["No pressors needed.", "Noradrenaline if required.", "Keep blood ready.", "Keep two units of blood ready.", "We will give blood if needed.", "Bring two units of blood.", "Do not give blood.", "Not needed, noradrenaline running at 5 if required.", "ABG not sent.", "Blood pressure is low.", "Give 30 ml normal saline, two bags.", "Two units of heparin given."];
  assert.equal(negatives.length, 12);
  for (const line of negatives) {
    const u = sentencesU(line);
    assert.deepEqual([givenBlood(u)?.value ?? null, givenDrug(u, "norepinephrine"), givenDrug(u, "epinephrine"), givenDrug(u, "vasopressin"), labsSent(u)], [null, null, null, null, null], line);
  }
});
check("RT1b the record's red cell units beat speech; a speech-derived input carries its source and line time", () => {
  const { wandererFor } = wmNeed();
  const speech = { transcript: [{ id: "l1", t_rel_ms: 5000, role: "x", text: "Two bags have gone on." }, { id: "l2", t_rel_ms: 9000, role: "x", text: "Noradrenaline running at 5." }] };
  const rows = recordRows();
  const base = synth({ physio: rows, milestones: WINDOW, meta: { procedure: "Craniotomy", record: { age_years: 50 } } });
  const heard = wandererFor({ ...base, ...speech }, {});
  assert.deepEqual([heard.terms.eryUnits, heard.terms.norepinephrine], [2, true]);
  const inputOf = (w, key) => w.inputs.find((item) => item.key === key);
  assert.deepEqual([inputOf(heard, "eryUnits").source, inputOf(heard, "eryUnits").t, inputOf(heard, "norepinephrine").source, inputOf(heard, "norepinephrine").t], ["heard", 5000, "heard", 9000]);
  const recorded = wandererFor({ ...synth({ physio: rows, milestones: WINDOW, meta: { procedure: "Craniotomy", record: { age_years: 50, rbc_units: 1, rbc_source: "OT note" } } }), ...speech }, {});
  assert.deepEqual([recorded.terms.eryUnits, inputOf(recorded, "eryUnits").source], [1, "ot_note"]);
});
check("RT2 blood loss parse table: 14 strings", () => {
  const { parseEblMl } = need();
  const table = [["Estimated blood loss 300 mL", 300], ["1,200 ml", 1200], ["1 200 ml", 1200], ["1.2 L", 1200], ["1.2 litres", 1200], ["approx 500", 500], ["EBL 1100 ml", 1100], ["Blood loss 300", 300], ["about 450 cc", 450], ["~600 ml", 600], ["250ml", 250], ["500", 500], ["expected 500 ml", null], ["Blood loss: approx. 800 mL.", 800]];
  assert.equal(table.length, 14);
  for (const [text, ml] of table) assert.equal(parseEblMl(text), ml, text);
});
check("RT3 a watch line that cites an SpO2 the probe-off rule removed is cut; a kept reading stays", () => {
  const { scrubWatch } = require(join(build, "watch.js"));
  const rows = [physioRow(1000, { hr: 70, spo2: 98, pulse: 70 }), physioRow(31000, { hr: 70, spo2: 93, pulse: 140 }), physioRow(61000, { hr: 70, spo2: 97, pulse: 71 })];
  const pack = synth({ physio: rows });
  const at = (t) => roomClockOf(pack, t);
  const line = `Last recorded values: SpO2 93 at ${at(31000)}; pulse 140 at ${at(31000)}; heart rate 70 at ${at(61000)}.`;
  assert.equal(scrubWatch(pack, line), `Last recorded values: pulse 140 at ${at(31000)}; heart rate 70 at ${at(61000)}.`);
  const kept = `Last recorded values: SpO2 97 at ${at(61000)}; heart rate 70 at ${at(61000)}.`;
  assert.equal(scrubWatch(pack, kept), kept);
  for (const pk of Object.values(all)) for (const item of pk.role?.pacu_watch ?? []) {
    for (const m of scrubWatch(pk, item).matchAll(/SpO2 (\d+) at (\d\d:\d\d:\d\d)/g)) {
      const row = cleanRowsOf(pk.physio).find((r) => roomClockOf(pk, r.t) === m[2] && pk.physio.find((o) => o.t === r.t)?.spo2 === Number(m[1]));
      assert.ok(!row || row.spo2 !== null, `${pk.manifest.case_id}: ${m[0]}`);
    }
  }
});
check("RT4 risky, HDU, high dependency, step-down and risk of surgery answer from the block; an unmatched Night question says Not in the record", () => {
  let seen = 0;
  for (const pk of Object.values(all)) {
    if (!pk.physio.length || pk.manifest.flag !== "real" || !(need().riskFor(pk, {}).sas || need().riskFor(pk, {}).childAge !== null)) continue;
    seen += 1;
    for (const q of ["How risky was the surgery?", "Does she need an HDU bed?", "Does he need high dependency care?", "Will he go to step-down?", "What is the risk of surgery?"]) {
      const a = extractiveAnswer(q, pk).answer;
      assert.ok(/^(?:ICU admission was planned|Surgical Apgar Score|Patient aged)/.test(a), `${pk.manifest.case_id}: ${q}: ${a}`);
    }
    for (const q of ["Does she need a blanket?", "Does she need an extra pillow?"]) assert.equal(extractiveAnswer(q, pk).answer, "Not in the record.", `${pk.manifest.case_id}: ${q}`);
  }
  assert.ok(seen >= 1);
});
check("RT5 block medians are compared unrounded: a 54.5 MAP block scores 1, an 85.5 heart-rate block scores 0, the block shows 54.5", () => {
  const { riskFor, medianWords } = need();
  const half = (map, hr) => synth({ physio: Array.from({ length: 20 }, (_, i) => physioRow(i * 30000 + 1000, { hr: hr + (i % 2), sys: map + 20 + (i % 2), dia: map - 10, abp_map: map + (i % 2) })), milestones: [{ id: "a", kind: "patient_on_table", t_rel_ms: 0, label: "" }, { id: "b", kind: "table_empty", t_rel_ms: 10 * MINUTE, label: "" }], meta: { ebl: "50 mL" } });
  const r = riskFor(half(54, 85), {});
  assert.deepEqual([r.inputs.map.value, r.sas.map, r.inputs.hr.value, r.sas.hr], [54.5, 1, 85.5, 0]);
  assert.equal(medianWords(54.5), "54.5");
  assert.equal(medianWords(65), "65");
});
check("RT6 no age held: no probability; the line reads Age not in this record; the answers say the same", () => {
  const { wandererFor } = wmNeed();
  const pack = synth({ physio: recordRows(), milestones: WINDOW, meta: { procedure: "Craniotomy", asa: "ASA 3" } });
  const w = wandererFor(pack, {});
  assert.deepEqual([w.ageMissing, w.percent, Number.isNaN(w.p)], [true, "Age not in this record", true]);
  const withAge = wandererFor(synth({ physio: recordRows(), milestones: WINDOW, meta: { procedure: "Craniotomy", patient: "50 M" } }), {});
  assert.ok(!withAge.ageMissing && /^\d+\.\d %$/.test(withAge.percent));
  const ui = readFileSync(join(root, "src/lib/handover/facts.ts"), "utf8");
  assert.ok(/wandererFor\(/.test(ui), "the Handover reads the figure from wanderer.ts");
});

// ---- demo-scores: r22 (R22-.., R23-.., R24-..). Made-up sentences only; no transcript text from any pack.
// The detector table (sentence, category, expected) is scripts/fixtures/given-statements.json, made-up sentences only; the sentence classifier bench reads the same file.
const GIVEN_TABLE = JSON.parse(readFileSync(join(root, "scripts/fixtures/given-statements.json"), "utf8"));
const rowsOf = (category, negative) => GIVEN_TABLE.filter((row) => row.category === category && (row.expected === null) === negative);
check("R22-1 drugs: every negative of the table counts nothing, every positive counts (made-up sentences)", () => {
  const { givenDrug } = wmNeed();
  assert.ok(rowsOf("drug", true).length >= 36 && rowsOf("drug", false).length >= 30);
  for (const { sentence } of rowsOf("drug", true)) for (const key of ["norepinephrine", "epinephrine", "vasopressin"]) assert.equal(givenDrug(sentencesU(sentence), key), null, `${key}: ${sentence}`);
  for (const { sentence, expected } of rowsOf("drug", false)) assert.ok(givenDrug(sentencesU(sentence), expected), `${expected}: ${sentence}`);
});
check("R22-2 blood: every negative of the table counts nothing, every positive gives the stated count", () => {
  const { givenBlood } = wmNeed();
  assert.ok(rowsOf("blood", true).length >= 28 && rowsOf("blood", false).length >= 26);
  for (const { sentence } of rowsOf("blood", true)) assert.equal(givenBlood(sentencesU(sentence)), null, sentence);
  for (const { sentence, expected } of rowsOf("blood", false)) assert.equal(givenBlood(sentencesU(sentence))?.value, expected, sentence);
});
check("R22-3 labs: every negative of the table (another day, plan, denial) counts nothing, every positive counts", () => {
  const { labsSent } = wmNeed();
  assert.ok(rowsOf("lab", true).length >= 27 && rowsOf("lab", false).length >= 25);
  for (const { sentence } of rowsOf("lab", true)) assert.equal(labsSent(sentencesU(sentence)), null, sentence);
  for (const { sentence } of rowsOf("lab", false)) assert.ok(labsSent(sentencesU(sentence)), sentence);
});
check("R22-4 the reviewer's probes: except norad, norad syringe on the trolley, blood warmer, bags to the bank, report from yesterday", () => {
  const { givenBlood, givenDrug, labsSent } = wmNeed();
  assert.equal(givenDrug(sentencesU("Connect everything except the noradrenaline."), "norepinephrine"), null);
  assert.equal(givenDrug(sentencesU("Norad syringe is on the trolley."), "norepinephrine"), null);
  assert.equal(givenBlood(sentencesU("Disconnect the blood warmer.")), null);
  assert.equal(givenBlood(sentencesU("Two bags of blood going to the bank.")), null);
  assert.equal(labsSent(sentencesU("Sugar report came yesterday.")), null);
  assert.equal(givenBlood(sentencesU("Disconnect the blood pump, if it stops.")), null);
  assert.equal(givenBlood(sentencesU("Two units of blood, disconnect the blood pump.")), null, "a count with no giving verb is not given");
  assert.equal(givenBlood(sentencesU("We are giving two units through the blood warmer."))?.value, 2, "a count with a giving verb still counts when the warmer is named");
});
check("R22-5 the craniotomy: with no norepinephrine credit the figure is 47.4 % (logit -0.103); the blend 40.5 % (-0.385); the knee 1.2 %; the child none", () => {
  const { wandererFor } = wmNeed();
  const cranio = Object.values(all).find((pk) => pk.manifest.flag === "real" && pk.physio.length && pk.meta.record?.icu_planned && /crani/i.test(pk.meta.procedure ?? ""));
  const blend = Object.values(all).find((pk) => pk.manifest.flag === "real" && pk.physio.length && pk.meta.record?.icu_planned && !/crani/i.test(pk.meta.procedure ?? ""));
  if (cranio) { const w = wandererFor(cranio, { cvp: true }); close(w.logit, -0.103, 5e-4, "cranio logit"); assert.equal(w.percent, "47.4 %"); assert.equal(w.terms.norepinephrine, false); }
  if (blend) { const w = wandererFor(blend, { cvp: true }); close(w.logit, -0.385, 5e-4, "blend logit"); assert.equal(w.percent, "40.5 %"); }
  const knee = Object.values(all).find((pk) => pk.meta.ebl === "500 mL" && pk.meta.asa === "ASA 2" && pk.physio.length && !pk.meta.record);
  if (knee) assert.equal(wandererFor(knee, {}).percent, "1.2 %");
  for (const pk of Object.values(all)) if (pk.meta.record?.age_years < 16) assert.equal(wandererFor(pk, {}), null);
});
const EBL_TABLE = [
  ["Blood loss 300 mL; urine 200 mL", 300], ["Blood loss 300 mL, urine 200 mL", 300], ["Urine 200 mL, blood loss 300 mL", 300], ["400 to 500 ml", 500], ["Blood loss 400 to 500 ml", 500], ["50-100 mL", 100], ["1-1.5 L", 1500],
  ["Estimated blood loss 600 mL, expected further 200 mL in drain", 600], ["Blood loss more than expected, 900 mL", 900], ["Predicted 800, actual blood loss 1100 mL", 1100],
  ["Expected blood loss 500 mL", null], ["Allowable 1200 mL", null], ["Expected blood loss, 500 mL", null], ["expected blood loss of 250 to 300 mL", null],
  ["Blood loss 250 mL. Drain 100 mL. Urine 400 mL", 250], ["Saline 500 mL, blood loss 150 mL", 150], ["Blood loss: approx. 800 mL.", 800], ["1,500 ml", 1500], ["1 200 ml", 1200], ["1,2 L", 1200], ["0.5 L", 500], ["EBL: 1100", 1100],
  ["Urine 200 mL", null], ["Drain 100 mL", null], ["Blood loss less than predicted, 350 mL", 350],
  // r27 (R27): "(" ")" and "but" break clauses; a forecast or comparison word drops only the number it directly qualifies. The first 3 are the reviewer's.
  ["Blood loss less than expected at 400 mL", 400], ["EBL 600 mL (expected 300 mL)", 600], ["Expected 300 mL but blood loss was 650 mL", 650],
  ["Blood loss 700 mL (anticipated 500 mL)", 700], ["Blood loss was more than expected at 800 mL", 800], ["Blood loss 450 mL, as expected", 450], ["Blood loss 450 mL as expected", 450],
  ["Planned 500 mL but lost 900 mL", 900], ["Expected 500 mL (blood loss 750 mL)", 750], ["Blood loss 300 mL (urine 600 mL)", 300], ["Allowable blood loss 900 mL", null],
  ["Expected blood loss 500 mL (ebl 350 mL)", 350], ["Blood loss higher than predicted at 1.5 L", 1500], ["500 mL expected, blood loss 400 mL", 400], ["Likely blood loss 600 mL", null],
];
check("R23-1 blood loss parse: the quantity attached to the blood-loss words; ranges give the upper bound; a forecast drops only its own clause", () => {
  const { parseEblMl } = need();
  for (const [text, ml] of EBL_TABLE) assert.equal(parseEblMl(text), ml, text);
});
check("R23-2 the choice on ranges is recorded in docs/RISK-SCORES.md", () => {
  const doc = readFileSync(join(root, "docs/RISK-SCORES.md"), "utf8");
  assert.ok(/Ranges \(decision, r22\)[^]*upper bound/.test(doc));
});
const night = (q, pack, context = { cvp: true }) => extractiveAnswer(q, pack, context).answer;
const speechPack = (lines, meta = {}) => ({ ...withRecord(ICU_RECORD, { meta }), transcript: lines.map((text, i) => ({ id: `l${i}`, t_rel_ms: 5000 + i * 4000, role: "x", text })) });
check("R24-1 Night: ASA from the header resolver, pressors/blood/labs from the Wanderer resolver with mark and time, else Not in the record", () => {
  const heard = speechPack(["Noradrenaline is running at 5.", "Two bags have gone on.", "I got one ABG."]);
  const bare = withRecord(ICU_RECORD);
  assert.equal(night("What was the ASA?", heard), "ASA 3 (PAC).");
  assert.equal(night("ASA grade?", heard), "ASA 3 (PAC).");
  assert.ok(/^Norepinephrine given: Yes \(Heard in the room \d\d:\d\d:\d\d\)\.$/.test(night("Was noradrenaline used?", heard)), night("Was noradrenaline used?", heard));
  assert.ok(/Norepinephrine given: Yes/.test(night("Any pressors?", heard)));
  assert.equal(night("Was adrenaline used?", heard), "Not in the record.");
  assert.equal(night("Was vasopressin used?", heard), "Not in the record.");
  assert.equal(night("Any pressors?", bare), "Not in the record.");
  assert.equal(night("Was blood given?", bare), "Red cell units: 2 (Hospital OT note).", "the record's units beat speech");
  assert.equal(night("How many units?", bare), "Red cell units: 2 (Hospital OT note).");
  assert.ok(/^Intra-operative labs: Yes \(Heard in the room \d\d:\d\d:\d\d\)\.$/.test(night("Were any labs sent?", heard)));
  assert.ok(/^Intra-operative labs: Yes/.test(night("ABG?", heard)));
  assert.equal(night("Were any labs sent?", bare), "Not in the record.");
  assert.equal(night("ABG?", bare), "Not in the record.");
  const noRecord = withRecord(undefined, {});
  assert.equal(night("Was blood given?", speechPack(["Two bags of blood going to the bank."], {})).replace(/\(.*\)/, "()"), "Red cell units: 2 ().", "record units");
  assert.ok(noRecord);
});
check("R24-2 Night: odds, score, deterioration and watch-closely questions go to the risk block", () => {
  const pack = withRecord(ICU_RECORD);
  for (const q of ["What are the odds of complications?", "What score did the surgery get?", "Is she likely to deteriorate?", "Should she be watched closely tonight?"]) assert.ok(/Surgical Apgar Score 4 of 10/.test(night(q, pack)), q);
  const child = withRecord({ age_years: 10, sex: "M" }, { meta: { procedure: "FESS" } });
  for (const q of ["What are the odds of complications?", "Is she likely to deteriorate?"]) assert.ok(/^Patient aged 10\. Adult scores not applied\./.test(night(q, child)), q);
});
check("R24-3 Night: no unrelated line is appended or returned; a child's blood loss, a missing transfer and a missing ASA say Not in the record", () => {
  const child = speechPack(["Suction is ready and the bleeding is controlled."], { procedure: "FESS" });
  child.meta = { ...child.meta, record: { age_years: 10, sex: "M" } };
  assert.equal(night("How much blood was lost?", child), "Not in the record.");
  const noTransfer = { ...withRecord({ age_years: 50 }), transcript: [{ id: "l0", t_rel_ms: 5000, role: "x", text: "Enoxaparin will be started after surgery." }] };
  assert.equal(night("Where did the patient go after surgery?", noTransfer), "Not in the record.");
  assert.equal(night("What was the ASA?", noTransfer), "Not in the record.");
  assert.equal(night("How much blood was lost?", withRecord(ICU_RECORD)), "1800 mL recorded.");
});
check("R24-4 the real packs: Night answers agree with the block (ASA, red cells, labs), the child gets no score", () => {
  for (const pk of Object.values(all)) {
    if (pk.manifest.flag !== "real" || !pk.physio.length) continue;
    const { riskFor, headerAsa } = need();
    const asa = headerAsa(pk);
    const a = night("What was the ASA?", pk, {});
    assert.equal(a === "Not in the record.", asa === null, `${idOf(pk)} ASA: ${a}`);
    const r = riskFor(pk, {});
    if (r.childAge !== null) { assert.ok(!/Surgical Apgar|%/.test(night("What score did the surgery get?", pk, {}))); assert.equal(night("How much blood was lost?", pk, {}), "Not in the record."); }
  }
});
check("R24-5 the header EBL tile reads the saved note first, only for a Blood loss line with a quantity (r27: heard or typed, one resolver with the block)", () => {
  const ui = readFileSync(join(root, "src/lib/handover/facts.ts"), "utf8");
  assert.ok(/inputsAt\(pack, now/.test(ui) && /headerAsa\(/.test(ui));
  const { savedEbl, headerAsa } = need();
  assert.equal(savedEbl({ lines: [{ slot: "findings", text: "x 900 mL" }, { slot: "blood_loss", text: "Blood loss 900 mL.", source: "ot_note" }] }).ml, 900);
  assert.equal(savedEbl({ lines: [{ slot: "blood_loss", text: "Blood loss was minimal." }] }), null);
  assert.equal(savedEbl({ lines: [{ slot: "findings", text: "Blood loss 900 mL." }] }), null);
  assert.equal(savedEbl(null), null);
  assert.deepEqual(headerAsa(withRecord(ICU_RECORD)), { text: "ASA 3", source: "pac" });
  assert.equal(headerAsa(synth({ meta: { asa: "Not in this pack" } })), null);
});

check("R28-1 one blood loss resolver for the tile and the block: a signed Blood loss line with a quantity is the surgeon's note and outranks meta.record; an unsigned one ranks below the record and keeps its line origin; a line with no quantity is no value", () => {
  const { resolveInputs } = need();
  const ui = readFileSync(join(root, "src/lib/handover/asof.ts"), "utf8");
  assert.ok(/resolveInputs\(/.test(ui) && !/lineSource/.test(ui), "the Handover reads the one resolver and does not exclude heard lines");
  const pack = withRecord(ICU_RECORD);
  const bare = synth({ physio: recordRows(), milestones: WINDOW, meta: { procedure: "Craniotomy" } });
  const ebl = (p, saved) => { const e = resolveInputs(p, { saved }).ebl; return e && [e.ml, e.source]; };
  // Signed (rounds 7 and 8): the surgeon's note whatever the line first came from, above the record.
  for (const source of ["ot_note", "heard", undefined, "none", "surgeon"]) assert.deepEqual(ebl(pack, { lines: [{ slot: "blood_loss", text: "Blood loss 900 mL", source }], signed: true }), [900, "surgeon_note"], `signed ${source}`);
  // Unsigned: below the hospital record; with no record the line keeps its origin (round 10): record note, heard, typed or edited words = Surgeon draft, a seed or proposal line = Draft (round 11).
  for (const source of ["ot_note", "heard", undefined, "none", "surgeon"]) assert.deepEqual(ebl(pack, { lines: [{ slot: "blood_loss", text: "Blood loss 900 mL", source }] }), [1800, "ot_note"], `unsigned ${source} below the record`);
  for (const [source, from, named] of [["ot_note", undefined, "ot_note"], ["heard", "s0", "heard"], [undefined, undefined, "surgeon_draft"], ["none", undefined, "surgeon_draft"], ["surgeon", "s0", "surgeon_draft"], ["none", "s0", "draft"]]) assert.deepEqual(ebl(bare, { lines: [{ slot: "blood_loss", text: "Blood loss 900 mL", source, ...(from ? { from } : {}) }] }), [900, named], `unsigned ${source} ${from ?? "typed"}`);
  const heardOnly = { lines: [{ slot: "blood_loss", text: "The bleeding was controlled", source: "heard" }] };
  assert.deepEqual(ebl(pack, heardOnly), [1800, "ot_note"], "a heard sentence with no quantity falls to the record");
  assert.equal(resolveInputs(synth({ meta: {} }), { saved: heardOnly }).ebl, null);
});

// ---- Record contract v2 (meta.record): shape of the facts the three surfaces read ----------------------------------------------
const KINDS = ["transfer", "progress_note", "lab", "imaging", "order", "vitals", "discharge"];
/** Returns a list of problems in a v2 record; empty when the shape is right. Empty means missing: no "" and no 0 for a missing value. */
function recordProblems(rec) {
  const bad = [];
  const isTime = (v) => typeof v === "string" && !Number.isNaN(Date.parse(v)) && /^\d{4}-\d{2}-\d{2}T/.test(v);
  const str = (path, v) => { if (v === undefined || v === null) return; if (typeof v !== "string") bad.push(`${path}: not a string`); else if (v.trim() === "") bad.push(`${path}: empty string`); };
  const pos = (path, v) => { if (v === undefined || v === null) return; if (typeof v !== "number" || !Number.isFinite(v)) bad.push(`${path}: not a number`); else if (v <= 0) bad.push(`${path}: ${v} stands for missing`); };
  const strList = (path, v) => { if (v === undefined || v === null) return; if (!Array.isArray(v)) return bad.push(`${path}: not a list`); if (!v.length) bad.push(`${path}: empty list`); v.forEach((x, i) => str(`${path}[${i}]`, x ?? "")); };
  str("uhid", rec.uhid); str("encounter_id", rec.encounter_id);
  if (rec.pac != null) {
    const p = rec.pac;
    if (typeof p !== "object" || Array.isArray(p)) bad.push("pac: not an object");
    else {
      if (p.asa != null && !(Number.isInteger(p.asa) && p.asa >= 1 && p.asa <= 6)) bad.push("pac.asa: not 1 to 6");
      for (const k of ["anaesthesia_plan", "airway", "fasting", "date", "source", "diagnosis", "planned_operation", "history", "cardiac", "lungs", "examination", "plan"]) str(`pac.${k}`, p[k]);
      for (const k of ["comorbidities", "medications", "allergies", "investigations"]) strList(`pac.${k}`, p[k]);
      if (p.date != null && !isTime(p.date)) bad.push("pac.date: not an ISO time");
      if (p.baseline != null) for (const k of ["sbp", "dbp", "hr", "spo2", "weight_kg", "height_cm", "rr", "temp"]) pos(`pac.baseline.${k}`, p.baseline[k]);
    }
  }
  if (rec.ot_note != null) {
    const n = rec.ot_note;
    if (typeof n !== "object" || Array.isArray(n)) bad.push("ot_note: not an object");
    else {
      for (const k of ["procedure", "surgeon", "anaesthetist", "findings", "steps", "drains", "specimens", "implants", "complications", "source", "ebl_text", "assistants", "equipment", "position", "incision"]) str(`ot_note.${k}`, n[k]);
      if (n.side != null && !["left", "right"].includes(n.side)) bad.push("ot_note.side: not left or right");
      if (n.blood_given != null && typeof n.blood_given !== "boolean") bad.push("ot_note.blood_given: not true or false");
      for (const k of ["from", "to"]) { str(`ot_note.${k}`, n[k]); if (n[k] != null && !isTime(n[k])) bad.push(`ot_note.${k}: not an ISO time`); }
      if (n.from && n.to && Date.parse(n.to) < Date.parse(n.from)) bad.push("ot_note: to before from");
      pos("ot_note.ebl_ml", n.ebl_ml); strList("ot_note.post_op_orders", n.post_op_orders);
    }
  }
  if (rec.course != null) {
    if (!Array.isArray(rec.course)) bad.push("course: not a list");
    else {
      let last = -Infinity;
      rec.course.forEach((e, i) => {
        const at = `course[${i}]`;
        if (!e || typeof e !== "object") return bad.push(`${at}: not an object`);
        if (!isTime(e.at)) bad.push(`${at}.at: not an ISO time`);
        else { if (Date.parse(e.at) < last) bad.push(`${at}.at: out of time order`); last = Date.parse(e.at); }
        if (!KINDS.includes(e.kind)) bad.push(`${at}.kind: ${e.kind}`);
        for (const k of ["author", "role", "text", "ward", "bed", "name", "unit"]) str(`${at}.${k}`, e[k]);
        if (e.value !== undefined && e.value !== null) { if (typeof e.value === "string") str(`${at}.value`, e.value); else if (typeof e.value !== "number" || !Number.isFinite(e.value)) bad.push(`${at}.value: not a number or string`); }
        if (e.flag !== undefined && e.flag !== null && !["high", "low"].includes(e.flag)) bad.push(`${at}.flag: ${e.flag}`);
        if (e.kind === "lab" && (!e.name || e.value == null)) bad.push(`${at}: a lab needs a name and a value`);
        if (e.kind === "transfer" && !e.ward) bad.push(`${at}: a transfer needs a ward`);
      });
    }
  }
  if (rec.discharged_at != null && !isTime(rec.discharged_at)) bad.push("discharged_at: not an ISO time or null");
  if (rec.raw != null && (typeof rec.raw !== "object" || Array.isArray(rec.raw))) bad.push("raw: not an object");
  return bad;
}

check("REC1 record contract v2: every pack's meta.record has the right shape (types, course in time order, no empty strings, no 0 for missing)", () => {
  let seen = 0;
  for (const [id, pack] of Object.entries(all)) {
    const rec = pack.meta.record;
    if (!rec) continue;
    seen += 1;
    assert.deepEqual(recordProblems(rec), [], id);
  }
  assert.ok(seen >= 0);
});

check("REC2 the shape check catches an empty string, a 0 for missing, a wrong time order, a wrong kind and a bad ASA", () => {
  assert.deepEqual(recordProblems({ pac: { asa: 2, baseline: { sbp: 120 } }, course: [{ at: "2026-11-09T10:00:00+05:30", kind: "order", text: "x" }] }), []);
  const cases = [
    [{ uhid: "" }, "empty string"],
    [{ pac: { baseline: { hr: 0 } } }, "stands for missing"],
    [{ ot_note: { ebl_ml: 0 } }, "stands for missing"],
    [{ pac: { asa: 7 } }, "not 1 to 6"],
    [{ course: [{ at: "2026-11-09T11:00:00+05:30", kind: "order" }, { at: "2026-11-09T10:00:00+05:30", kind: "order" }] }, "out of time order"],
    [{ course: [{ at: "2026-11-09T10:00:00+05:30", kind: "visit" }] }, "kind"],
    [{ course: [{ at: "yesterday", kind: "order" }] }, "ISO"],
    [{ ot_note: { from: "2026-11-09T10:00:00+05:30", to: "2026-11-09T09:00:00+05:30" } }, "to before from"],
    [{ pac: { allergies: [] } }, "empty list"],
  ];
  for (const [rec, word] of cases) assert.ok(recordProblems(rec).some((p) => p.includes(word)), `${JSON.stringify(rec)} -> ${recordProblems(rec)}`);
});

check("REC3 pull-record on the made-up rows gives a v2 record that passes the shape check, keeps unmapped fields under raw, lists their codes", () => {
  const work = mkdtempSync(join(tmpdir(), "orbox-pull-"));
  const rows = JSON.parse(readFileSync(join(root, "scripts/fixtures/record-rows-pull.json"), "utf8"));
  mkdirSync(join(work, "mb/case-a"), { recursive: true });
  for (const [name, list] of Object.entries(rows)) writeFileSync(join(work, "mb/case-a", `${name}.json`), JSON.stringify(list));
  const err = execFileSync("node", ["scripts/pull-record.mjs", join(work, "mb"), "--out", join(work, "facts.json")], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const rec = JSON.parse(readFileSync(join(work, "facts.json"), "utf8"))["case-a"];
  assert.deepEqual(recordProblems(rec), []);
  assert.equal(rec.pac.asa, 3); assert.equal(rec.asa, 3); assert.equal(rec.ot_note.ebl_ml, 1800, "the later OT note version wins");
  assert.equal(rec.ot_note.procedure, "Test craniotomy");
  assert.equal(rec.raw.ot_note, undefined, "KSNC, opfinf, JHBSC and ans are mapped now");
  assert.equal(rec.ot_note.findings, "b"); assert.deepEqual(rec.ot_note.post_op_orders, ["c"]); assert.equal(rec.ot_note.blood_given, undefined, "a KSNC that is not YES or NO is no value");
  assert.equal(rec.ot_note.anaesthetist, "d");
  assert.equal(rec.raw.pac.ZZ1, "made-up free text");
  assert.equal(rec.course.length, 5, "the progress row with no time is left out");
  assert.equal(rec.course.at(-1).kind, "discharge"); assert.equal(rec.discharged_at, rec.course.at(-1).at);
  assert.ok(!JSON.stringify(rec).includes('""'), "no empty string");
  void err;
});

check("REC4 apply-record merges into the held record (new keys win, nothing dropped), writes provenance per nested field, kind generated is kept apart", () => {
  const work = mkdtempSync(join(tmpdir(), "orbox-apply-"));
  mkdirSync(join(work, "c1"), { recursive: true });
  writeFileSync(join(work, "c1/meta.json"), JSON.stringify({ case_label: "x", procedure: "x", date: "d", record: { age_years: 40, asa: 2, asa_source: "PAC, held", course: [{ at: "2026-11-09T09:00:00+05:30", kind: "order", text: "held" }], pac: { airway: "held airway", baseline: { sbp: 120, hr: 70 } } } }));
  writeFileSync(join(work, "c1/PROVENANCE.json"), JSON.stringify({ records: [{ field: "record.age_years", value: 40, source: "hospital record", kind: "record", date: "2026-11-12" }] }));
  const facts = { c1: { asa: 3, asa_source: "PAC, new", pac: { asa: 3, baseline: { sbp: 130 }, comorbidities: ["Test"], allergies: [] }, course: [{ at: "2026-11-09T08:00:00+05:30", kind: "transfer", ward: "W" }], uhid: "" } };
  execFileSync("node", ["scripts/apply-record.mjs", work, JSON.stringify(facts), "--kind", "generated", "--date", "2026-11-13"], { cwd: root, stdio: "pipe" });
  const meta = JSON.parse(readFileSync(join(work, "c1/meta.json"), "utf8")).record;
  assert.equal(meta.age_years, 40, "held key stays"); assert.equal(meta.asa, 3, "new key wins");
  assert.equal(meta.pac.airway, "held airway"); assert.equal(meta.pac.baseline.hr, 70); assert.equal(meta.pac.baseline.sbp, 130);
  assert.equal(meta.pac.allergies, undefined, "an empty list does not replace or create");
  assert.equal(meta.uhid, undefined, "an empty string is not written");
  assert.deepEqual(meta.course.map((e) => e.kind), ["transfer", "order"], "course joined and in time order");
  assert.deepEqual(recordProblems(meta), []);
  const prov = JSON.parse(readFileSync(join(work, "c1/PROVENANCE.json"), "utf8")).records;
  assert.ok(prov.some((r) => r.field === "record.age_years" && r.kind === "record"), "earlier entry kept");
  const fields = Object.fromEntries(prov.map((r) => [r.field, r]));
  assert.equal(fields["record.pac.asa"].kind, "generated"); assert.equal(fields["record.pac.baseline"].kind, "generated");
  assert.ok(fields["record.course[2026-11-09T08:00:00+05:30]"], "course entry has provenance");
  assert.equal(fields["record.asa"].source, "PAC, new");
  assert.ok(existsSync(join(work, "c1/meta.json.before-record")));
});

await checkAsync("REC6 pull-record on the real export files (when present): codes mapped as ruled, no section titles or false values kept, transfers one entry per row", async () => {
  const mb = join(homedir(), "eta-data/orbox-staging/demo-record/metabase");
  const { pullCase } = await import(join(root, "scripts/pull-record.mjs"));
  const count = (id, form) => { const f = join(mb, id, `${form}.json`); return existsSync(f) ? JSON.parse(readFileSync(f, "utf8")).length : 0; };
  let seen = 0;
  for (const id of existsSync(mb) ? readdirSync(mb) : []) {
    const { record: rec } = pullCase(join(mb, id));
    seen += 1;
    assert.deepEqual(recordProblems(rec), [], id);
    assert.equal(rec.course.filter((e) => e.kind === "transfer").length, count(id, "transfers"), `${id}: one transfer entry per row`);
    for (const form of Object.values(rec.raw ?? {})) for (const [code, v] of Object.entries(form)) { assert.ok(!/^(TF|TMP)-/i.test(code), code); assert.notEqual(String(v).toLowerCase(), "false", code); }
    for (const code of ["CSJBCJS", "cknck"]) assert.ok(!rec.ot_note?.[code]);
    if (count(id, "pac")) {
      assert.ok(rec.pac.baseline.sbp && rec.pac.baseline.dbp && rec.pac.baseline.hr, `${id}: baseline`);
      assert.ok(rec.pac.airway, `${id}: airway`); assert.ok(rec.pac.allergies?.length, `${id}: allergies`);
      assert.ok(["left", "right"].includes(rec.ot_note.side), `${id}: side`);
      assert.equal(rec.course.filter((e) => e.kind === "transfer").length, 2, `${id}: two transfers`);
      assert.equal(rec.pac.comorbidities, undefined, "no review-of-systems text code: comorbidities stay empty");
    } else {
      assert.ok(rec.ot_note.findings, `${id}: findings`); assert.ok(rec.ot_note.post_op_orders?.length, `${id}: post-op orders`);
    }
  }
  void seen;
});

// R72: our own generated room sentences (events sv-NN, timeline sv-tl-NN) name the patient "the patient", never "she" or "he", and spell out the short forms (packed red cells, twice a day).
check("R72 generated room sentences: no she or he for the patient, no 'prpc' and no 'BD'", () => {
  for (const [id, pack] of Object.entries(all)) {
    if (!list.find((item) => item.id === id)?.private || id === "role-fixture" || id === "wave-fixture") continue;
    const generated = [...pack.events.filter((event) => /^sv-/.test(event.id)).map((event) => event.label), ...pack.timeline.filter((row) => /^sv-tl-/.test(row.id ?? "")).map((row) => row.text ?? "")];
    for (const text of generated) {
      assert.ok(!/\b(?:she|he|her|his|him|herself|himself)\b/i.test(text), `${id}: "${text.slice(0, 60)}" names the patient with a pronoun`);
      assert.ok(!/\bprpc\b/i.test(text) && !/\bBD\b/.test(text), `${id}: "${text.slice(0, 60)}" holds a short form`);
    }
  }
});

console.log(failures ? `\n${failures} check(s) FAILED` : "\nall checks passed");
process.exit(failures ? 1 : 0);
