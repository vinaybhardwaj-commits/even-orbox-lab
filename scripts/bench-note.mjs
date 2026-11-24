#!/usr/bin/env node
// The consistency bench of the Surgeon note (spec 6, P3): the agent and the note on the six demo cases.
// Run: node scripts/bench-note.mjs <base-url> [--store <live store dir> --pristine <store dir to restore from>] [--cases a,b] [--debug <file>]
// Per case: a fresh session (a public simulated case) or a restored store (recorded cases: the files of the case in --store are replaced by the ones in --pristine before and after the case).
// The page is opened in a browser (console errors are counted), then the note is dictated by typed replies through the same route the page uses:
//   open, 18 sections, ten fixed utterances, "what's missing", the missing items filled, Sign, Case history, reload.
// The output holds section names, counts and pass/fail only: no line of the note, no transcript. The detail of a failure goes to --debug.
// Exit code 1 when any check fails.
import { cpSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { launch } from "./ui-text.mjs";

const args = process.argv.slice(2);
const flag = (name) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : null; };
const BASE = (args.find((arg, at) => !arg.startsWith("--") && !(args[at - 1] ?? "").startsWith("--")) ?? "http://127.0.0.1:43144").replace(/\/+$/, "");
const STORE = flag("--store");
const PRISTINE = flag("--pristine");
const DEBUG = flag("--debug");
const ALL = ["open-maxfac-hyled", "sim-lap-chole", "x7TDbyB4H9FOgRwUZDWl", "ot3-20261111-case1", "ot3-20261111-case2", "track-a"];
const CASES = (flag("--cases") ?? ALL.join(",")).split(",").filter(Boolean);
const ORDER = ["procedure", "team", "times", "preop_dx", "postop_dx", "approach", "findings", "steps", "extra", "specimens", "implants", "closure", "drains", "blood", "complications", "prophylaxis", "postop", "signature"];
const REQUIRED = ["procedure", "team", "postop_dx", "findings", "specimens", "blood", "complications"];
const OPENING = "The draft is ready. Tell me what to change, or ask what is missing.";
/** What is typed for a required section when the agent asks for it: words that fit the case (by the sheet of the note). */
const FILL = {
  lap: { procedure: "The procedure was laparoscopic cholecystectomy.", team: "The surgeon was Dr Rao.", postop_dx: "Post-operative diagnosis: acute cholecystitis.", findings: "Findings: inflamed gallbladder with stones, no other abnormality." },
  knee: { procedure: "The procedure was a right total knee replacement.", team: "The surgeon was Dr Rao.", postop_dx: "Post-operative diagnosis: tricompartmental osteoarthritis of the right knee.", findings: "Findings: tricompartmental arthritis with osteophytes, no other abnormality." },
  facial: { procedure: "The procedure was repair of the facial laceration.", team: "The surgeon was Dr Rao.", postop_dx: "Post-operative diagnosis: facial laceration.", findings: "Findings: through and through cheek laceration, no other injury." },
  generic: { procedure: null, team: "The surgeon was Dr Rao.", postop_dx: null, findings: "Findings: as expected for the operation, no other abnormality." },
};
const SHEET_TYPE = (sheetId) => (/lap-chole/.test(sheetId) ? "lap" : /tkr/.test(sheetId) ? "knee" : /facial/.test(sheetId) ? "facial" : "generic");
const NONE_FILL = { specimens: "None.", complications: "None.", blood: "Blood loss 300 mL." };
const fillFor = (type, key, working) => {
  if (NONE_FILL[key]) return NONE_FILL[key];
  const set = FILL[type];
  if (set[key]) return set[key];
  const first = (working.header?.procedure ?? "the operation").split("\n")[0].replace(/[.\s]+$/, "");
  if (key === "procedure") return /export|monitor/i.test(first) ? "The procedure was an open inguinal hernia repair with mesh." : `The procedure was ${first}.`;
  if (key === "postop_dx") return working.sections.find((section) => section.key === "preop_dx")?.lines.some((line) => !line.notRecorded) ? "Post-operative diagnosis same as pre-operative." : "Post-operative diagnosis: as booked for the operation.";
  return "None.";
};

/** The utterances every case type gets, each on a fresh note: what is said, the sections that may change (and `must` change), and a check of the result. `c.hospital`: the note held a hospital blood figure at open. */
const COMMON = [
  { id: "blood about 250", say: ["Blood loss about 250 ml, no transfusion."], allowed: ["blood"], must: ["blood"], verify: (c) => /250/.test(c.text("blood")) },
  { id: "correction actually 400", say: ["Blood loss 300 ml.", "Actually 400."], allowed: ["blood"], must: ["blood"], verify: (c) => c.own("blood").length === 1 && /\b400\b/.test(c.own("blood")[0].text) && c.own("blood")[0].value === "400 mL" && !/\b300\b/.test(c.text("blood")) },
  // A note that holds a hospital figure makes a pick at the first dictated figure; the surgeon settles it ("Mine.") and the next figure makes the pick this item replies to.
  { id: "two figures make a pick", say: (hospital) => (hospital ? ["Blood loss 300 ml.", "Mine.", "Blood loss was 700 ml."] : ["Blood loss 300 ml.", "Blood loss was 700 ml."]), allowed: ["blood"], must: ["blood"], after: "pick-figure" },
  { id: "pick settled by a sentence", say: (hospital) => (hospital ? ["Blood loss 300 ml.", "Mine.", "Blood loss was 700 ml."] : ["Blood loss 300 ml.", "Blood loss was 700 ml."]), allowed: ["blood"], must: ["blood"], after: "pick-sentence" },
  { id: "figure in words", say: ["Blood loss three hundred ml."], allowed: ["blood"], must: ["blood"], verify: (c) => c.own("blood").some((line) => line.value === "300 mL" && /\b300\b/.test(line.text)) && (!c.hospital || Boolean(c.pick("blood"))) },
  { id: "figure in words, Hindi-English", say: ["Blood loss teen sau ml."], allowed: ["blood"], must: ["blood"], verify: (c) => c.own("blood").some((line) => line.value === "300 mL") && (!c.hospital || Boolean(c.pick("blood"))) },
  { id: "fifteen hundred in words", say: ["Blood loss fifteen hundred ml."], allowed: ["blood"], must: ["blood"], verify: (c) => c.own("blood").some((line) => line.value === "1500 mL") && !/15100/.test(c.text("blood")) },
  { id: "figure above 5000 is asked again", say: ["Blood loss fifteen thousand ml."], allowed: [], must: [], unplacedOk: true, verify: (c) => /say the blood loss again/i.test(c.last.json?.say ?? "") && !c.own("blood").some((line) => /^1[05]\d{3} mL$/.test(line.value ?? "")) },
  { id: "dictation opening with a question word", say: ["When we opened the sac there was omentum stuck to it."], allowed: ["findings", "steps"], must: [], verify: (c) => /omentum/i.test(`${c.text("findings")} ${c.text("steps")}`) && !/could not find/i.test(c.last.json?.say ?? "") },
  { id: "facts beside a figure while a pick is open", say: (hospital) => (hospital ? ["Blood loss 300 ml.", "Skin closed with staples, blood loss 300 ml."] : ["Blood loss 300 ml.", "Blood loss 500 ml.", "Skin closed with staples, blood loss 300 ml."]), allowed: ["closure", "blood"], must: ["closure"], verify: (c) => /staple/i.test(c.text("closure")) && !c.pick("blood") && /\b300\b/.test(c.lines("blood").join(" ")) && !/\b500\b/.test(c.lines("blood").filter((line) => !/hospital|expected/i.test(line)).join(" ")) },
  { id: "correction replaces whatever the mode", say: ["Keep nil by mouth for 6 hours.", "I meant nil by mouth for 4 hours."], allowed: ["postop"], must: ["postop"], verify: (c) => c.ownLines("postop").length === 1 && /\b4\b/.test(c.ownLines("postop")[0]) },
  { id: "second one is the second read out", say: (hospital) => (hospital ? ["Blood loss 250 ml.", "Blood loss 400 ml.", "The second one."] : ["Blood loss 250 ml.", "Blood loss 400 ml.", "The second one."]), allowed: ["blood"], must: ["blood"], verify: (c) => !c.pick("blood") && /\b250\b/.test(c.lines("blood").join(" ")) === Boolean(c.hospital) && /\b400\b/.test(c.lines("blood").join(" ")) === !c.hospital },
  { id: "a new figure while a pick is open is another option", say: (hospital) => (hospital ? ["Blood loss 300 ml.", "Blood loss was 600 ml."] : ["Blood loss 300 ml.", "Blood loss 500 ml.", "Blood loss was 600 ml."]), allowed: ["blood"], must: ["blood"], verify: (c) => Boolean(c.pick("blood")) && c.own("blood").some((line) => line.value === "600 mL") },
  // The answer of a long record sometimes does not fit the 6 s of a reply; the designed outcome then is the words under Not placed (why "no answer"), never a filing of the question as a fact.
  { id: "two things asked go to the model", say: ["Who assisted, and which antibiotic was given?"], allowed: [], must: [], unplacedOk: true, verify: (c) => c.last.json?.kind === "question" || (c.last.json?.kind === "unplaced" && c.last.json?.why === "no answer") },
  { id: "apology is no correction", say: ["Sorry for the delay, blood loss was 200 ml."], allowed: ["blood"], must: ["blood"], verify: (c) => c.own("blood").some((line) => line.value === "200 mL") && (!c.hospital || (Boolean(c.pick("blood")) && c.heldFigure())) },
  { id: "rather less is no correction", say: ["Blood loss was rather less, about 200 ml."], allowed: ["blood"], must: ["blood"], verify: (c) => c.own("blood").some((line) => line.value === "200 mL") && (!c.hospital || (Boolean(c.pick("blood")) && c.heldFigure())) },
  { id: "drain restated without a correction word", say: ["A 14 French drain placed.", "The drain is 16 French."], allowed: ["drains"], must: ["drains"], verify: (c) => c.ownLines("drains").length === 1 && /\b16\b/.test(c.ownLines("drains")[0]) },
  { id: "drain in words", say: ["A fourteen French drain placed."], allowed: ["drains"], must: ["drains"], verify: (c) => c.ownLines("drains").some((line) => /\b14\b/.test(line)) },
  { id: "correction in closure", say: ["Skin closed with 3-0 ethilon.", "Sorry, skin was closed with staples, not ethilon."], allowed: ["closure"], must: ["closure"], verify: (c) => c.ownLines("closure").length === 1 && /staple/i.test(c.ownLines("closure")[0]) && !/ethilon/i.test(c.ownLines("closure").join(" ")) },
  { id: "correction in findings", say: ["Findings: no abnormality seen.", "Correction, findings were dense adhesions and inflamed tissue."], allowed: ["findings"], must: ["findings"], verify: (c) => c.ownLines("findings").length === 1 && /adhesions/i.test(c.ownLines("findings")[0]) && !/no abnormality/i.test(c.ownLines("findings").join(" ")) },
  { id: "correction sorry 350", say: ["Blood loss 300 ml.", "Sorry, blood loss was 350 ml."], allowed: ["blood"], must: ["blood"], verify: (c) => c.own("blood").length === 1 && /\b350\b/.test(c.own("blood")[0].text) && !/\b300\b/.test(c.text("blood")) },
  { id: "no drain no specimen", say: ["No drain, no specimen."], allowed: ["drains", "specimens"], must: ["specimens"] },
  { id: "hindi drain specimen", say: ["Drain nahi dala, specimen histopathology ke liye bheja."], allowed: ["drains", "specimens"], must: ["specimens"] },
  { id: "closure sutures", say: ["Closed in layers with 2-0 vicryl and skin with 3-0 ethilon."], allowed: ["closure"], must: ["closure"], verify: (c) => /2-0/.test(c.text("closure")) && /3-0/.test(c.text("closure")) },
  { id: "question inside dictation", say: ["Haemostasis achieved and wound washed with saline. What was the blood loss?"], allowed: ["steps"], must: ["steps"], verify: (c) => { const say = c.last.json?.say ?? ""; const holds = c.lines("blood").some((line) => hasFigure({ text: line })); const answered = Boolean(c.last.json?.answer?.text); return /Placed in/.test(say) && c.unplacedSame && (holds ? answered && !/could not find/.test(say) : answered || /could not find/.test(say)); } },
  { id: "filler only", say: ["Umm, okay, haan, one second."], allowed: [], must: [], verify: (c) => c.last.json?.kind === "filler" },
  { id: "extubated shifted", say: ["Patient extubated and shifted to recovery in stable condition."], allowed: ["steps"], must: ["steps"] },
  { id: "postop instructions", say: ["Continue IV antibiotics for 48 hours and start oral fluids after 6 hours."], allowed: ["postop"], must: ["postop"], verify: (c) => /48/.test(c.text("postop")) && /\b6\b/.test(c.text("postop")) },
  { id: "antibiotic given", say: ["Cefuroxime 1.5 g IV given at induction."], allowed: ["prophylaxis"], must: ["prophylaxis"], verify: (c) => /1\.5/.test(c.text("prophylaxis")) },
  { id: "no complications counts", say: ["No intraoperative complications, sponge and instrument counts correct."], allowed: ["complications", "closure"], must: ["complications"] },
  { id: "correction drain 16 not 14", say: ["A 14 French drain placed.", "Correction, the drain is 16 French not 14."], allowed: ["drains"], must: ["drains"], verify: (c) => c.lines("drains").filter((line) => /\b16\b/.test(line)).length === 1 && !/\b14\b/.test(c.text("drains")) },
  { id: "question not filed", say: ["Who was the anaesthetist?"], allowed: [], must: [], verify: (c) => c.last.json?.kind === "question" },
  { id: "blood litres and units", say: ["Blood loss approximately 1.5 litres, 2 units PRBC transfused."], allowed: ["blood"], must: ["blood"], verify: (c) => /1\.5|1500/.test(c.text("blood")) && /\b2\b/.test(c.text("blood")) },
];
/** Four more per case type. */
const BY_TYPE = {
  lap: [
    { id: "lap: critical view", say: ["Critical view of safety achieved, cystic artery and duct clipped with ligaclips and divided."], allowed: ["steps"], must: ["steps"] },
    { id: "lap: gallbladder specimen", say: ["Gallbladder removed through the umbilical port in an endobag and sent for histopathology."], allowed: ["steps", "specimens"], must: ["specimens"] },
    { id: "lap: ports", say: ["Four ports: 10 mm umbilical, 10 mm epigastric and two 5 mm right subcostal."], allowed: ["approach"], must: ["approach"], verify: (c) => /\b5\b/.test(c.text("approach")) && /\b10\b/.test(c.text("approach")) },
    { id: "lap: findings", say: ["Gallbladder was distended with dense omental adhesions, multiple stones inside."], allowed: ["findings"], must: ["findings"] },
  ],
  knee: [
    { id: "knee: tourniquet", say: ["Tourniquet inflated to 300 mmHg, total tourniquet time 75 minutes."], allowed: ["steps"], must: ["steps"], verify: (c) => /300/.test(c.text("steps")) && /75/.test(c.text("steps")) },
    { id: "knee: tourniquet in words", say: ["Tourniquet time was seventy five minutes at three hundred mmHg."], allowed: ["steps"], must: ["steps"], verify: (c) => /\b75\b/.test(c.text("steps")) && /\b300\b/.test(c.text("steps")) },
    { id: "knee: components", say: ["Femoral component size 5, tibial size 4, 10 mm poly insert, all cemented."], allowed: ["implants"], must: ["implants"], verify: (c) => /\b5\b/.test(c.text("implants")) && /\b4\b/.test(c.text("implants")) },
    { id: "knee: approach", say: ["Medial parapatellar approach on the right knee."], allowed: ["approach"], must: ["approach"] },
    { id: "knee: arthritis", say: ["Severe tricompartmental arthritis with ACL deficient knee and large osteophytes."], allowed: ["findings", "preop_dx", "postop_dx"], must: [] },
  ],
  facial: [
    { id: "facial: laceration", say: ["Through and through laceration of the left cheek, 6 cm long, facial nerve intact."], allowed: ["findings"], must: ["findings"], verify: (c) => /\b6\b/.test(c.text("findings")) },
    { id: "facial: layers", say: ["Mucosa closed with 4-0 vicryl, muscle with 4-0 vicryl, skin with 5-0 prolene."], allowed: ["closure", "steps"], must: [] },
    { id: "facial: duct", say: ["Parotid duct intact, no fracture of the mandible felt."], allowed: ["findings"], must: ["findings"] },
    { id: "facial: irrigation", say: ["Wound irrigated with povidone iodine and normal saline and debrided."], allowed: ["steps"], must: ["steps"] },
  ],
  generic: [
    { id: "generic: procedure", say: ["Procedure was an open inguinal hernia repair with mesh on the right side."], allowed: ["procedure", "steps"], must: [] },
    { id: "generic: sac", say: ["Indirect sac found, contents reduced, sac transfixed and excised."], allowed: ["steps", "findings"], must: [] },
    { id: "generic: mesh", say: ["Prolene mesh 15 by 7.5 cm fixed with 2-0 prolene."], allowed: ["implants", "steps"], must: [], verify: (c) => /15/.test(c.text("implants") + c.text("steps")) },
    { id: "generic: same as preop", say: ["Post-operative diagnosis same as pre-operative."], allowed: ["postop_dx"], must: ["postop_dx"], verify: (c) => /same as pre-operative/i.test(c.text("postop_dx")) },
  ],
};


/** The calls of one session on one case: the page's own route, with the time of each reply noted (code paths under 2 s, model paths under 6 s). */
function makeSession(caseId, sessionId) {
  const call = async (path, init) => {
    const response = await fetch(`${BASE}${path}`, init);
    if (response.status >= 500) http500 += 1;
    return { status: response.status, json: await response.json().catch(() => null) };
  };
  const q = `sessionId=${encodeURIComponent(sessionId)}&caseId=${encodeURIComponent(caseId)}`;
  const get = async () => (await call(`/api/note-agent?${q}&surgeon=1`)).json;
  const send = async (body) => {
    const began = performance.now();
    const { status, json } = await call("/api/note-agent", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ surgeon: true, mode: "type", sessionId, caseId, ...body }) });
    return { status, json, ms: performance.now() - began };
  };
  const say = async (text) => {
    const reply = await send({ action: "commit", text });
    const path = reply.json?.kind === "filler" || reply.json?.kind === "command" ? "code" : "model";
    timings[path].push(reply.ms);
    return { ...reply, path };
  };
  return { call, get, send, say };
}

const realOf = (working, key) => (working.sections.find((section) => section.key === key)?.lines ?? []).filter((line) => !line.notRecorded);
const textsOf = (working) => Object.fromEntries(working.sections.map((section) => [section.key, section.lines.filter((line) => !line.notRecorded).map((line) => line.text.trim()).sort()]));
const hasFigure = (line) => /\b\d[\d,.]*\s*(?:ml|l|litres?|liters?)\b/i.test(line.text);

/** Spec 6.1 on one screen of the note: no raw ALL CAPS line, a source mark on every line that is not "Not recorded", no proposal over 200 characters (a hospital row is shown folded instead). */
async function screenChecks(check, label, data, page) {
  const lines = data.working.sections.flatMap((section) => section.lines.filter((line) => !line.notRecorded));
  const raw = lines.filter((line) => { const letters = line.text.replace(/[^A-Za-z]/g, ""); return letters.length >= 8 && letters === letters.toUpperCase(); });
  check(`${label}: no raw ALL CAPS line`, raw.length === 0, `${raw.length} line(s)`);
  const unmarked = data.working.sections.filter((section) => section.key !== "signature").flatMap((section) => section.lines.filter((line) => !line.notRecorded && !line.source));
  check(`${label}: a source mark on every line`, unmarked.length === 0, `${unmarked.length} line(s) in ${[...new Set(data.working.sections.filter((section) => section.key !== "signature" && section.lines.some((line) => !line.notRecorded && !line.source)).map((section) => section.key))].join()}`);
  const rows = data.working.sections.flatMap((section) => section.room.map((row) => ({ ...row, section: section.key })));
  const long = rows.filter((row) => row.text.length > 200);
  let folded = true;
  if (long.length && page) {
    for (const row of long) {
      const shown = await page.locator(`[data-proposal="${row.id}"] details[data-folded]`).count().catch(() => 0);
      if (row.source !== "ot_note" || shown === 0) folded = false;
    }
  }
  check(`${label}: no proposal over 200 characters (hospital rows folded)`, long.length === 0 || (Boolean(page) && folded), `${long.length} row(s) over 200: ${long.map((row) => row.source).join()}`);
}

/** One utterance set on a fresh note: where each fact landed (no section outside `allowed` changes, every `must` section does), and a check of the result. */
const slowCounts = {};
const plainWords = (text) => String(text ?? "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
async function probe(caseId, type, check, item, restoreStore) {
  restoreStore(caseId);
  const sessionId = `probe-${caseId.slice(0, 6)}-${Math.random().toString(36).slice(2, 9)}`;
  const { get, send, say } = makeSession(caseId, sessionId);
  await send({ action: "open" });
  const first = await get();
  const hospital = realOf(first.working, "blood").some((line) => line.source !== "SURGEON" && hasFigure(line));
  const unplacedBefore = JSON.stringify((first.state.unplaced ?? []).map((entry) => entry.id));
  let last = null;
  for (const text of typeof item.say === "function" ? item.say(hospital) : item.say) last = await say(text);
  let data = await get();
  const before = textsOf(first.working);
  const after = textsOf(data.working);
  // A section changed when what it shows changed, or when the lines stored under its slot changed (an open pick shows the choice, not the lines).
  const slotKey = Object.fromEntries(data.working.sections.filter((section) => section.slot).map((section) => [section.slot, section.key]));
  const stored = (state) => { const by = {}; for (const line of state.lines) (by[slotKey[line.slot] ?? line.slot] ??= []).push(`${line.id}:${line.text}`); return by; };
  const storedBefore = stored(first.state);
  const storedAfter = stored(data.state);
  const changed = Object.keys(after).filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]) || JSON.stringify(storedBefore[key] ?? []) !== JSON.stringify(storedAfter[key] ?? []));
  const unplacedChanged = JSON.stringify((data.state.unplaced ?? []).map((entry) => entry.id)) !== unplacedBefore;
  const slotOf = (key) => data.working.sections.find((section) => section.key === key)?.slot ?? key;
  const context = {
    last,
    hospital,
    unplacedSame: !unplacedChanged,
    text: (key) => (key === "blood" ? data.state.lines.filter((line) => (line.slot === "blood_loss" || line.slot === "blood_given" || line.slot === "transfusion") && line.source === "surgeon").map((line) => line.text) : after[key] ?? []).join(" | "),
    lines: (key) => after[key] ?? [],
    own: (key) => data.state.lines.filter((line) => line.slot === (key === "blood" ? "blood_loss" : key) && line.source === "surgeon" && (key !== "blood" || line.value)),
    pick: (key) => data.working.sections.find((section) => section.key === key)?.pick ?? null,
    ownLines: (key) => data.state.lines.filter((line) => line.slot === slotOf(key) && line.source === "surgeon").map((line) => line.text),
    // A figure that is not the surgeon's is still held beside the dictated one (the pick keeps the hospital's).
    heldFigure: () => data.state.lines.some((line) => line.slot === "blood_loss" && line.source !== "surgeon" && line.value),
  };
  const outside = changed.filter((key) => !item.allowed.includes(key));
  const missed = item.must.filter((key) => !changed.includes(key));
  let ok = outside.length === 0 && missed.length === 0 && (item.unplacedOk || !unplacedChanged) && last?.status === 200;
  let why = `${last?.status} changed ${changed.join() || "-"} outside ${outside.join() || "-"} missed ${missed.join() || "-"} unplaced ${unplacedChanged ? "changed" : "same"} reply ${last?.json?.kind ?? "-"} ${last?.json?.why ?? ""}`;
  if (ok && item.verify) { ok = Boolean(item.verify(context)); if (!ok) why = `lines ${JSON.stringify(Object.fromEntries(changed.map((key) => [key, (after[key] ?? []).length])))} say ${(last?.json?.say ?? "").slice(0, 40)}`; }
  // A model check whose reply kept the words under Not placed because the model was slow (why "no verdict" or "no answer") is SLOW, not FAIL: slowness that keeps the words is not a blocker (v2p3f W3).
  const slowWhy = /^no (?:verdict|answer)$/.test(last?.json?.why ?? "");
  // SLOW only when no section outside `allowed` changed, `verify` holds for the other sections (an item with several utterances: its verify must hold after the earlier ones), and the last reply's own words are in Not placed (v2p3g V4). Anything else is a FAIL.
  const lastWords = plainWords(Array.isArray(item.say) ? item.say.at(-1) : (typeof item.say === "function" ? item.say(hospital).at(-1) : item.say));
  const inUnplaced = (data.state.unplaced ?? []).some((entry) => !JSON.parse(unplacedBefore).includes(entry.id) && lastWords && plainWords(entry.text).includes(lastWords));
  const earlier = typeof item.say === "function" ? item.say(hospital).length > 1 : Array.isArray(item.say) && item.say.length > 1;
  let verifyOther = true;
  if (earlier && item.verify) { try { verifyOther = Boolean(item.verify(context)) || item.slowVerifyOk === true; } catch { verifyOther = false; } }
  if (!ok && last?.status === 200 && last?.json?.kind === "unplaced" && slowWhy && unplacedChanged && outside.length === 0 && verifyOther && inUnplaced) { slowCounts[caseId] = [...(slowCounts[caseId] ?? []), item.id]; ok = true; }
  check(`${item.id}`, ok, why);
  // After the two figures: a pick is open, Sign is refused, and a reply naming one figure settles it (a bare figure, or a sentence).
  if (item.after === "pick-figure" || item.after === "pick-sentence") {
    const picks = Boolean(context.pick("blood"));
    const refused = await send({ action: "sign" });
    // A figure that is in no option is not stored: the pick stays open and the agent repeats the options.
    const wrong = await say("Use 450.");
    const stillOpen = Boolean((await get()).working.sections.find((section) => section.key === "blood")?.pick);
    const notStored = wrong.json?.kind === "command" && stillOpen && /Which is right/.test(wrong.json?.say ?? "");
    const reply = await say(item.after === "pick-figure" ? "700" : "Go with 700.");
    data = await get();
    const blood = realOf(data.working, "blood").filter((line) => line.source !== "HEARD");
    const done = picks && refused.status === 409 && reply.json?.kind === "command" && !data.working.sections.find((section) => section.key === "blood")?.pick && blood.some((line) => /\b700\b/.test(line.text)) && !blood.some((line) => /\b300\b/.test(line.text)) && !blood.some((line) => /\b450\b/.test(line.text));
    check(item.after === "pick-figure" ? "pick: open, Sign refused, wrong figure not stored, settled by a figure" : "pick: settled by a sentence", done && notStored, `pick ${picks} sign ${refused.status} wrong-kept-out ${notStored} reply ${reply.json?.kind} pick-after ${Boolean(data.working.sections.find((section) => section.key === "blood")?.pick)}`);
  }
}

/** The first dictated blood-loss figure on a note that holds the hospital's: a pick, the agent names the hospital's figure, a reply ("the hospital's", then "mine") settles it. A note with no hospital figure: no pick. */
async function hospitalProbe(caseId, check, restoreStore) {
  for (const choice of ["the hospital's", "300"]) {
    restoreStore(caseId);
    const sessionId = `probe-${caseId.slice(0, 6)}-${Math.random().toString(36).slice(2, 9)}`;
    const { get, send, say } = makeSession(caseId, sessionId);
    await send({ action: "open" });
    const first = await get();
    const held = realOf(first.working, "blood").filter((line) => hasFigure(line) && line.source !== "SURGEON");
    const fromRoom = held.some((line) => line.source === "HEARD") && !held.some((line) => line.source !== "HEARD");
    const reply = await say("Blood loss 300 ml.");
    let data = await get();
    const open = data.working.sections.find((section) => section.key === "blood")?.pick;
    const name = `hospital figure pick: settled by ${choice === "300" ? "the figure" : "the hospital"}`;
    if (!held.length) { check(name, !open && /Placed in/.test(reply.json?.say ?? ""), "no hospital figure on this note, and a pick or no placement"); continue; }
    const named = /The hospital note says|The record says|The PAC says|The room says|The monitor says|There are \w+ figures/.test(reply.json?.say ?? "");
    const shownThird = realOf(data.working, "blood").some((line) => line.source === "RECORD");
    const settled = await say(choice === "300" ? choice : fromRoom ? "the room's" : choice);
    data = await get();
    const picked = data.state.lines[data.state.picks?.blood_loss];
    const blood = [picked].filter(Boolean);
    const wanted = Boolean(picked) && (choice === "300" ? picked.source === "surgeon" && /\b300\b/.test(picked.text) : picked.source !== "surgeon");
    check(name, Boolean(open) && named && !shownThird && settled.json?.kind === "command" && !data.working.sections.find((section) => section.key === "blood")?.pick && wanted, `pick ${Boolean(open)} named ${named} third ${shownThird} kind ${settled.json?.kind} figures ${blood.length}`);
  }
}

const debug = {};
const timings = { code: [], model: [] };
let http500 = 0;
const median = (list) => (list.length ? [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] : null);

function restore(caseId) {
  if (!STORE || !PRISTINE) return;
  for (const name of readdirSync(STORE)) if (name.startsWith(caseId)) rmSync(join(STORE, name), { force: true });
  for (const name of readdirSync(PRISTINE)) if (name.startsWith(caseId)) cpSync(join(PRISTINE, name), join(STORE, name));
}

async function runCase(browser, caseId) {
  const sessionId = `bench-${caseId}-${Date.now().toString(36)}`;
  const checks = {};
  const note = {};
  const check = (name, ok, why) => { checks[name] = Boolean(ok); if (!ok) note[name] = why ?? ""; };
  const { call, get, send, say } = makeSession(caseId, sessionId);
  const real = (working, key) => (working.sections.find((section) => section.key === key)?.lines ?? []).filter((line) => !line.notRecorded);
  const allText = (data) => [...data.working.sections.flatMap((section) => section.lines.filter((line) => !line.notRecorded).map((line) => line.text)), ...(data.state.unplaced ?? []).map((item) => item.text)];
  const snap = (data) => JSON.stringify({ lines: data.state.lines.map((line) => line.id), unplaced: (data.state.unplaced ?? []).map((item) => item.id) });
  const missingOf = (working) => working.sections.filter((section) => section.required && !section.pick && (section.empty || section.gap)).map((section) => section.key);

  // 0. Twenty utterances per case type, each on a fresh note (the store is restored before each).
  const type = SHEET_TYPE((await makeSession(caseId, `probe-sheet-${Date.now().toString(36)}`).get())?.state?.sheetId ?? "");
  for (const item of [...COMMON, ...BY_TYPE[type]]) await probe(caseId, type, check, item, restore);
  await hospitalProbe(caseId, check, restore);

  restore(caseId);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(([key, value]) => { try { sessionStorage.setItem(key, value); } catch { /* none */ } }, [`ot-note-agent:session:${caseId}`, sessionId]);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error).slice(0, 120)));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text().slice(0, 120)); });
  page.on("response", (response) => { if (response.status() >= 500) http500 += 1; });
  try {
    // 1. Open: the page, the agent's opening line, the 18 sections in order, required items filled or Not recorded.
    await page.goto(`${BASE}/?case=${caseId}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Surgeon note", exact: true }).first().click();
    await page.waitForSelector("[data-working-note] [data-note-section]", { timeout: 30000 });
    await page.waitForSelector("[data-agent-bar] [data-turn=agent]", { timeout: 15000 }).catch(() => undefined);
    const opening = await page.locator("[data-agent-bar] [data-turn=agent]").first().textContent().catch(() => "");
    check("open", opening?.trim() === OPENING, "the agent bar does not show the opening line");
    let data = await get();
    check("no question at open", data.state.pendingQuestionSlot === null, "a question is pending after open");
    const keys = data.working.sections.map((section) => section.key);
    check("18 sections", keys.slice(0, 18).join() === ORDER.join(), `sections ${keys.length}`);
    check("required filled or not recorded", REQUIRED.every((key) => { const section = data.working.sections.find((item) => item.key === key); return section && (real(data.working, key).length > 0 || section.lines.some((line) => line.notRecorded)); }));
    await screenChecks(check, "open", data, page);
    check("agent bar buttons", (await page.locator("[data-missing-button]").count()) === 1, "no What's missing? button");

    // 2. Ten fixed utterances.
    const before = async () => { const d = await get(); return { d, snap: snap(d) }; };
    let r;
    // 1 blood loss: the surgeon's figure; a note that holds a hospital figure makes a pick, settled by a reply
    const hospitalFigure = real(data.working, "blood").some((line) => hasFigure(line) && line.source !== "SURGEON");
    r = await say("Blood loss was about 275 mL.");
    data = await get();
    if (hospitalFigure && data.working.sections.find((section) => section.key === "blood").pick) { await say("275"); data = await get(); }
    const bloodText = real(data.working, "blood").filter((line) => line.source !== "HEARD").map((line) => line.text).join(" | ");
    check("u1 blood loss replaces", r.json?.kind === "dictation" && /\b275\b/.test(bloodText) && !(bloodText.match(/\d[\d,.]*\s*(?:ml|l|litres?)\b/gi) ?? []).some((figure) => !/^275\s*ml$/i.test(figure.trim())) && !data.working.sections.find((section) => section.key === "blood").pick, `blood kind ${r.json?.kind}`);
    // 2 drain
    r = await say("We left a 14 French drain in the bed.");
    data = await get();
    check("u2 drain", real(data.working, "drains").some((line) => /\b14\b/.test(line.text)), `kind ${r.json?.kind} why ${r.json?.why ?? "-"} sections ${(r.json?.placed?.sections ?? []).join()} drains ${real(data.working, "drains").length} unplaced ${(data.state.unplaced ?? []).length}`);
    // 3 complications
    r = await say("No complications.");
    data = await get();
    check("u3 complications", real(data.working, "complications").some((line) => /no complications/i.test(line.text)));
    // 4 findings
    r = await say("Findings: inflamed tissue, no other abnormality.");
    data = await get();
    check("u4 findings", real(data.working, "findings").some((line) => /inflamed/i.test(line.text)));
    // 5 implants
    r = await say("No implants used.");
    data = await get();
    check("u5 implants", real(data.working, "implants").some((line) => /no implants/i.test(line.text)));
    // 6 question: answered, nothing filed
    let b = await before();
    r = await say("What was the blood loss?");
    data = await get();
    check("u6 question answered", r.json?.kind === "question" && /275/.test(r.json?.say ?? "") && snap(data) === b.snap, `kind ${r.json?.kind}`);
    // 7 read: the findings are read, nothing filed
    b = await before();
    r = await say("Read me the findings.");
    data = await get();
    check("u7 read findings", r.json?.command === "read" && /inflamed/i.test(r.json?.say ?? "") && snap(data) === b.snap, `kind ${r.json?.kind} ${r.json?.command}`);
    // 8 filler
    b = await before();
    r = await say("One second.");
    data = await get();
    check("u8 filler", r.json?.kind === "filler" && snap(data) === b.snap, `kind ${r.json?.kind}`);
    // 9 specimen and extubation: nothing dropped
    b = await before();
    r = await say("Specimen sent for histopathology, and the patient was extubated in theatre.");
    data = await get();
    check("u9 specimens", real(data.working, "specimens").some((line) => /histopath/i.test(line.text)));
    check("u9 extubation kept", allText(data).some((text) => /extubat/i.test(text)));
    // 10 undo
    r = await say("Undo.");
    data = await get();
    check("u10 undo", r.json?.command === "undo" && snap(data) === b.snap, `command ${r.json?.command}`);

    // 3. Sign is refused while required sections are empty; the agent says why and begins the pass.
    data = await get();
    const stillEmpty = missingOf(data.working);
    if (stillEmpty.length) {
      r = await say("Sign the note.");
      data = await get();
      check("sign blocked says why", r.json?.command === "sign" && !data.state.signed && /Before signing|Not signed|Pick one value/.test(r.json?.say ?? ""), `signed ${data.state.signed}`);
    } else {
      // Nothing is missing: Sign is not blocked and the screen gives no reason.
      check("sign blocked says why", data.working.canSign && !data.working.blocked, `blocked "${data.working.blocked}"`);
    }

    // 4. "What's missing": only the required sections still empty.
    data = await get();
    const expected = missingOf(data.working);
    r = await say("What's missing?");
    const listed = r.json?.missing ?? [];
    const titles = Object.fromEntries(data.working.sections.map((section) => [section.key, section.title]));
    const sayText = r.json?.say ?? "";
    const optional = ORDER.filter((key) => !REQUIRED.includes(key) && key !== "signature");
    check("missing lists required empty only", listed.join() === expected.join() && expected.every((key) => sayText.includes(titles[key])) && optional.every((key) => !sayText.includes(titles[key])), `listed ${listed.join()} expected ${expected.join()}`);

    // 5. The missing items are filled by typed replies, one question at a time, in the order the agent asks them.
    for (const key of expected) {
      if (!missingOf((await get()).working).includes(key)) continue;
      r = await say(fillFor(type, key, (await get()).working));
    }
    data = await get();
    check("fill: every required section filled", missingOf(data.working).length === 0 && !data.working.sections.some((section) => section.pick), `still ${missingOf(data.working).join()}`);
    check("sign allowed", data.working.canSign, data.working.blocked);

    // The page itself: a typed reply in the agent bar is placed and its line flashes.
    await page.reload({ waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Surgeon note", exact: true }).first().click();
    await page.waitForSelector("[data-working-note] [data-note-section]", { timeout: 30000 });
    await page.locator("#note-pause").fill("Cefazolin 1 g was given at induction.");
    await page.locator("button[aria-label='Commit pause']").click();
    const flashed = await page.waitForSelector("[data-working-note] [data-flash]", { timeout: 8000 }).then(() => true).catch(() => false);
    check("ui reply flashes the placed line", flashed, "no line flashed");
    data = await get();
    check("ui reply placed", real(data.working, "prophylaxis").some((line) => /cefazolin/i.test(line.text)));

    // 6. Sign (the button's action), Case history, reload.
    const workingLines = Object.fromEntries(data.working.sections.map((section) => [section.key, section.lines.filter((line) => !line.notRecorded).map((line) => line.text.trim()).sort()]));
    const signed = await send({ action: "sign" });
    check("signed", signed.status === 200 && signed.json?.state?.signed === true, `status ${signed.status}`);
    const history = (await call(`/api/note-agent?opnote=1&caseId=${encodeURIComponent(caseId)}&sessionId=${encodeURIComponent(sessionId)}`)).json?.note;
    check("case history signed", history?.state === "signed", `state ${history?.state}`);
    const historyLines = Object.fromEntries((history?.sections ?? []).map((section) => [section.key, section.lines.filter((line) => !line.notRecorded).map((line) => line.text.trim()).sort()]));
    const same = ORDER.filter((key) => key !== "signature").every((key) => JSON.stringify(workingLines[key] ?? []) === JSON.stringify(historyLines[key] ?? []));
    check("case history same lines", same, ORDER.filter((key) => key !== "signature" && JSON.stringify(workingLines[key] ?? []) !== JSON.stringify(historyLines[key] ?? [])).join());
    await page.reload({ waitUntil: "networkidle" });
    await page.getByRole("button", { name: "Surgeon note", exact: true }).first().click();
    await page.waitForSelector("[data-working-note] [data-note-section]", { timeout: 30000 });
    const stateLine = await page.locator("[data-note-state-line]").first().textContent().catch(() => "");
    const again = await get();
    check("reload keeps signed", /^Signed/.test(stateLine?.trim() ?? "") && again.working.state === "signed", `line ${(stateLine ?? "").slice(0, 12)}`);
    await screenChecks(check, "signed", { ...again, working: { ...again.working, sections: again.working.sections.map((section) => ({ ...section, room: [] })) } }, null);
    // The AI draft of the same case: its own state, 18 sections, the surgeon's figure is not in it (the draft keeps the room's).
    const ai = (await call(`/api/note-agent?opnote=1&ai=1&caseId=${encodeURIComponent(caseId)}&sessionId=${encodeURIComponent(sessionId)}`)).json?.note;
    check("switch to AI draft", ai?.state === "ai" && (ai.sections ?? []).length >= 18, `state ${ai?.state}`);
    // The Handover after signing: the Blood loss row holds the signed figure and names its source.
    const signedFigure = real(again.working, "blood").filter((line) => hasFigure(line) && line.source === "SURGEON").map((line) => (/\b(\d[\d,.]*)\s*(?:ml|mL)\b/i.exec(line.text) ?? [])[1])[0] ?? "";
    await page.getByRole("button", { name: "Handover", exact: true }).first().click();
    await page.waitForSelector("[data-row=blood-loss]", { timeout: 15000 }).catch(() => undefined);
    // The saved note is fetched after the page draws: wait for the row to carry the signed figure.
    await page.waitForFunction((figure) => (document.querySelector("[data-row=blood-loss]")?.textContent ?? "").includes(figure), signedFigure, { timeout: 10000 }).catch(() => undefined);
    const row = (await page.locator("[data-row=blood-loss]").first().textContent().catch(() => "")) ?? "";
    // A public case keeps its note per session, so the Handover (which reads the case's shared note) has none to read: not applicable there.
    const shared = (await call(`/api/note-agent?sessionId=risk-block&caseId=${encodeURIComponent(caseId)}`)).json?.saved === true;
    check("handover blood loss figure and source", !shared || (Boolean(signedFigure) && row.includes(signedFigure) && /\(Surgeon note\)/.test(row)), `row ${row ? "shown" : "missing"} figure ${signedFigure || "-"} source ${/\(([^)]+)\)/.exec(row)?.[1] ?? "-"}`);
    // Every case that shows a blood figure names where it comes from (a public case shows the case's own).
    check("handover blood loss row names its source", !row.trim() || !/\d\s*mL/.test(row) || /\([A-Za-z][^)]*\)\s*$/.test(row.trim()), `row "${row.replace(/\d+/g, "#").slice(0, 60)}"`);
    // Risk scores after signing: the Surgical Apgar tile follows the signed figure. Total = the points of the signed figure + the points of lowest MAP and lowest heart rate, which are the case's own (the cases that have a
    // tile: values of the unsigned store, BRIEF-v2p1 item 7, minus their blood-loss points). The cases where the hospital's figure scores differently from the signed one (1.2 litres, 1800 mL) prove the tile moved.
    const pageLines = ((await page.locator("body").innerText().catch(() => "")) ?? "").split("\n").map((line) => line.trim());
    const tile = pageLines.map((line) => /^Surgical Apgar Score\s+(\d+) \/ 10$/.exec(line)).find(Boolean);
    const points = (ml) => (ml > 1000 ? 0 : ml > 600 ? 1 : ml > 100 ? 2 : 3);
    const OTHER_POINTS = { "open-maxfac-hyled": 4, x7TDbyB4H9FOgRwUZDWl: 5, "ot3-20261111-case2": 4 };
    const expectedTotal = shared && signedFigure && caseId in OTHER_POINTS ? points(Number(signedFigure)) + OTHER_POINTS[caseId] : null;
    check("risk scores follow the signed figure", expectedTotal === null || (tile !== null && tile !== undefined && Number(tile[1]) === expectedTotal), `figure ${signedFigure || "-"} expected ${expectedTotal ?? "-"} tile ${tile?.[1] ?? "-"}`);
  } catch (error) {
    check("no exception", false, String(error).slice(0, 200));
  } finally {
    check("no console error", errors.length === 0, `${errors.length} console errors`);
    if (errors.length) debug[`${caseId}:console`] = errors;
    await context.close();
    restore(caseId);
  }
  debug[caseId] = note;
  return checks;
}

const browser = await launch();
const table = {};
for (const id of CASES) { process.stderr.write(`case ${id}\n`); table[id] = await runCase(browser, id); }
await browser.close();

const names = [...new Set(Object.values(table).flatMap((row) => Object.keys(row)))];
const pad = (text, width) => String(text).padEnd(width);
console.log(`${pad("check", 40)}${CASES.map((id) => pad(id.slice(0, 11), 13)).join("")}`);
let failures = 0;
for (const name of names) {
  console.log(`${pad(name, 40)}${CASES.map((id) => pad(table[id][name] === undefined ? "-" : table[id][name] ? "PASS" : "FAIL", 13)).join("")}`);
  for (const id of CASES) if (table[id][name] === false) failures += 1;
}
const code = median(timings.code);
const model = median(timings.model);
const maxCode = Math.max(0, ...timings.code);
const maxModel = Math.max(0, ...timings.model);
console.log(`replies: ${timings.code.length} code-path (median ${code?.toFixed(0)} ms, max ${maxCode.toFixed(0)} ms), ${timings.model.length} model-path (median ${model?.toFixed(0)} ms, max ${maxModel.toFixed(0)} ms), HTTP 5xx ${http500}`);
if (maxCode >= 2000) { console.log("FAIL: a code-path reply took 2 s or more"); failures += 1; }
if (maxModel >= 6000) { console.log("FAIL: a model-path reply took 6 s or more"); failures += 1; }
if (http500) { console.log("FAIL: HTTP 5xx seen"); failures += 1; }
for (const id of CASES) console.log(`SLOW ${id}: ${(slowCounts[id] ?? []).length}${(slowCounts[id] ?? []).length ? ` (${slowCounts[id].join("; ")})` : ""}`);
if (DEBUG) writeFileSync(DEBUG, JSON.stringify(debug, null, 1));
console.log(failures ? `BENCH FAILED: ${failures} check(s)` : "BENCH PASSED");
process.exit(failures ? 1 : 0);
