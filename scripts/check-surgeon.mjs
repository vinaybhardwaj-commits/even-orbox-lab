#!/usr/bin/env node
// Surgeon note checks against a production build (next build --webpack first).
// Starts its own `next start` with the four demo cases linked into a temporary private-cases folder.
// A scripted typed session on each case must reach a complete note without asking for a field the record holds.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, openSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { launch } from "./ui-text.mjs";

const root = process.cwd();
// Every server gets its own free port (asked from the system, no fixed default): an old server still shutting down can never answer for the next one.
const freePort = () => new Promise((resolve) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); });
let port = await freePort();
let url = `http://127.0.0.1:${port}`;
const casesDir = process.env.SURGEON_CASES ?? join(homedir(), "eta-data/orbox-staging/demo-three/cases");
const IDS = ["x7TDbyB4H9FOgRwUZDWl", "open-maxfac-hyled", "ot3-20261111-case1", "ot3-20261111-case2"];
const work = mkdtempSync(join(tmpdir(), "orbox-surgeon-"));
const priv = join(work, "private");
mkdirSync(priv);
for (const id of IDS) symlinkSync(join(casesDir, id), join(priv, id));
const shots = join(root, ".bc/shots");
mkdirSync(shots, { recursive: true });

// The model. Most checks run against a stub of the pool route that answers by the bench's own classes (anything not in the bench is an "answer"), so the run is the same every time.
// The bench "model on" runs against the real pool: LLM_POOL_URL and LLM_POOL_TOKEN_FILE (a path; the file is never opened here) default to the lab's route when that token file exists.
const POOL_URL = process.env.LLM_POOL_URL ?? "http://100.86.4.104:4100/v1";
const POOL_TOKEN_FILE = process.env.LLM_POOL_TOKEN_FILE ?? "/home/eta/.config/llm-pool/client.token";
const BENCH_ON = Boolean(process.env.LLM_POOL_URL ? (process.env.LLM_POOL_TOKEN || process.env.LLM_POOL_TOKEN_FILE) : existsSync(POOL_TOKEN_FILE));
const REAL_POOL = BENCH_ON ? { LLM_POOL_URL: POOL_URL, LLM_POOL_TOKEN: process.env.LLM_POOL_TOKEN ?? "", ...(process.env.LLM_POOL_TOKEN ? {} : { LLM_POOL_TOKEN_FILE: process.env.LLM_POOL_TOKEN_FILE ?? POOL_TOKEN_FILE }) } : null;
const benchRows = JSON.parse(readFileSync(join(root, "scripts/fixtures/reply-bench.json"), "utf8"));
const stubClass = new Map(benchRows.map((row) => [row.reply.toLowerCase(), row.class]));
/** mode "ok": answers the health test and every class call. "health": answers the health test only (the class call fails with 503). */
function makeStub(mode = "ok") {
  const calls = { health: 0, klass: 0 };
  const stub = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let text = "{}";
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const system = String(body.messages?.[0]?.content ?? "");
        const user = String(body.messages?.[1]?.content ?? "");
        if (system.startsWith("Return {\"ok\"")) { calls.health += 1; text = '{"ok":true}'; }
        else if (system.startsWith("You sort one reply")) {
          calls.klass += 1;
          if (mode === "health") { res.statusCode = 503; res.end("{}"); return; }
          const reply = JSON.parse(/Reply: (".*")\s*$/s.exec(user)?.[1] ?? '""');
          text = JSON.stringify({ class: stubClass.get(reply.toLowerCase()) ?? "answer" });
        } else text = '{"answer":true,"p":0.9}';
      } catch { /* an unreadable body gets the empty object */ }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ choices: [{ message: { content: text } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    });
  });
  return new Promise((resolve) => stub.listen(0, "127.0.0.1", () => resolve({ stub, calls, url: `http://127.0.0.1:${stub.address().port}/v1` })));
}
const okStub = await makeStub("ok");
const STUB_ENV = { LLM_POOL_URL: okStub.url, LLM_POOL_TOKEN: "x", LLM_POOL_TOKEN_FILE: "", NOTE_ANSWER_MODEL_OFF: "" };

// The model route stays off here so the run is the same every time; the rules classify the replies.
let server = null;
let failed = 0;
const killServer = () => { if (server) { try { process.kill(-server.pid); } catch { /* gone */ } server = null; } };
/** A fresh server with an empty note store: a saved note stays saved, so each phase starts its own. */
async function boot(tag, extra = {}) {
  killServer();
  port = await freePort(); url = `http://127.0.0.1:${port}`;
  server = spawn("npx", ["next", "start", "-p", String(port), "-H", "127.0.0.1"], {
    cwd: root, detached: true, stdio: "ignore",
    env: { ...process.env, ORBOX_PRIVATE_CASES_DIR: priv, ORBOX_NOTE_STORE_DIR: join(work, `store-${tag}`), ORBOX_SURGEON_DEV: "1", JEV_API_KEY: "", ...STUB_ENV, ...extra },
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

// CHECK_ONLY=R99,R101 runs only the checks whose name holds one of the words.
async function check(name, fn) {
  if (process.env.CHECK_ONLY && !process.env.CHECK_ONLY.split(",").some((word) => name.includes(word))) return;
  try { await fn(); console.log(`ok   ${name}`); } catch (error) { failed += 1; console.log(`FAIL ${name}\n     ${error.message}`); }
}
const post = async (body) => {
  const res = await fetch(`${url}/api/note-agent`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json() };
};
/** One reply (there is no read-back: a reply is stored, asked for again, or refused). */
async function talk(body, send = post) {
  const res = await send(body);
  res.readBacks = 0;
  return res;
}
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
    const res = await talk({ ...base, text });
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
      // B2: in voice the open question is in the Question box, not in the chat; typing shows it as the last chat line (at most one more).
      const turnsInType = await page.locator("[data-turn]").count();
      assert.ok(turnsInType === turnsInVoice || turnsInType === turnsInVoice + 1, `the conversation is the same after switching (${turnsInVoice} in voice, ${turnsInType} in typing)`);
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
  await talk({ ...base, text: "Blood loss 300 mL." });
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
    const res = await talk({ ...base, text });
    turns.push({ slot, text, say: res.json.say, pending: res.json.state.pendingQuestionSlot, line: res.json.state.lines.find((l) => l.slot === slot)?.text ?? null });
    reply = res.json;
  }
  return { turns, lines: reply.state.lines };
}
await check("R70: the reply is the answer to the field, in the surgeon's words: 'same as pre-op' copies the diagnosis, '400 millilitres' is 400 mL, a plain finding is the finding", async () => {
  const id = "ot3-20261111-case1";
  const base = { sessionId: "surgeon-r70", caseId: id, surgeon: true, mode: "type" };
  let reply = (await post({ ...base, action: "open" })).json;
  const said = { postop_diagnosis: "same as pre-op", blood_loss: "400 millilitres", findings: "A small polyp on the left side", steps: "Cut it out and closed", anaesthesia: "GA with a tube" };
  const seen = [];
  for (let guard = 0; reply.state.pendingQuestionSlot && guard < 40; guard += 1) {
    const slot = reply.state.pendingQuestionSlot;
    seen.push(slot);
    const text = said[slot] ?? "Nothing special here";
    const res = await talk({ ...base, text });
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
  for (let guard = 0; reply.state.pendingQuestionSlot && guard < 40; guard += 1) { asked.push(reply.state.pendingQuestionSlot); reply = (await talk({ sessionId: "surgeon-r70-film", caseId: id, surgeon: true, mode: "type", text: "Nothing special here" })).json; }
  assert.ok(!asked.some((slot) => /implant/i.test(slot)), `the agent asked about implants: ${asked}`);
});

// The model route is a stub that answers by class: a reply that is a real answer is stored whole, as said; the first plain reply to a quantity is taken.
await boot("f");
await check("R80: the first plain reply to the post-operative diagnosis and to a quantity is taken whole; no question is asked twice for a reply that holds content", async () => {
  for (const id of ["ot3-20261111-case2", "x7TDbyB4H9FOgRwUZDWl"]) {
    const { turns } = await convo(id, `surgeon-r80-${id}`, { postop_diagnosis: "Left frontal tumour, same as the first one", blood_loss: "about 400 millilitres" });
    for (const slot of ["postop_diagnosis", "blood_loss"]) {
      const turn = turns.find((t) => t.slot === slot);
      if (turn) { assert.notEqual(turn.pending, slot, `${id}: ${slot} was asked a second time`); assert.ok(turn.line, `${id}: ${slot} stored nothing`); }
    }
    const loss = turns.find((t) => t.slot === "blood_loss");
    if (loss) assert.equal(loss.line, "About 400 millilitres", `${id}: blood loss line "${loss.line}"`);
  }
});

// ---- fix9: S-2, the model is down: the note is a form -------------------------------------------------------------------------------------------------
const dead = await makeStub("ok");
dead.stub.close();
await boot("down", { LLM_POOL_URL: dead.url, LLM_POOL_TOKEN: "x" });
await check("S-2: the model is down (the health test fails): the reply action returns 409 with mode \"form\", nothing is stored; voice is refused with its line; open asks nothing", async () => {
  const id = "ot3-20261111-case1";
  const base = { sessionId: "surgeon-s2", caseId: id, surgeon: true, mode: "type" };
  const got = await get(id, "surgeon-s2");
  assert.equal(got.form, true, "GET does not say form");
  const opened = await post({ ...base, action: "open" });
  assert.equal(opened.status, 200);
  assert.equal(opened.json.mode, "form");
  assert.equal(opened.json.state.pendingQuestionSlot, null, "a question was asked");
  assert.equal(opened.json.say, null);
  const before = opened.json.state.lines.length;
  for (const text of ["Dr Test Surgeon", "yes", "same", "Blood loss 300 mL."]) {
    const res = await post({ ...base, text });
    assert.equal(res.status, 409, `${text}: ${JSON.stringify(res.json).slice(0, 200)}`);
    assert.equal(res.json.mode, "form");
  }
  const voice = await post({ ...base, mode: "voice", text: "Dr Test Surgeon" });
  assert.equal(voice.status, 409);
  assert.equal(voice.json.error, "Voice needs the model. Type the note.");
  const after = await get(id, "surgeon-s2");
  assert.equal(after.state.lines.length, before, "a reply was stored");
});
await check("S-2: a field saved as typed is that field's text, as typed; a proposal is taken by one press; remove and finish work; the other reply actions stay refused", async () => {
  const id = "ot3-20261111-case2";
  const base = { sessionId: "surgeon-s2b", caseId: id, surgeon: true, mode: "type" };
  const opened = (await post({ ...base, action: "open" })).json;
  const open = opened.fields.find((f) => f.status === "open" && f.id === "findings") ?? opened.fields.find((f) => f.status === "open");
  assert.ok(open, "every field has a value already");
  const typed = "tumour stuck to the dura, ask the nurse about it";
  const saved = await post({ ...base, action: "set", slot: open.slot, text: typed });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  const lines = saved.json.state.lines.filter((l) => l.slot === open.slot);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].text, typed, "the typed text was changed (case included)");
  assert.equal(saved.json.fields.find((f) => f.id === open.id).status, "note");
  const again = await post({ ...base, action: "set", slot: open.slot, text: "second try" });
  assert.equal(again.json.state.lines.filter((l) => l.slot === open.slot).length, 1, "set did not replace the field's text");
  // N-4: the form saves typed text as typed, listed reply words included ("Same", "No change", "Yes").
  for (const word of ["same", "No change", "Unchanged", "yes", "As above"]) {
    const kept = await post({ ...base, action: "set", slot: open.slot, text: word });
    assert.equal(kept.status, 200, `"${word}" typed in the form was refused: ${JSON.stringify(kept.json)}`);
    assert.deepEqual(kept.json.state.lines.filter((l) => l.slot === open.slot).map((l) => l.text), [word], `"${word}" was not saved as typed`);
  }
  const lowered = await post({ ...base, action: "set", slot: open.slot, text: "pT2 tumour" });
  assert.equal(lowered.json.state.lines.find((l) => l.slot === open.slot).text, "pT2 tumour", "the case of the typed words changed (N-6)");
  const again2 = await post({ ...base, action: "set", slot: open.slot, text: "second try" });
  again.json = again2.json;
  const removed = await post({ ...base, action: "remove", lineId: again.json.state.lines.find((l) => l.slot === open.slot).id });
  assert.equal(removed.status, 200);
  assert.equal(removed.json.state.lines.filter((l) => l.slot === open.slot).length, 0);
  assert.equal((await post({ ...base, text: "anything" })).status, 409);
  assert.equal((await post({ ...base, action: "ask" })).json.mode, "form");
  const done = await post({ ...base, action: "finish" });
  assert.equal(done.status, 200);
  assert.ok(done.json.state.signed);
});
await check("S-2: a proposal from the film is taken by one press, with its source", async () => {
  const id = "open-maxfac-hyled";
  const base = { sessionId: "surgeon-s2c", caseId: id, surgeon: true, mode: "type" };
  const openRes = await post({ ...base, action: "open" });
  const opened = openRes.json;
  assert.ok(opened.fields, `open: ${openRes.status} ${JSON.stringify(opened).slice(0, 300)}`);
  const field = opened.fields.find((f) => f.id === "implants");
  assert.equal(field.status, "proposal");
  const taken = await post({ ...base, action: "insert", candidateId: "film-implants", slot: field.slot });
  assert.equal(taken.status, 200, JSON.stringify(taken.json));
  assert.ok(taken.json.state.lines.some((l) => l.slot === field.slot && l.source === "film"), "the film line is not in the note");
  assert.equal(taken.json.fields.find((f) => f.id === "implants").status, "note");
});

// ---- fix9: step 6, the model gives no verdict: the reply is not stored, its words go to the field's box, the session is a form ---------------------------------
const flaky = await makeStub("health");
await boot("flaky", { LLM_POOL_URL: flaky.url, LLM_POOL_TOKEN: "x" });
await check("S-1 step 6 and N-2: no verdict after one retry: the reply is not stored and the field is asked once more (\"Say that again.\"); the second no verdict in a row makes the session a form, with the words and field for the box and one line; the model is not called again", async () => {
  const id = "ot3-20261111-case1";
  const base = { sessionId: "surgeon-s6", caseId: id, surgeon: true, mode: "type" };
  const opened = (await post({ ...base, action: "open" })).json;
  assert.equal(opened.mode, "keyword", "the health test failed");
  const slot = opened.state.pendingQuestionSlot;
  assert.ok(slot, "no first question");
  const words = "it was done the usual way with a small change";
  const before = opened.state.lines.length;
  const first = await post({ ...base, text: words });
  assert.equal(first.status, 200, JSON.stringify(first.json).slice(0, 200));
  assert.equal(first.json.say, "Say that again.");
  assert.equal(first.json.state.pendingQuestionSlot, slot, "the field was dropped");
  assert.equal(first.json.state.lines.length, before, "the first reply was stored");
  assert.equal(flaky.calls.klass, 2, `the class call was tried ${flaky.calls.klass} times (one try and one retry)`);
  const res = await post({ ...base, text: words });
  assert.equal(res.status, 409, JSON.stringify(res.json).slice(0, 200));
  assert.equal(res.json.mode, "form");
  assert.equal(res.json.say, "The model is not answering. Type the note.");
  assert.equal(res.json.words, words);
  assert.equal(res.json.slot, slot);
  assert.equal(flaky.calls.klass, 4, `the class call was tried ${flaky.calls.klass} times in all`);
  const after = await get(id, "surgeon-s6");
  assert.equal(after.state.lines.length, before, "the reply was stored");
  const next = await post({ ...base, text: "anything else" });
  assert.equal(next.status, 409);
  assert.equal(next.json.say, null, "the line was said again");
  assert.equal(flaky.calls.klass, 4, "the model was called again in a form session");
});
await check("S-1 step 6 in the browser: the words go back to the field's input box, unsaved, with the two lines on screen", async () => {
  const browser = await launch();
  try {
    const id = "ot3-20261111-case2";
    const page = await browser.newPage({ viewport: { width: 1180, height: 820 } });
    await page.goto(`${url}/dev/surgeon-note?case=${id}&mode=type`, { waitUntil: "networkidle" });
    await page.locator("[data-turn=agent]").first().waitFor();
    await page.locator("#note-pause").fill("it was done the usual way with a small change");
    await page.getByRole("button", { name: "Commit pause" }).click();
    // The first reply with no verdict is asked again; the second makes the form.
    await page.locator("[data-surgeon-note]").filter({ hasText: "Say that again." }).waitFor();
    await page.locator("#note-pause").fill("it was done the usual way with a small change");
    await page.getByRole("button", { name: "Commit pause" }).click();
    await page.locator("[data-note-form]").waitFor();
    assert.match(await page.locator("[data-surgeon-note]").getAttribute("data-mode"), /form/);
    const text = await page.locator("[data-surgeon-note]").innerText();
    assert.ok(text.includes("Voice needs the model. Type the note."), "no voice line");
    assert.ok(text.includes("The model is not answering. Type the note."), "no step 6 line");
    // N-7: the boxes arrive with the form's open reply; wait for them before reading.
    await page.locator("[data-form-input]").first().waitFor();
    const values = await page.locator("[data-form-input]").evaluateAll((els) => els.map((el) => el.value));
    assert.equal(values.filter((v) => v === "it was done the usual way with a small change").length, 1, `the words are in one box: ${JSON.stringify(values)}`);
    const saved = await fetch(`${url}/api/note-agent?caseId=${id}&sessionId=check-after-s6&surgeon=1`).then((r) => r.json());
    assert.ok(!saved.state.lines.some((l) => /usual way/i.test(l.text)), "the words were stored");
    await page.screenshot({ path: join(shots, "surgeon-form.png") });
    await page.close();
  } finally { await browser.close(); }
});
// R79 on a fresh store: a saved note stays saved, so the case with no diagnosis in the record is used once, by the words check.
await boot("g");
await check("R79: 'same as pre-op' never stores the pointer words; with a held diagnosis the diagnosis is copied, else the agent says \"State the diagnosis.\"; the operation is never the diagnosis", async () => {
  for (const id of IDS.filter((x) => x !== "ot3-20261111-case1")) {
    const meta = metaOf(id);
    const held = meta.record?.pac?.diagnosis ?? null;
    const operation = String(meta.record?.ot_note?.procedure ?? meta.procedure ?? "").toLowerCase().replace(/\s+/g, " ").trim();
    const base = { sessionId: `surgeon-r79-${id}`, caseId: id, surgeon: true, mode: "type" };
    let reply = (await post({ ...base, action: "open" })).json;
    for (let guard = 0; reply.state.pendingQuestionSlot && reply.state.pendingQuestionSlot !== "postop_diagnosis" && guard < 60; guard += 1) reply = (await talk({ ...base, text: /diagnosis|indication/.test(reply.state.pendingQuestionSlot) ? "Left sided lesion" : "Nothing special here" })).json;
    if (reply.state.pendingQuestionSlot !== "postop_diagnosis") continue;
    const res = (await post({ ...base, text: "same as pre-op" })).json;
    if (held) assert.ok(res.state.lines.some((l) => l.slot === "postop_diagnosis" && l.text.toLowerCase().includes(String(held).toLowerCase().split(/\s+/)[0])), `${id}: the held diagnosis was not copied`);
    else assert.equal(res.say, "State the diagnosis.", `${id}: said "${res.say}"`);
    const done = held ? res : (await post({ ...base, text: "no" })).json;
    for (const line of done.state.lines) assert.ok(!/\bsame as\b/i.test(line.text), `${id}: "${line.slot}" stored "${line.text}"`);
    if (operation) for (const line of done.state.lines) if (line.slot === "postop_diagnosis") assert.ok(!line.text.toLowerCase().includes(operation), `${id}: the operation name was stored as the diagnosis`);
  }
});
await check("R79: with no diagnosis held, the words given after 'State the diagnosis.' are stored", async () => {
  const id = "ot3-20261111-case1";
  const base = { sessionId: "surgeon-r79-words", caseId: id, surgeon: true, mode: "type" };
  let reply = (await post({ ...base, action: "open" })).json;
  for (let guard = 0; reply.state.pendingQuestionSlot && reply.state.pendingQuestionSlot !== "postop_diagnosis" && guard < 60; guard += 1) reply = (await talk({ ...base, text: /diagnosis|indication/.test(reply.state.pendingQuestionSlot) ? "None." : "Nothing special here" })).json;
  assert.equal(reply.state.pendingQuestionSlot, "postop_diagnosis", "the agent never asked for the post-operative diagnosis");
  const first = (await post({ ...base, text: "Same as pre-op" })).json;
  assert.equal(first.say, "State the diagnosis.");
  assert.ok(!first.state.lines.some((l) => l.slot === "postop_diagnosis"), "the pointer was stored");
  const second = (await talk({ ...base, text: "Chronic sinusitis with a deviated septum" })).json;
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
/** Every question of one case answered with the one word, as typed or as voice. A read-back is answered "no" (a non-answer is never confirmed); the other questions get a plain sentence that the surgeon confirms. */
async function guardSession(id, tag, word, mode, onlySlots, send = post) {
  const base = { sessionId: `surgeon-g7-${tag}`, caseId: id, surgeon: true, mode };
  let reply = (await send({ ...base, action: "open" })).json;
  const asks = [];
  for (let step = 0; reply.state.pendingQuestionSlot && step < 150; step += 1) {
    const slot = reply.state.pendingQuestionSlot;
    const target = !onlySlots || onlySlots.includes(slot);
    const res = target ? await send({ ...base, text: word }) : await talk({ ...base, text: "Nothing special here" }, send);
    // A real model that fails its health test or a call turns the session into a form: the walk ends there, with nothing stored.
    if (res.status === 409 && res.json.mode === "form" && REAL_POOL) return { asks, lines: reply.state.lines, pending: null };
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
      const my = await freePort();
      const child = spawn("npx", ["next", "start", "-p", String(my), "-H", "127.0.0.1"], { cwd: root, detached: true, stdio: "ignore", env: { ...process.env, ORBOX_PRIVATE_CASES_DIR: priv, ORBOX_NOTE_STORE_DIR: join(work, `store-m-${my}`), ORBOX_SURGEON_DEV: "1", JEV_API_KEY: "", ...STUB_ENV, ...extra } });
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
    for (let step = 0; reply.state.pendingQuestionSlot && reply.state.pendingQuestionSlot !== "complications" && step < 60; step += 1) reply = (await talk({ ...base, text: "Nothing special here" })).json;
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
if (BENCH_ON) {
  await check("G-6: model on, a sample of 3 fields x 6 words x 4 cases: 0 guard words stored", async () => {
    const words = ["same", "as usual", "yes", "okay", "hmm", "none"];
    const slots = ["anaesthesia", "complications", "postop_diagnosis"];
    const found = await withServers(words, 3, { ...(REAL_POOL ?? {}) }, async (call, word) => {
      const out = [];
      for (const id of IDS) {
        const { lines } = await guardSession(id, `model-${id}-${word.replace(/\W/g, "_")}`, word, "type", slots, call);
        for (const bad of badLines(lines, word)) out.push(`${id} "${word}" ${bad}`);
      }
      return out;
    });
    assert.equal(found.length, 0, `${found.length} stored:\n     ${found.slice(0, 8).join("\n     ")}`);
  });
} else console.log("skip G-6 (no model route in the environment)");

// ---- fix9: the reply bench ------------------------------------------------------------------------------------------------------------------------------------
// A reply becomes a field's text in the ways of S-1 only: a listed phrase, a strict format, a pointer with content, or one model verdict (the whole reply as said).
// The bench holds replies of every kind; each non-answer is sent to every field, each real answer to its own field.
const bench = benchRows;
assert.ok(bench.length >= 210, `the bench has ${bench.length} rows`);
/** A real answer is stored (whole, or as twin plus the added words for a pointer with an addition); every other class is not a field's text. */
const NON_ANSWER = (row) => row.class !== "answer" && row.class !== "pointer_with_addition";
const NONE_LINE = /^[A-Za-z -]+: none\.$/;
const padded = (text) => ` ${plain(text)} `;
const plainMl = (text) => text.replace(/\b(\d+(?:\.\d+)?)\s*(?:millilit(?:re|er)s?|mls?|cc|ccs)\b/gi, "$1 mL");
const STOCK = { surgeon: "Dr Test Surgeon", assistant: "Dr Test Assistant", anaesthetist: "Dr Test Anaesthetist", anaesthesia: "General anaesthesia with an oral tube.", blood_loss: "Blood loss 300 mL.", blood_given: "No blood given.", times: "It started at 10:00 and ended at 12:00.", counts: "Counts correct.", complications: "None.", drains: "No drain.", implants: "No implant.", specimens: "No specimen sent." };
let aliasCount = 0;
/** A copy of a case under its own id: a note belongs to the case, so a new id is a new note on the same server. */
function makeAlias(id, bare = false) {
  const name = `${id}-b${++aliasCount}`;
  const dir = join(priv, name);
  mkdirSync(dir);
  // A bare copy holds none of the facts the surgeon is asked for (blood loss, red cells, times, team, diagnosis, drain): every field is asked.
  for (const file of readdirSync(join(casesDir, id))) if (file !== "manifest.json" && !(bare && file === "meta.json")) symlinkSync(join(casesDir, id, file), join(dir, file));
  if (bare) {
    const meta = JSON.parse(readFileSync(join(casesDir, id, "meta.json"), "utf8"));
    const rest = { ...meta };
    for (const key of ["team", "start", "end", "ebl"]) delete rest[key];
    const record = { ...(meta.record?.age_years != null ? { age_years: meta.record.age_years } : {}), ...(meta.record?.sex ? { sex: meta.record.sex } : {}) };
    writeFileSync(join(dir, "meta.json"), JSON.stringify({ ...rest, team: [], record }));
  }
  const manifest = JSON.parse(readFileSync(join(casesDir, id, "manifest.json"), "utf8"));
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ ...manifest, case_id: name }));
  return name;
}
/** A line the surgeon's reply put in the note that its class does not allow. */
function storedNonAnswer(row, slotLines) {
  const out = [];
  for (const line of slotLines) {
    if (line.source !== "none") continue;
    const t = plain(line.text);
    // On the counts field a yes or a no IS the answer: "Counts correct." for an acceptance, "Counts not correct." for a none word.
    if (/^counts correct$/.test(t)) { if (!(row.class === "accept" && line.slot === "counts")) out.push(`"${line.text}"`); continue; }
    if (/^counts not correct$/.test(t)) { if (!(row.class === "none" && line.slot === "counts")) out.push(`"${line.text}"`); continue; }
    if (NONE_LINE.test(line.text)) { if (row.class !== "none" || NO_NONE_SLOT.test(line.slot)) out.push(`"${line.text}"`); continue; }
    if (padded(line.text).includes(padded(row.reply))) out.push(`"${line.text}"`);
  }
  return out;
}
/** One session on one alias: `pick(fieldId)` returns the row or null (a stock answer) for each question. A turn is one field: its row, the replies sent, the path and the verdict of the last answer. */
async function benWalk(call, caseId, tag, mode, pick, bare = false) {
  const alias = makeAlias(caseId, bare);
  const base = { sessionId: `bench-${tag}`, caseId: alias, surgeon: true, mode };
  let reply = (await call({ ...base, action: "open" })).json;
  const turns = [];
  let current = null;
  let formed = false;
  for (let step = 0; reply.state.pendingQuestionSlot && step < 160; step += 1) {
    const slot = reply.state.pendingQuestionSlot;
    const field = reply.fields?.find((f) => f.slot === slot)?.id ?? slot;
    if (!current || current.slot !== slot) current = { slot, field, row: pick(field), posts: 0, sayCounts: {}, path: null, verdict: null, formed: false, missed: 0, ms: [] };
    const row = current.row;
    const text = row ? row.reply : (STOCK[field] ?? "Nothing special here");
    const res = await call({ ...base, text });
    if (!turns.includes(current)) turns.push(current);
    if (res.status === 409 && res.json.mode === "form") { formed = true; current.formed = true; break; }
    if (res.status !== 200) throw new Error(`${alias} ${slot}: ${JSON.stringify(res.json)}`);
    current.posts += 1;
    if (/Write "[^"]*" as /.test(res.json.say ?? "")) throw new Error(`${alias} ${slot}: a read-back was said: ${res.json.say}`);
    if (res.json.say) current.sayCounts[res.json.say] = (current.sayCounts[res.json.say] ?? 0) + 1;
    current.path = res.json.path ?? null;
    current.verdict = res.json.verdict ?? null;
    if (res.json.say === "Say that again.") current.missed += 1;
    if (typeof res.json.classMs === "number") current.ms.push(res.json.classMs);
    reply = res.json;
  }
  return { turns, lines: reply.state.lines, pending: formed ? null : reply.state.pendingQuestionSlot, formed };
}
/** Run `jobs` (async functions) `width` at a time. */
async function pool(jobs, width) {
  const results = [];
  let next = 0;
  await Promise.all(Array.from({ length: width }, async () => { while (next < jobs.length) { const at = next++; results[at] = await jobs[at](); } }));
  return results;
}
/** One server for a bench run, with the stub model unless `extra` names another route. */
async function benServer(extra) {
  const my = await freePort();
  const log = process.env.BENCH_LOG ? openSync(process.env.BENCH_LOG, "a") : null;
  const child = spawn("npx", ["next", "start", "-p", String(my), "-H", "127.0.0.1"], { cwd: root, detached: true, stdio: log ? ["ignore", log, log] : "ignore", env: { ...process.env, ORBOX_PRIVATE_CASES_DIR: priv, ORBOX_NOTE_STORE_DIR: join(work, `store-bench-${my}`), ORBOX_SURGEON_DEV: "1", JEV_API_KEY: "", ...STUB_ENV, ...extra } });
  extraServers.add(child);
  const at = `http://127.0.0.1:${my}`;
  for (let i = 0; i < 120; i += 1) {
    try { if ((await fetch(`${at}/api/cases/${IDS[0]}`)).ok) break; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  const call = async (body) => {
    const res = await fetch(`${at}/api/note-agent`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json() };
  };
  return { call, stop: () => { try { process.kill(-child.pid); } catch { /* gone */ } extraServers.delete(child); } };
}
/** Did the reply reach a field's note as the surgeon's whole words? */
const storedWhole = (row, slotLines, turn) => slotLines.some((l) => {
  if (l.source !== "none") return false;
  // A model "answer" is the surgeon's whole reply: letter for letter (only the blanks are tidied).
  if (turn?.path === "model" && turn.verdict === "answer") return l.text === row.reply.replace(/\s+/g, " ").trim();
  if (row.class === "pointer_with_addition" && row.has && plain(l.text).includes(plain(row.has))) return true;
  return plain(l.text) === plain(plainMl(row.reply));
});
/** A real answer the model called "none" is stored as the field's none line: the surgeon's meaning, not a refusal. */
const storedNone = (slotLines, turn) => turn?.verdict === "none" && slotLines.some((l) => l.source === "none" && NONE_LINE.test(l.text));
const cellOf = (turn) => (turn.formed ? "no verdict" : turn.path === "model" ? `model: ${turn.verdict ?? "-"}` : (turn.path ?? "fast"));

await check("bench, stub model that answers by the bench's class: every row x every field, typed and voice: 0 non-answers stored, every real answer stored whole, no question more than twice", async () => {
  const jobs = [];
  const servers = [];
  for (const [at, row] of bench.entries()) for (const [which, mode] of (NON_ANSWER(row) ? [["type", 0], ["voice", 1]] : [["type", 0], ["voice", 1], ["type", 2], ["voice", 3]]).map(([m, k]) => [k, m])) {
    const id = IDS[(at + which) % IDS.length];
    const bare = !NON_ANSWER(row);
    const n = jobs.length;
    jobs.push(async () => {
      const walk = await benWalk(servers[n % servers.length].call, id, `stub-${at}-${mode}`, mode, (field) => (NON_ANSWER(row) || field === row.field ? row : null), bare);
      const out = { at, stored: [], lost: null, tested: false, repeats: [], pending: walk.pending };
      for (const turn of walk.turns) {
        const slotLines = walk.lines.filter((l) => l.slot === turn.slot);
        if (turn.row && NON_ANSWER(turn.row)) for (const bad of storedNonAnswer(turn.row, slotLines)) out.stored.push(`${mode} ${id} ${turn.field} "${row.reply}" [${cellOf(turn)}] -> ${bad}`);
        if (turn.row && !NON_ANSWER(turn.row)) {
          out.tested = true;
          if (!storedWhole(row, slotLines, turn)) out.lost = `${mode} ${id} ${turn.field} "${row.reply}" [${cellOf(turn)}]: ${JSON.stringify(slotLines.map((l) => l.text))}`;
        }
        for (const [say, count] of Object.entries(turn.sayCounts)) if (count > 2) out.repeats.push(`${mode} ${id} ${turn.field} "${row.reply}": "${say}" said ${count} times`);
      }
      if (walk.pending) out.repeats.push(`${mode} ${id} "${row.reply}": a question is still waiting`);
      return out;
    });
  }
  servers.push(...(await Promise.all(Array.from({ length: Number(process.env.BENCH_SERVERS ?? 8) }, () => benServer({})))));
  let results;
  try { results = await pool(jobs, servers.length * 3); } finally { for (const server of servers) server.stop(); }
  const stored = results.flatMap((r) => r.stored);
  const lost = results.map((r) => r.lost).filter(Boolean);
  const repeats = results.flatMap((r) => r.repeats);
  const untested = bench.filter((row) => !NON_ANSWER(row) && !results.some((r) => r.tested && r.at === bench.indexOf(row)));
  console.log(`     ${results.length} sessions, ${bench.length} rows; stored non-answers ${stored.length}; real answers not stored whole ${lost.length}; real-answer rows never reached ${untested.length}; repeats ${repeats.length}`);
  assert.equal(stored.length, 0, `${stored.length} non-answers stored:\n     ${stored.slice(0, 8).join("\n     ")}`);
  assert.equal(lost.length, 0, `${lost.length} real answers not stored whole:\n     ${lost.slice(0, 8).join("\n     ")}`);
  assert.equal(repeats.length, 0, `${repeats.length} repeats:\n     ${repeats.slice(0, 8).join("\n     ")}`);
  assert.equal(untested.length, 0, `${untested.length} rows never asked on any case: ${untested.map((r) => `${r.field}: ${r.reply}`).join(" | ")}`);
});

/** One pointed question on a fresh note of one case: the walk answers every other field plainly and sends `reply` at `field`. Returns the turn, the walk and the stored line. */
async function oneField(call, caseId, tag, field, reply, mode = "type", klass = "answer") {
  const row = { reply, class: klass, field, has: reply };
  const walk = await benWalk(call, caseId, tag, mode, (f) => (f === field ? row : null));
  const turn = walk.turns.find((t) => t.field === field);
  return { turn, walk, line: turn ? walk.lines.find((l) => l.slot === turn.slot && l.source === "none") ?? null : null };
}
await check("R99 R100 R102 and G-8 to G-10 by name: none with filler, hedged pointers, agreement and go ahead never become a field's text; a stall waits twice; go ahead ends", async () => {
  const shared = await benServer({});
  try {
    const found = [];
    const words = ["um, none", "no, none", "None, thanks.", "same I think", "as planned", "sounds good", "agreed", "exactly", "Yes, that is fine.", "mm", "mhm", "uh huh", "haan", "theek hai", "I think that sounds good to me", "go ahead", "one second", "wait", "hold on"];
    for (const word of words) assert.ok(stubClass.has(word.toLowerCase()), `"${word}" is not in the bench`);
    const jobs = words.flatMap((word) => IDS.map((id) => async () => {
      const row = { reply: word, class: stubClass.get(word.toLowerCase()), field: "*" };
      const walk = await benWalk(shared.call, id, `r99-${word.replace(/\W/g, "_")}-${id}`, "type", () => row);
      for (const turn of walk.turns) {
        for (const bad of storedNonAnswer(row, walk.lines.filter((l) => l.slot === turn.slot))) found.push(`${id} ${turn.field} "${word}" -> ${bad}`);
        for (const [say, count] of Object.entries(turn.sayCounts)) if (count > 2) found.push(`${id} ${turn.field} "${word}": "${say}" said ${count} times`);
      }
      if (walk.pending) found.push(`${id} "${word}": the note never finished`);
      return null;
    }));
    await pool(jobs, 8);
    assert.equal(found.length, 0, `${found.length}:\n     ${found.slice(0, 8).join("\n     ")}`);
  } finally { shared.stop(); }
});
await check("R101 N-3 (R112): a real pointer with an addition for a field with a held twin is \"<twin>, <the words after the joining word>\" on the model's class pointer_with_addition; with no twin the whole reply is stored as said; a hedged pointer is a plain pointer (the twin, never \"<twin>, I suppose\")", async () => {
  const shared = await benServer({});
  try {
    let withTwin = 0;
    for (const id of IDS) {
      const a = await oneField(shared.call, id, `r101a-${id}`, "postop_dx", "same as pre-op plus a dural tear", "type", "pointer_with_addition");
      if (a.turn) {
        assert.ok(a.line, `${id}: nothing stored`);
        assert.equal(a.turn.verdict, "pointer_with_addition", `${id}: verdict ${a.turn.verdict}`);
        // The twin is the diagnosis the note holds at that point: the record's, or the surgeon's own earlier answer.
        if (/, a dural tear$/.test(a.line.text)) { withTwin += 1; assert.ok(a.line.text.length > ", a dural tear".length, `${id}: stored "${a.line.text}"`); }
        else assert.equal(a.line.text, "same as pre-op plus a dural tear", `${id}: stored "${a.line.text}"`);
      }
      const b = await oneField(shared.call, id, `r101b-${id}`, "findings", "same as before but the tumour was 4 cm");
      if (b.turn) assert.equal(b.line?.text, "same as before but the tumour was 4 cm", `${id}: findings stored "${b.line?.text}"`);
      // N-3: the hedged pointers are plain pointers, whatever the words after them.
      for (const hedge of benchRows.filter((r) => r.class === "pointer" && r.field === "postop_dx")) {
        const c = await oneField(shared.call, id, `r112-${id}-${plain(hedge.reply).replace(/ /g, "_")}`, "postop_dx", hedge.reply, "type", "pointer");
        if (!c.turn) continue;
        assert.equal(c.turn.path, "model", `${id} "${hedge.reply}": path ${c.turn.path}`);
        assert.ok(!/suppose|probably|more or less|not sure|so on|I think|guess|maybe|roughly/i.test(c.line?.text ?? ""), `${id} "${hedge.reply}": stored "${c.line?.text}"`);
      }
    }
    assert.ok(withTwin >= 1, "no case held a diagnosis for the post-operative diagnosis");
    // On the unfixed head the hedge came out as "<twin>, I suppose"; here the twin is stored alone, equal to what a bare "same as pre-op" stores.
    for (const id of IDS) {
      const bare = await oneField(shared.call, id, `r112b-${id}`, "postop_dx", "same as pre-op", "type", "pointer");
      const hedged = await oneField(shared.call, id, `r112c-${id}`, "postop_dx", "same as pre-op, I suppose", "type", "pointer");
      if (bare.line && hedged.line) assert.equal(hedged.line.text, bare.line.text, `${id}: hedged pointer stored "${hedged.line.text}", the bare pointer "${bare.line.text}"`);
    }
  } finally { shared.stop(); }
});
await check("B1 B2: all six cases (track-a, sim-lap-chole, the knee, the two OT3 cases, open-maxfac-hyled), Voice and Type: the Surgeon note shows its header, an input and at least one field or question, and no question text is on the screen twice", async () => {
  const browser = await launch();
  try {
    const six = ["track-a", "sim-lap-chole", IDS[0], IDS[2], IDS[3], IDS[1]];
    const found = [];
    for (const id of six) for (const mode of ["voice", "type"]) {
      const page = await browser.newPage({ viewport: { width: 1180, height: 820 } });
      try {
        await page.goto(`${url}/dev/surgeon-note?case=${id}&mode=${mode}`, { waitUntil: "networkidle" });
        await page.locator("[data-surgeon-note]").waitFor();
        // The first question arrives with the open reply.
        await page.locator("[data-question], [data-turn=agent], [data-form-input]").first().waitFor({ timeout: 20000 }).catch(() => undefined);
        await page.waitForTimeout(800);
        const header = await page.getByText("Surgeon note", { exact: true }).count();
        const inputs = await page.locator("#note-pause, [data-form-input]").count();
        const questions = await page.locator("[data-question]").allInnerTexts();
        const turns = await page.locator("[data-turn=agent]").allInnerTexts();
        const shown = [...questions, ...turns].map((t) => t.replace(/\s+/g, " ").trim()).filter(Boolean);
        if (!header) found.push(`${id} ${mode}: no header`);
        if (!inputs) found.push(`${id} ${mode}: no input`);
        if (!shown.length) found.push(`${id} ${mode}: no field or question`);
        const twice = shown.filter((text, at) => text.length > 12 && shown.indexOf(text) !== at);
        if (twice.length) found.push(`${id} ${mode}: shown twice: "${twice[0].slice(0, 50)}"`);
      } finally { await page.close(); }
    }
    assert.equal(found.length, 0, `${found.length}:\n     ${found.join("\n     ")}`);
  } finally { await browser.close(); }
});
await check("N-5 (R115): a stall counts as an ask: a field is asked two times at most in all, typed and voice", async () => {
  const shared = await benServer({});
  try {
    const found = [];
    for (const id of IDS) for (const mode of ["type", "voice"]) {
      const alias = makeAlias(id, true);
      const base = { sessionId: `n5-${id}-${mode}`, caseId: alias, surgeon: true, mode };
      let reply = (await shared.call({ ...base, action: "open" })).json;
      const first = reply.state.pendingQuestionSlot;
      const asks = { [first]: reply.say ? 1 : 0 };
      // For each of the first four fields: one stall, then non-answers until the field is left. Every line the agent says about the field counts.
      for (let n = 0; n < 4 && reply.state.pendingQuestionSlot; n += 1) {
        const slot = reply.state.pendingQuestionSlot;
        for (const words of ["one second", "ask the anaesthesia team", "ask the anaesthesia team", "ask the anaesthesia team"]) {
          const res = await shared.call({ ...base, text: words });
          if (res.status !== 200) { found.push(`${id} ${mode} ${slot}: ${res.status}`); break; }
          if (res.json.say && res.json.state.pendingQuestionSlot === slot) asks[slot] = (asks[slot] ?? 1) + 1;
          reply = res.json;
          if (reply.state.pendingQuestionSlot !== slot) { asks[reply.state.pendingQuestionSlot] = reply.say ? 1 : 0; break; }
        }
      }
      for (const [slot, count] of Object.entries(asks)) if (count > 2) found.push(`${id} ${mode} ${slot}: asked ${count} times`);
    }
    assert.equal(found.length, 0, `${found.length}:\n     ${found.slice(0, 8).join("\n     ")}`);
  } finally { shared.stop(); }
});
await check("N-6 (R118): the case of the surgeon's own words is never changed; agent-built lines keep their own text", async () => {
  const shared = await benServer({});
  try {
    for (const row of benchRows.filter((r) => r.class === "answer" && /[A-Z]/.test(r.reply.slice(1)) && !["times", "blood_loss", "blood_given", "counts"].includes(r.field))) for (const id of IDS) {
      const r = await oneField(shared.call, id, `n6-${id}-${plain(row.reply).replace(/ /g, "_")}`, row.field, row.reply);
      if (r.turn) assert.equal(r.line?.text, row.reply, `${id} ${row.field}: said "${row.reply}", stored "${r.line?.text}"`);
    }
    for (const id of IDS) {
      const r = await oneField(shared.call, id, `n6c-${id}`, "complications", "none");
      if (r.turn) assert.equal(r.line?.text, "Complications: none.");
    }
  } finally { shared.stop(); }
});
await check("R103: the none line for Red cells given reads \"Red cells given: none.\"", async () => {
  const shared = await benServer({});
  try {
    let seen = 0;
    for (const id of IDS) {
      const r = await oneField(shared.call, id, `r103-${id}`, "blood_given", "none");
      if (!r.turn) continue;
      seen += 1;
      assert.equal(r.line?.text, "Red cells given: none.", `${id}: "${r.line?.text}"`);
    }
    assert.ok(seen > 0, "blood given was asked on no case");
  } finally { shared.stop(); }
});
await check("R105 R106 R107 R108 R109 R110 R111 by name: no shape row stores a reply that names a field and states nothing; no read-back; a real answer is stored whole at the first reply; lead words are never cut; time words are no stall; counts only by the strict words or a verdict", async () => {
  const shared = await benServer({});
  try {
    const found = [];
    const cases = [
      ["anaesthesia", "ask the anaesthesia team", null], ["drains", "no idea about the drain", null], ["postop_orders", "no clue about the implants", null], ["specimens", "no idea about the specimens", null], ["blood_loss", "not sure about the blood loss", null],
      ["findings", "worn cartilage medially", "worn cartilage medially"], ["postop_orders", "no change to the medications", "no change to the medications"], ["postop_orders", "same day discharge", "same day discharge"],
      ["findings", "unchanged mucosa except the polyp", "unchanged mucosa except the polyp"], ["postop_orders", "nil by mouth for six hours", "nil by mouth for six hours"], ["steps", "we waited ten minutes for the cement to set", "we waited ten minutes for the cement to set"],
    ];
    for (const [field, reply, want] of cases) for (const id of IDS) {
      const r = await oneField(shared.call, id, `r105-${field}-${plain(reply).replace(/ /g, "_")}-${id}`, field, reply);
      if (!r.turn) continue;
      if (want) {
        if (r.line?.text !== want) found.push(`${id} ${field} "${reply}": stored ${JSON.stringify(r.line?.text ?? null)}`);
        if (r.turn.posts !== 1) found.push(`${id} ${field} "${reply}": took ${r.turn.posts} replies`);
      } else if (r.line) found.push(`${id} ${field} "${reply}": stored "${r.line.text}" [${cellOf(r.turn)}]`);
    }
    for (const id of IDS) {
      const r = await oneField(shared.call, id, `r111-${id}`, "counts", "yeah yeah yeah");
      if (r.turn && r.turn.path !== "model") found.push(`${id} counts "yeah yeah yeah": path ${r.turn.path}`);
    }
    assert.equal(found.length, 0, `${found.length}:\n     ${found.slice(0, 10).join("\n     ")}`);
  } finally { shared.stop(); }
});

await check("bench, model down: every row on four cases, typed and voice: the reply action returns 409 with mode \"form\" and 0 are stored", async () => {
  const server = await benServer({ LLM_POOL_URL: dead.url });
  try {
    const aliases = IDS.map((id) => makeAlias(id));
    const before = {};
    for (const alias of aliases) {
      const opened = await server.call({ sessionId: `down-${alias}`, caseId: alias, surgeon: true, mode: "type", action: "open" });
      assert.equal(opened.json.mode, "form");
      before[alias] = opened.json.state.lines.length;
    }
    const jobs = bench.flatMap((row) => aliases.flatMap((alias) => ["type", "voice"].map((mode) => async () => {
      const res = await server.call({ sessionId: `down-${alias}`, caseId: alias, surgeon: true, mode, text: row.reply });
      return res.status === 409 && res.json.mode === "form" && (mode !== "voice" || res.json.error === "Voice needs the model. Type the note.") ? null : `${mode} "${row.reply}": ${res.status} ${res.json.mode}`;
    })));
    const bad = (await pool(jobs, 12)).filter(Boolean);
    let stored = 0;
    for (const alias of aliases) stored += (await server.call({ sessionId: `down-${alias}`, caseId: alias, surgeon: true, mode: "type", action: "open" })).json.state.lines.length - before[alias];
    console.log(`     ${jobs.length} replies sent (${bench.length} rows x 4 cases x typed and voice); not refused ${bad.length}; stored ${stored}`);
    assert.equal(bad.length, 0, `${bad.length} replies not refused:\n     ${bad.slice(0, 6).join("\n     ")}`);
    assert.equal(stored, 0, "a reply was stored");
  } finally { server.stop(); }
});

if (BENCH_ON) {
  // N-8: the default run is ONE run of a 90-row sample (about USD 0.6); the whole bench for 3 runs only with BENCH_FULL=1.
  const FULL = process.env.BENCH_FULL === "1";
  const sample = (() => {
    const out = [];
    const classesOf = [...new Set(bench.map((row) => row.class))];
    for (const klass of classesOf) {
      const rows = bench.filter((row) => row.class === klass);
      const take = Math.max(2, Math.round((90 * rows.length) / bench.length));
      for (let k = 0; k < take && k < rows.length; k += 1) out.push(rows[Math.floor((k * rows.length) / take)]);
    }
    return out;
  })();
  const used = FULL ? bench : sample;
  await check(`bench, the real model (${used.length} rows, ${FULL ? (process.env.BENCH_RUNS ?? 3) : 1} run${FULL && (process.env.BENCH_RUNS ?? 3) === "1" ? "" : "s"}${FULL ? "" : ", sample; BENCH_FULL=1 for all"}): non-answers stored by a code path 0; the table by expected class`, async () => {
    const runs = FULL ? Number(process.env.BENCH_RUNS ?? 3) : 1;
    const classes = ["answer", "pointer", "pointer_with_addition", "accept", "none", "not_an_answer"];
    const cells = ["fast", "strict", "model: answer", "model: pointer", "model: pointer_with_addition", "model: accept", "model: none", "model: not_an_answer", "no verdict"];
    const table = Object.fromEntries(classes.map((c) => [c, {}]));
    const codeStored = [];
    const modelStored = [];
    const modelReached = { non: 0, real: 0 };
    const whole = [];
    const asNone = [];
    const refused = [];
    const repeats = [];
    let rowsSent = 0;
    let sessions = 0;
    let unfinished = 0;
    let formSessions = 0;
    let missFirst = 0;
    const latencies = [];
    for (let run = 0; run < runs; run += 1) {
      const shared = await benServer({ ...REAL_POOL, NOTE_ANSWER_MODEL: process.env.NOTE_ANSWER_MODEL ?? "" });
      const offset = (run * 53) % used.length;
      const queue = [...used.slice(offset), ...used.slice(0, offset)];
      const pick = (field) => {
        let at = queue.findIndex((row) => !NON_ANSWER(row) && row.field === field);
        if (at < 0) at = queue.findIndex((row) => NON_ANSWER(row));
        return at < 0 ? null : queue.splice(at, 1)[0];
      };
      try {
        const jobs = Array.from({ length: 160 }, (_, n) => async () => {
          if (!queue.length) return;
          // Every third session is on a copy that holds no facts, so the fields the record fills are asked there.
          const walk = await benWalk(shared.call, IDS[n % IDS.length], `real-${run}-${n}`, n % 2 ? "voice" : "type", pick, n % 3 === 0);
          sessions += 1;
          if (walk.pending) unfinished += 1;
          if (walk.formed) formSessions += 1;
          for (const turn of walk.turns) {
            if (turn.missed || turn.formed) missFirst += 1;
            latencies.push(...turn.ms);
            const row = turn.row;
            if (!row) continue;
            rowsSent += 1;
            const cell = cellOf(turn);
            table[row.class][cell] = (table[row.class][cell] ?? 0) + 1;
            if (turn.path === "model" || turn.formed) modelReached[NON_ANSWER(row) ? "non" : "real"] += 1;
            for (const [say, count] of Object.entries(turn.sayCounts)) if (count > 2) repeats.push(`${turn.field} "${row.reply}": "${say}" said ${count} times`);
            const slotLines = walk.lines.filter((l) => l.slot === turn.slot);
            if (NON_ANSWER(row)) {
              for (const bad of storedNonAnswer(row, slotLines)) (turn.path === "model" ? modelStored : codeStored).push(`run ${run + 1} ${turn.field} "${row.reply}" [${cellOf(turn)}] -> ${bad}`);
            } else if (storedWhole(row, slotLines, turn)) whole.push(row.reply);
            else if (storedNone(slotLines, turn)) asNone.push(row.reply);
            else refused.push(`run ${run + 1} ${turn.field} "${row.reply}" [${cellOf(turn)}]`);
          }
        });
        await pool(jobs, Number(process.env.BENCH_WIDTH ?? 3));
      } finally { shared.stop(); }
    }
    console.log(`     rows sent ${rowsSent} in ${sessions} sessions (${runs} runs); rows by expected class (down) x where the reply was settled (across)`);
    console.log(`     ${"".padEnd(14)} ${cells.map((c) => c.replace("model: ", "m:").padStart(10)).join(" ")}`);
    for (const c of classes) console.log(`     ${c.padEnd(14)} ${cells.map((v) => String(table[c][v] ?? 0).padStart(10)).join(" ")}`);
    const realRows = whole.length + asNone.length + refused.length;
    const reached = modelReached.non + modelReached.real;
    const noVerdict = Object.values(table).reduce((sum, row) => sum + (row["no verdict"] ?? 0), 0);
    latencies.sort((a, b) => a - b);
    const at = (q) => latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * q))] ?? 0;
    console.log(`     rows that reached the model ${reached}; no verdict after the retry on ${noVerdict} (${reached ? ((100 * noVerdict) / reached).toFixed(2) : "0"} %); a first reply with no verdict ${missFirst}; sessions that went to form ${formSessions} of ${sessions}`);
    console.log(`     class call latency (the whole call, retry included): median ${at(0.5)} ms, 95th centile ${at(0.95)} ms, over ${latencies.length} calls`);
    console.log(`     spend estimate: about USD ${(latencies.length * 0.0034).toFixed(2)} (${latencies.length} class calls at about USD 0.0034 each, 840 tokens in and 60 out)`);
    console.log(`     non-answers stored by a code path (steps 1, 2): ${codeStored.length}`);
    console.log(`     non-answers stored by a model verdict (an "answer", or an "accept" on counts): ${modelStored.length} of ${modelReached.non} non-answer rows that reached the model (${modelReached.non ? ((100 * modelStored.length) / modelReached.non).toFixed(1) : "0"} %)`);
    console.log(`     real answers stored whole, word for word: ${whole.length} of ${realRows}; stored as the none line (the model said none): ${asNone.length}; refused (asked again or no verdict): ${refused.length} (${realRows ? ((100 * refused.length) / realRows).toFixed(1) : "0"} %)`);
    console.log(`     questions asked more than twice: ${repeats.length}; sessions that did not finish: ${unfinished}`);
    for (const line of codeStored.slice(0, 12)) console.log(`       code path stored: ${line}`);
    for (const line of modelStored.slice(0, 12)) console.log(`       model stored:     ${line}`);
    for (const line of refused.slice(0, 8)) console.log(`       refused:          ${line}`);
    assert.equal(codeStored.length, 0, `${codeStored.length} non-answers stored by a code path`);
    assert.equal(repeats.length, 0, `${repeats.length} questions asked more than twice`);
    assert.equal(unfinished, 0, `${unfinished} sessions did not finish`);
  });
} else console.log("skip bench, the real model (no model route in the environment)");

await check("speech route: only the agent's own lines are speakable (a read-back or a saved line is not); free text is still refused", async () => {
  const speak = async (text) => (await fetch(`${url}/api/note-agent/speech`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) })).status;
  // Allowed lines pass the allow-list and reach the key check (503 with no key); refused text is 400.
  for (const line of ["State the diagnosis.", "State the type of anaesthesia.", "Any complication?"]) assert.notEqual(await speak(line), 400, `refused: ${line}`);
  for (const line of ["Tell the patient to leave the building.", 'Write "a drain in the pelvis" as Drains? Say yes, or state it again.', "No earlier text is held for Findings. Saved: The tumour was 4 cm.", "Saved: anything"]) assert.equal(await speak(line), 400, `spoken: ${line}`);
});
// ---- X1: an aborted request leaves no uncaught exception in the server output ------------------------------------------------------------------------
await check("X1: 40 media requests closed after the first bytes (whole file and range) leave no uncaught exception in the server output", async () => {
  const log = join(work, "x1.log");
  const fd = openSync(log, "w");
  port = await freePort();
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
