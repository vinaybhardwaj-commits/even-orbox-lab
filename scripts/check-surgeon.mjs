#!/usr/bin/env node
// Surgeon note checks against a production build (next build --webpack first).
// Starts its own `next start` with the four demo cases linked into a temporary private-cases folder.
// A scripted typed session on each case must reach a complete note without asking for a field the record holds.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { launch } from "./ui-text.mjs";

const root = process.cwd();
const basePort = Number(process.env.PORT ?? 43512);
// Every server gets its own port: an old server still shutting down can never answer for the next one.
let port = basePort;
let url = `http://127.0.0.1:${port}`;
const casesDir = process.env.SURGEON_CASES ?? join(homedir(), "eta-data/orbox-staging/demo-three/cases");
const IDS = ["x7TDbyB4H9FOgRwUZDWl", "open-maxfac-hyled", "ot3-20261111-case1", "ot3-20261111-case2"];
const work = mkdtempSync(join(tmpdir(), "orbox-surgeon-"));
const priv = join(work, "private");
mkdirSync(priv);
for (const id of IDS) symlinkSync(join(casesDir, id), join(priv, id));
const shots = join(root, ".bc/shots");
mkdirSync(shots, { recursive: true });

// The model route stays off here so the run is the same every time; the rules classify the replies.
let server = null;
let failed = 0;
const killServer = () => { if (server) { try { process.kill(-server.pid); } catch { /* gone */ } server = null; } };
/** A fresh server with an empty note store: a saved note stays saved, so each phase starts its own. */
async function boot(tag, extra = {}) {
  killServer();
  port += 1; url = `http://127.0.0.1:${port}`;
  server = spawn("npx", ["next", "start", "-p", String(port), "-H", "127.0.0.1"], {
    cwd: root, detached: true, stdio: "ignore",
    env: { ...process.env, ORBOX_PRIVATE_CASES_DIR: priv, ORBOX_NOTE_STORE_DIR: join(work, `store-${tag}`), ORBOX_SURGEON_DEV: "1", NOTE_ANSWER_MODEL_OFF: "1", JEV_API_KEY: "", ...extra },
  });
  await new Promise((r) => setTimeout(r, 1500));
  for (let i = 0; i < 120; i += 1) {
    try { if ((await fetch(`${url}/api/cases/${IDS[0]}`)).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("server did not start");
}
const stop = () => { killServer(); rmSync(work, { recursive: true, force: true }); };
process.on("exit", stop);

async function check(name, fn) {
  try { await fn(); console.log(`ok   ${name}`); } catch (error) { failed += 1; console.log(`FAIL ${name}\n     ${error.message}`); }
}
const post = async (body) => {
  const res = await fetch(`${url}/api/note-agent`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json() };
};
const get = async (caseId, sessionId, overlay) => (await fetch(`${url}/api/note-agent?caseId=${caseId}&sessionId=${sessionId}&surgeon=1${overlay ? "&overlay=1" : ""}`)).json();
const metaOf = (id) => JSON.parse(readFileSync(join(casesDir, id, "meta.json"), "utf8"));
const sheetFiles = ["tkr-beat-sheet.json", "open-facial-repair-beat-sheet.json", "generic-operative-note-sheet.json"];
const sheets = Object.fromEntries(sheetFiles.map((f) => { const s = JSON.parse(readFileSync(join(root, "lib/note-agent", f), "utf8")); return [s.id, s]; }));

// What the surgeon types for each question. A slot not listed gets a sentence made of the slot's own words.
const REPLY = {
  surgeon: "Dr Test Surgeon", assistant: "Dr Test Assistant", anaesthetist: "Dr Test Anaesthetist",
  blood_loss: "Blood loss 300 mL.", blood_given: "No blood given.", operation_times: "It started at 10:00 and ended at 12:00.",
  counts: "Counts correct.", complications: "None.", drains: "No drain.", drain: "No drain.", packing_drain: "No drain.", specimens: "No specimen sent.", implants: "No implant.", implant: "No implant.",
  steps: "The incision was made, the lesion was dissected and the wound was closed in layers.",
  postop_plan: "Post-operative plan: analgesia and review in the ward.", postop_diagnosis: "Post-operative diagnosis same as before.",
  anaesthesia: "General anaesthesia with an oral tube.", anaesthesia_airway: "General anaesthesia with an oral tube.",
};
const own = (sheetId, slotId) => {
  const slot = sheets[sheetId]?.slots.find((s) => s.id === slotId);
  const terms = (slot?.listen ?? []).slice(0, 2);
  return terms.length ? `The ${terms.join(" and ")} was as planned and nothing unusual.` : "Done as planned.";
};

/** One typed session to the end. Returns what was asked and the final note. */
async function session(caseId, tag, overlay = false) {
  const base = { sessionId: `surgeon-${tag}`, caseId, surgeon: true, mode: "type", ...(overlay ? { overlay: true } : {}) };
  const opened = await post({ ...base, action: "open" });
  assert.equal(opened.status, 200, JSON.stringify(opened.json));
  const held = new Set(opened.json.state.lines.filter((l) => l.slot !== "packing_drain" || /drain/i.test(l.text)).map((l) => l.slot));
  const asked = [];
  let reply = opened.json;
  let guard = 0;
  while (reply.state.pendingQuestionSlot && guard++ < 60) {
    const slot = reply.state.pendingQuestionSlot;
    assert.ok(!held.has(slot), `${caseId}: asked for ${slot}, which the note already held when it opened`);
    asked.push(slot);
    const text = REPLY[slot] ?? own(reply.state.sheetId, slot);
    const res = await post({ ...base, text });
    assert.equal(res.status, 200, `${slot}: ${JSON.stringify(res.json)}`);
    assert.notEqual(res.json.state.pendingQuestionSlot, slot, `${caseId}: the reply to ${slot} was not taken as the answer (${text})`);
    reply = res.json;
  }
  assert.ok(guard < 60, `${caseId}: the questions did not end`);
  return { opened: opened.json, asked, last: reply };
}

await boot("a");
for (const id of IDS) {
  await check(`${id}: the first line names the patient and the operation as facts; no confirmation is asked`, async () => {
    const meta = metaOf(id);
    const opened = (await post({ sessionId: `surgeon-first-${id}`, caseId: id, surgeon: true, mode: "type", action: "open" })).json;
    assert.ok(opened.opening.includes(meta.patient), "patient");
    const operation = meta.record?.ot_note?.procedure ?? meta.record?.procedure_from_note ?? meta.procedure;
    assert.ok(opened.opening.includes(operation.replace(/[.!?]+$/, "")), `operation: ${opened.opening}`);
    assert.ok(!/\b(?:is this|confirm|correct\?|right\?)/i.test(`${opened.opening} ${opened.say ?? ""}`));
    assert.ok(opened.say && !/patient|booking|confirm/i.test(opened.say), `first question: ${opened.say}`);
  });

  await check(`${id}: a typed session reaches a complete note and never asks for a field the record holds`, async () => {
    const meta = metaOf(id);
    const { opened, asked, last } = await session(id, `typed-${id}`);
    const record = meta.record ?? {};
    const has = (slot) => opened.state.lines.some((l) => l.slot === slot);
    // fields the record holds: blood loss and red cells (meta.record), drain, a named surgeon
    if (record.ebl_ml != null) assert.ok(!asked.includes("blood_loss"), "blood loss is in the record");
    if (record.rbc_units != null) assert.ok(!asked.some((s) => s === "blood_given" || s === "transfusion"), "red cells are in the record");
    if (record.drain) assert.ok(!asked.some((s) => ["drains", "drain", "packing_drain"].includes(s)), "the drain is in the record");
    if (meta.team?.some((m) => /^surgeon$/i.test(m.role) && m.name)) assert.ok(!asked.includes("surgeon"), "the surgeon is named in the record");
    // R52: the assistant, the pre-operative diagnosis, and "no blood given" are answers the record holds.
    if (record.ot_note?.assistants) assert.ok(!asked.includes("assistant"), "the assistant is in the OT note");
    if (record.ot_note?.anaesthetist) assert.ok(!asked.includes("anaesthetist"), "the anaesthetist is in the OT note");
    if (record.pac?.diagnosis) assert.ok(!asked.some((s) => ["pre_op_diagnosis", "indication_side", "indication_wound", "diagnosis"].includes(s)), "the pre-operative diagnosis is in the PAC");
    if (record.ot_note?.blood_given === false) assert.ok(!asked.some((s) => s === "blood_given" || s === "transfusion"), "the OT note says no blood was given: false is an answer");
    if (record.ebl_ml == null && meta.ebl == null) assert.ok(asked.includes("blood_loss"), "blood loss is asked when nothing holds it");
    assert.ok(has("procedure_performed"), "the operation is in the note from the start");
    // finish: every field has a value
    const done = await post({ sessionId: `surgeon-typed-${id}`, caseId: id, surgeon: true, mode: "type", action: "finish" });
    assert.equal(done.status, 200, JSON.stringify(done.json));
    assert.ok(done.json.state.signed, "saved");
    const open = done.json.fields.filter((f) => f.status !== "note");
    assert.deepEqual(open, [], `fields without a value: ${JSON.stringify(open)}`);
    const fresh = await get(id, `surgeon-typed-${id}`);
    assert.ok(fresh.state.signed && fresh.saved, "the saved note reads back");
    assert.ok(last.state.lines.length > 0);
  });
}

await boot("b");
await check("fixture overlay (the /dev route only): record fields from the overlay are not asked; without the flag they are", async () => {
  const id = "ot3-20261111-case1";
  const withOverlay = await session(id, "overlay", true);
  const without = await session("x7TDbyB4H9FOgRwUZDWl", "no-overlay", false);
  for (const slot of ["surgeon", "findings", "specimens"]) {
    assert.ok(!withOverlay.asked.includes(slot), `${slot} asked despite the overlay`);
  }
  assert.ok(without.asked.includes("surgeon"), `no overlay, so the surgeon is asked: ${without.asked}`);
  assert.ok(withOverlay.opened.opening.includes("Test Patient"));
});

await boot("c");
await check("the overlay is refused on a production server unless the check turns it on (route code)", async () => {
  const page = readFileSync(join(root, "src/app/dev/surgeon-note/page.tsx"), "utf8");
  assert.ok(/NODE_ENV !== "production" \|\| process\.env\.ORBOX_SURGEON_DEV/.test(page));
});

await check("saving Blood loss 900 mL by typing is a Blood loss line the tile and block read (as R28 expects)", async () => {
  const id = "ot3-20261111-case1";
  const base = { sessionId: "surgeon-r28", caseId: id, surgeon: true, mode: "type" };
  const res = await post({ ...base, text: "Blood loss 900 mL." });
  assert.equal(res.status, 200);
  const lines = res.json.state.lines.filter((l) => l.slot === "blood_loss");
  assert.ok(lines.some((l) => /900 mL/.test(l.text)), JSON.stringify(lines));
  const saved = await post({ ...base, action: "finish" });
  assert.ok(saved.json.state.signed);
  const plain = await (await fetch(`${url}/api/note-agent?caseId=${id}&sessionId=surgeon-r28`)).json();
  assert.ok(plain.state.lines.some((l) => l.slot === "blood_loss" && /900 mL/.test(l.text)), "the plain reader sees the same line");
});

await check("voice requests are unchanged: the same call without surgeon mode gives the plain sheet and the plain first question", async () => {
  const id = "ot3-20261111-case2";
  const res = await post({ sessionId: "plain-voice", caseId: id, action: "ask" });
  assert.equal(res.status, 200);
  assert.equal(res.json.opening, undefined);
  assert.equal(res.json.fields, undefined);
});

await boot("d");
await check("browser: /dev/surgeon-note shows the first line, types an answer, switches to voice and back, keeps the session", async () => {
  const browser = await launch();
  try {
    for (const id of IDS) {
      const page = await browser.newPage({ viewport: { width: 1180, height: 820 } });
      await page.goto(`${url}/dev/surgeon-note?case=${id}&mode=type`, { waitUntil: "networkidle" });
      await page.locator("[data-turn=agent]").first().waitFor();
      const first = await page.locator("[data-turn=agent]").first().innerText();
      const meta = metaOf(id);
      assert.ok(first.includes("Test Patient") || first.includes(meta.patient), first);
      assert.equal(await page.locator("[data-surgeon-note]").getAttribute("data-mode"), "type");
      assert.equal(await page.getByRole("button", { name: /Talk operative note/ }).count(), 0, "no microphone in typing");
      const before = await page.locator("[data-turn]").count();
      await page.locator("#note-pause").fill("Dr Test Surgeon");
      await page.locator("#note-pause").press("Enter").catch(() => undefined);
      await page.getByRole("button", { name: "Commit pause" }).click().catch(() => undefined);
      await page.waitForTimeout(800);
      assert.ok((await page.locator("[data-turn]").count()) >= before, "turns stay");
      await page.locator("[data-mode-switch=voice]").click();
      assert.ok(await page.getByRole("button", { name: /Talk operative note/ }).count() === 1, "voice has its button");
      const turnsInVoice = await page.locator("[data-turn]").count();
      await page.locator("[data-mode-switch=type]").click();
      assert.equal(await page.locator("[data-turn]").count(), turnsInVoice, "the conversation is the same after switching");
      await page.screenshot({ path: join(shots, `surgeon-${id}.png`) });
      await page.close();
    }
  } finally { await browser.close(); }
});

// ---- fix4: R69 opening saves nothing, R70 the reply is the answer, asked at most twice, film proposals --------------------------------------------------------
await boot("e");
await check("R69: opening the Surgeon note saves nothing the other surfaces read; a typed line does", async () => {
  const id = "ot3-20261111-case2";
  const base = { sessionId: "surgeon-r69", caseId: id, surgeon: true, mode: "type" };
  await post({ ...base, action: "open" });
  const plain = await (await fetch(`${url}/api/note-agent?caseId=${id}&sessionId=risk-block`)).json();
  assert.equal(plain.saved, false, "opening saved a note");
  await post({ ...base, text: "Blood loss 300 mL." });
  const after = await (await fetch(`${url}/api/note-agent?caseId=${id}&sessionId=risk-block`)).json();
  assert.equal(after.saved, true, "a typed line is a saved line");
});

/** One typed session: every question gets `said[slot]` or a plain sentence. Returns each turn: the slot, the reply, what the agent said next, and the line stored. */
async function convo(id, sessionId, said) {
  const base = { sessionId, caseId: id, surgeon: true, mode: "type" };
  let reply = (await post({ ...base, action: "open" })).json;
  const turns = [];
  for (let guard = 0; reply.state.pendingQuestionSlot && guard < 60; guard += 1) {
    const slot = reply.state.pendingQuestionSlot;
    const text = said[slot] ?? "Nothing special here";
    const res = await post({ ...base, text });
    turns.push({ slot, text, say: res.json.say, pending: res.json.state.pendingQuestionSlot, line: res.json.state.lines.find((l) => l.slot === slot)?.text ?? null });
    reply = res.json;
  }
  return { turns, lines: reply.state.lines };
}
await check("R70: the reply is the answer to the field, in the surgeon's words: 'same as pre-op' copies the diagnosis, '400 millilitres' is 400 mL, a plain finding is the finding", async () => {
  const id = "ot3-20261111-case1";
  const base = { sessionId: "surgeon-r70", caseId: id, surgeon: true, mode: "type" };
  let reply = (await post({ ...base, action: "open" })).json;
  const said = { postop_diagnosis: "same as pre-op", blood_loss: "about 400 millilitres", findings: "A small polyp on the left side", steps: "Cut it out and closed", anaesthesia: "GA with a tube" };
  const seen = [];
  for (let guard = 0; reply.state.pendingQuestionSlot && guard < 40; guard += 1) {
    const slot = reply.state.pendingQuestionSlot;
    seen.push(slot);
    const text = said[slot] ?? "Nothing special here";
    const res = await post({ ...base, text });
    assert.equal(res.status, 200);
    assert.notEqual(res.json.state.pendingQuestionSlot, slot, `${slot}: the reply "${text}" was not taken as the answer`);
    const line = res.json.state.lines.find((l) => l.slot === slot);
    assert.ok(line, `${slot}: no line`);
    if (slot === "blood_loss") assert.ok(/400 mL/.test(line.text), `blood loss line: ${line.text}`);
    if (slot === "postop_diagnosis") assert.ok(!/same as/i.test(line.text) && line.text.length > 4, `post-operative diagnosis line: ${line.text}`);
    if (slot === "findings") assert.ok(/polyp/i.test(line.text), `findings line: ${line.text}`);
    reply = res.json;
  }
  assert.ok(seen.length > 0, "the agent asked nothing on a case with gaps");
  assert.ok(Object.keys(said).filter((slot) => seen.includes(slot)).length >= 2, `too few of the planned plain replies were used (asked: ${seen.join(",")})`);
});
await check("R70: where the film shows the thing asked (a plate with screws) it is a proposal with its film time; the agent does not ask for it", async () => {
  const id = "open-maxfac-hyled";
  const opened = (await post({ sessionId: "surgeon-r70-film", caseId: id, surgeon: true, mode: "type", action: "open" })).json;
  const field = opened.fields.find((f) => f.id === "implants");
  assert.ok(field, "no implants field");
  assert.equal(field.status, "proposal", `implants field is ${field.status}`);
  const asked = [];
  let reply = opened;
  for (let guard = 0; reply.state.pendingQuestionSlot && guard < 40; guard += 1) { asked.push(reply.state.pendingQuestionSlot); reply = (await post({ sessionId: "surgeon-r70-film", caseId: id, surgeon: true, mode: "type", text: "Nothing special here" })).json; }
  assert.ok(!asked.some((slot) => /implant/i.test(slot)), `the agent asked about implants: ${asked}`);
});

// A model route that cannot read: replies are judged by the rules, a reply that is not an answer is asked once more, the second reply is stored as given.
const mute = createServer((req, res) => { req.resume(); req.on("end", () => { res.statusCode = 503; res.end("{}"); }); });
await new Promise((resolve) => mute.listen(0, "127.0.0.1", resolve));
await boot("f", { NOTE_ANSWER_MODEL_OFF: "", LLM_POOL_URL: `http://127.0.0.1:${mute.address().port}/v1`, LLM_POOL_TOKEN: "x", NOTE_ANSWER_CLASSIFIER: "rules" });
await check("R70: a question is asked at most twice; the second reply is stored as given and the agent moves on", async () => {
  const id = "ot3-20261111-case1";
  const base = { sessionId: "surgeon-r70-twice", caseId: id, surgeon: true, mode: "type" };
  const opened = (await post({ ...base, action: "open" })).json;
  const slot = opened.state.pendingQuestionSlot;
  assert.ok(slot, "no first question");
  const vague = "hmm it was the usual sort of thing here I think";
  const first = (await post({ ...base, text: vague })).json;
  let times = 1;
  if (first.state.pendingQuestionSlot === slot) {
    times += 1;
    assert.equal(first.say, opened.say, "the second asking is the same question");
    const second = (await post({ ...base, text: vague })).json;
    assert.notEqual(second.state.pendingQuestionSlot, slot, "the question was asked a third time");
    assert.ok(second.state.lines.some((l) => l.slot === slot && l.text.toLowerCase().includes("usual sort")), "the second reply is not stored as given");
  }
  assert.ok(times <= 2);
});
await check("R80: the first plain reply to the post-operative diagnosis and to a quantity is taken; no question is asked twice for a reply that holds content", async () => {
  for (const id of ["ot3-20261111-case2", "x7TDbyB4H9FOgRwUZDWl"]) {
    const { turns } = await convo(id, `surgeon-r80-${id}`, { postop_diagnosis: "Left frontal tumour, same as the first one", blood_loss: "about 400 millilitres" });
    for (const slot of ["postop_diagnosis", "blood_loss"]) {
      const turn = turns.find((t) => t.slot === slot);
      if (turn) { assert.notEqual(turn.pending, slot, `${id}: ${slot} was asked a second time`); assert.ok(turn.line, `${id}: ${slot} stored nothing`); }
    }
    const loss = turns.find((t) => t.slot === "blood_loss");
    if (loss) assert.ok(/400 mL/.test(loss.line), `${id}: blood loss line "${loss.line}"`);
  }
});
mute.close();

// R79 on a fresh store: a saved note stays saved, so the case with no diagnosis in the record is used once, by the words check.
await boot("g");
await check("R79: 'same as before we started' copies the pre-operative diagnosis only when one is held, never the operation; else the agent asks once 'State the diagnosis.' and stores the words given", async () => {
  for (const id of IDS.filter((x) => x !== "ot3-20261111-case1")) {
    const meta = metaOf(id);
    const held = meta.record?.pac?.diagnosis ?? null;
    const operation = String(meta.record?.ot_note?.procedure ?? meta.procedure ?? "").toLowerCase().replace(/\s+/g, " ").trim();
    const { turns, lines } = await convo(id, `surgeon-r79-${id}`, { postop_diagnosis: "same as before we started", pre_op_diagnosis: "none", indication_side: "none", indication_wound: "none", diagnosis: "none" });
    for (const line of lines) assert.ok(!/\bsame as\b/i.test(line.text), `${id}: "${line.slot}" stored "${line.text}"`);
    const turn = turns.find((t) => t.slot === "postop_diagnosis");
    if (!turn) continue;
    if (held) assert.ok(turn.line && turn.line.toLowerCase().includes(String(held).toLowerCase().split(/\s+/)[0]), `${id}: post-operative diagnosis is "${turn.line}", not the held diagnosis`);
    else {
      assert.equal(turn.say, "State the diagnosis.", `${id}: the agent said "${turn.say}"`);
      assert.equal(turn.pending, "postop_diagnosis", `${id}: the question did not wait`);
      assert.equal(turn.line, null, `${id}: stored "${turn.line}"`);
    }
    if (operation && turn.line) assert.ok(!turn.line.toLowerCase().replace(/\s+/g, " ").includes(operation), `${id}: the operation name was stored as the diagnosis`);
  }
});
await check("R79: with no diagnosis held, the words given after 'State the diagnosis.' are stored", async () => {
  const id = "ot3-20261111-case1";
  const base = { sessionId: "surgeon-r79-words", caseId: id, surgeon: true, mode: "type" };
  let reply = (await post({ ...base, action: "open" })).json;
  for (let guard = 0; reply.state.pendingQuestionSlot && reply.state.pendingQuestionSlot !== "postop_diagnosis" && guard < 60; guard += 1) reply = (await post({ ...base, text: /diagnosis|indication/.test(reply.state.pendingQuestionSlot) ? "None." : "Nothing special here" })).json;
  assert.equal(reply.state.pendingQuestionSlot, "postop_diagnosis", "the agent never asked for the post-operative diagnosis");
  const first = (await post({ ...base, text: "Same as pre-op" })).json;
  assert.equal(first.say, "State the diagnosis.");
  assert.ok(!first.state.lines.some((l) => l.slot === "postop_diagnosis"), "the pointer was stored");
  const second = (await post({ ...base, text: "Chronic sinusitis with a deviated septum" })).json;
  assert.ok(second.state.lines.some((l) => l.slot === "postop_diagnosis" && /sinusitis/i.test(l.text)), "the words given were not stored");
  assert.notEqual(second.state.pendingQuestionSlot, "postop_diagnosis");
});
// ---- fix6: R88 a bare "same" is the pointer; R89 monitor alarms never fill Complications ----------------------------------------------------------------------
const POINTER_WORDS = ["same", "same thing", "the same", "no change", "unchanged", "as before", "ditto"];
const isPointer = (text) => POINTER_WORDS.some((w) => text.toLowerCase().replace(/[.!\s]+$/g, "").trim() === w) || /\bsame as\b/i.test(text);
for (const [tag, words] of [["h", ["same", "ditto", "no change", "unchanged"]], ["i", ["same thing", "as before", "the same", "Same."]]]) {
  await boot(tag);
  await check(`R88: a bare "${words.join('", "')}" for the post-operative diagnosis is the pointer: the held diagnosis is copied, else "State the diagnosis." once; the pointer words are never stored`, async () => {
    for (const [index, id] of IDS.entries()) {
      const meta = metaOf(id);
      const held = meta.record?.pac?.diagnosis ?? null;
      const { turns, lines } = await convo(id, `surgeon-r88-${tag}-${id}`, { postop_diagnosis: words[index], pre_op_diagnosis: "none", indication_side: "none", indication_wound: "none", diagnosis: "none" });
      for (const line of lines) assert.ok(!isPointer(line.text) && !/\bditto\b/i.test(line.text), `${id}: "${line.slot}" stored "${line.text}"`);
      const turn = turns.find((t) => t.slot === "postop_diagnosis");
      if (!turn) continue;
      if (held) assert.ok(turn.line && turn.line.toLowerCase().includes(String(held).toLowerCase().split(/\s+/)[0]), `${id}: "${words[index]}" gave "${turn.line}", not the held diagnosis`);
      else {
        assert.equal(turn.say, "State the diagnosis.", `${id}: "${words[index]}": the agent said "${turn.say}"`);
        assert.equal(turn.line, null, `${id}: stored "${turn.line}"`);
      }
    }
  });
}
await boot("j");
await check("R89: on all four cases a finished and signed note holds no alarm line; Complications is asked, \"none\" is an answer, and nothing fills it unasked", async () => {
  for (const id of IDS) {
    const base = { sessionId: `surgeon-r89-${id}`, caseId: id, surgeon: true, mode: "type" };
    const opened = (await post({ ...base, action: "open" })).json;
    assert.ok(!opened.state.lines.some((l) => l.slot === "complications"), `${id}: Complications was filled at open: ${JSON.stringify(opened.state.lines.find((l) => l.slot === "complications"))} ${JSON.stringify(opened.state.pendingQuestionSlot)}`);
    const done = (await post({ ...base, action: "finish" })).json;
    assert.ok(done.state.signed, `${id}: not signed`);
    const alarms = done.state.lines.filter((l) => /\balarms?\b/i.test(l.text) || l.source === "monitor");
    assert.equal(alarms.length, 0, `${id}: ${alarms.length} alarm lines in the signed note`);
    assert.ok(!done.state.lines.some((l) => l.slot === "complications"), `${id}: finish filled Complications`);
    const meta = metaOf(id);
    const field = opened.fields.find((f) => f.id === "complications");
    if (meta.record?.ot_note?.complications) assert.equal(field.status, "proposal", `${id}: the OT note's complications are a proposal`);
  }
});
await boot("k");
await check("R89: the question is 'Any complication?' and the reply 'none' is stored as the answer", async () => {
  const id = "ot3-20261111-case2";
  const { turns } = await convo(id, "surgeon-r89-ask", { complications: "none" });
  const turn = turns.find((t) => t.slot === "complications");
  assert.ok(turn, "Complications was never asked");
  const before = turns[turns.indexOf(turn) - 1];
  if (before) assert.equal(before.say, "Any complication?", `asked: ${before.say}`);
  assert.ok(/none/i.test(turn.line ?? ""), `stored "${turn.line}"`);
});
await check("R93: a signed note shows the plain fact line \"Signed HH:MM\" with the surgeon's name, no chip; the title names no camera maker", async () => {
  const id = "open-maxfac-hyled";
  const base = { sessionId: "surgeon-r93", caseId: id, surgeon: true, mode: "type" };
  await post({ ...base, action: "open" });
  const done = (await post({ ...base, action: "finish" })).json;
  assert.ok(done.state.signed && /^\d\d:\d\d$/.test(done.state.signedClock ?? ""), `signedClock: ${done.state.signedClock}`);
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 820 } });
    await page.goto(`${url}/dev/surgeon-note?case=${id}&mode=type`, { waitUntil: "networkidle" });
    const line = (await page.locator("[data-signed]").first().innerText()).trim();
    assert.match(line, /^Signed \d\d:\d\d(?:, .+)?$/, `signed line: ${line}`);
    assert.equal(await page.locator("[data-note-agent] .bg-emerald-100").count(), 0, "a signed chip shows");
    const title = await page.locator("[data-note-agent]").first().innerText();
    assert.ok(!/Mindray|HyLED/i.test(title), "the Surgeon note title names a camera maker");
  } finally { await browser.close(); }
});

// ---- fix7: one guard for every field of the note ---------------------------------------------------------------------------------------------------
const POINTER = ["same", "same thing", "the same", "no change", "unchanged", "as before", "ditto", "as usual", "like before"];
const ACCEPT = ["yes", "yeah", "ok", "okay", "correct", "right", "accept", "accept that", "that one", "take it", "fine", "confirmed"];
const FILLER = ["hmm", "uh", "um"];
const NONE = ["no", "none", "nil", "nothing", "not used", "skip"];
const GUARD_WORDS = new Set([...POINTER, ...ACCEPT, ...FILLER].map((w) => w.toLowerCase()));
const NONE_WORDS = new Set(NONE);
// Slots whose field cannot be none: operation, diagnosis, anaesthesia type, findings, steps.
const NO_NONE_SLOT = /^(?:procedure_performed|anaesthesia|anaesthesia_airway|pre_op_diagnosis|indication_side|indication_wound|diagnosis|postop_diagnosis|findings|exploration|steps)$/;
const plain = (text) => text.toLowerCase().replace(/[^a-z0-9' ]+/g, " ").replace(/\s+/g, " ").trim();
/** Every question of one case answered with the one word, as typed or as voice. Returns the lines that came from the replies (source "none") and the asks. */
async function guardSession(id, tag, word, mode, onlySlots, send = post) {
  const post = send;
  const base = { sessionId: `surgeon-g7-${tag}`, caseId: id, surgeon: true, mode };
  let reply = (await post({ ...base, action: "open" })).json;
  const asks = [];
  for (let step = 0; reply.state.pendingQuestionSlot && step < 120; step += 1) {
    const slot = reply.state.pendingQuestionSlot;
    const text = !onlySlots || onlySlots.includes(slot) ? word : "Nothing special here";
    const res = await post({ ...base, text });
    assert.equal(res.status, 200, `${id} "${word}" ${slot}: ${JSON.stringify(res.json)}`);
    asks.push({ slot, say: res.json.say });
    reply = res.json;
  }
  return { asks, lines: reply.state.lines, pending: reply.state.pendingQuestionSlot };
}
function badLines(lines, word) {
  const out = [];
  for (const line of lines) {
    if (line.source !== "none") continue;
    const text = plain(line.text);
    if (GUARD_WORDS.has(text)) out.push(`${line.slot}: "${line.text}"`);
    else if (text === plain(word) && !NONE_WORDS.has(plain(word))) out.push(`${line.slot}: "${line.text}"`);
    else if (NONE_WORDS.has(plain(word)) && NO_NONE_SLOT.test(line.slot) && /^(?:[a-z][a-z -]*: )?(?:none|nil|nothing|skip|not used)$/.test(text)) out.push(`${line.slot} (cannot be none): "${line.text}"`);
    else if (NONE_WORDS.has(text)) out.push(`${line.slot}: "${line.text}"`);
  }
  return out;
}
/** Servers of their own (a note belongs to the case, so each word needs a fresh store): up to `width` at a time, each running `job(call, tag)`. */
const extraServers = new Set();
async function withServers(tags, width, extra, job) {
  const out = [];
  let next = 0;
  const lane = async () => {
    while (next < tags.length) {
      const tag = tags[next++];
      port += 1;
      const my = port;
      const child = spawn("npx", ["next", "start", "-p", String(my), "-H", "127.0.0.1"], { cwd: root, detached: true, stdio: "ignore", env: { ...process.env, ORBOX_PRIVATE_CASES_DIR: priv, ORBOX_NOTE_STORE_DIR: join(work, `store-m-${my}`), ORBOX_SURGEON_DEV: "1", NOTE_ANSWER_MODEL_OFF: "1", JEV_API_KEY: "", ...extra } });
      extraServers.add(child);
      const at = `http://127.0.0.1:${my}`;
      try {
        for (let i = 0; i < 120; i += 1) {
          try { if ((await fetch(`${at}/api/cases/${IDS[0]}`)).ok) break; } catch { /* not up yet */ }
          await new Promise((r) => setTimeout(r, 500));
        }
        const call = async (body) => {
          const res = await fetch(`${at}/api/note-agent`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
          return { status: res.status, json: await res.json() };
        };
        out.push(...(await job(call, tag)));
      } finally {
        try { process.kill(-child.pid); } catch { /* gone */ }
        extraServers.delete(child);
      }
    }
  };
  await Promise.all(Array.from({ length: width }, lane));
  return out;
}
process.on("exit", () => { for (const child of extraServers) { try { process.kill(-child.pid); } catch { /* gone */ } } });
await boot("g1");
await check("G-3: \"yes\" and \"accept that\" for Complications take the Hospital OT note line with its source; the question reads the line out", async () => {
  // A note belongs to the case, so each case takes one session here: the words and the mode alternate.
  const plan = [["yes", "type"], ["accept that", "voice"], ["yes", "voice"], ["accept that", "type"]];
  let seen = 0;
  for (const [at, id] of IDS.entries()) {
    const [word, mode] = plan[at];
    const base = { sessionId: `surgeon-g3-${id}`, caseId: id, surgeon: true, mode };
    let reply = (await post({ ...base, action: "open" })).json;
    for (let step = 0; reply.state.pendingQuestionSlot && reply.state.pendingQuestionSlot !== "complications" && step < 60; step += 1) reply = (await post({ ...base, text: "Nothing special here" })).json;
    if (reply.state.pendingQuestionSlot !== "complications") continue;
    const asked = (await post({ ...base, action: "ask" })).json.say;
    if (!/^The Hospital OT note says: /.test(asked ?? "")) { assert.equal(asked, "Any complication?"); continue; }
    assert.match(asked, /^The Hospital OT note says: .+ Accept it, or state the complication\.$/, `the question: ${asked}`);
    const held = asked.replace(/^The Hospital OT note says: /, "").replace(/ Accept it, or state the complication\.$/, "");
    const res = await post({ ...base, text: word });
    const line = res.json.state.lines.find((l) => l.slot === "complications");
    assert.ok(line && line.source === "ot_note" && plain(line.text).includes(plain(held).slice(0, 12)), `${id} "${word}" ${mode}: stored ${JSON.stringify(line)}`);
    seen += 1;
  }
  assert.ok(seen > 0, "no case holds a Hospital OT note complication");
});
await boot("g1b");
await check("G-1 G-4 G-5: every field x every pointer, acceptance, filler and none word x 4 cases x typed and voice, model off: 0 guard words stored, each empty field asked twice at most", async () => {
  const words = [...POINTER, ...ACCEPT, ...FILLER, ...NONE];
  const combos = ["type", "voice"].flatMap((mode) => words.map((word) => `${mode}|${word}`));
  let sessions = 0;
  const found = await withServers(combos, 6, {}, async (call, tag) => {
    const [mode, word] = tag.split("|");
    const out = [];
    for (const id of IDS) {
      const { asks, lines, pending } = await guardSession(id, `${mode}-${id}-${word.replace(/\W/g, "_")}`, word, mode, null, call);
      sessions += 1;
      for (const bad of badLines(lines, word)) out.push(`${mode} ${id} "${word}" ${bad}`);
      if (pending) out.push(`${mode} ${id} "${word}": a question is still waiting`);
      const perSlot = {};
      for (const a of asks) perSlot[a.slot] = (perSlot[a.slot] ?? 0) + 1;
      for (const [slot, count] of Object.entries(perSlot)) if (count > 2) out.push(`${mode} ${id} "${word}" ${slot} asked ${count} times`);
      if (!asks.length) out.push(`${mode} ${id} "${word}": nothing was asked`);
    }
    return out;
  });
  assert.equal(found.length, 0, `${found.length} stored or repeated in ${sessions} sessions:\n     ${found.slice(0, 8).join("\n     ")}`);
  console.log(`     ${sessions} sessions (${words.length} words x 4 cases x typed and voice)`);
});
await check("G-2: a pointer for the type of anaesthesia copies the PAC plan when one is held, else asks \"State the type of anaesthesia.\" once; same for the operation and the booking", async () => {
  for (const id of IDS) {
    const meta = metaOf(id);
    const plan = meta.record?.pac?.anaesthesia_plan ?? null;
    const { asks, lines } = await guardSession(id, `g2-${id}`, "same", "type", ["anaesthesia", "anaesthesia_airway", "procedure_performed"]);
    const turn = asks.find((a) => a.slot === "anaesthesia" || a.slot === "anaesthesia_airway");
    if (!turn) continue;
    const stored = lines.find((l) => (l.slot === "anaesthesia" || l.slot === "anaesthesia_airway") && l.source === "none");
    if (plan) assert.ok(stored && stored.text.toLowerCase().includes(String(plan).toLowerCase().slice(0, 6)), `${id}: the plan "${plan}" gave "${stored?.text}"`);
    else {
      assert.equal(asks.find((a) => a.slot === turn.slot).say, "State the type of anaesthesia.", `${id}: said ${turn.say}`);
      assert.ok(!stored, `${id}: stored "${stored?.text}"`);
    }
  }
});
await check("G-5: the finish step names the fields left empty in one line", async () => {
  await withServers(["g5"], 1, {}, async (call) => {
    const id = IDS[0];
    await guardSession(id, "g5", "hmm", "type", null, call);
    const done = (await call({ sessionId: "surgeon-g7-g5", caseId: id, surgeon: true, mode: "type", action: "finish" })).json;
    assert.ok(done.state.signed);
    assert.match(done.emptyLine ?? "", /^Left empty: .+\.$/, `line: ${done.emptyLine}`);
    return [];
  });
});
await boot("g2");
await check("G-1 edit: an edit that sets a sentence to a reply word is refused", async () => {
  const id = IDS[3];
  const base = { sessionId: "surgeon-g7-edit", caseId: id, surgeon: true, mode: "type" };
  const opened = (await post({ ...base, action: "open" })).json;
  const line = opened.state.lines.find((l) => l.id);
  if (!line) return;
  const res = await post({ ...base, action: "edit", lineId: line.id, text: "same", expectedText: line.text });
  assert.equal(res.status, 400, JSON.stringify(res.json));
});
if (process.env.LLM_POOL_URL && (process.env.LLM_POOL_TOKEN || process.env.LLM_POOL_TOKEN_FILE)) {
  await check("G-6: model on, a sample of 3 fields x 6 words x 4 cases: 0 guard words stored", async () => {
    const words = ["same", "as usual", "yes", "okay", "hmm", "none"];
    const slots = ["anaesthesia", "complications", "postop_diagnosis"];
    const found = await withServers(words, 3, { NOTE_ANSWER_MODEL_OFF: "", NOTE_ANSWER_CLASSIFIER: "rules" }, async (call, word) => {
      const out = [];
      for (const id of IDS) {
        const { lines } = await guardSession(id, `model-${id}-${word.replace(/\W/g, "_")}`, word, "type", slots, call);
        for (const bad of badLines(lines, word)) out.push(`${id} "${word}" ${bad}`);
      }
      return out;
    });
    assert.equal(found.length, 0, `${found.length} stored:\n     ${found.slice(0, 8).join("\n     ")}`);
  });
} else console.log("skip G-6 (no LLM_POOL_URL and token file in the environment)");

// ---- X1: an aborted request leaves no uncaught exception in the server output ------------------------------------------------------------------------
await check("X1: 40 media requests closed after the first bytes (whole file and range) leave no uncaught exception in the server output", async () => {
  const log = join(work, "x1.log");
  const { openSync } = await import("node:fs");
  const fd = openSync(log, "w");
  port += 1;
  const at = `http://127.0.0.1:${port}`;
  const child = spawn("npx", ["next", "start", "-p", String(port), "-H", "127.0.0.1"], { cwd: root, detached: true, stdio: ["ignore", fd, fd], env: { ...process.env, ORBOX_PRIVATE_CASES_DIR: priv, ORBOX_NOTE_STORE_DIR: join(work, "store-x1"), JEV_API_KEY: "" } });
  try {
    for (let i = 0; i < 120; i += 1) {
      try { if ((await fetch(`${at}/api/cases/${IDS[1]}`)).ok) break; } catch { /* not up yet */ }
      await new Promise((r) => setTimeout(r, 500));
    }
    const files = readdirSync(join(casesDir, IDS[1], "media/field")).filter((name) => name.endsWith(".mp4"));
    assert.ok(files.length > 0, "no field clip to stream");
    let got = 0;
    for (let n = 0; n < 40; n += 1) {
      const controller = new AbortController();
      const res = await fetch(`${at}/api/cases/${IDS[1]}/media/field/${files[n % files.length]}`, { signal: controller.signal, headers: n % 2 ? { range: `bytes=${n * 1000}-` } : {} });
      assert.ok(res.status === 200 || res.status === 206, `status ${res.status}`);
      const reader = res.body.getReader();
      const first = await reader.read();
      if (first.value?.length) got += 1;
      // The client closes while the server still has the file to send.
      controller.abort();
      await reader.read().catch(() => undefined);
    }
    assert.equal(got, 40, "a request got no bytes");
    await new Promise((r) => setTimeout(r, 1500));
    // The full file still streams after the aborts.
    const whole = await fetch(`${at}/api/cases/${IDS[1]}/media/field/${files[0]}`);
    assert.equal((await whole.arrayBuffer()).byteLength, Number(whole.headers.get("content-length")), "the whole file is not complete");
  } finally {
    try { process.kill(-child.pid); } catch { /* gone */ }
  }
  await new Promise((r) => setTimeout(r, 500));
  const output = readFileSync(log, "utf8");
  assert.ok(!/uncaughtException|Invalid state|already closed|unhandledRejection/i.test(output), `server output: ${output.split("\n").filter((l) => /uncaught|Invalid state|closed|unhandled/i.test(l)).slice(0, 3).join(" | ")}`);
});

stop();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
