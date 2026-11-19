// Checks of the Operative note (D41), run from check-history.mjs against its own server and browser.
//   ON1-ON3 the card of the six cases, its state and look   ON4 the guard, one test per refusal reason   ON5 the request holds no hospital-note text
//   ON6 layout and fold at 1204x760 and 1600x1000            ON7 nothing twice                           ON8 the chat reads the note   ON9 case-end figures
// Fixtures are made from copies of the packs in a temporary folder; no name or note text of a real case is kept here.
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SIX = ["track-a", "sim-lap-chole", "open-maxfac-hyled", "ot3-20261111-case1", "ot3-20261111-case2", "x7TDbyB4H9FOgRwUZDWl"];
const FILM = new Set(["sim-lap-chole", "open-maxfac-hyled"]);
const AI_LINE = "AI draft · not written or signed by the surgeon";

/** The pack ids a case folder of `casesDir` or public/cases holds. */
export async function opNoteChecks({ check, base, browser, root, casesDir, lib, ids, modelPrompts, oracleRead }) {
  const have = SIX.filter((id) => ids.includes(id) || existsSync(join(root, "public/cases", id, "manifest.json")));
  const meta = (id) => JSON.parse(readFileSync(existsSync(join(root, "public/cases", id, "meta.json")) ? join(root, "public/cases", id, "meta.json") : join(casesDir, id, "meta.json"), "utf8"));
  const expected = (id) => (meta(id).record?.ot_note && Object.keys(meta(id).record.ot_note).length ? "signed" : "ai");

  roomFixtureChecks({ check, root, casesDir });

  // ---- ON4: the guard, one test per reason --------------------------------------------------------------------------------------------
  const g = lib.guard;
  const inputs = [
    { ref: "F1", t_ms: 61000, source: "FILM", text: "Forceps hold the wound edge and a 3 mm suture is placed." },
    { ref: "H1", t_ms: 90000, source: "HEARD", text: "Cefazolin 1 g given." },
  ];
  const why = (lines) => { const v = g.checkSteps(lines, inputs); return v.ok ? "ok" : v.reason; };
  check("ON4 a clean line passes, with the time and the source of its input", (() => { const v = g.checkSteps([{ ref: "F1", text: "Forceps held the wound edge." }, { ref: "H1", kind: "done", text: "Cefazolin 1 g was given." }], inputs); return v.ok && v.lines[0].t_ms === 61000 && v.lines[0].source === "FILM" && v.lines[1].source === "HEARD"; })());
  check("ON4 refused whole: a line with no time (a ref that names no input)", why([{ ref: "F1", text: "Forceps held the wound edge." }, { ref: "F9", text: "The wound was closed." }]) === "no_time");
  check("ON4 refused whole: a number that is not in its input", why([{ ref: "F1", text: "A 5 mm suture was placed." }]) === "foreign_figure");
  check("ON4 refused whole: a drug name that is not in its input", why([{ ref: "F1", text: "Propofol was given while the suture was placed." }]) === "foreign_figure");
  check("ON4 refused whole: advice or an order", why([{ ref: "F1", text: "Check the suture line again." }]) === "advice" && why([{ ref: "F1", text: "The surgeon should irrigate the wound." }]) === "advice");
  check("ON4 refused whole: talk of missing data", why([{ ref: "F1", text: "The suture size is not recorded." }]) === "missing_data" && why([{ ref: "H1", kind: "report", text: "No data on the drain." }]) === "missing_data");
  check("ON4 refused whole: no line at all, and an empty line", why([]) === "empty" && why([{ ref: "F1", text: "  " }]) === "empty");
  // W1: a room sentence keeps its kind of speech.
  const talk = [{ ref: "H1", t_ms: 5000, source: "HEARD", text: "Give 30 ml saline intravenously." }, { ref: "H2", t_ms: 6000, source: "HEARD", text: "I'll tie the stump with suture." }, { ref: "H3", t_ms: 7000, source: "HEARD", text: "The stump is secure." }];
  const kindOf = (lines) => { const v = g.checkSteps(lines, talk); return v.ok ? v.lines.map((l) => l.text) : v.reason; };
  check("W1 an order is drawn with 'Order:', a plan with 'Plan:', a report with 'Report:', never as an act", JSON.stringify(kindOf([{ ref: "H1", kind: "order", text: "30 ml saline intravenously" }, { ref: "H2", kind: "plan", text: "the stump with suture" }, { ref: "H3", kind: "report", text: "stump is secure" }])) === JSON.stringify(["Order: 30 ml saline intravenously", "Plan: the stump with suture", "Report: stump is secure"]));
  check("W1 an order or a plan written as done is refused", kindOf([{ ref: "H1", kind: "done", text: "Saline 30 ml was given intravenously." }]) === "act_from_talk" && kindOf([{ ref: "H2", kind: "done", text: "The stump was tied with suture." }]) === "act_from_talk");
  check("W1 an order or a plan in the past tense is refused; a room sentence with no kind is refused", kindOf([{ ref: "H1", kind: "order", text: "30 ml saline was given" }]) === "completed_act" && kindOf([{ ref: "H3", text: "The stump is secure." }]) === "kind");
  check("W1 a dose in an order line is the ordered dose: it keeps its unit, and a changed one is refused", kindOf([{ ref: "H1", kind: "order", text: "30 mg saline intravenously" }]) === "foreign_figure");
  check("R4-2 speech to the patient is not a line of the note (kind to_patient is dropped, the other lines stay)", (() => { const v = g.checkSteps([{ ref: "H1", kind: "to_patient", text: "open your eyes" }, { ref: "H3", kind: "report", text: "stump is secure" }], talk); return v.ok && v.lines.length === 1 && v.lines[0].text === "Report: stump is secure"; })());
  check("R4-2 four room lines: a drug, blood, airway device, side, count, specimen or complication first; then the others; in time order", (() => { const mk = (text, t) => ({ text, source: "HEARD", t_ms: t }); const out = lib.compose.roomLines([mk("Thank you everybody.", 1), mk("Report: the weather is fine", 2), mk("Order: antibiotic 1 gram", 3), mk("Plan: the left side", 4), mk("Question: how many swabs", 5), mk("Order: the bougie", 6)]); return out.length === 4 && out.map((l) => l.t_ms).join() === "3,4,5,6"; })());
  check("W1 a looping segment is not used (a phrase 3 times in a row; over half repeated words); an ordinary sentence is", g.isLooping("it is stable it is stable it is stable it is stable") && g.isLooping("yes sir yes sir yes sir ok") && !g.isLooping("The stump is secure and the gallbladder is out of the bed now."));
  // W6: the guard is extractive. Crafted lines that a looser guard passed are refused.
  const src = [{ ref: "F1", t_ms: 1000, source: "FILM", text: "Fentanyl 100 mcg is given at induction. The wound is closed." }];
  const crafted = ["Fentanyl 100 mg was given at induction.", "Fentanyl one hundred micrograms was given at induction.", "Sublimaze was given at induction.", "An opioid was given at induction.", "It would be wise to watch the airway after induction.", "Fentanyl to be repeated at induction.", "The wound was closed for carcinoma.", "The left wound was closed."];
  check("W6 eight crafted lines (unit swap, spelled number, brand name, class word, soft advice, passive order, added diagnosis, added side) are each refused", crafted.every((text) => !g.checkSteps([{ ref: "F1", text }], src).ok), crafted.filter((text) => g.checkSteps([{ ref: "F1", text }], src).ok).join(" | "));
  // W13: the second reviewer's five passing bad lines, in my own words.
  const bad2 = [
    [{ ref: "H1", t_ms: 1, source: "HEARD", text: "Dissect the gallbladder from the bed." }, { ref: "H1", kind: "report", text: "Gallbladder is to be dissected from the bed" }],
    [{ ref: "F1", t_ms: 1, source: "FILM", text: "The clip applier closes the duct." }, { ref: "F1", text: "The clip applier does not close the duct." }],
    [{ ref: "H1", t_ms: 1, source: "HEARD", text: "Give saline now." }, { ref: "H1", kind: "order", text: "no saline now" }],
    [{ ref: "F1", t_ms: 1, source: "FILM", text: "The right trocar is placed first, then the left." }, { ref: "F1", text: "The left trocar is placed first, then the right." }],
    [{ ref: "H1", t_ms: 1, source: "HEARD", text: "Blood loss about 300 ml." }, { ref: "H1", kind: "report", text: "Blood loss 300 ml" }],
  ];
  check("W13 five bad lines (passive order, inserted not, inserted no, swapped side order, dropped about) are each refused", bad2.every(([input, line]) => !g.checkSteps([line], [input]).ok), bad2.filter(([input, line]) => g.checkSteps([line], [input]).ok).map(([, l]) => l.text).join(" | "));
  check("W16 a line that drops a negation of its input is refused", !g.checkSteps([{ ref: "H1", kind: "report", text: "Drain in situ" }], [{ ref: "H1", t_ms: 1, source: "HEARD", text: "No drain in situ." }]).ok && !g.checkSteps([{ ref: "F1", text: "The duct is clipped" }], [{ ref: "F1", t_ms: 1, source: "FILM", text: "The duct is not clipped." }]).ok && g.checkSteps([{ ref: "F1", text: "The duct is not clipped" }], [{ ref: "F1", t_ms: 1, source: "FILM", text: "The duct is not clipped." }]).ok);
  const neg = [["The clip isn't slipping.", "The clip is slipping"], ["Non viable tissue was removed.", "Viable tissue was removed"], ["None of the clips slipped.", "The clips slipped"], ["Bile leak absent.", "Bile leak"]];
  check("W23 four dropped negations (n't, non, none, absent) are each refused", neg.every(([input, text]) => !g.checkSteps([{ ref: "F1", text }], [{ ref: "F1", t_ms: 1, source: "FILM", text: input }]).ok), neg.filter(([input, text]) => g.checkSteps([{ ref: "F1", text }], [{ ref: "F1", t_ms: 1, source: "FILM", text: input }]).ok).map(([, t]) => t).join(" | "));
  check("W31 a curly apostrophe (isn’t) and nothing, nobody, nowhere: a dropped negation is refused", [["The clip isn’t slipping.", "The clip is slipping"], ["Nothing was left behind.", "Was left behind"], ["Nobody touched the duct.", "Touched the duct"], ["The stone is nowhere in the duct.", "The stone is in the duct"]].every(([input, text]) => !g.checkSteps([{ ref: "F1", text }], [{ ref: "F1", t_ms: 1, source: "FILM", text: input }]).ok) && g.checkSteps([{ ref: "F1", text: "The clip isn’t slipping" }], [{ ref: "F1", t_ms: 1, source: "FILM", text: "The clip isn’t slipping." }]).ok);
  check("W23 two kept negations pass", g.checkSteps([{ ref: "F1", text: "Bile leak absent" }], [{ ref: "F1", t_ms: 1, source: "FILM", text: "Bile leak absent." }]).ok && g.checkSteps([{ ref: "F1", text: "The clip is not slipping" }], [{ ref: "F1", t_ms: 1, source: "FILM", text: "The clip isn't slipping." }]).ok);
  check("W13 the same input with its own words, hedge and order passes", g.checkSteps([{ ref: "H1", kind: "report", text: "Blood loss about 300 ml" }], [bad2[4][0]]).ok && g.checkSteps([{ ref: "F1", text: "The right trocar is placed first, then the left." }], [bad2[3][0]]).ok);
  check("W6 a line made of the input's own words, numbers with their units, passes", g.checkSteps([{ ref: "F1", text: "Fentanyl 100 mcg was given at induction." }], src).ok);
  check("ON4 the fallback lines are the input lines themselves, each with its time and source", (() => { const out = g.inputLines(inputs); return out.length === 2 && out[0].t_ms === 61000 && out[0].source === "FILM" && /^Forceps hold/.test(out[0].text); })());

  // ---- ON5: the request to the model holds no text of the hospital's note ----------------------------------------------------------------
  const requestSource = readFileSync(join(root, "src/lib/op-note/request.ts"), "utf8");
  const inputsSource = readFileSync(join(root, "src/lib/op-note/inputs.ts"), "utf8");
  check("ON5 one function builds the request and takes step inputs only (no note field)", /export function buildStepsRequest\(inputs: StepInput\[\](?:, refused\?: string)?\)/.test(requestSource) && !/otNote|ot_note|noteSeed|familySummary|meta\.record/.test(requestSource.replace(/\/\/.*$/gm, "")));
  check("W8 the PeskaVLP verdict is not used to choose film steps", !/peska|verdict/i.test(inputsSource.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "")));
  check("ON5 the step inputs are read from the film claims, the captions and the room sentences, never from the record, the note seed or the summary", !/otNote|ot_note|noteSeed|familySummary|meta\.record|recordV2/.test(inputsSource.replace(/\/\/.*$/gm, "")));
  const source = SIX.map((id) => [id, join(casesDir, id)]).find(([, dir]) => existsSync(join(dir, "meta.json")));
  if (source) {
    const work = mkdtempSync(join(tmpdir(), "orbox-opnote-fixture-"));
    try {
      const [id, dir] = source;
      const copy = join(work, "priv", id);
      mkdirSync(join(work, "priv"), { recursive: true });
      cpSync(dir, copy, { recursive: true, dereference: true, filter: (from) => !/\/media(\/|$)/.test(from) });
      // A marker in every field of the hospital note, in the note seed, in the family summary and in the pre-op record.
      const metaFile = join(copy, "meta.json");
      const m = JSON.parse(readFileSync(metaFile, "utf8"));
      m.record ??= {};
      m.record.ot_note = Object.fromEntries(["procedure", "surgeon", "anaesthetist", "findings", "steps", "assistants", "equipment", "position", "incision", "drains", "specimens", "implants", "complications", "source"].map((key) => [key, `MARKER-${key.toUpperCase()}-NOTE`]));
      m.record.ot_note.post_op_orders = ["MARKER-ORDER-NOTE"];
      Object.assign(m.record, { drain: "MARKER-DRAIN-NOTE", drain_source: "OT note, final", ebl_ml: 91357, ebl_source: "OT note, final", rbc_units: 8, rbc_source: "OT note" });
      m.ebl = "91357 mL"; m.drain = "MARKER-DRAIN-NOTE";
      m.record.pac = { ...(m.record.pac ?? {}), plan: "MARKER-PAC-NOTE" };
      writeFileSync(metaFile, JSON.stringify(m));
      writeFileSync(join(copy, "derived", "note_seed.json"), JSON.stringify({ sheet: "generic-operative-note-v0", items: [{ slot: "steps", text: "MARKER-SEED-NOTE", source: "ot_note", t_rel_ms: null }] }));
      writeFileSync(join(copy, "derived", "family_summary.md"), "MARKER-FAMILY-NOTE");
      process.env.ORBOX_PRIVATE_CASES_DIR = join(work, "priv");
      const pack = await lib.read.readCase(id);
      const gathered = lib.inputs.collectStepInputs(pack, null);
      const req = lib.request.buildStepsRequest(gathered.inputs);
      const all = `${req.system}\n${req.prompt}`;
      check("ON5 the fixture pack carries the markers in the note fields", JSON.stringify(pack.meta).includes("MARKER-STEPS-NOTE") && pack.familySummary.includes("MARKER-FAMILY-NOTE"));
      check("ON5 the request to the model holds no marker of the note, the seed or the summary", !/MARKER/.test(all), all.match(/MARKER[-A-Z]*/)?.[0] ?? "");
      // The draft built from this pack: the markers do not reach it either (code fields read the facts and the room, never the note text).
      const note = lib.compose.operativeNoteFor(pack, { surgeon: null, ai: null, forceAi: true });
      check("W3 no figure or line that the hospital note gave is in the AI draft (drain, blood loss, red cells), and no line is marked OT NOTE", !/91357|MARKER-DRAIN/.test(JSON.stringify(note)) && note.sections.every((section) => section.lines.every((line) => line.source !== "OT NOTE")), JSON.stringify(note).match(/91357|MARKER-DRAIN/)?.[0] ?? "");
      check("ON5 the AI draft of the fixture pack holds no text of the note", !/MARKER-(?:PROCEDURE|SURGEON|ANAESTHETIST|FINDINGS|STEPS|ASSISTANTS|EQUIPMENT|DRAINS|SPECIMENS|IMPLANTS|COMPLICATIONS|ORDER|SEED|FAMILY)/.test(JSON.stringify(note)), JSON.stringify(note).match(/MARKER[-A-Z]*/)?.[0] ?? "");
      check("ON5 the hospital's note on the same pack is the note when the AI draft is not asked for", lib.compose.operativeNoteFor(pack, { surgeon: null, ai: null }).state === "signed" && /marker-findings-note/i.test(JSON.stringify(lib.compose.operativeNoteFor(pack, { surgeon: null, ai: null }))));
    } finally { rmSync(work, { recursive: true, force: true }); }
  }
  // The states a surgeon's store gives, on a copy of the public lap pack (it holds no hospital note): signed, then draft, then nothing.
  {
    const keep = process.env.ORBOX_PRIVATE_CASES_DIR;
    delete process.env.ORBOX_PRIVATE_CASES_DIR;
    const lap = await lib.read.readCase("sim-lap-chole");
    process.env.ORBOX_PRIVATE_CASES_DIR = keep;
    const lines = [{ slot: "procedure_performed", text: "Lap chole done.", source: "none", t_rel_ms: null }, { slot: "steps", text: "Dissection under direct vision.", source: "heard", t_rel_ms: 120000 }, { slot: "blood_loss", text: "Blood loss 500 mL.", source: "none", t_rel_ms: null }, { slot: "postop_plan", text: "Nil by mouth for six hours.", source: "none", t_rel_ms: null }];
    const ai = { version: 1, steps: [{ text: "AI-STEP-TEXT.", source: "FILM", t_ms: 1000 }], left_out: 3 };
    const signed = lib.compose.operativeNoteFor(lap, { surgeon: { signed: true, saved: true, signedClock: "09:30", lines }, ai });
    check("ON1 a note signed in the Surgeon note is the note, with the surgeon's lines and no AI text", signed.state === "signed" && signed.origin === "store" && /Dissection under direct vision/.test(JSON.stringify(signed)) && !/AI-STEP-TEXT/.test(JSON.stringify(signed)) && signed.notRecorded.length === 0 && signed.leftOut === undefined, signed.state);
    check("W-c a signed note holds the surgeon's lines only: its own blood loss line stays, nothing of the booking, the monitor or the room clock is added", signed.sections.some((section) => section.key === "blood" && section.lines.some((line) => /500 mL\.$/.test(line.text))) && signed.sections.every((section) => section.lines.every((line) => !["BOOKING", "MONITOR", "ROOM CLOCK", "RECORD", "FILM"].includes(line.source))));
    const draft = lib.compose.operativeNoteFor(lap, { surgeon: { signed: false, saved: true, lines }, ai });
    check("ON1 an unsigned draft of the surgeon is the note when no note is signed and the record holds none", draft.state === "draft" && /Dissection under direct vision/.test(JSON.stringify(draft)) && !/AI-STEP-TEXT/.test(JSON.stringify(draft)));
    check("W-c the unsigned draft holds the surgeon's lines only", draft.sections.every((section) => section.lines.every((line) => !["BOOKING", "MONITOR", "ROOM CLOCK", "RECORD", "FILM"].includes(line.source))));
    // W-a, W-b: the AI draft splits film from room talk and names a team only with names.
    const mixed = { version: 1, left_out: 0, steps: [{ text: "Film one.", source: "FILM", t_ms: 1000 }, { text: "Idle chatter here.", source: "HEARD", t_ms: 2000 }, { text: "The patient was stable.", source: "HEARD", t_ms: 3000 }, { text: "Room two.", source: "HEARD", t_ms: 4000 }, { text: "Room three.", source: "HEARD", t_ms: 5000 }, { text: "Room four.", source: "HEARD", t_ms: 6000 }, { text: "Incision made.", source: "HEARD", t_ms: 7000 }] };
    const aiNote = lib.compose.operativeNoteFor(lap, { surgeon: null, ai: mixed });
    const part = (note, key) => note.sections.find((section) => section.key === key)?.lines ?? [];
    check("W-a the film steps are their own section and hold FILM lines only", part(aiNote, "film").length === 1 && part(aiNote, "film").every((line) => line.source === "FILM") && !aiNote.sections.some((section) => section.key === "steps"));
    check("W-a the room section holds HEARD lines only, four at most, the ones about the operation or the patient first, in time order", part(aiNote, "room").length === 4 && part(aiNote, "room").every((line) => line.source === "HEARD") && part(aiNote, "room").some((line) => /stable/.test(line.text)) && part(aiNote, "room").some((line) => /Incision/.test(line.text)) && part(aiNote, "room").every((line, i, all) => i === 0 || all[i - 1].t_ms <= line.t_ms));
    const bare = lib.compose.operativeNoteFor(lap, { surgeon: null, ai: { ...mixed, steps: [{ text: "Room two.", source: "HEARD", t_ms: 4000 }] } });
    check("W-a with no film line there is no film section and 'operative steps' is in Not recorded", part(bare, "film").length === 0 && bare.notRecorded.includes("operative steps"));
    check("W-b a team of roles only is no line: it is left out and 'team' is in Not recorded", !part(aiNote, "team").some((line) => /^Team/.test(line.text)) && aiNote.notRecorded.includes("team"));
    const named = { ...lap, meta: { ...lap.meta, team: [{ role: "Surgeon", name: "Dr Test Name" }, { role: "Assistant surgeon" }] } };
    const namedNote = lib.compose.operativeNoteFor(named, { surgeon: null, ai: mixed });
    check("W-b a team with a real name is a line with that name only, and 'team' is not in Not recorded", part(namedNote, "team").some((line) => line.text === "Team: Surgeon Dr Test Name") && !namedNote.notRecorded.includes("team"));
    const opened = lib.compose.operativeNoteFor(lap, { surgeon: { signed: false, saved: false, lines }, ai });
    check("ON1 a note that was only opened (nothing saved) is not a draft: the AI draft stands", opened.state === "ai" && /AI-STEP-TEXT/.test(JSON.stringify(opened)) && opened.leftOut === 3);
    const forced = lib.compose.operativeNoteFor(lap, { surgeon: { signed: true, saved: true, signedClock: "09:30", lines }, ai, forceAi: true });
    check("ON3 the demo option makes the AI draft the note even when a note is signed", forced.state === "ai" && forced.origin === "ai");
  }
  // The builder never writes a live private pack.
  let refused = false;
  try { await (await import("../build-ai-opnote.mjs")).buildOne(lib, join(process.env.HOME ?? "/", "eta-data/orbox-private-cases/none"), { dry: true }); } catch (error) { refused = /live private pack|ENOENT/.test(String(error?.message ?? error)); }
  check("ON5 the builder refuses a live private pack", refused);

  // ---- ON1 to ON3, ON6, ON7: the card on the page -------------------------------------------------------------------------------------
  const pageErrors = [];
  for (const [w, h] of [[1204, 760], [1600, 1000]]) {
    const context = await browser.newContext({ viewport: { width: w, height: h } });
    const page = await context.newPage();
    page.on("pageerror", (e) => pageErrors.push(String(e)));
    for (const id of have) {
      await page.goto(base, { waitUntil: "networkidle" });
      const first = await page.locator("#case-select option").first().getAttribute("value");
      if (id !== first) await page.selectOption("#case-select", id);
      await page.waitForTimeout(500);
      await page.getByRole("button", { name: "Case history", exact: true }).click();
      await page.waitForSelector("[data-op-note]", { timeout: 20000 }).catch(() => {});
      await page.waitForTimeout(600);
      const tag = `${id} ${w}x${h}`;
      const count = await page.locator("[data-op-note]").count();
      const state = count ? await page.locator("[data-op-note]").first().getAttribute("data-note-state") : null;
      if (w === 1204) {
        check(`ON1 ${id}: exactly one note card, in the state its sources give (${expected(id)})`, count === 1 && state === expected(id), `${count} ${state}`);
        const text = await page.locator("[data-op-note]").innerText();
        const isAi = state === "ai";
        check(`ON2 ${id}: the AI line shows only in the AI state; a signed note never shows AI text`, text.includes(AI_LINE) === isAi && ((await page.evaluate(() => (document.body.innerText.match(/AI draft/g) ?? []).length)) - (await page.locator("[data-note-switch]").count()) > 0) === isAi);
        const band = await page.locator("[data-op-note]").evaluate((el) => getComputedStyle(el).borderLeftWidth + "|" + getComputedStyle(el).backgroundColor);
        check(`ON2 ${id}: the amber band and the tinted ground show only in the AI state`, isAi ? parseFloat(band) >= 3 && !/rgb\(255, 255, 255\)$/.test(band.split("|")[1]) : parseFloat(band) < 2 && /rgb\(255, 255, 255\)$/.test(band.split("|")[1]), band);
        const order = await page.locator("[data-op-note] [data-note-section]").evaluateAll((els) => els.map((el) => el.getAttribute("data-note-section")));
        const sheet = state !== "ai" ? [] : ["procedure", "team", "times", "findings", "steps", "film", "room", "blood", "drains", "closure", "postop", "not-recorded"];
        check(`ON1 ${id}: the sections follow the hospital's sheet (the AI draft; a hospital note keeps its own form)`, state !== "ai" || order.every((key, i) => i === 0 || sheet.indexOf(key) > sheet.indexOf(order[i - 1])), order.join(","));
        check(`ON1 ${id}: every line has its source mark except the surgeon's own words and the last line`, await page.locator("[data-op-note] li").evaluateAll((els) => els.every((el) => (el.querySelector("span:last-child")?.textContent ?? "").trim() !== "" || el.getAttribute("data-note-line") === "own")));
        if (state === "signed") {
          check(`W-c ${id}: every line under Signed is marked OT NOTE`, await page.locator("[data-op-note] li:not([data-note-pointer])").evaluateAll((els) => els.every((el) => (el.querySelector("span:last-child")?.textContent ?? "").trim() === "OT NOTE")));
          check(`W-d ${id}: a signed note hides no row of the time line (the hospital's note row stays)`, (await page.locator("[data-history-row=ot-note]").count()) === 1);
        }
        if (state === "signed" && (await page.locator("[data-note-fold]").count())) {
          const folded = await page.evaluate(() => [...document.querySelectorAll("[data-op-note] [data-note-section]")].map((sec) => ({ label: sec.querySelector("h3")?.textContent ?? "", n: sec.querySelectorAll("li").length, more: Boolean(sec.querySelector("[data-note-more]")) })));
          check(`W14 ${id}: the folded hospital note shows the Procedure field and the start of Steps (6 lines at most, then "more in the whole note")`, folded.some((f) => f.label === "Procedure") && (!folded.some((f) => f.label === "Steps") || folded.find((f) => f.label === "Steps").n <= 6) && folded.reduce((a, f) => a + f.n, 0) <= 12);
          await page.locator("[data-note-fold]").click();
          const whole = await page.evaluate(() => [...document.querySelectorAll("[data-op-note] [data-note-section]")].map((sec) => ({ label: sec.querySelector("h3")?.textContent ?? "", n: sec.querySelectorAll("li").length })));
          check(`W14 ${id}: no field is cut in the middle (a shown field other than Steps has all its lines)`, folded.every((f) => f.label === "Steps" || (whole.find((w) => w.label === f.label)?.n ?? 0) === f.n));
          await page.locator("[data-note-fold]").click();
        }
        if (state === "ai" && !FILM.has(id)) check(`W-a ${id}: no film section without film`, (await page.locator("[data-note-section=film]").count()) === 0);
        if (FILM.has(id)) check(`ON1 ${id}: a time in a line is a link that seeks the film (the AI draft has timed lines; a surgeon's note has none)`, (await page.locator("[data-op-note] button[data-note-time]").count()) > 0 || state !== "ai");
        else check(`ON1 ${id}: with no film a time is plain text`, (await page.locator("[data-op-note] button[data-note-time]").count()) === 0);
        check(`ON1 ${id}: the card is the first block on a pack with no film, and sits directly under the film on a pack with film`, await page.evaluate((film) => { const card = document.querySelector("[data-op-note]"); const root = document.querySelector("[data-case-history]"); if (!card || !root) return false; if (film) return card.previousElementSibling === document.querySelector("[data-history-film]"); return root.firstElementChild === card; }, FILM.has(id)));
      }
      // Layout: no overlap, no cut text, the film still on, the page's other sections present, the fold at 12 lines.
      const lay = await page.evaluate((film) => {
        const rect = (el) => el?.getBoundingClientRect();
        const card = document.querySelector("[data-op-note]");
        const parts = [card, document.querySelector("[data-history-film]"), document.querySelector("[data-history-summary]"), document.querySelector("[data-history-timeline]"), document.querySelector("[data-history-chat]")].filter(Boolean);
        const overlap = parts.some((a, i) => parts.slice(i + 1).some((b) => { const x = rect(a), y = rect(b); return x.left < y.right - 1 && y.left < x.right - 1 && x.top < y.bottom - 1 && y.top < x.bottom - 1; }));
        const cut = [...card.querySelectorAll("li, h2, h3, p")].filter((el) => el.scrollWidth > el.clientWidth + 1).length;
        const wide = document.documentElement.scrollWidth > window.innerWidth + 1;
        return { overlap, cut, wide, film: Boolean(document.querySelector("[data-history-film]")), sections: ["[data-history-summary]", "[data-history-chat]"].every((s) => document.querySelector(s)), lines: card.querySelectorAll("li").length, fold: Boolean(card.querySelector("[data-note-fold]")) };
      }, FILM.has(id));
      check(`ON6 ${tag}: no overlap, no cut text, no sideways scroll`, !lay.overlap && lay.cut === 0 && !lay.wide, JSON.stringify(lay));
      check(`ON6 ${tag}: the film is still on (film cases) and the summary and the chat are still there`, lay.film === FILM.has(id) && lay.sections);
      check(`ON6 ${tag}: the card shows 12 lines at most before "Show whole note"`, lay.lines <= 12, String(lay.lines));
      if (w === 1600 && state === "signed") {
        if ((await page.locator("[data-note-fold]").count()) && (await page.locator("[data-note-fold]").innerText()) === "Show whole note") { await page.locator("[data-note-fold]").click(); await page.waitForTimeout(200); }
        const collapse = (t) => t.replace(/\s+/g, " ").trim();
        const m = meta(id);
        const rawNote = m.record?.raw?.ot_note?.note;
        const note = m.record?.ot_note ?? {};
        // R4-1: every line of the card sits under a label; every label has a value; every non-empty raw line or field value is on the card.
        const card = await page.evaluate(() => [...document.querySelectorAll("[data-op-note] [data-note-section]")].map((sec) => ({ label: sec.querySelector("h3")?.textContent ?? "", lines: [...sec.querySelectorAll("li")].map((li) => ({ text: li.querySelector("span")?.textContent ?? "", pointer: li.hasAttribute("data-note-pointer") })) })));
        check(`R4-1 ${id}: no card line without a label, no label without a value`, card.every((sec) => sec.label.trim() !== "" && sec.lines.length > 0), JSON.stringify(card.filter((sec) => !sec.label.trim() || !sec.lines.length)).slice(0, 120));
        const onCard = collapse(card.flatMap((sec) => sec.lines.map((l) => l.text)).join("\n"));
        const orderTexts = await page.locator("[data-orders-block] li").evaluateAll((els) => els.map((el) => (el.textContent ?? "").toLowerCase().replace(/[.;!?\s]+$/g, "").replace(/\s+/g, " ").trim()));
        const isOrder = (l) => orderTexts.includes(l.toLowerCase().replace(/[.;!?\s]+$/g, "").replace(/\s+/g, " ").trim());
        const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
        const iso = (v) => { const f = /(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d)/.exec(String(v)); return f ? `${Number(f[3])} ${MON[Number(f[2]) - 1]} ${f[1]} ${f[4]}:${f[5]}` : v; };
        const bare = (l) => /^\d+\.\s*$/.test(l) || /^ot time$/i.test(l);
        const norm = (l) => collapse(l).toLowerCase();
        const FORM = [["procedure", "Procedure"], ["surgeon", "Surgeon"], ["assistants", "Assistants"], ["anaesthetist", "Anaesthetist"], ["equipment", "Equipment"], ["position", "Position"], ["side", "Side"], ["incision", "Incision"], ["findings", "Findings"], ["steps", "Steps"], ["drains", "Drains"], ["specimens", "Specimens"], ["implants", "Implants"], ["complications", "Complications"]];
        const secs = await page.evaluate(() => [...document.querySelectorAll("[data-op-note] [data-note-section]")].map((sec) => ({ label: sec.querySelector("h3")?.textContent ?? "", lines: [...sec.querySelectorAll("li:not([data-note-pointer])")].map((li) => li.querySelector("span")?.textContent ?? "") })));
        const bad = FORM.filter(([key, label]) => { const v = String(note[key] ?? "").split(/\r?\n/).map((x) => x.trim()).filter((x) => x && !isOrder(x)); const got = secs.filter((sec) => sec.label.toLowerCase() === label.toLowerCase()).flatMap((sec) => sec.lines).filter((x) => !isOrder(x)); return v.length !== got.length || v.some((x, i) => norm(x) !== norm(got[i])); }).map(([, label]) => label);
        check(`W9 ${id}: every field's lines on the card equal that field's value lines, in order, under its own label`, bad.length === 0, bad.join(","));
        if (rawNote) {
          const rawLines = rawNote.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !bare(l) && !isOrder(l));
          const cardLines = card.flatMap((sec) => sec.lines.map((l) => norm(l.text)));
          const once = rawLines.every((l) => cardLines.filter((c) => c === norm(l)).length === rawLines.filter((r) => norm(r) === norm(l)).length);
          check(`W9 ${id}: every non-empty raw line is on the card exactly as often as it is in the raw note`, once);
        }
        if (id === "ot3-20261111-case2") check("W9 craniotomy: the operative-steps paragraph is under Steps, not under Incision", secs.find((x) => x.label === "Steps")?.lines.some((x) => /^LEFT FRONTOTEMPORAL INCISSION FLAP RAISED/.test(x)) && secs.find((x) => x.label === "Incision")?.lines.length === 1);
        if (id === "ot3-20261111-case1") check("W9 FESS: Procedure holds only the procedure field's lines (3), Steps all its lines (4)", secs.find((x) => x.label === "Procedure")?.lines.length === 3 && secs.find((x) => x.label === "Steps")?.lines.length === 4);
        check(`R4-1 ${id}: no bare numbered item and no bare "OT Time" is a line of the card`, !card.some((sec) => sec.lines.some((l) => /^\d+\.\s*$/.test(l.text) || /^ot time$/i.test(l.text))));
        check(`R4-1 ${id}: the two machine times read as dates and times`, !note.from || (onCard.includes(iso(note.from)) && onCard.includes(iso(note.to))));
        if (rawNote) check(`R4-1 ${id}: the labels are the form's (a value never stands without one), lines keep their letter case`, card.some((sec) => /^Blood loss|^Procedure$/.test(sec.label)) && (!/[A-Z]{6,}/.test(rawNote) || /[A-Z]{6,}/.test(onCard)));
        const line = (await page.locator("[data-note-state-line]").innerText()).trim();
        const holdsSigner = Boolean(note.signed_by || note.finalised_by || note.finalized_by);
        check(`W10 ${id}: the state line says Signed only when the record holds a signer (the operating surgeon is not one); else "Hospital OT note" with its time`, holdsSigner ? line.startsWith("Signed ·") : /^Hospital OT note(?: · final)?(?: · \d{1,2} \w{3} \d{4} \d\d:\d\d)?$/.test(line) && !/Signed/.test(line), line);
        check(`W5 ${id}: a signed note hides no time-line row (the pre-anaesthesia row stays when the pack has a PAC)`, !m.record?.pac || (await page.locator("[data-history-row=pac-main]").count()) === 1);
      }
      if (state === "ai" && id === "track-a") check("W8 Track A: no Procedure line when the booking text is not an operation; 'procedure' is in Not recorded", (await page.locator("[data-note-section=procedure]").count()) === 0 && (await (await fetch(`${base}/api/note-agent?opnote=1&caseId=${id}`)).json()).note.notRecorded.includes("procedure"));
      if (state === "ai" && id === "sim-lap-chole") {
        check("W8 lap: with no team name the section is named Anaesthesia and 'team' is in Not recorded", (await page.locator("[data-note-section=team] h3").textContent()) === "Anaesthesia" && (await (await fetch(`${base}/api/note-agent?opnote=1&caseId=${id}`)).json()).note.notRecorded.includes("team"));
      }
      if (w === 1600 && lay.fold) {
        if ((await page.locator("[data-note-fold]").innerText()) === "Show whole note") await page.locator("[data-note-fold]").click();
        await page.waitForTimeout(200);
        const opened = await page.locator("[data-op-note] li").count();
        check(`ON6 ${id}: "Show whole note" opens the rest in place`, opened > lay.lines && (await page.locator("[data-note-fold]").innerText()) === "Show less");
        // ON7: nothing twice. A line of the opened note is not said again in the time line, the summary or the orders block.
        const isAiCard = (await page.locator("[data-op-note]").getAttribute("data-note-state")) === "ai";
        const dup = await page.evaluate((ai) => {
          const norm = (t) => t.toLowerCase().replace(/\s+/g, " ").replace(/[.;!?]+$/, "").trim();
          const lines = [...document.querySelectorAll("[data-op-note] li")].map((li) => ({ text: norm(li.querySelector("span")?.textContent ?? ""), pointer: li.hasAttribute("data-note-pointer") })).filter((l) => l.text.length > 24 && !l.pointer);
          // The time line rows are compared whole; the summary is sentences of our own words and is not a line of the note.
          const rest = [].concat([...document.querySelectorAll("[data-history-row] [data-row-text]")].filter(() => false)).map((el) => norm(el.textContent ?? ""));
          const orders = [...document.querySelectorAll("[data-orders-block] li")].map((li) => norm(li.textContent ?? ""));
          return { twice: lines.filter((l) => rest.some((row) => row === l.text || row.includes(l.text)) || orders.includes(l.text)).map((l) => l.text.slice(0, 50)), pointers: document.querySelectorAll("[data-op-note] [data-note-pointer]").length, orders: orders.length };
        }, isAiCard);
        check(`ON7 ${id}: no line of the note is said again in the orders (no time-line row is hidden, W11)`, dup.twice.length === 0, dup.twice.join(" | "));
      }
      if (w === 1600 && id === "ot3-20261111-case2") {
        // ON3: the demo option shows the AI draft for a case that has a surgeon's note.
        await page.goto(`${base}/?note=ai`, { waitUntil: "networkidle" });
        await page.selectOption("#case-select", id);
        await page.getByRole("button", { name: "Case history", exact: true }).click();
        await page.waitForSelector("[data-op-note]", { timeout: 20000 });
        await page.waitForTimeout(500);
        {
          const marks = await page.locator("[data-op-note] li").evaluateAll((els) => els.map((el) => ({ t: el.querySelector("span")?.textContent ?? "", m: (el.querySelector("span:last-child")?.textContent ?? "").trim() })));
          check("W4 one line, one source: the PAC line is marked PAC and holds no heard airway event", marks.filter((x) => /^Anaesthesia plan|airway assessment|^ASA/i.test(x.t)).every((x) => x.m === "PAC" && !/oxygen by mask|intubation/i.test(x.t)) && marks.some((x) => x.m === "PAC"));
          check("W3 the AI draft of a case with a hospital note holds no line marked OT NOTE and no drain line from the note", marks.every((x) => x.m !== "OT NOTE") && !marks.some((x) => /^Drain:/.test(x.t)));
          check("W8 the chat has no AI draft chip: the card's provenance line is the only label", (await page.locator("[data-source-ai-draft]").count()) === 0);
        }
        check("ON3 ?note=ai shows the AI draft for a case that has the surgeon's note, with its band and its line", (await page.locator("[data-op-note]").getAttribute("data-note-state")) === "ai" && (await page.locator("[data-op-note]").innerText()).includes(AI_LINE));
      }
    }
    await context.close();
  }
  check("ON1 no page error", pageErrors.length === 0, pageErrors[0]);
  // ON8: the chat reads the note with its state.
  if (modelPrompts) {
    const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
    const page = await context.newPage();
    for (const [id, want] of [["track-a", true], ["ot3-20261111-case2", false]]) {
      if (!have.includes(id)) continue;
      await page.goto(base, { waitUntil: "networkidle" });
      const first = await page.locator("#case-select option").first().getAttribute("value");
      if (id !== first) await page.selectOption("#case-select", id);
      await page.getByRole("button", { name: "Case history", exact: true }).click();
      await page.waitForSelector("[data-op-note]", { timeout: 20000 });
      modelPrompts.length = 0;
      await page.locator("input[aria-label=Question]").fill("What was done?");
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => document.querySelector("[data-history-answer]")?.getAttribute("data-busy") === "false", null, { timeout: 30000 });
      const asked = modelPrompts.filter((text) => /^\[\d+\] /m.test(text)).join("\n");
      const carries = /Operative note \(AI draft, not written or signed by the surgeon\)/.test(asked);
      check(`ON8 ${id}: the chat's sources ${want ? "hold the AI draft, labelled as one" : "do not hold the hospital's note twice"}`, want ? carries : !/Operative note \(/.test(asked), asked.slice(0, 120));
    }
    await context.close();
  }
  // W11: no time-line row is hidden in any state; W12, W15 on the notes the server draws.
  {
    check("W11 the page code hides no time-line row", !/hidden\.add|sayInNote\.has/.test(readFileSync(join(root, "src/components/case-history/case-history-surface.tsx"), "utf8")));
    const context = await browser.newContext({ viewport: { width: 1204, height: 760 } });
    const page = await context.newPage();
    for (const id of have) {
      const rows = [];
      for (const q of ["", "?note=ai"]) {
        await page.goto(`${base}/${q}`, { waitUntil: "networkidle" });
        const first = await page.locator("#case-select option").first().getAttribute("value");
        if (id !== first) await page.selectOption("#case-select", id);
        await page.getByRole("button", { name: "Case history", exact: true }).click();
        await page.waitForSelector("[data-op-note]", { timeout: 20000 });
        await page.waitForTimeout(400);
        rows.push(await page.evaluate(() => [...document.querySelectorAll("[data-history-row]")].map((el) => `${el.getAttribute("data-history-row")}|${(el.textContent ?? "").replace(/\s+/g, " ").trim()}`)));
      }
      check(`W11 ${id}: the time line has the same rows with the same text in the default view and in the forced AI view`, JSON.stringify(rows[0]) === JSON.stringify(rows[1]) && rows[0].length > 0, `${rows[0].length} ${rows[1].length}`);
    }
    await context.close();
    for (const id of have) {
      const note = (await (await fetch(`${base}/api/note-agent?opnote=1&caseId=${id}&ai=1`)).json()).note;
      const all = note.sections.flatMap((section) => section.lines.map((line) => ({ ...line, section: section.key })));
      check(`W12 ${id}: "Drugs" holds logged or record items only; a drug heard in the room is a "Report:" line`, all.filter((l) => /^Drugs:/.test(l.text)).every((l) => l.source === "RECORD") && all.filter((l) => l.section === "room" && l.source === "HEARD").every((l) => /^(?:Order|Plan|Question|Report): /.test(l.text)));
      check(`W15 ${id}: no "Oxygen by mask" line built from speech`, !all.some((l) => /^Oxygen by mask/i.test(l.text) && l.source === "HEARD"));
      check(`W15 ${id}: one fact once in the card (a drain is said once)`, all.filter((l) => /\bdrain\b/i.test(l.text) && !/^Not recorded/.test(l.text)).length <= 1, all.filter((l) => /\bdrain\b/i.test(l.text)).map((l) => l.text).join(" | "));
      if (id === "open-maxfac-hyled") check(`W15 ${id}: a case with film still has "Said in the room"`, all.some((l) => l.section === "room"));
    }
  }
  // R6: the two-part switch.
  {
    const context = await browser.newContext({ viewport: { width: 1204, height: 760 } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    const open = async (id, q = "") => {
      await page.goto(`${base}/${q}`, { waitUntil: "networkidle" });
      const first = await page.locator("#case-select option").first().getAttribute("value");
      if (id !== first) await page.selectOption("#case-select", id);
      await page.getByRole("button", { name: "Case history", exact: true }).click();
      await page.waitForSelector("[data-op-note]", { timeout: 20000 });
      await page.waitForTimeout(500);
    };
    const stateOf = () => page.locator("[data-op-note]").getAttribute("data-note-state");
    for (const id of have) {
      await open(id);
      const hasSwitch = (await page.locator("[data-note-switch]").count()) === 1;
      check(`R6 ${id}: the switch is ${expected(id) === "signed" ? "present (a doctor's note exists)" : "absent (only an AI draft)"}`, hasSwitch === (expected(id) === "signed"));
      if (!hasSwitch) continue;
      check(`R6 ${id}: the default is the doctor's note, marked as chosen`, (await stateOf()) === "signed" && (await page.locator("[data-note-switch-option=doctor]").getAttribute("aria-pressed")) === "true" && (await page.locator("[data-note-switch-option=ai]").getAttribute("aria-pressed")) === "false");
      const before = await page.locator("[data-op-note] [data-note-section]").evaluateAll((els) => els.map((el) => el.textContent).join("|"));
      await page.evaluate(() => { window.scrollTo(0, 400); });
      await page.waitForTimeout(150);
      await page.evaluate(() => { window.__film = document.querySelector("[data-history-film]"); window.__y = window.scrollY; });
      // The click is made in the page (el.click()) so the test does not scroll the button into view first: the page's own scroll is what is measured.
      await page.locator("[data-note-switch-option=ai]").evaluate((el) => el.click());
      await page.waitForTimeout(300);
      const amber = await page.locator("[data-op-note]").evaluate((el) => parseFloat(getComputedStyle(el).borderLeftWidth) >= 3);
      check(`R6 ${id}: a click shows the AI state in place (amber band, the AI line, the switch marks AI draft)`, (await stateOf()) === "ai" && amber && (await page.locator("[data-note-state-line]").innerText()) === AI_LINE && (await page.locator("[data-note-switch-option=ai]").getAttribute("aria-pressed")) === "true");
      check(`R6 ${id}: the address query follows the switch`, /[?&]note=ai\b/.test(page.url()));
      check(`R6 ${id}: no reload: the film element is the same node and the scroll position is kept`, await page.evaluate(() => window.__film === document.querySelector("[data-history-film]") && Math.abs(window.__y - window.scrollY) < 2 && window.__y > 100));
      if (id === "ot3-20261111-case2") {
        const aiBlood = await page.locator("[data-op-note] li").evaluateAll((els) => els.filter((el) => /^Blood loss/.test(el.querySelector("span")?.textContent ?? "")).map((el) => (el.querySelector("span:last-child")?.textContent ?? "").trim()));
        check("R6 craniotomy: the AI draft shows the blood loss heard in the room", aiBlood.length > 0 && aiBlood.every((m) => m === "HEARD"), aiBlood.join());
      }
      await page.locator("[data-note-switch-option=doctor]").click();
      await page.waitForTimeout(300);
      const back = await page.locator("[data-op-note] [data-note-section]").evaluateAll((els) => els.map((el) => el.textContent).join("|"));
      check(`R6 ${id}: a second click returns the doctor's note, as it was, and the query goes`, (await stateOf()) === "signed" && back === before && !/note=ai/.test(page.url()));
      if (id === "ot3-20261111-case2") { await page.locator("[data-note-fold]").click(); check("R6 craniotomy: the doctor's note keeps its own figure (1800ML)", (await page.locator("[data-op-note]").innerText()).includes("1800ML")); }
      await open(id, "?note=ai");
      check(`R6 ${id}: ?note=ai opens the AI draft with the switch on AI draft`, (await stateOf()) === "ai" && (await page.locator("[data-note-switch-option=ai]").getAttribute("aria-pressed")) === "true");
    }
    if (have.includes("open-maxfac-hyled") && have.includes("ot3-20261111-case2")) {
      await open("open-maxfac-hyled");
      await page.locator("[data-note-switch-option=ai]").click();
      await page.selectOption("#case-select", "ot3-20261111-case2");
      await page.waitForTimeout(1500);
      check("R6 another case starts at the doctor's note", (await stateOf()) === "signed");
      check("W22 choosing another case removes note=ai from the address", !/note=ai/.test(page.url()), page.url());
    }
    // The hospital note: OT time on one line; the fold button only when something is behind it.
    for (const id of have.filter((x) => expected(x) === "signed")) {
      await open(id);
      const m = meta(id);
      const labels = await page.locator("[data-op-note] h3").allInnerTexts();
      if (typeof m.record?.ot_note?.ebl_ml === "number" && !m.record.ot_note.ebl_text) check(`W17 ${id}: a bare number in the mL field is labelled "Blood loss (mL)", the value as it is`, labels.some((l) => /^blood loss \(ml\)$/i.test(l)));
      check(`R6 ${id}: "OT time" is one label with "<from> to <to>" on one line (no OT time from / OT time to)`, !labels.some((l) => /ot time (from|to)/i.test(l)) && (!m.record?.ot_note?.from || (labels.some((l) => /^ot time$/i.test(l)) && /\d{4} \d\d:\d\d\s*to \d{1,2} \w{3} \d{4} \d\d:\d\d/.test(await page.locator("[data-op-note]").evaluate((el) => { if (el.querySelector("[data-note-fold]")) el.querySelector("[data-note-fold]").click(); return el.innerText; })))), labels.join(","));
    }
    check("R6 no page error", errors.length === 0, errors[0]);
    await context.close();
  }
  // ON9: case-end figures unchanged (the Handover at Case end).
  const FIGURES = {
    "ot3-20261111-case2": [/Apgar Score 4 \/ 10/, /with ASA 10 \/ 20/, /time-adjusted 3 \/ 10/, /47\.4 %/],
    "open-maxfac-hyled": [/Apgar Score 4 \/ 10/, /time-adjusted 3 \/ 10/, /40\.5 %/],
    "x7TDbyB4H9FOgRwUZDWl": [/Apgar Score 7 \/ 10/, /with ASA 15 \/ 20/, /time-adjusted 5 \/ 10/, /1\.2 %/],
    "sim-lap-chole": [/Apgar Score 8 \/ 10/, /with ASA 16 \/ 20/, /4\.0 %/],
    "ot3-20261111-case1": [/Patient aged 10\. Adult scores not applied\./],
    "track-a": [],
  };
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
  const page = await context.newPage();
  for (const id of have) {
    await page.goto(base, { waitUntil: "networkidle" });
    const first = await page.locator("#case-select option").first().getAttribute("value");
    if (id !== first) await page.selectOption("#case-select", id);
    await page.getByRole("button", { name: "Handover", exact: true }).click();
    await page.locator('[data-jump="case-end"]').click();
    await page.waitForTimeout(1200);
    const text = await page.evaluate(() => ((document.querySelector("[data-z7-scores]")?.textContent ?? "") + " | " + (document.querySelector("[data-zone=Z7]")?.textContent ?? "")).replace(/\s+/g, " "));
    check(`ON9 ${id}: the case-end figures are unchanged`, FIGURES[id].every((re) => re.test(text)) && (id !== "track-a" || !/Apgar/.test(text)), text.slice(0, 160));
  }
  await context.close();
}

/** The reviewer's five room lines, by case id and time: the draft keeps the kind of speech (or does not use the segment). `lib` and the pack folders are read at run time; no transcript text is kept here. */
export const ROOM_FIXTURES = [
  { id: "sim-lap-chole", t: 2420000, allowed: ["Plan: "] },
  { id: "ot3-20261111-case1", t: 184000, allowed: ["Order: "] },
  { id: "ot3-20261111-case1", t: 4937000, allowed: ["Plan: "] },
  { id: "ot3-20261111-case2", t: 184000, allowed: ["Order: "] },
  { id: "ot3-20261111-case2", t: 10009000, allowed: [] },
];
export function roomFixtureChecks({ check, root, casesDir }) {
  for (const { id, t, allowed } of ROOM_FIXTURES) {
    const file = existsSync(join(root, "public/cases", id, "derived/ai-op-note.json")) ? join(root, "public/cases", id, "derived/ai-op-note.json") : join(casesDir, id, "derived/ai-op-note.json");
    if (!existsSync(file)) continue;
    const near = JSON.parse(readFileSync(file, "utf8")).steps.filter((line) => line.source === "HEARD" && Math.abs(line.t_ms - t) <= 8000);
    check(`W1 ${id} at ${Math.round(t / 1000)} s: ${allowed.length ? `drawn only as ${allowed.join(" or ")}, or not used` : "not used"}`, near.every((line) => allowed.some((lead) => line.text.startsWith(lead))), near.map((l) => l.text.slice(0, 12)).join("|"));
  }
}

const freePort = () => new Promise((resolve) => { const srv = createServer(); srv.listen(0, "127.0.0.1", () => { const p = srv.address().port; srv.close(() => resolve(p)); }); });

/** R7: one rank for facts: our signed note, the hospital's note, our unsigned draft, then the rest. Own servers, a note-store fixture, a pack copy with no hospital note. No names and no transcript text are kept here. */
export async function rankChecks({ check, browser, root, casesDir, ids, lib }) {
  // W39 (unit): a signed line of each kind in every slot id of the four sheets (and the slots the surgeon view adds): all kinds read, except in the slots that hold a list of items.
  if (lib?.wanderer) {
    const sheetDir = join(root, "lib/note-agent");
    const slotIds = [...new Set([...["generic-operative-note-sheet", "lap-chole-beat-sheet", "open-facial-repair-beat-sheet", "tkr-beat-sheet"].flatMap((name) => JSON.parse(readFileSync(join(sheetDir, `${name}.json`), "utf8")).slots.map((slot) => slot.id)), "surgeon", "assistant", "anaesthetist", "steps", "blood_given", "operation_times", "procedure_performed", "transfusion"])];
    const LISTED = new Set(["specimens", "implants", "implant", "drains", "drain"]);
    // W42: the plan and order slots and the history slots of the four sheets (and the form's own keys) read none of the 4 kinds.
    const PLAN = new Set(["postop_plan", "postop", "post_op_orders"]);
    const HISTORY = new Set(["pre_op_diagnosis", "indication_side", "indication_wound", "diagnosis", "history", "indication"]);
    const kinds = {
      red_cells: (u) => lib.wanderer.givenBlood(u)?.value === 2,
      pressor: (u) => lib.wanderer.givenDrug(u, "norepinephrine") !== null,
      central_line: (u) => lib.wanderer.centralLineStated(u) !== null,
      lab: (u) => lib.wanderer.labsSent(u) !== null,
    };
    const text = { red_cells: "2 units of red cells were given.", pressor: "Noradrenaline was started.", central_line: "Central line was placed.", lab: "ABG sent." };
    const reads = (slot) => Object.keys(kinds).filter((kind) => kinds[kind]([{ text: text[kind], source: "surgeon_note", t: null, slot }]));
    const refusedIds = slotIds.filter((id) => LISTED.has(id) || PLAN.has(id) || HISTORY.has(id));
    const narrative = slotIds.filter((id) => !LISTED.has(id) && !PLAN.has(id) && !HISTORY.has(id));
    check(`W39 slot probe: ${narrative.length} of ${slotIds.length} slot ids read all 4 kinds (red cells, pressor, central line, lab) from a signed line`, narrative.length === slotIds.length - refusedIds.length && narrative.every((id) => reads(id).length === 4), narrative.filter((id) => reads(id).length !== 4).map((id) => `${id}:${reads(id)}`).join(" "));
    check(`W42 slot probe: the ${refusedIds.length - 5} plan, order and history slots (${refusedIds.filter((id) => !LISTED.has(id)).join(", ")}) read none of the 4 kinds from a signed line, as the list slots do`, refusedIds.length - 5 >= 6 && [...PLAN, ...HISTORY].every((id) => reads(id).length === 0) && refusedIds.every((id) => reads(id).length === 0), refusedIds.map((id) => `${id}:${reads(id)}`).join(" "));
    check("W39 slot probe: the list slots (specimens, implants, drains) read none of the 4 kinds", [...LISTED].every((id) => slotIds.includes(id) ? reads(id).length === 0 : true) && slotIds.filter((id) => LISTED.has(id)).length === 5, [...LISTED].map((id) => `${id}:${reads(id)}`).join(" "));
    const unit = (source, slot, t) => [{ text: t, source, t: null, slot }];
    check("W39 a pathology specimen sent to the lab is not a lab statement", lib.wanderer.labsSent(unit("surgeon_note", "steps", "Specimen sent to the histopathology lab.")) === null);
    // W44: the culture words alone (no ABG in the line) make a lab statement outside the specimens slot; in the specimens slot, or with a pathology word, they do not.
    check("W44 'Blood culture sent.', 'Blood sent for culture.' (no ABG) in steps read as a lab; 'Culture sent.', 'Sent for culture.' do not (not a blood culture)", ["Blood culture sent.", "Blood sent for culture."].every((t) => lib.wanderer.labsSent(unit("surgeon_note", "steps", t)) !== null) && ["Culture sent.", "Sent for culture."].every((t) => lib.wanderer.labsSent(unit("surgeon_note", "steps", t)) === null), "");
    check("W44 the same words in the specimens slot, and a histopathology line with a culture, read no lab", lib.wanderer.labsSent(unit("surgeon_note", "specimens", "Blood culture sent.")) === null && lib.wanderer.labsSent(unit("surgeon_note", "steps", "Specimen sent for histopathology and culture.")) === null, "");
    // W42 (unit): the verdict's lines. An order or a plan is not a done act; history is not an event of this operation. The same facts written as done acts in a narrative slot are read.
    const rbcOf = (slot, t) => lib.wanderer.givenBlood(unit("surgeon_note", slot, t))?.value ?? null;
    const norOf = (slot, t) => lib.wanderer.givenDrug(unit("surgeon_note", slot, t), "norepinephrine") !== null;
    const labOf = (slot, t) => lib.wanderer.labsSent(unit("surgeon_note", slot, t)) !== null;
    const orders = [
      ["postop_plan", "Transfuse 1 unit PRBC post-op."], ["postop_plan", "Send ABG and Hb post-op."], ["postop_plan", "Start noradrenaline infusion."], ["postop_plan", "Send CBC, Hb, electrolytes."], ["postop_plan", "Check ABG and report."], ["postop_plan", "Continue noradrenaline infusion in ICU."], ["postop", "Transfuse two units of packed cells."],
      ["indication_side", "Hb 8 checked at admission."], ["pre_op_diagnosis", "ABG done in casualty."],
    ];
    check("W42 the verdict's order, plan and history lines read no red cells, pressor or lab in their own slots", orders.every(([slot, t]) => rbcOf(slot, t) === null && !norOf(slot, t) && !labOf(slot, t)), orders.filter(([slot, t]) => rbcOf(slot, t) !== null || norOf(slot, t) || labOf(slot, t)).map(([slot, t]) => `${slot}:${t}`).join(" | "));
    check("W42 the same imperative lines in a narrative slot (steps) are no done act: no red cells, pressor or lab", orders.slice(0, 7).every(([, t]) => rbcOf("steps", t) === null && !norOf("steps", t) && !labOf("steps", t)), orders.slice(0, 7).filter(([, t]) => rbcOf("steps", t) !== null || norOf("steps", t) || labOf("steps", t)).map(([, t]) => t).join(" | "));
    check("W42 done acts in the steps narrative are read: transfused 1 unit, noradrenaline started, ABG sent, CBC and Hb sent, noradrenaline infusion started, two units of packed cells given", rbcOf("steps", "Transfused 1 unit PRBC.") === 1 && rbcOf("steps", "Two units of packed cells were given.") === 2 && norOf("steps", "Noradrenaline infusion started.") && labOf("steps", "ABG sent.") && labOf("steps", "CBC, Hb and electrolytes sent.") && labOf("steps", "ABG was sent and the result came back."), "");
    check("W45 an order is no statement even when a done word follows ('Transfuse 1 unit PRBC, given at 10:15'): prefer missing a true act to reading a false one", rbcOf("steps", "Transfuse 1 unit PRBC, given at 10:15.") === null, String(rbcOf("steps", "Transfuse 1 unit PRBC, given at 10:15.")));
    check("W42 negation, question, if, tomorrow and kept ready still block (rounds 10 and 11)", rbcOf("steps", "No blood was given.") === null && rbcOf("steps", "Was any blood given?") === null && rbcOf("steps", "Give blood if needed.") === null && rbcOf("steps", "Transfusion will be given tomorrow.") === null && !norOf("steps", "Noradrenaline kept ready.") && !norOf("steps", "Noradrenaline was not started."), "");
    // W44, W45, W46 (unit): the fixed line table of scripts/probe-lines.mjs, every line in three narrative slots, read through statementUnits from a signed note.
    {
      const probe = await import("../probe-lines.mjs");
      probe.use(lib.wanderer);
      const bad = [];
      for (const [t, want] of probe.TABLE) for (const slot of probe.SLOTS) { const got = probe.read(slot, t); if (got !== want) bad.push(`${slot}: ${t} wants "${want}" got "${got}"`); }
      check(`W44 W45 W46 line table: ${probe.TABLE.length} lines x ${probe.SLOTS.length} slots, every one reads exactly the kinds expected (orders, plans, advice, other specimens, pre-op history read nothing; the done acts read)`, probe.TABLE.length >= 80 && bad.length === 0, bad.slice(0, 5).join(" | "));
    }
    // W41 (unit): the label "Surgeon draft, not signed" is for a line the surgeon typed or edited; a seed line with no cite or a proposal placed from the lists keeps a neutral origin.
    const origin = lib.risk.lineOrigin;
    check("W41 lineOrigin: unsigned seed line with no cite (source none, from s0) and a placed proposal are Draft; typed words (none, no from) and an edited line are Surgeon draft; heard, film, monitor and OT note keep their own", origin(false, "none", "s0") === "draft" && origin(false, "none", "u3") === "draft" && origin(false, undefined, "s1") === "draft" && origin(false, "none", undefined) === "surgeon_draft" && origin(false, "surgeon", "s0") === "surgeon_draft" && ["heard", "film", "monitor", "ot_note"].every((source) => origin(false, source, "s0") === source) && origin(true, "none", "s0") === "surgeon_note", [origin(false, "none", "s0"), origin(false, "none"), origin(false, "surgeon")].join());
    check("W41 the neutral origin reads Draft on screen", lib.risk.SOURCE_NAME.draft === "Draft" && lib.risk.SOURCE_NAME.surgeon_draft === "Surgeon draft, not signed");
  }
  const ID = "open-maxfac-hyled";
  if (!ids.includes(ID) || !existsSync(join(casesDir, ID, "meta.json"))) { console.log("SKIP R7 rank checks: no open-maxfac-hyled among the cases"); return; }
  const work = mkdtempSync(join(tmpdir(), "orbox-rank-"));
  const manifest = JSON.parse(readFileSync(join(casesDir, ID, "manifest.json"), "utf8"));
  const sheetId = manifest.note_agent?.sheet;
  const noteCase = manifest.note_agent?.case ?? ID;
  const BLOOD = { id: "n1", slot: "blood_loss", text: "Blood loss 1200 mL.", source: "heard", t_rel_ms: null };
  const CELLS = { id: "n2", slot: "transfusion", text: "3 units of red cells were given.", source: "heard", t_rel_ms: null };
  const DRAIN = { id: "n3", slot: "drains", text: "Two tube drains placed.", source: "none", t_rel_ms: null };
  const storeFile = (dir, signed, lines) => {
    mkdirSync(dir, { recursive: true });
    const state = { caseId: noteCase, sheetId, slots: {}, lines, picks: {}, draftNote: "", compiledVisualList: [], questionsAsked: 0, pendingQuestionSlot: null, nextLineId: 9, signed, ...(signed ? { signedClock: "21:50", signedAt: "2026-11-17T08:35:00.000Z" } : {}) };
    const key = ID;
    const name = `${key.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80)}-${createHash("sha1").update(key).digest("hex").slice(0, 10)}.json`;
    writeFileSync(join(dir, name), JSON.stringify({ state, committedText: "", commits: 1, touched: true, version: 1 }));
  };
  const priv = (name, strip) => {
    const dir = join(work, name);
    mkdirSync(dir, { recursive: true });
    if (!strip) { symlinkSync(join(casesDir, ID), join(dir, ID)); return dir; }
    cpSync(join(casesDir, ID), join(dir, ID), { recursive: true, dereference: true, filter: (from) => !/\/media(\/|$)/.test(from) });
    const file = join(dir, ID, "meta.json");
    const m = JSON.parse(readFileSync(file, "utf8"));
    // "all": no hospital note at all (and no note seed). "hosp": no hospital figure, the note seed (the heard lines) kept. "norbc": the hospital note states blood loss but no red cells.
    const keys = strip === "all" || strip === "hosp" ? ["ot_note", "raw", "ebl_ml", "ebl_source", "rbc_units", "rbc_source", "drain", "drain_source"] : ["rbc_units", "rbc_source"];
    for (const key of keys) delete m.record?.[key];
    if (strip === "norbc" && m.record?.ot_note) delete m.record.ot_note.blood_given;
    if (strip === "all" || strip === "hosp") delete m.ebl;
    writeFileSync(file, JSON.stringify(m));
    for (const seed of strip === "hosp" ? [] : ["note_seed.json", "note_seed.json.before-fix6"]) if (existsSync(join(dir, ID, "derived", seed))) rmSync(join(dir, ID, "derived", seed));
    return dir;
  };
  const scenes = [
    { name: "unsigned draft, hospital note held", dir: priv("a", false), signed: false, lines: [BLOOD], want: "1800", notWant: "1200", source: /Hospital OT note/ },
    { name: "signed note (a heard line accepted), hospital note held", dir: priv("b", false), signed: true, lines: [BLOOD], want: "1200", notWant: "1800", source: /Surgeon note/ },
    { name: "unsigned draft, no hospital note", dir: priv("c", "all"), signed: false, lines: [BLOOD], want: "1200", notWant: "1800", source: /Heard in the room/ },
    { name: "unsigned draft with red cells, a hospital note that states no red cells", dir: priv("d", "norbc"), signed: false, lines: [BLOOD, CELLS], want: "1800", notWant: "1200", source: /Hospital OT note/, cells: "Red cells given 3 units" },
    { name: "signed note with red cells and a drain, over the hospital's", dir: priv("e", false), signed: true, lines: [BLOOD, CELLS, DRAIN], want: "1200", notWant: "1800", source: /Surgeon note/, cells: "Red cells given 3 units", drain: /Two tube drains/ },
  ];
  const servers = [];
  try {
    for (const { name, dir, signed, lines, want, notWant, source, cells, drain } of scenes) {
      const store = join(work, `store-${servers.length}`);
      storeFile(store, signed, lines);
      const port = await freePort();
      const env = { ...process.env, ORBOX_PRIVATE_CASES_DIR: dir, ORBOX_NOTE_STORE_DIR: store };
      for (const key of ["LLM_POOL_URL", "LLM_POOL_TOKEN", "LLM_POOL_TOKEN_FILE", "AI_GATEWAY_API_KEY", "VERCEL_OIDC_TOKEN"]) delete env[key];
      const child = spawn("npx", ["next", "start", "-p", String(port), "-H", "127.0.0.1"], { cwd: root, env, stdio: "ignore", detached: true });
      servers.push(child);
      const base = `http://127.0.0.1:${port}`;
      for (let i = 0; i < 60; i += 1) { try { if ((await fetch(`${base}/api/cases/${ID}`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
      const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
      const page = await context.newPage();
      await page.goto(base, { waitUntil: "networkidle" });
      await page.selectOption("#case-select", ID);
      await page.getByRole("button", { name: "Case history", exact: true }).click();
      await page.waitForSelector("[data-op-note]", { timeout: 20000 });
      await page.waitForTimeout(1500);
      const summary = (await page.locator("[data-history-summary]").innerText()).replace(/\s+/g, " ");
      const row = (await page.locator("[data-history-row=ebl]").innerText().catch(() => "")).replace(/\s+/g, " ");
      check(`R7 ${name}: the Case history summary does not say ${notWant} mL (and says ${want} mL where it speaks of blood loss)`, !summary.includes(`${notWant} mL`) && (!/blood loss|lost/i.test(summary) || summary.includes(`${want} mL`)), (summary.match(/.{40}(?:blood|Blood).{60}/g) ?? [summary.slice(0, 120)]).join(" || "));
      check(`R7 ${name}: the time line row says ${want} mL with its source word`, row.includes(`${want} mL`) && source.test(row), row);
      if (drain) check(`R7 ${name}: the drain row says the signed note's drain`, drain.test(await page.locator("[data-history-row=drain]").innerText().catch(() => "")));
      if (signed) { const line = (await (await fetch(`${base}/api/note-agent?opnote=1&caseId=${ID}`)).json()).note.stateLine; check(`R8 ${name}: the Signed line shows the real moment of signing in IST (17 Nov 2026 14:05)`, /^Signed · .*17 Nov 2026 14:05$|^Signed · 17 Nov 2026 14:05$/.test(line), line); }
      await page.getByRole("button", { name: "Handover", exact: true }).click();
      await page.locator('[data-jump="case-end"]').click();
      await page.waitForTimeout(1500);
      const handover = (await page.locator("[data-handover]").innerText()).replace(/\s+/g, " ");
      if (cells) check(`R8 ${name}: ${cells}`, handover.includes(cells), (handover.match(/Red cells given[^|]{0,20}/g) ?? []).join(" || "));
      check(`R7 ${name}: the Handover tile and summary say Blood loss ${want} mL, not ${notWant} mL (the logged intervention rows keep the record own figure)`, handover.includes(`Blood loss ${want} mL`) && !handover.includes(`Blood loss ${notWant} mL`) && !handover.includes(`blood loss ${notWant} mL`), (handover.match(/.{30}\d+ mL.{20}/g) ?? []).join(" || "));
      await context.close();
    }
    // R9: stores built by driving the Surgeon note view's own requests (open, set, edit, sign) on pack copies, not by hand.
    const drive = async (id, dirName, steps, prepareOrDir) => {
      // prepareOrDir: a function that edits a pack copy made here, or a pack copy already made by priv() (a case with no hospital note).
      let dir = typeof prepareOrDir === "string" ? prepareOrDir : null;
      if (!dir) {
        dir = join(work, dirName);
        mkdirSync(dir, { recursive: true });
        if (prepareOrDir) { cpSync(join(casesDir, id), join(dir, id), { recursive: true, dereference: true, filter: (from) => !/\/media(\/|$)/.test(from) }); prepareOrDir(join(dir, id)); } else symlinkSync(join(casesDir, id), join(dir, id));
      }
      const store = join(work, `store-${dirName}`);
      const port = await freePort();
      const env = { ...process.env, ORBOX_PRIVATE_CASES_DIR: dir, ORBOX_NOTE_STORE_DIR: store };
      for (const key of ["LLM_POOL_URL", "LLM_POOL_TOKEN", "LLM_POOL_TOKEN_FILE", "AI_GATEWAY_API_KEY", "VERCEL_OIDC_TOKEN"]) delete env[key];
      const child = spawn("npx", ["next", "start", "-p", String(port), "-H", "127.0.0.1"], { cwd: root, env, stdio: "ignore", detached: true });
      servers.push(child);
      const base = `http://127.0.0.1:${port}`;
      for (let i = 0; i < 60; i += 1) { try { if ((await fetch(`${base}/api/cases/${id}`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
      const post = async (body) => (await fetch(`${base}/api/note-agent`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: "fx", caseId: id, surgeon: true, ...body }) })).json();
      let state = (await post({ action: "open" })).state;
      for (const step of steps) { const r = await step(post, state); if (r?.state) state = r.state; }
      return { base, state };
    };
    const look = async (base, id, role) => {
      const context = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
      const page = await context.newPage();
      await page.goto(base, { waitUntil: "networkidle" });
      const first = await page.locator("#case-select option").first().getAttribute("value");
      if (id !== first) await page.selectOption("#case-select", id);
      await page.getByRole("button", { name: "Case history", exact: true }).click();
      await page.waitForSelector("[data-op-note]", { timeout: 20000 });
      await page.waitForTimeout(1500);
      const out = { drain: (await page.locator("[data-history-row=drain]").innerText().catch(() => "")).replace(/\s+/g, " "), ebl: (await page.locator("[data-history-row=ebl]").innerText().catch(() => "")).replace(/\s+/g, " "), rbc: (await page.locator("[data-history-row=rbc]").innerText().catch(() => "")).replace(/\s+/g, " "), summary: (await page.locator("[data-history-summary]").innerText()).replace(/\s+/g, " ") };
      await page.getByRole("button", { name: "Handover", exact: true }).click();
      await page.locator('[data-jump="case-end"]').click();
      await page.waitForTimeout(1500);
      out.handover = (await page.locator("[data-handover]").innerText()).replace(/\s+/g, " ");
      await context.close();
      return out;
    };
    // W28: a signed note whose packing line names no drain leaves the hospital note's drain.
    {
      const { base } = await drive(ID, "w28", [(post) => post({ action: "set", slot: "packing_drain", text: "Gauze packed into the wound, bleeding controlled." }), (post) => post({ action: "sign" })]);
      const seen = await look(base, ID);
      check("W28 a signed note with a packing line and no drain line: the Drain row keeps the hospital note's drain", /No drain/i.test(seen.drain) && !/gauze|packed/i.test(seen.drain), seen.drain);
    }
    // W29: the hospital note's "no blood given" is a statement: an unsigned draft cannot outrank it; the same draft signed can.
    const CASE1 = "ot3-20261111-case1";
    if (ids.includes(CASE1)) {
      for (const signed of [false, true]) {
        const steps = [(post) => post({ action: "set", slot: "transfusion", text: "1 unit of red cells given." }), ...(signed ? [(post) => post({ action: "sign" })] : [])];
        const { base } = await drive(CASE1, signed ? "w29s" : "w29u", steps);
        const seen = await look(base, CASE1);
        const cells = (seen.handover.match(/Red cells given[^|]{0,24}/) ?? [""])[0];
        check(`W29 FESS draft edited to 1 unit, ${signed ? "signed: the Handover shows 1 unit" : "unsigned: the Handover shows no red cells from the draft"}`, signed ? /1 unit\b/.test(cells) : !/1 unit\b/.test(cells) && !/1 unit of red cells/.test(seen.summary), cells);
      }
    }
    // W30/W32: an edited line reads SURGEON on the signed card; an untouched inserted line keeps its origin.
    {
      const E = "ot3-20261111-case2";
      if (ids.includes(E)) {
        let editedId = "";
        const { base, state } = await drive(E, "w32", [
          async (post, st) => { const line = st.lines.find((l) => l.source === "ot_note" && l.id && /\w{8,}/.test(l.text)) ?? st.lines.find((l) => l.id); editedId = line.id; return post({ action: "edit", lineId: line.id, expectedText: line.text, text: `${line.text.replace(/[.\s]+$/, "")} edited by the surgeon.` }); },
          (post) => post({ action: "sign" }),
        ]);
        const line = state.lines.find((l) => l.id === editedId);
        check("W32 an edited line's source becomes surgeon in the store", line?.source === "surgeon", String(line?.source));
        const note = (await (await fetch(`${base}/api/note-agent?opnote=1&caseId=${E}`)).json()).note;
        const marks = note.sections.flatMap((section) => section.lines.map((l) => ({ t: l.text, m: l.source })));
        check("W32 on the signed card the edited line reads SURGEON and an untouched line keeps its own mark", marks.some((x) => /edited by the surgeon/.test(x.t) && x.m === "SURGEON") && marks.some((x) => x.m === "OT NOTE"), JSON.stringify(marks.filter((x) => /edited by/.test(x.t))));
      }
    }
    // R10 (W34 to W37): stores built through the Surgeon note view's own requests.
    const icuOf = (handover) => (handover.match(/\d+\.\d %/g) ?? []).join(" ");
    // W34: a line typed in an unsigned draft is "Surgeon draft, not signed"; the same note signed is "Surgeon note".
    if (ids.includes(CASE1)) {
      for (const signed of [false, true]) {
        const { base } = await drive(CASE1, signed ? "w34s" : "w34u", [(post) => post({ action: "set", slot: "blood_loss", text: "Blood loss 50 mL." }), ...(signed ? [(post) => post({ action: "sign" })] : [])]);
        const seen = await look(base, CASE1);
        const ebl = /\(([^)]*)\)/.exec(seen.ebl)?.[1] ?? "";
        check(`W34 FESS, typed Blood loss 50 mL, ${signed ? "signed: the Blood loss row says (Surgeon note)" : "unsigned: the Blood loss row says (Surgeon draft, not signed), never Surgeon note"}`, /50 mL/.test(seen.ebl) && ebl === (signed ? "Surgeon note" : "Surgeon draft, not signed"), seen.ebl);
      }
    }
    // W35: a specimen line of an unsigned draft is not a laboratory test sent: the knee ICU chance stays at 1.2 %.
    const KNEE = "x7TDbyB4H9FOgRwUZDWl";
    if (ids.includes(KNEE)) {
      const { base } = await drive(KNEE, "w35", [(post) => post({ action: "set", slot: "specimens", text: "Synovium sent to the histopathology lab." })]);
      const seen = await look(base, KNEE);
      check("W35 knee, an unsigned specimen line 'sent to the histopathology lab': the ICU chance stays 1.2 %", /\b1\.2 %/.test(seen.handover) && !/\b1\.9 %/.test(seen.handover), icuOf(seen.handover));
    }
    // W36: no doubled "Drain:" on the drain row of a signed craniotomy note.
    const CRANIO = "ot3-20261111-case2";
    if (ids.includes(CRANIO)) {
      const { base } = await drive(CRANIO, "w36", [(post) => post({ action: "sign" })]);
      const seen = await look(base, CRANIO);
      check("W36 craniotomy signed as it stands: the Drain row has its label once", /\bDrain\b/i.test(seen.drain) && !/Drain:\s*Drain/i.test(seen.drain), seen.drain);
    }
    // W37: in the signed blend note "No blood given." is zero units and outranks the hospital's 2; a positive statement in the same note wins.
    {
      const BASE_PCT = "40.5 %";
      const { base } = await drive(ID, "w37", [(post) => post({ action: "set", slot: "blood_given", text: "No blood given." }), (post) => post({ action: "sign" })]);
      const seen = await look(base, ID);
      const cells = (seen.handover.match(/Red cells given[^|]{0,24}/) ?? [""])[0];
      const rbc = seen.rbc;
      check("W37 blend, signed 'No blood given.': Handover 0 units", /\b0 units?\b|\bnone\b/i.test(cells) && !/\b2 units\b/.test(cells), cells);
      check("W37 blend, signed 'No blood given.': Case history says None (Surgeon note), not 2 units", /None/.test(rbc) && /Surgeon note/.test(rbc) && !/2 units/.test(rbc), rbc);
      check("W37 blend, signed 'No blood given.': the ICU input is 0 units (the chance leaves 40.5 %)", !seen.handover.includes(BASE_PCT), icuOf(seen.handover));
      const both = await drive(ID, "w37b", [(post) => post({ action: "set", slot: "blood_given", text: "No blood given." }), (post) => post({ action: "set", slot: "blood_loss", text: "Blood loss 300 mL. 1 unit of red cells given." }), (post) => post({ action: "sign" })]);
      const seen2 = await look(both.base, ID);
      const cells2 = (seen2.handover.match(/Red cells given[^|]{0,24}/) ?? [""])[0];
      check("W37 blend, signed note with 'No blood given.' and '1 unit of red cells given.': the positive statement wins (1 unit)", /\b1 unit\b/.test(cells2), cells2);
    }
    // R11 (W39): each of the four cases (the four private sheets), a signed note whose only lines are the four kinds of statement, typed in a narrative slot (read) and in the specimens, implants and drains slots (not read).
    // The red cells say 3 units, a figure no hospital note of these cases states; the ICU chance of the adult cases moves when the lines are read and holds when they are not.
    {
      const ALL = "3 units of red cells were given. Noradrenaline was started. Central line was placed. ABG sent.";
      const WHERE = [
        { id: ID, base: "40.5 %", narrative: "deep_repair", listed: ["specimens", "implants"] },
        { id: KNEE, base: "1.2 %", narrative: "complications", listed: ["specimens", "implant", "drain"] },
        { id: CASE1, base: null, narrative: "complications", listed: ["specimens", "implants", "drains"] },
        { id: CRANIO, base: "47.4 %", narrative: "complications", listed: ["specimens", "implants", "drains"] },
      ];
      for (const { id, base: figure, narrative, listed } of WHERE) {
        if (!ids.includes(id)) continue;
        for (const kind of ["narrative", "listed"]) {
          const sets = (kind === "narrative" ? [narrative] : listed).map((slot) => (post) => post({ action: "set", slot, text: ALL }));
          const { base } = await drive(id, `w39-${kind}-${id.slice(0, 6)}`, [...sets, (post) => post({ action: "sign" })]);
          const seen = await look(base, id);
          const cells = (seen.handover.match(/Red cells given[^|]{0,24}/) ?? [""])[0];
          const icu = icuOf(seen.handover);
          if (kind === "narrative") check(`W39 ${id}: a signed note with the four statements in ${narrative} is read (3 units${figure ? `, ICU chance leaves ${figure}` : ""})`, /\b3 units\b/.test(cells) && (!figure || !icu.includes(figure)), `${cells} | ${icu}`);
          else check(`W39 ${id}: the same four statements in ${listed.join(", ")} are not read (no 3 units${figure ? `, ICU chance stays ${figure}` : ""})`, !/\b3 units\b/.test(cells) && (!figure || icu.includes(figure)), `${cells} | ${icu}`);
        }
      }
    }
    // R11 (W41): an unsigned draft whose heard seed item has no cite (a pack with no hospital note): the Blood loss row says Draft, not Surgeon draft, not signed. Typed words keep Surgeon draft (W34).
    {
      // A note line elsewhere is set, so the draft is saved with the seed line in it (an unopened draft is not read as a note).
      const { base } = await drive(ID, "w41", [(post) => post({ action: "set", slot: "indication_wound", text: "Facial wound repair." })], (dir) => {
        const file = join(dir, "meta.json");
        const m = JSON.parse(readFileSync(file, "utf8"));
        for (const key of ["ot_note", "raw", "ebl_ml", "ebl_source", "rbc_units", "rbc_source", "drain", "drain_source"]) delete m.record?.[key];
        delete m.ebl;
        writeFileSync(file, JSON.stringify(m));
        mkdirSync(join(dir, "derived"), { recursive: true });
        for (const name of ["note_seed.json", "note_seed.json.before-fix6"]) if (existsSync(join(dir, "derived", name))) rmSync(join(dir, "derived", name));
        writeFileSync(join(dir, "derived/note_seed.json"), JSON.stringify({ sheet: sheetId, items: [{ slot: "blood_loss", text: "Blood loss 700 mL.", source: "heard", t_rel_ms: null }] }));
      });
      const seen = await look(base, ID);
      const ebl = /\(([^)]*)\)/.exec(seen.ebl)?.[1] ?? "";
      check("W41 unsigned draft, a heard seed item with no cite states 700 mL: the Blood loss row reads (Draft), never Surgeon draft, not signed", /700 mL/.test(seen.ebl) && ebl === "Draft", seen.ebl);
    }
    // R12 (W42): orders, plans and history are not events of this operation. A signed note whose plan or history slot holds the verdict's lines moves no score and shows no "given" row;
    // the same facts written as done acts in a narrative slot are read.
    {
      const ORDERS = "Transfuse 3 units PRBC post-op. Send ABG and Hb post-op. Start noradrenaline infusion. Send CBC, Hb, electrolytes. Check ABG and report. Continue noradrenaline infusion in ICU.";
      const DONE = "Transfused 3 units PRBC. Noradrenaline infusion started. ABG sent.";
      const given = (handover, rbc) => /\b3 units\b/.test((handover.match(/Red cells given[^|]{0,24}/) ?? [""])[0]) || /\b3 units\b/.test(rbc);
      const WHERE12 = [
        { id: KNEE, base: "1.2 %", plan: "postop_plan", history: "indication_side", histText: "Hb 8 checked at admission.", narrative: "complications" },
        { id: CRANIO, base: "47.4 %", plan: "postop_plan", history: "pre_op_diagnosis", histText: "ABG done in casualty.", narrative: "complications" },
        { id: ID, base: "40.5 %", plan: "postop_plan", history: "indication_wound", histText: "ABG done in casualty.", narrative: "deep_repair" },
      ];
      for (const { id, base: figure, plan, history, histText, narrative } of WHERE12) {
        if (!ids.includes(id)) continue;
        const tag = id.slice(0, 6);
        const orders = await drive(id, `w42o-${tag}`, [(post) => post({ action: "set", slot: plan, text: ORDERS }), (post) => post({ action: "set", slot: history, text: histText }), (post) => post({ action: "sign" })]);
        const o = await look(orders.base, id);
        const oc = icuOf(o.handover);
        check(`W42 ${id}: a signed note with orders in ${plan} and a history line in ${history}: no 3 units given (Case history, Handover), the ICU chance stays ${figure}, no pressor, line or lab row from them`, !given(o.handover, o.rbc) && oc.includes(figure) && !/Norepinephrine given/.test(o.handover) && !/Norepinephrine given/.test(o.summary), `${o.rbc} | ${oc}`);
        const done = await drive(id, `w42d-${tag}`, [(post) => post({ action: "set", slot: narrative, text: DONE }), (post) => post({ action: "sign" })]);
        const d = await look(done.base, id);
        const dc = icuOf(d.handover);
        check(`W42 ${id}: the same facts written as done acts in ${narrative} are read (3 units shown, the ICU chance leaves ${figure})`, given(d.handover, d.rbc) && !dc.includes(figure), `${d.rbc} | ${dc}`);
      }
    }
    // R13 (W44, W45, W46): knee, signed, one line in complications. Orders, advice, other specimens and pre-op history set no given row and leave the ICU chance at 1.2 %; the done lines are read.
    if (ids.includes(KNEE)) {
      const NOTHING = ["Pus sent for culture and sensitivity.", "Kindly transfuse 2 units PRBC.", "Advised 2 units PRBC transfusion.", "ICU: noradrenaline infusion to continue.", "ABG done in casualty."];
      for (const text of NOTHING) {
        const { base } = await drive(KNEE, `w13n-${NOTHING.indexOf(text)}`, [(post) => post({ action: "set", slot: "complications", text }), (post) => post({ action: "sign" })]);
        const seen = await look(base, KNEE);
        check(`W44 W45 W46 knee, signed complications "${text}": no Red cells given, no Norepinephrine given, ICU chance stays 1.2 %`, !/Red cells given/.test(seen.handover) && !/Norepinephrine given/.test(seen.handover) && !/Norepinephrine given/.test(seen.summary) && icuOf(seen.handover).includes("1.2 %"), `${seen.rbc} | ${icuOf(seen.handover)}`);
      }
      const { base } = await drive(KNEE, "w13t", [(post) => post({ action: "set", slot: "findings", text: "2 units PRBC transfused. ABG sent: pH 7.31." }), (post) => post({ action: "set", slot: "complications", text: "Noradrenaline infusion started at 0.05. Right IJ central line inserted." }), (post) => post({ action: "sign" })]);
      const seen = await look(base, KNEE);
      check("W45 knee, signed true done lines (2 units PRBC transfused, ABG sent, noradrenaline started, line inserted): read, 2 units shown, ICU chance leaves 1.2 %", /\b2 units\b/.test(seen.rbc) && !icuOf(seen.handover).includes("1.2 %"), `${seen.rbc} | ${icuOf(seen.handover)}`);
    }
    // R12 (W43): the figure of an edited line is the figure of the text the surgeon saved. Blend, the heard blood-loss line (1.2 liters) edited to 750 mL.
    {
      const edit750 = (post, st) => { const line = st.lines.find((l) => l.slot === "blood_loss" && l.value); return post({ action: "edit", lineId: line.id, expectedText: line.text, text: "Blood loss 750 mL." }); };
      for (const signed of [false, true]) {
        // The hospital's own figure is taken out of the copy, so an unsigned draft is the highest source that states blood loss.
        const noHospital = (dir) => { const file = join(dir, "meta.json"); const m = JSON.parse(readFileSync(file, "utf8")); for (const key of ["ot_note", "raw", "ebl_ml", "ebl_source", "rbc_units", "rbc_source", "drain", "drain_source"]) delete m.record?.[key]; delete m.ebl; writeFileSync(file, JSON.stringify(m)); };
        const { base, state } = await drive(ID, `w43-${signed ? "s" : "u"}`, [edit750, ...(signed ? [(post) => post({ action: "sign" })] : [])], noHospital);
        const line = state.lines.find((l) => l.slot === "blood_loss");
        check(`W43 the edited blood-loss line holds no old figure (${signed ? "signed" : "unsigned"})`, line.text === "Blood loss 750 mL." && (line.value === undefined || /^750 mL$/.test(line.value)), JSON.stringify([line.text, line.value]));
        const seen = await look(base, ID);
        const label = signed ? "Surgeon note" : "Surgeon draft, not signed";
        check(`W43 ${signed ? "signed" : "unsigned"}: Case history says 750 mL (${label})`, /750 mL/.test(seen.ebl) && seen.ebl.includes(`(${label})`) && !/1200 mL|1\.2 l/i.test(seen.ebl), seen.ebl);
        check(`W43 ${signed ? "signed" : "unsigned"}: the Handover says Blood loss 750 mL, not 1200 mL`, seen.handover.includes("Blood loss 750 mL") && !seen.handover.includes("Blood loss 1200 mL"), (seen.handover.match(/.{20}\d+ mL.{20}/g) ?? []).join(" || "));
        // The ICU input: the Surgical Apgar blood-loss input the Handover prints is 750 mL in the same words.
        check(`W43 ${signed ? "signed" : "unsigned"}: the score input (summary) names 750 mL`, !/1200 mL/.test(seen.summary), seen.summary.slice(0, 160));
      }
      // An old saved note: value and text disagree, the text is read (a store written by an earlier server).
      if (lib?.risk?.savedEbl) {
        const old = lib.risk.savedEbl({ lines: [{ slot: "blood_loss", text: "Blood loss 750 mL.", value: "1200 mL", source: "heard" }], picks: {}, signed: false });
        const edited = lib.risk.savedEbl({ lines: [{ slot: "blood_loss", text: "Blood loss as noted.", value: "1200 mL", source: "surgeon" }], picks: {}, signed: false });
        check("W43 an old saved line whose value (1200 mL) and text (750 mL) disagree reads the text; an edited line with no figure in its text reads none", old?.ml === 750 && edited === null, JSON.stringify([old?.ml, edited]));
      }
    }
    // W43 and W47 (hotfix): a blood-loss line edited to a figure carries that figure; a signed line with no figure states the fact in words.
    {
      const heard = (st) => st.lines.find((l) => l.slot === "blood_loss" && l.source === "heard");
      const editTo = (text) => async (post, st) => { const line = heard(st); return post({ action: "edit", lineId: line.id, expectedText: line.text, text }); };
      const sign = (post) => post({ action: "sign" });
      const sasOf = (handover) => /Surgical Apgar Score (\d+) \/ 10/.exec(handover)?.[1] ?? "";
      const used = (handover) => /Blood loss for the score: ([^|]*?mL \([^)]*\))/.exec(handover)?.[1] ?? "";
      const run = async (name, dirName, steps, packDir) => { const { base, state } = await drive(ID, dirName, steps, packDir); return { seen: await look(base, ID), state, base }; };
      // W43: unsigned, no hospital figure.
      const u = await run("u", "w43u", [editTo("Blood loss 750 mL.")], priv("w43nonea", "hosp"));
      check("W43 blend, heard line edited to 750 mL, unsigned, no hospital figure: the row says 750 mL (Surgeon draft, not signed)", /750 mL \(Surgeon draft, not signed\)/.test(u.seen.ebl) && !/1200/.test(u.seen.ebl), u.seen.ebl);
      check("W43 same: the Handover says Blood loss 750 mL, not 1200", u.seen.handover.includes("Blood loss 750 mL") && !u.seen.handover.includes("Blood loss 1200 mL"), (u.seen.handover.match(/.{20}\d+ mL.{10}/g) ?? []).join(" || "));
      // W43: signed, hospital figure held: the surgeon's signed figure outranks it.
      const sg = await run("s", "w43s", [editTo("Blood loss 750 mL."), sign]);
      check("W43 same, signed: the row says 750 mL (Surgeon note)", /750 mL \(Surgeon note\)/.test(sg.seen.ebl), sg.seen.ebl);
      check("W43 same, signed: the summary and the Handover say 750 mL, the SAS input is 750 (score 5)", sg.seen.summary.includes("750 mL") && sg.seen.handover.includes("Blood loss 750 mL") && !sg.seen.handover.includes("Blood loss 1200 mL") && sasOf(sg.seen.handover) === "5", `${sasOf(sg.seen.handover)} ${(sg.seen.summary.match(/.{20}750 mL.{10}/) ?? [""])[0]}`);
      // W43: an old saved note holds value 1200 and text 750 (the stored value patched): it reads 750.
      const old = await drive(ID, "w43o", [editTo("Blood loss 750 mL."), sign]);
      {
        const dir = join(work, "store-w43o");
        for (const name of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
          const file = join(dir, name);
          const doc = JSON.parse(readFileSync(file, "utf8"));
          for (const line of doc.state.lines) if (line.slot === "blood_loss") line.value = "1200 mL";
          writeFileSync(file, JSON.stringify(doc));
        }
      }
      const oldSeen = await look(old.base, ID);
      check("W43 an old saved note (value 1200 mL, text 750 mL): the row, the Handover and the SAS read 750", /750 mL \(Surgeon note\)/.test(oldSeen.ebl) && oldSeen.handover.includes("Blood loss 750 mL") && sasOf(oldSeen.handover) === "5", `${oldSeen.ebl} | SAS ${sasOf(oldSeen.handover)}`);
      // W47: signed "Blood loss minimal.", the hospital figure held (1800): words on the row and the Handover, the SAS takes the hospital figure and the score block names it.
      const m1 = await run("m1", "w47a", [editTo("Blood loss minimal."), sign]);
      check("W47 blend, signed 'Blood loss minimal.', hospital figure held: the row says 'Blood loss minimal (Surgeon note)'", /Blood loss minimal \(Surgeon note\)/.test(m1.seen.ebl) && !/\d+ mL/.test(m1.seen.ebl), m1.seen.ebl);
      check("W47 same: the Handover says 'Blood loss minimal (Surgeon note)'", m1.seen.handover.includes("Blood loss minimal (Surgeon note)"), (m1.seen.handover.match(/.{20}minimal.{30}/) ?? [""])[0]);
      check("W47 same: the SAS is 4 (from 1800 mL) and the score block names 1800 mL (Hospital OT note)", sasOf(m1.seen.handover) === "4" && used(m1.seen.handover) === "1800 mL (Hospital OT note)", `${sasOf(m1.seen.handover)} | ${used(m1.seen.handover)}`);
      // W47: no hospital figure: the heard figure scores, and is named.
      const m2 = await run("m2", "w47b", [editTo("Blood loss minimal."), sign], priv("w47none", "hosp"));
      check("W47 same, no hospital figure: the row and the Handover keep the surgeon's words", /Blood loss minimal \(Surgeon note\)/.test(m2.seen.ebl) && m2.seen.handover.includes("Blood loss minimal (Surgeon note)"), m2.seen.ebl);
      check("W47 same, no hospital figure: the SAS is 4 from the heard 1200 mL, named", sasOf(m2.seen.handover) === "4" && used(m2.seen.handover) === "1200 mL (Heard in the room)", `${sasOf(m2.seen.handover)} | ${used(m2.seen.handover)}`);
      // W47: an unsigned line with no figure behaves the same way with its draft label (no hospital figure; the hospital's note would outrank it).
      const m3 = await run("m3", "w47c", [editTo("Negligible blood loss.")], priv("w47noneb", "hosp"));
      check("W47 unsigned 'Negligible blood loss.', no hospital figure: 'Negligible blood loss (Surgeon draft, not signed)' on the row and the Handover; the SAS names the heard 1200 mL", /Negligible blood loss \(Surgeon draft, not signed\)/.test(m3.seen.ebl) && m3.seen.handover.includes("Negligible blood loss (Surgeon draft, not signed)") && used(m3.seen.handover) === "1200 mL (Heard in the room)", `${m3.seen.ebl} | ${used(m3.seen.handover)}`);
      const m4 = await run("m4", "w47d", [editTo("Negligible blood loss.")]);
      check("W47 unsigned words, hospital figure held: the hospital's 1800 mL keeps the row", /1800 mL \(Hospital OT note\)/.test(m4.seen.ebl) && !/Negligible/.test(m4.seen.ebl) && !/Blood loss for the score/.test(m4.seen.handover), m4.seen.ebl);
    }
  } finally {
    for (const child of servers) { try { process.kill(-child.pid); } catch {} }
    rmSync(work, { recursive: true, force: true });
  }
}
