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
/** What is typed for a required section when the agent asks for it. */
const FILL = {
  procedure: "The procedure was wound exploration and repair.",
  team: "The surgeon was Dr Rao.",
  postop_dx: "Post-operative diagnosis: acute cholecystitis.",
  findings: "Findings: inflamed tissue, no other abnormality.",
  specimens: "None.",
  blood: "Blood loss 300 mL.",
  complications: "None.",
};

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
    const ms = performance.now() - began;
    return { status, json, ms };
  };
  const say = async (text) => {
    const reply = await send({ action: "commit", text });
    const path = reply.json?.kind === "filler" || reply.json?.kind === "command" ? "code" : "model";
    timings[path].push(reply.ms);
    return { ...reply, path };
  };
  const real = (working, key) => (working.sections.find((section) => section.key === key)?.lines ?? []).filter((line) => !line.notRecorded);
  const allText = (data) => [...data.working.sections.flatMap((section) => section.lines.filter((line) => !line.notRecorded).map((line) => line.text)), ...(data.state.unplaced ?? []).map((item) => item.text)];
  const snap = (data) => JSON.stringify({ lines: data.state.lines.map((line) => line.id), unplaced: (data.state.unplaced ?? []).map((item) => item.id) });
  const missingOf = (working) => working.sections.filter((section) => section.required && !section.pick && (section.empty || section.gap)).map((section) => section.key);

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
    check("agent bar buttons", (await page.locator("[data-missing-button]").count()) === 1, "no What's missing? button");

    // 2. Ten fixed utterances.
    const before = async () => { const d = await get(); return { d, snap: snap(d) }; };
    let r;
    // 1 blood loss replaces
    r = await say("Blood loss was about 300 mL.");
    data = await get();
    const bloodText = real(data.working, "blood").map((line) => line.text).join(" | ");
    check("u1 blood loss replaces", r.json?.kind === "dictation" && /\b300\b/.test(bloodText) && !(bloodText.match(/\d[\d,.]*\s*(?:ml|l|litres?)\b/gi) ?? []).some((figure) => !/^300\s*ml$/i.test(figure.trim())) && !data.working.sections.find((section) => section.key === "blood").pick, `blood kind ${r.json?.kind}`);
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
    check("u6 question answered", r.json?.kind === "question" && /300/.test(r.json?.say ?? "") && snap(data) === b.snap, `kind ${r.json?.kind}`);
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
    r = await say("Sign the note.");
    data = await get();
    check("sign blocked says why", stillEmpty.length === 0 || (r.json?.command === "sign" && !data.state.signed && /Before signing|Not signed/.test(r.json?.say ?? "")), `signed ${data.state.signed}`);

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
      r = await say(FILL[key] ?? "None.");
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
if (DEBUG) writeFileSync(DEBUG, JSON.stringify(debug, null, 1));
console.log(failures ? `BENCH FAILED: ${failures} check(s)` : "BENCH PASSED");
process.exit(failures ? 1 : 0);
