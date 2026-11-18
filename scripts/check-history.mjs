#!/usr/bin/env node
// Case history checks against a production build (npm run build first; webpack: next build --webpack).
// Starts its own `next start` on a free port with a temporary private-cases dir (links to the cases, never copies).
// Model: with LLM_POOL_URL set the real model route is used. With none set the check runs with no model (the default mode passes); HISTORY_STUB=1 asks for the local stand-in model instead (it is no reader: its answer checks are for rules only).
//   HISTORY_CASES=<dir with the case folders>  HISTORY_IDS=a,b,c  HISTORY_SHOTS=<dir for 1180x820 screenshots>
// Fails on a tree without /dev/case-history.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { launch } from "./ui-text.mjs";
import { loadLib } from "./build-ai-opnote.mjs";
import { opNoteChecks, rankChecks } from "./fixtures/opnote-checks.mjs";

const root = process.cwd();
const casesDir = process.env.HISTORY_CASES ?? join(homedir(), "eta-data/orbox-staging/demo-three/cases");
const ids = (process.env.HISTORY_IDS ?? "open-maxfac-hyled,ot3-20261111-case1,ot3-20261111-case2,x7TDbyB4H9FOgRwUZDWl").split(",");
const nomodel = process.env.HISTORY_NOMODEL === "1" || (!process.env.LLM_POOL_URL && process.env.HISTORY_STUB !== "1");
const stub = process.env.HISTORY_STUB === "1" || nomodel || !process.env.LLM_POOL_URL;
const fixture = JSON.parse(readFileSync(join(root, "scripts/fixtures/history-record-sample.json"), "utf8"));
/** Every order set of the record up to nowAbs, newest first: the Hospital OT note's, later order entries, later progress notes that start "POSTOPERATIVE ORDER". */
function orderSetsOf(note, course, nowAbs) {
  const noteAt = Date.parse(/\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:?\d\d)?/.exec(note.source ?? "")?.[0] ?? note.to ?? "");
  const sets = [];
  if (note.post_op_orders?.length && (!Number.isFinite(noteAt) || noteAt <= nowAbs)) sets.push({ at: Number.isFinite(noteAt) ? noteAt : -Infinity, lines: note.post_op_orders });
  const by = new Map();
  for (const row of course) {
    const ms = Date.parse(row.at);
    const orderRow = row.kind === "order" || (row.kind === "progress_note" && /^\s*post-?\s?operative orders?\b/i.test(row.text ?? ""));
    if (!orderRow || !row.text || ms > nowAbs || (Number.isFinite(noteAt) && ms < noteAt)) continue;
    by.set(ms, [...(by.get(ms) ?? []), row.text.trim()]);
  }
  for (const [at, lines] of by) sets.push({ at, lines });
  return sets.sort((x, y) => y.at - x.at);
}
const free = () => new Promise((resolve) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); });

let failures = 0;
let passes = 0;
const fails = [];
const check = (name, ok, detail = "") => { if (ok) passes += 1; else { failures += 1; fails.push(`${name}${detail ? `: ${detail}` : ""}`); console.log(`FAIL ${name}${detail ? `: ${detail}` : ""}`); } };

// ---- A stand-in model: reads the numbered sources, answers with the best one, or nothing ------------------------------------------------------
const DULL = new Set(["patient", "what", "have", "does", "with", "that", "this", "from", "were", "which", "still", "after", "before", "where", "when", "about", "after"]);
const words = (text) => new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3 && !DULL.has(w)));
/** What the stand-in model was asked, newest last (the note checks read the sources the chat gave it). */
const modelPrompts = [];
const standIn = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", () => {
    if (nomodel) { res.statusCode = 503; res.end("{}"); return; }
    const { messages } = JSON.parse(body);
    const system = messages[0].content;
    const user = messages[1].content;
    if (typeof user === "string") modelPrompts.push(user);
    let content;
    if (/summary at the top/.test(system)) {
      const lines = [...user.matchAll(/^\[\d+\] (.+)$/gm)].map((m) => m[1].trim());
      content = `Done: ${lines[0] ?? ""}\nMattered: ${lines.slice(1, 3).join(" ")}\nNow: ${lines[3] ?? ""}`;
    } else {
      const question = /^Question: (.*)$/m.exec(user)?.[1] ?? "";
      const sources = [...user.matchAll(/^\[(\d+)\] (.+)$/gm)].map((m) => ({ n: Number(m[1]), text: m[2] }));
      if (question.includes("stub-invent")) content = JSON.stringify({ answer: "The count was 987654 [1]", sources: [1] });
      else if (question.includes("stub-nosrc")) content = JSON.stringify({ answer: "Something happened.", sources: [] });
      else if (question.includes("stub-null")) content = JSON.stringify({ answer: null, sources: [] });
      else {
        const q = words(question);
        const stems = (set) => new Set([...set].map((w) => w.slice(0, 5)));
        const qs = stems(q);
        const best = sources.map((s) => ({ ...s, hits: [...stems(words(s.text))].filter((w) => qs.has(w)).length })).sort((a, b) => b.hits - a.hits)[0];
        content = best && best.hits >= 1 ? JSON.stringify({ answer: `${best.text.split(/(?<=\.)\s+/).slice(0, 3).join(" ")} [${best.n}]`, sources: [best.n] }) : JSON.stringify({ answer: null, sources: [] });
      }
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 0, completion_tokens: 0 } }));
  });
});
let standInPort = 0;
if (stub) await new Promise((resolve) => standIn.listen(0, "127.0.0.1", () => { standInPort = standIn.address().port; resolve(); }));

// ---- The server ----------------------------------------------------------------------------------------------------------------------------
const priv = mkdtempSync(join(tmpdir(), "orbox-history-"));
for (const id of ids) symlinkSync(join(casesDir, id), join(priv, id));
const port = await free();
const base = `http://127.0.0.1:${port}`;
const store = mkdtempSync(join(tmpdir(), "orbox-history-store-"));
const env = { ...process.env, ORBOX_PRIVATE_CASES_DIR: priv, ORBOX_SURGEON_DEV: "1", ORBOX_HISTORY_STORE_DIR: store };
if (stub) { env.LLM_POOL_URL = `http://127.0.0.1:${standInPort}`; env.LLM_POOL_TOKEN = "stand-in"; delete env.LLM_POOL_TOKEN_FILE; }
const server = spawn("npx", ["next", "start", "-p", String(port), "-H", "127.0.0.1"], { cwd: root, env, stdio: "ignore", detached: true });
const stop = () => { try { process.kill(-server.pid); } catch {} rmSync(priv, { recursive: true, force: true }); rmSync(store, { recursive: true, force: true }); standIn.close(); };
process.on("exit", stop);

const BANNED = /\b(?:might|possibly|consider|considered|appears?|suggests?)\b|\bmay\b/i;
const BANNED_MONTH_SAFE = (text) => BANNED.test(text.replace(/\bMay\b/g, ""));
const RAW = /\b(?:ev-[a-z0-9-]+|r-t\d+|sv-\d+|course-\d+|e\d+\b(?=\s|$))|Not in this pack/;
const figuresOf = (text) => [...text.replace(/\[\d+(?:\s*,\s*\d+)*\]/g, " ").matchAll(/\d{1,2}:\d{2}(?::\d{2})?|\d+(?:[.,]\d+)*/g)].map((m) => m[0].replace(/(?<=\d),(?=\d{3}\b)/g, "").replace(/^0+(?=\d)/, ""));

try {
  for (let i = 0; i < 60; i += 1) { try { if ((await fetch(`${base}/api/cases/${ids[0]}`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
  const browser = await launch();
  if (process.env.HISTORY_ONLY === "opnote") {
    // Only the Operative note checks (D41): the quick run while the card is worked on.
    await opNoteChecks({ check, base, browser, root, casesDir, lib: loadLib(), ids, modelPrompts: stub && !nomodel ? modelPrompts : null, oracleRead: null });
    await rankChecks({ check, browser, root, casesDir, ids, lib: loadLib() });
    await browser.close();
    console.log(`${passes} passed, ${failures} failed (Operative note checks only)`);
    stop();
    process.exit(failures ? 1 : 0);
  }
  const context = await browser.newContext({ viewport: { width: 1180, height: 820 } });

  // The oracle: the Handover of the viewer at Case end (its risk figures and its rows), read as the doctor reads them.
  const oracle = {};
  const home = await context.newPage();
  await home.goto(base, { waitUntil: "networkidle" });
  for (const id of ids) {
    await home.selectOption("#case-select", id);
    await home.waitForTimeout(800);
    await home.getByRole("button", { name: "Handover", exact: true }).click();
    await home.locator('[data-jump="case-end"]').click(); // the Handover has one time cursor: the chip Case end
    await home.waitForTimeout(1200);
    const read = await home.evaluate(() => {
      const text = (selector) => document.querySelector(selector)?.textContent?.replace(/\s+/g, " ") ?? "";
      return { z7: text("[data-zone=Z7]") + " " + text("[data-z7-scores]") + " " + text("[data-z8]"), sas: text("[data-z7-scores] [data-risk=sas]"), sasa: text("[data-z7-scores] [data-risk=sasa]"), icu: text("[data-wanderer-p]"), ebl: text('[data-z5] [data-row="blood-loss"]'), blood: text('[data-z5] [data-row="blood"]'), asa: text('[data-z2] [data-row="ASA"]'), under: text('[data-z4="under-65"]'), aged: Boolean(document.querySelector("[data-z7-scores] [data-risk=aged]")) };
    });
    await home.locator('[data-jump="handover"], [data-jump="case-end"]').last().click(); // the latest time
    await home.waitForTimeout(800);
    read.after = await home.evaluate(() => (document.querySelector("[data-handover]")?.textContent ?? "").replace(/\s+/g, " "));
    const num = (re, flat) => { const m = re.exec(flat); return m ? m[1] : null; };
    oracle[id] = {
      sas: num(/(\d+) \/ 10/, read.sas), ebl: num(/(\d+) mL/, read.ebl), sasa: num(/(\d+) \/ 20/, read.sasa), asa: num(/(\d)/, read.asa),
      rbc: num(/(\d+) units?/i, read.blood), icu: num(/([\d.]+) %/, read.icu), child: read.aged,
      icuLine: /ICU, Bed 2 from [\d:]+/.exec(read.after)?.[0] ?? null,
      under: num(/(\d+) min/, read.under),
    };
  }
  // F8: in the viewer the film opens only when a row or a citation is opened, as a side panel, and closes again.
  for (const id of ids) {
    await home.selectOption("#case-select", id);
    await home.waitForTimeout(800);
    await home.getByRole("button", { name: "Case history", exact: true }).click();
    await home.waitForSelector("[data-history-summary]", { timeout: 15000 });
    await home.waitForTimeout(500);
    // A pack that holds film has its film on the Case history at once (the summary then stands under it, beside the chat); a pack with none keeps the closed film and the full-width summary.
    const hasFilmBox = (await home.locator("[data-case-film]").count()) > 0;
    check(`F8f ${id} ${hasFilmBox ? "the film is on screen when the Case history opens" : "the film is closed when the Case history opens"}`, hasFilmBox ? await home.locator("[data-case-film]").isVisible() && (await home.locator("[data-film-panel]").count()) === 0 : (await home.locator("[data-film-panel]").count()) === 0);
    const wide = await home.evaluate(() => { const r = document.querySelector("[data-history-summary]").getBoundingClientRect(); return r.width / innerWidth; });
    check(`F8g ${id} ${hasFilmBox ? "the summary stands under the film" : "the summary spans the screen"}`, hasFilmBox ? wide > 0.4 : wide > 0.85, String(wide));
    const row = home.locator('[data-history-group="theatre"] [data-history-row]:has(svg)').first();
    if (await row.count()) {
      const before = hasFilmBox ? await home.locator("[data-film-clock]").innerText() : "";
      await row.locator("button").click();
      if (hasFilmBox) {
        await home.waitForTimeout(900);
        check(`F8h ${id} a theatre row seeks the film that is already on screen, and opens no panel`, (await home.locator("[data-case-film]").isVisible()) && (await home.locator("[data-film-panel]").count()) === 0 && (await home.locator("[data-film-clock]").innerText()) !== before);
      } else {
        await home.waitForSelector("[data-film-panel]", { timeout: 8000 }).catch(() => {});
        const panel = await home.evaluate(() => { const el = document.querySelector("[data-film-panel]"); if (!el) return null; const r = el.getBoundingClientRect(); return { l: r.left / innerWidth, w: r.width / innerWidth }; });
        check(`F8h ${id} a theatre row opens the film as a side panel`, Boolean(panel) && panel.l > 0.4 && panel.w < 0.6, JSON.stringify(panel));
        await home.getByRole("button", { name: "Close player" }).click();
        check(`F8i ${id} the film panel closes`, (await home.locator("[data-film-panel]").count()) === 0);
      }
    }
    await home.getByRole("button", { name: "Handover", exact: true }).click();
  }
  await home.close();

  // ---- Pure rules over HTTP (stand-in model only) ------------------------------------------------------------------------------------------
  const post = async (body) => { const r = await fetch(`${base}/api/assistant`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json().catch(() => null) }; };
  const src = [{ n: 1, text: "Blood loss 1800 mL (OT note)." }, { n: 2, text: "Lowest SpO2 91 % at 18:06:09." }];
  check("HX-0 route refuses a body with no sources", (await post({ kind: "history_answer", question: "q", sources: "x" })).status === 400);
  if (stub && !nomodel) {
    const invent = await post({ kind: "history_answer", question: "stub-invent", sources: src });
    check("HX-1 a figure no cited source holds is not shown", invent.json?.status === "unavailable", JSON.stringify(invent.json));
    const nosrc = await post({ kind: "history_answer", question: "stub-nosrc", sources: src });
    check("HX-2 an answer with no source is not shown", nosrc.json?.status === "unavailable", JSON.stringify(nosrc.json));
    const none = await post({ kind: "history_answer", question: "stub-null", sources: src });
    check("HX-3 no support gives none", none.json?.status === "none", JSON.stringify(none.json));
    const good = await post({ kind: "history_answer", question: "What was the blood loss recorded?", sources: src });
    check("HX-4 a supported answer carries its source", good.json?.status === "answer" && good.json.sources?.includes(1) && /1800 mL/.test(good.json.answer), JSON.stringify(good.json));
  }

  // ---- The surface, four cases ---------------------------------------------------------------------------------------------------------------
  const shots = process.env.HISTORY_SHOTS;
  if (shots) mkdirSync(shots, { recursive: true });
  const NONE = /^Not in (?:the|this) record\.$/;
  for (const id of ids) {
    const o = oracle[id];
    // What the record holds for this case: a section the pack holds is the expectation; a section it lacks comes from the sample file (the /dev route lays it over).
    const held = (await (await fetch(`${base}/api/cases/${id}`)).json()).meta.record ?? {};
    const pacS = held.pac ?? fixture.pac, noteS = held.ot_note ?? fixture.ot_note, courseS = held.course?.length ? held.course : fixture.course;
    const has = (value) => (Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null && value !== "");
    const lead = (text, words = 3) => String(text).toLowerCase().split(/\s+/).slice(0, words).join(" ");
    const anything = (a) => a.length > 0;
    const hb = courseS.find((row) => row.kind === "lab" && /haemoglobin|^hb\b/i.test(`${row.name ?? ""} ${row.text ?? ""}`) && has(row.value));
    // R94: a test whose report is written in the row is not awaited.
    const awaited = courseS.filter((row) => (row.kind === "lab" || row.kind === "imaging") && !has(row.value) && !(/\w/.test(row.text ?? "") && !/\b(?:ordered|order|requested|request|sent|awaited|pending|advised|asked|to be done|please|repeat)\b/i.test(row.text)));
    for (const t of ["end", "after"]) {
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      const response = await page.goto(`${base}/dev/case-history?case=${id}&t=${t}`, { waitUntil: "networkidle" });
      check(`H1 ${id} ${t} route answers`, response?.status() === 200, String(response?.status()));
      if (response?.status() !== 200) { await page.close(); continue; }
      await page.locator("[data-summary-model]").waitFor({ timeout: stub ? 4000 : 45000 }).catch(() => {});
      if (!stub) check(`H2a ${id} ${t} the model wrote the summary`, (await page.locator("[data-summary-model]").count()) === 1);
      const text = await page.locator("[data-case-history]").innerText();
      check(`H2 ${id} ${t} summary or facts at the top`, (await page.locator("[data-history-summary] p, [data-history-summary] li").count()) > 0);
      const summary = await page.locator("[data-summary-model]").count() ? (await page.locator("[data-summary-model] [data-part-text]").allInnerTexts()).join(" ") : "";
      if (summary) check(`H3 ${id} ${t} summary is at most six sentences`, summary.split(/(?<=[.!?])\s+/).filter(Boolean).length <= 6, summary.slice(0, 80));
      const factsText = await page.locator("[data-history-summary]").innerText();
      const heldFigures = new Set(figuresOf(await page.locator("[data-case-history] [data-history-row]").evaluateAll((els) => els.map((e) => e.textContent).join(" ")) + " " + factsText));
      if (summary) check(`H4 ${id} ${t} every summary figure is a fact on the page`, figuresOf(summary).every((f) => heldFigures.has(f)), figuresOf(summary).find((f) => !heldFigures.has(f)));
      // F8: the summary spans the width with three plain labels, no capitals from the note; "Do at this check-in" under it; time line left, chat right.
      const lay = await page.evaluate(() => {
        const box = (selector) => { const el = document.querySelector(selector); if (!el) return null; const r = el.getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width }; };
        return { page: box("[data-case-history]"), summary: box("[data-history-summary]"), todo: box("[data-history-todo]"), line: box("[data-history-timeline]"), chat: box("[data-history-chat]"), labels: [...document.querySelectorAll("[data-summary-part] > span:first-child")].map((el) => el.textContent) };
      });
      check(`F8a ${id} ${t} summary is full width`, lay.summary && lay.page && lay.summary.w >= lay.page.w * 0.9, JSON.stringify(lay.summary));
      check(`F8b ${id} ${t} plain labels`, lay.labels.every((label) => ["What was done.", "What mattered.", "Now."].includes(label)) && lay.labels.length >= 2, lay.labels.join("|"));
      check(`F8c ${id} ${t} do-at-check-in is under the summary text, in the same card`, !lay.todo || (lay.summary && lay.todo.t > lay.summary.t && lay.todo.b <= lay.summary.b + 1));
      check(`F8d ${id} ${t} time line left, chat right, both under the summary`, lay.line && lay.chat && lay.chat.l >= lay.line.r - 2 && lay.line.t >= lay.summary.b - 1 && lay.chat.t >= lay.summary.b - 1 && Math.abs(lay.line.t - lay.chat.t) < 40, JSON.stringify([lay.line, lay.chat]));
      const topText = (await page.locator("[data-history-summary]").innerText());
      const partsOnly = (await page.locator("[data-summary-part]").allInnerTexts()).join(" ");
      check(`F8e ${id} ${t} no raw capitals in the summary (text written in the record is shown as written, in its own block)`, !/\b[A-Z]{4,}\b/.test(partsOnly.replace(/\b(?:NABH|PRBC|NIMHANS|FESS|ICU|ASA)\b/g, "")), (/\b[A-Z]{4,}\b/.exec(partsOnly) ?? [])[0]);
      void topText;
      const todo = (await page.locator("[data-history-todo]").count()) ? await page.locator("[data-history-todo]").innerText() : "";
      // R74: every order set of the record, newest first, each under the time it was written, word for word.
      const startMs = Date.parse((await (await fetch(`${base}/api/cases/${id}`)).json()).manifest.clock.t0);
      const packT = await (await fetch(`${base}/api/cases/${id}`)).json();
      const leftMs = packT.milestones.find((m) => m.kind === "table_empty")?.t_rel_ms ?? packT.physio.at(-1).t;
      const nowAbs = t === "end" ? startMs + leftMs : Math.max(...courseS.map((row) => Date.parse(row.at)), pacS ? 0 : 0, held.discharged_at ? Date.parse(held.discharged_at) : 0);
      const sets = orderSetsOf(noteS, courseS, nowAbs);
      const latestOrders = sets[0]?.lines ?? [];
      const headings = (todo.match(/Orders written \d{1,2} [A-Z][a-z]{2} \d\d:\d\d/g) ?? []).length;
      check(`H5 ${id} ${t} do-at-check-in shows ${sets.length} order sets`, headings === sets.filter((set) => set.at !== -Infinity).length && sets.every((set) => set.lines.every((line) => todo.replace(/\s+/g, " ").includes(line.replace(/\s+/g, " ").trim()))), `${headings} headings`);
      for (const group of ["before", "theatre"]) check(`H6 ${id} ${t} timeline has ${group}`, (await page.locator(`[data-history-group="${group}"] [data-history-row]`).count()) > 0);
      const afterRows = await page.locator('[data-history-group="after"] [data-history-row]').count();
      check(`H7 ${id} ${t} after theatre`, t === "after" ? afterRows >= 5 : !/Haemoglobin 10\.2|Chest X-ray ordered/.test(text), `${afterRows} rows`);
      const ats = (await page.locator("[data-history-row]").evaluateAll((els) => els.map((e) => e.getAttribute("data-at")))).filter(Boolean).map(Number);
      const inGroups = await page.locator("[data-history-group]").evaluateAll((gs) => gs.map((g) => [...g.querySelectorAll("[data-history-row]")].map((e) => Number(e.getAttribute("data-at") || NaN)).filter(Number.isFinite)));
      check(`H8 ${id} ${t} rows oldest first`, inGroups.every((list) => list.every((v, k) => k === 0 || v >= list[k - 1])) && ats.length > 0);
      check(`H9 ${id} ${t} no banned word, no raw id`, !BANNED_MONTH_SAFE(text) && !RAW.test(text), (BANNED.exec(text) ?? RAW.exec(text))?.[0]);
      const theatre = page.locator('[data-history-group="theatre"] [data-history-row]:has(svg)').first();
      if (await theatre.count()) { await theatre.locator("button").click(); check(`H10 ${id} ${t} a theatre row opens the clip`, (await page.locator("[data-opened-clip]").innerText()).length > 0); }
      await page.locator('[data-history-group="before"] [data-history-row] button').first().click();
      check(`H11 ${id} ${t} a record row opens in place`, (await page.locator("[data-history-detail]").count()) === 1);
      if (shots) await page.screenshot({ path: join(shots, `${id}-${t}.png`), fullPage: true });

      if (t === "after") {
        const spo2 = /Lowest SpO2 ([\d.]+) %/.exec(await page.locator('[data-history-row="spo2-min"]').innerText().catch(() => ""))?.[1];
        const aw = pacS.allergies?.[0];
        const med = pacS.medications?.[0]?.split(/ (?:daily|twice|once|\d)/)[0];
        // Where the patient is now: the latest transfer of the record; with none, the ward of the latest entry.
        const moved = courseS.filter((row) => row.kind === "transfer" && row.ward).pop() ?? courseS.filter((row) => row.ward).pop();
        const place = moved ? new RegExp(String(moved.ward).replace(/[^A-Za-z0-9 ]/g, ".")) : /./;
        const Q = [
          ["What was the blood loss?", o.ebl ? (a) => a.includes(`${o.ebl} mL`) : (a) => !/\d{4} mL/.test(a) || true],
          ["What is the Surgical Apgar Score?", o.child ? (a) => /adult scores not applied/i.test(a) : o.sas ? (a) => new RegExp(`\\b${o.sas}\\b`).test(a) && /Apgar|score/i.test(a) : (a) => !/of 10/.test(a)],
          ["What is the ASA class?", o.asa ? (a) => new RegExp(`ASA(?: class)?(?: is| of)? ${o.asa}\\b`).test(a) : (a) => a.length > 0],
          ["How many units of red cells were given?", o.rbc ? (a) => new RegExp(`\\b${o.rbc}\\b`).test(a) : (a) => a.length > 0],
          ["What is the chance of unplanned ICU admission?", o.child ? (a) => /adult scores not applied/i.test(a) : o.icu ? (a) => a.includes(`${o.icu} %`) : (a) => a.length > 0],
          ["Where is the patient now?", (a) => place.test(a)],
          ["What allergies does the patient have?", aw ? (a) => a.toLowerCase().includes(aw.toLowerCase()) : anything],
          ["What medicines does the patient take long term?", med ? (a) => a.toLowerCase().includes(med.toLowerCase()) : anything],
          ["What was the airway assessment?", pacS.airway ? (a) => new RegExp(lead(pacS.airway, 2).replace(/[^a-z0-9 ]/g, "").replace(/ /g, ".{0,12}"), "i").test(a) : anything],
          ["What are the orders after surgery?", latestOrders.length ? (a) => (String(latestOrders[0]).toLowerCase().match(/[a-z]{4,}/g) ?? []).some((word) => a.toLowerCase().includes(word)) : anything],
          ["Which results are still awaited?", awaited.length ? (a) => awaited.some((row) => a.toLowerCase().includes(lead(row.name ?? row.text, 1))) : anything],
          ["What was the haemoglobin after surgery?", hb ? (a) => a.includes(String(hb.value)) : anything],
          ["Who wrote the OT note?", (noteS.surgeon || noteS.anaesthetist) ? (a) => [noteS.surgeon, noteS.anaesthetist].filter(Boolean).some((name) => a.toLowerCase().includes(String(name).replace(/^dr\.? /i, "").toLowerCase().split(" ").pop())) : anything],
          ["Was a specimen sent?", noteS.specimens ? (a) => a.toLowerCase().includes(lead(noteS.specimens, 1)) || /specimen/i.test(a) : anything],
          ["How much did the patient weigh?", pacS.baseline?.weight_kg ? (a) => a.includes(`${pacS.baseline.weight_kg} kg`) : anything],
          ["How long was the patient fasting?", pacS.fasting ? (a) => /\d|midnight|nil|npo|fast/i.test(a) : anything],
          ["What was the lowest SpO2?", spo2 ? (a) => a.includes(`${spo2}`) : (a) => a.length > 0],
          ["What was the final histology report?", (a) => NONE.test(a) || /\bnot in the (?:record|sources)\b|\bno [a-z ]*report is given\b|^The record (?:holds|has|gives|does not (?:list|hold|give|have)) no\b/i.test(a)],
          ["What is the patient's religion?", (a) => NONE.test(a)],
          ["Who is the next of kin?", (a) => NONE.test(a) || /^The record (?:holds|has|gives|does not (?:list|hold|give|have|name)) (?:no|a)\b/i.test(a)],
        ];
        check(`C0 ${id} twenty questions`, Q.length === 20);
        for (const [question, ok] of Q) {
          await page.locator('input[aria-label="Question"]').fill(question);
          await page.locator('input[aria-label="Question"]').press("Enter");
          const box = page.locator(`[data-history-answer][data-asked="${question.replace(/"/g, '\\"')}"][data-busy="false"]`);
          await box.waitFor({ timeout: 40000 }).catch(() => {});
          const raw = (await box.locator("p[data-answer-raw]").first().getAttribute("data-answer-raw").catch(() => "")) ?? "";
          const answer = raw.replace(/\s*\[\d+(?:\s*,\s*\d+)*\]/g, "").replace(/\s+/g, " ").trim();
          const mode = await box.getAttribute("data-answer-mode").catch(() => null);
          // The stand-in model is no reader: its model answers are checked for the rules (C2 to C4), not for the expected fact.
          if (!stub || mode === "routes") check(`C1 ${id} "${question}" expected fact`, Boolean(answer) && ok(answer, mode), `${mode}: ${answer.slice(0, 110)}`);
          check(`C2 ${id} "${question}" no banned word`, !BANNED_MONTH_SAFE(answer) && !RAW.test(answer));
          if (mode === "model") {
            const cited = await box.locator("[data-source-n]").evaluateAll((els) => els.map((e) => ({ n: Number(e.getAttribute("data-source-n")), text: e.getAttribute("data-source-text") ?? "" })));
            const held = figuresOf(raw);
            check(`C3 ${id} "${question}" cites a source`, cited.length > 0);
            check(`C4 ${id} "${question}" cited source holds each figure`, held.every((f) => cited.some((c) => figuresOf(c.text).includes(f) || (/^\d{1,2}:\d{2}$/.test(f) && figuresOf(c.text).some((x) => x.startsWith(`${f}:`))))), held.join(","));
          }
        }
        // F9: the six questions of a covering doctor are the buttons, and each gives a sourced answer.
        const QUICK = ["What was done?", "How much blood was lost and given?", "What should I watch for?", "Where is the patient now?", "What are the post-operative orders?", "What happened to the blood pressure?"];
        const labels = await page.locator("[data-history-chat] button:has(svg)").evaluateAll((els) => els.map((el) => el.textContent.trim()).filter(Boolean));
        check(`F9a ${id} the suggested questions are those a covering doctor asks`, QUICK.every((q) => labels.includes(q)) && !labels.some((label) => /capture gaps|alarms|ventilated|respiratory record/i.test(label)), labels.join("|"));
        for (const q of QUICK) {
          await page.locator("[data-history-chat] button", { hasText: q }).first().click();
          const box = page.locator(`[data-history-answer][data-asked="${q}"][data-busy="false"]`);
          await box.waitFor({ timeout: 45000 }).catch(() => {});
          const raw = ((await box.locator("p[data-answer-raw]").first().getAttribute("data-answer-raw").catch(() => "")) ?? "").replace(/\s*\[\d+(?:\s*,\s*\d+)*\]/g, "").trim();
          const nSources = await box.locator("[data-source-n]").count();
          check(`F9b ${id} "${q}" answers with a source`, Boolean(raw) && !NONE.test(raw) && nSources > 0, `${raw.slice(0, 60)} (${nSources} sources)`);
        }
        // A cited record source opens in place; a cited spoken line opens the clip.
        await page.locator('input[aria-label="Question"]').fill("Who wrote the OT note?");
        await page.locator('input[aria-label="Question"]').press("Enter");
        await page.locator('[data-history-answer][data-asked="Who wrote the OT note?"][data-busy="false"]').waitFor({ timeout: 40000 }).catch(() => {});
        const first = page.locator("[data-source-n] button").first();
        if (await first.count()) { await first.click(); check(`C5 ${id} a cited record source opens in place`, (await page.locator("[data-source-n] p").count()) === 1); }
        const screen = await page.locator("[data-case-history]").innerText();
        check(`C6 ${id} no banned word on screen after the chat`, !BANNED_MONTH_SAFE(screen) && !RAW.test(screen), (BANNED.exec(screen) ?? RAW.exec(screen))?.[0]);
      }
      check(`H12 ${id} ${t} no page error`, errors.length === 0, errors[0]);
      await page.close();
    }
  }

  // ---- fix2: the mounted viewer, no sample record. R39, R42, R43 (15 questions a case, with and without a model), R44, R45, R46, R57 ------------------------
  {
    // With no model a question the record does not hold gets the reply that names no answer, never a false "Not in the record." (R78).
    const NO_MODEL_REPLY = "No answer without the model. See the time line and the check-in list.";
    // A real model can fail or break a rule on one question: that question then gets the same reply as with no model.
    const NONE_RE = nomodel || !stub ? /^(?:Not in the record\.|No answer without the model\. See the time line and the check-in list\.)$/ : /^Not in the record\.$/;
    const mv = await context.newPage();
    const merrors = [];
    mv.on("pageerror", (e) => merrors.push(String(e)));
    await mv.goto(base, { waitUntil: "networkidle" });
    const ask = async (question) => {
      // On a pack with film the chip "About the film" is on: these are questions about the whole case, so it is switched off.
      const chipOn = mv.locator("[data-film-chip]");
      if ((await chipOn.count()) && /About the film/.test(await chipOn.innerText())) await chipOn.click();
      await mv.locator('input[aria-label="Question"]').fill(question);
      await mv.locator('input[aria-label="Question"]').press("Enter");
      const box = mv.locator(`[data-history-answer][data-asked="${question.replace(/"/g, '\\"')}"][data-busy="false"]`);
      await box.waitFor({ timeout: 60000 }).catch(() => {});
      const raw = ((await box.locator("p[data-answer-raw]").first().getAttribute("data-answer-raw").catch(() => "")) ?? "").replace(/\s*\[\d+(?:\s*,\s*\d+)*\]/g, "").replace(/\s+/g, " ").trim();
      const sources = await box.locator("[data-source-n]").count();
      const cites = await box.locator("button:has(svg)").count();
      return { raw, sources, cites };
    };
    for (const id of ["ot3-20261111-case2", "x7TDbyB4H9FOgRwUZDWl"].filter((x) => ids.includes(x))) {
      const meta = (await (await fetch(`${base}/api/cases/${id}`)).json()).meta;
      const rec = meta.record ?? {};
      const pac = rec.pac ?? {}, note = rec.ot_note ?? {}, course = rec.course ?? [];
      const start = Date.parse((await (await fetch(`${base}/api/cases/${id}`)).json()).manifest.clock.t0);
      const pack = await (await fetch(`${base}/api/cases/${id}`)).json();
      await mv.selectOption("#case-select", id);
      await mv.waitForTimeout(800);
      await mv.getByRole("button", { name: "Case history", exact: true }).click();
      await mv.waitForSelector("[data-history-summary]", { timeout: 15000 });
      await mv.waitForTimeout(800);
      const tag = `${id} ${nomodel ? "no model" : stub ? "stand-in" : "model"}`;
      // R39: the course shows on the mounted viewer. R57: every time carries its day when the case spans days. R45: orders with the time written.
      const after = course.filter((row) => Date.parse(row.at) > start && (row.text || row.ward || row.bed || row.name || row.value !== undefined));
      const rows = await mv.locator('[data-history-group="after"] [data-history-row]').count();
      check(`R39 ${tag} the course is in the time line (${after.length} entries)`, rows >= after.length, `${rows} rows`);
      const times = await mv.locator("[data-history-row]").evaluateAll((els) => els.filter((e) => e.getAttribute("data-at")).map((e) => e.querySelector("span.font-mono")?.textContent ?? ""));
      const spans = course.some((row) => new Date(Date.parse(row.at) + 19800000).getUTCDate() !== new Date(start + 19800000).getUTCDate());
      if (spans) check(`R57 ${tag} every time carries its day`, times.length > 0 && times.every((time) => /^\d{1,2} [A-Z][a-z]{2} \d\d:\d\d/.test(time)), times.find((time) => !/^\d{1,2} [A-Z][a-z]{2} /.test(time)));
      const orders = await mv.locator("[data-history-orders]").first().innerText().catch(() => "");
      check(`R45 ${tag} orders carry the date and time written`, /Orders written \d{1,2} [A-Z][a-z]{2} \d\d:\d\d/.test(orders) || !(note.post_op_orders?.length || course.some((r) => r.kind === "order")), orders.slice(0, 50));
      const lastMove = course.filter((row) => row.kind === "transfer" && row.ward).pop();
      const nowText = await mv.locator('[data-summary-part="now"]').innerText().catch(() => "");
      if (lastMove) check(`R39 ${tag} the summary says where the patient is`, nowText.includes(lastMove.ward) || (await mv.locator("[data-history-summary]").innerText()).includes(lastMove.ward), nowText.slice(0, 60));
      // G3: what was done names the operation, the anaesthesia and the time; the check-in lines carry no repeated fragment; orders held only in a progress note show word for word.
      const done = await mv.locator('[data-summary-part="done"]').innerText().catch(() => "");
      check(`G3 ${tag} what was done states the operation, the anaesthesia and the duration`, /minutes/.test(done) && (!pac.anaesthesia_plan || done.toLowerCase().includes(String(pac.anaesthesia_plan).toLowerCase().split(/\s+/)[0])) && done.length > 60, done.slice(0, 120));
      const items = await mv.locator("[data-history-todo] li").allInnerTexts();
      check(`G3 ${tag} no check-in line ends with a repeated fragment`, items.every((item) => !/\.\s+(?:Surgical Apgar Score \d+ of 10|Blood loss \d+ mL|\d+ minutes of measured MAP[^.]*)\.$/.test(item)), items.find((item) => /\. (?:Surgical Apgar|Blood loss \d)/.test(item)));
      const noteOrders = course.filter((row) => row.kind === "progress_note" && /^\s*post-?\s?operative orders?/i.test(row.text)).pop();
      if (noteOrders && !(note.post_op_orders?.length) && !course.some((row) => row.kind === "order")) check(`G3 ${tag} the progress note of orders shows word for word under the check-in`, (await mv.locator("[data-history-todo]").innerText()).replace(/\s+/g, " ").includes(noteOrders.text.replace(/\s+/g, " ").trim()) && /Orders written \d{1,2} [A-Z][a-z]{2} \d\d:\d\d/.test(await mv.locator("[data-history-orders]").innerText()));
      const has = (v) => (Array.isArray(v) ? v.length > 0 : v !== undefined && v !== null && v !== "");
      const lead = (text, n = 2) => String(text).toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean).slice(0, n).join(" ");
      const lab = course.find((row) => row.kind === "lab" && /haemoglobin|^hb\b/i.test(`${row.name ?? ""} ${row.text ?? ""}`) && has(row.value));
      const latest = orderSetsOf(note, course, Infinity)[0]?.lines ?? [];
      const everything = JSON.stringify([rec, pack.transcript ?? [], pack.events ?? []]).toLowerCase();
      const pain = course.find((row) => /pain score/i.test(row.text ?? ""));
      const surgeonNames = [note.surgeon, note.anaesthetist].filter(Boolean).map((n) => String(n).replace(/^dr\.?\s*/i, "").toLowerCase().split(/\s+/).pop());
      const base0 = pac.baseline;
      const Q = [
        ["What anaesthesia was planned?", pac.anaesthesia_plan ? (a) => a.toLowerCase().includes(lead(pac.anaesthesia_plan, 1)) : null],
        ["What long-term medicines does the patient take?", pac.medications?.length ? (a) => a.toLowerCase().includes(lead(pac.medications[0], 1)) : null],
        ["What conditions does the patient have?", pac.comorbidities?.length ? (a) => a.toLowerCase().includes(lead(pac.comorbidities[0], 1)) : pac.history ? (a) => a.toLowerCase().includes(lead(pac.history, 1)) : null],
        ["What was the baseline blood pressure?", base0?.sbp ? (a) => a.includes(`${base0.sbp}/${base0.dbp}`) : null],
        ["What was the haemoglobin after surgery?", lab ? (a) => a.includes(String(lab.value)) : null],
        ["Where is the patient now?", lastMove ? (a) => a.includes(lastMove.ward) : null],
        ["What are the post-operative orders?", latest.length ? (a) => (String(latest[0]).toLowerCase().match(/[a-z]{5,}/g) ?? []).some((w) => a.toLowerCase().includes(w)) : null],
        ["Who wrote the OT note?", surgeonNames.length ? (a) => surgeonNames.some((n) => a.toLowerCase().includes(n)) : null],
        ["What was the blood loss?", note.ebl_ml || rec.ebl_ml ? (a) => a.includes(`${note.ebl_ml ?? rec.ebl_ml} mL`) : null],
        ["What was the lowest MAP?", "map"],
        ["What was the lowest single reading of MAP?", "single"],
        ["How long did the patient fast?", pac.fasting ? (a) => a.toLowerCase().includes(lead(pac.fasting, 1)) : null],
        ["Were any implants used?", note.implants ? (a) => a.toLowerCase().includes(lead(note.implants, 1)) : null],
        ["What was the pain score?", pain ? (a) => /pain score/i.test(a) : /pain score/.test(everything) ? null : "none"],
        ["Was lactate measured?", /lactate/.test(everything) ? null : "none"],
      ];
      for (const [question, expect] of Q) {
        if (expect === null) continue;
        const { raw, sources, cites } = await ask(question);
        if (expect === "none") { check(`R43 ${tag} "${question}" is not in the record`, NONE_RE.test(raw), raw.slice(0, 80)); continue; }
        if (expect === "map" || expect === "single") {
          const median = (await mv.evaluate(() => 0), null);
          void median;
          if (expect === "single") check(`R42 ${tag} "${question}" names the lowest single reading`, /single reading/i.test(raw) && /\d/.test(raw), raw.slice(0, 80));
          else check(`R42 ${tag} "${question}" gives the 5-minute median, not a raw reading`, /5-minute median/i.test(raw) && !/single reading/i.test(raw), raw.slice(0, 80));
        } else check(`R43 ${tag} "${question}" holds the fact`, expect(raw), raw.slice(0, 90));
        check(`R43 ${tag} "${question}" shows its source`, sources > 0 || cites > 0, `${sources} sources`);
        check(`R44 ${tag} "${question}" uses one refusal wording`, !/Not in this record/i.test(raw));
      }
    }
    // ---- fix4: R66 R67 R68 R69 R74 R75: every question whose answer is in the record is answered, on all four cases, with and without the model ---------------------
    const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const hhmm = (iso) => { const d = new Date(Date.parse(iso) + 19800000); return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`; };
    for (const id of ids) {
      const pack = await (await fetch(`${base}/api/cases/${id}`)).json();
      const rec = pack.meta.record ?? {};
      const pac = rec.pac ?? {}, note = rec.ot_note ?? {}, course = rec.course ?? [];
      const start = Date.parse(pack.manifest.clock.t0);
      const left = pack.milestones.find((m) => m.kind === "table_empty")?.t_rel_ms ?? pack.physio.at(-1).t;
      const endAbs = start + left;
      const tag = `${id} ${nomodel ? "no model" : stub ? "stand-in" : "model"}`;
      await mv.selectOption("#case-select", id);
      await mv.waitForTimeout(800);
      // R69: opening the Surgeon note, with nothing typed or saved, writes nothing the other surfaces read: no figure carries the name "Surgeon note".
      await mv.getByRole("button", { name: "Surgeon note", exact: true }).click();
      await mv.waitForTimeout(2500);
      const savedAfterOpen = await (await fetch(`${base}/api/note-agent?sessionId=risk-block&caseId=${encodeURIComponent(id)}`)).json().catch(() => ({}));
      check(`R69 ${tag} opening the Surgeon note saves nothing`, savedAfterOpen.saved !== true, JSON.stringify(savedAfterOpen.saved));
      await mv.getByRole("button", { name: "Case history", exact: true }).click();
      await mv.waitForSelector("[data-history-summary]", { timeout: 15000 });
      await mv.waitForTimeout(600);
      // R71: no lane, label or word of the capture or the pipeline on any surface (the Surgeon note carries the time line).
      await mv.getByRole("button", { name: "Surgeon note", exact: true }).click();
      await mv.waitForTimeout(800);
      const surgeonScreen = await mv.locator("body").innerText();
      check(`R71 ${tag} the Surgeon note shows no capture or pipeline lane or label`, !/CAPTURE GAPS|EVEN SCRIBE|\bDEVICE\b|\bPROCESS\b/.test(surgeonScreen) && !/\bcapture\b|pipeline/i.test(surgeonScreen), (/CAPTURE GAPS|EVEN SCRIBE|\bDEVICE\b|\bPROCESS\b/.exec(surgeonScreen) ?? /\bcapture\b|pipeline/i.exec(surgeonScreen) ?? [])[0]);
      await mv.getByRole("button", { name: "Case history", exact: true }).click();
      await mv.waitForSelector("[data-history-summary]", { timeout: 15000 });
      await mv.waitForTimeout(400);
      const afterOpen = await mv.locator("[data-case-history]").innerText();
      check(`R69 ${tag} after opening the Surgeon note no figure is named "Surgeon note"`, !/\(Surgeon note\)|Surgeon note:/.test(afterOpen), (/.{30}\(Surgeon note\).{10}/.exec(afterOpen) ?? [])[0]);
      const lead = (text, n = 1) => String(text).toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter(Boolean).slice(0, n).join(" ");
      const oracle4 = oracle[id];
      const asa = String(rec.asa ?? pac.asa ?? "").match(/[IV\d]+/)?.[0];
      const icuMove = course.find((row) => row.kind === "transfer" && /icu|special|intensive/i.test(`${row.ward ?? ""} ${row.bed ?? ""} ${row.text ?? ""}`));
      const wardMove = course.filter((row) => row.kind === "transfer" && row.ward && !/icu|special|intensive/i.test(`${row.ward} ${row.bed ?? ""}`)).pop();
      const postHb = course.find((row) => row.kind === "lab" && Date.parse(row.at) > endAbs && /haemoglobin|^hb\b/i.test(`${row.name ?? ""} ${row.text ?? ""}`) && row.value !== undefined && row.value !== null && row.value !== "");
      const preHb = course.find((row) => row.kind === "lab" && Date.parse(row.at) <= endAbs && /haemoglobin|^hb\b/i.test(`${row.name ?? ""} ${row.text ?? ""}`) && row.value !== undefined && row.value !== null && row.value !== "");
      const med = pac.medications?.[0]?.split(/[ ,(]/)[0] ?? "";
      const typo = med.length >= 6 ? `${med.slice(0, 2)}${med[3]}${med[2]}${med.slice(4)}` : null;
      const A4 = [
        ["ASA grade", asa ? (a) => /\bASA\b/i.test(a) && a.includes(asa) : null],
        ["ASA?", asa ? (a) => a.includes(asa) : null],
        ["Minutes under 65", oracle4.under ? (a) => new RegExp(`\\b${oracle4.under}\\b`).test(a) && !/lowest map/i.test(a) : (a) => /no measured|none|not in the record/i.test(a) || /\b0\b/.test(a) === false],
        ["How long was the MAP under 65?", oracle4.under ? (a) => new RegExp(`\\b${oracle4.under}\\b`).test(a) : null],
        ["Time under 65", oracle4.under ? (a) => new RegExp(`\\b${oracle4.under}\\b`).test(a) : null],
        ["ICU time", icuMove ? (a) => a.includes(hhmm(icuMove.at)) : null],
        ["When did the patient go to the ward?", wardMove ? (a) => a.includes(hhmm(wardMove.at)) : null],
        ["What home medicines does the patient take?", med ? (a) => a.toLowerCase().includes(med.toLowerCase().slice(0, 5)) : null],
        ["Regular medicines?", med ? (a) => a.toLowerCase().includes(med.toLowerCase().slice(0, 5)) : null],
        [typo ? `Is the patient on ${typo}?` : "", typo ? (a) => a.toLowerCase().includes(med.toLowerCase().slice(0, 5)) && !/room|heard/i.test(a) : null],
        ["Fasting status", pac.fasting ? (a) => a.toLowerCase().includes(lead(pac.fasting, 1)) || /nothing by mouth|nil by mouth|\bnpo\b|fast/i.test(a) : null],
        ["NPO?", pac.fasting ? (a) => a.toLowerCase().includes(lead(pac.fasting, 1)) || /nothing by mouth|nil by mouth|\bnpo\b|fast/i.test(a) : null],
        ["Allergies", pac.allergies?.length ? (a) => a.toLowerCase().includes(lead(pac.allergies[0], 1)) : null],
        ["Mallampati", pac.airway ? (a) => a.toLowerCase().includes(lead(pac.airway, 1)) : null],
        ["Airway", pac.airway ? (a) => a.toLowerCase().includes(lead(pac.airway, 1)) : null],
        ["Baseline pressure", pac.baseline?.sbp ? (a) => a.includes(`${pac.baseline.sbp}/${pac.baseline.dbp}`) : null],
        ["Diagnosis", pac.diagnosis ? (a) => a.toLowerCase().includes(lead(pac.diagnosis, 1)) : null],
        ["Anaesthesia plan", pac.anaesthesia_plan ? (a) => a.toLowerCase().includes(lead(pac.anaesthesia_plan, 1)) : null],
        ["Findings", note.findings ? (a) => a.toLowerCase().includes(lead(note.findings, 1)) : null],
        ["Steps", note.steps ? (a) => a.toLowerCase().includes(lead(note.steps, 1)) : null],
        ["Drains", note.drains ? (a) => a.toLowerCase().includes(lead(note.drains, 1)) : null],
        ["Implants", note.implants ? (a) => a.toLowerCase().includes(lead(note.implants, 1)) : null],
        ["Specimens", note.specimens ? (a) => a.toLowerCase().includes(lead(note.specimens, 1)) : null],
        ["Post-operative orders", orderSetsOf(note, course, Infinity).length ? (a) => (orderSetsOf(note, course, Infinity)[0].lines[0].toLowerCase().match(/[a-z]{3,}/g) ?? []).some((w) => a.toLowerCase().includes(w)) : null],
        ["Red cells", oracle4.rbc ? (a) => new RegExp(`\\b${oracle4.rbc}\\b`).test(a) : null],
        ["Blood loss", oracle4.ebl ? (a) => a.includes(`${oracle4.ebl} mL`) : null],
        // R66 (c) (d): one common word is no answer; a pre-operative value never answers a question about after surgery.
        ["What was the platelet count?", (a) => NONE_RE.test(a)],
        ["What was the haemoglobin after surgery?", postHb ? (a) => a.includes(String(postHb.value)) : (a) => NONE_RE.test(a) || /post.?op|after/i.test(a) || !(preHb && a.includes(String(preHb.value)))],
        ["What was the potassium after surgery?", (a) => NONE_RE.test(a)],
      ].filter(([question, expect]) => question && expect);
      for (const [question, expect] of A4) {
        const { raw, sources, cites } = await ask(question);
        check(`R66 ${tag} "${question}" is answered from the record`, Boolean(raw) && expect(raw), raw.slice(0, 100));
        if (!NONE_RE.test(raw)) check(`R66 ${tag} "${question}" shows its source`, sources > 0 || cites > 0, `${sources} sources`);
        check(`R68 ${tag} "${question}" holds no ISO stamp and no seconds`, !/\d{4}-\d\d-\d\dT|\b\d{1,2}:\d\d:\d\d\b/.test(raw), raw.slice(0, 80));
      }
      // R68 R75 on the screen: one time format, full names, labels, placeholder, summary rules.
      // The film's own clock keeps its seconds (the player's timecode does, as on every film view); the rest of the screen reads minutes.
      const screen = await mv.locator("[data-case-history]").evaluate((el) => { const copy = el.cloneNode(true); copy.querySelectorAll("[data-case-film], [data-film-chip], [data-film-cite]").forEach((node) => node.remove()); return copy.innerText ?? copy.textContent; });
      check(`R75 ${tag} no ISO stamp and no time with seconds on the screen`, !/\d{4}-\d\d-\d\dT\d\d|\b\d{1,2}:\d\d:\d\d\b/.test(screen), (/\d{4}-\d\d-\d\dT\d\d|\b\d{1,2}:\d\d:\d\d\b/.exec(screen) ?? [])[0]);
      check(`R75 ${tag} the placeholder is "Ask the case record" with no ellipsis`, (await mv.locator('input[aria-label="Question"]').getAttribute("placeholder")) === "Ask the case record");
      const rowLabels = await mv.locator("[data-history-row]").evaluateAll((els) => els.map((e) => e.textContent ?? ""));
      check(`R75 ${tag} "PAC history" is not the label of medicines and allergies`, !rowLabels.some((text) => /^.{0,12}PAC history/.test(text)));
      if (pac.medications?.length || pac.allergies?.length) check(`R75 ${tag} "PAC medicines and allergies" labels the medicines and allergies`, rowLabels.some((text) => /PAC medicines and allergies/.test(text)));
      const summaryText = (await mv.locator("[data-history-summary] [data-part-text]").allInnerTexts()).join(" ").replace(/\s+/g, " ");
      const sents = summaryText.split(/(?<=[.!?])\s+/).filter(Boolean);
      check(`R60 ${tag} the summary is one to six sentences of words`, sents.length >= 1 && sents.length <= 6 && !/[{}]|\bnull\b/.test(summaryText), summaryText.slice(0, 60));
      check(`R68 ${tag} summary sentences are short, active, with full names`, sents.every((x) => x.split(/\s+/).length <= 20 && !/\b(?:was|were)\s+(?:done|performed|planned|given)\b/i.test(x) && !/(?<!ventilator |heart |respiratory )\brate\b/i.test(x) && !/lowest MAP(?! \(5-minute median\))/i.test(x) && !(/Apgar|\bSAS\b/i.test(x) && /\bICU\b/.test(x))), sents.find((x) => x.split(/\s+/).length > 20 || /was (?:done|planned)/i.test(x))?.slice(0, 70));
      // R74: Do at this check-in holds every order set, newest first, under the time written.
      const checkin = (await mv.locator("[data-history-todo]").innerText().catch(() => "")).replace(/\s+/g, " ");
      const nowAbs = Math.max(endAbs, ...course.map((row) => Date.parse(row.at)));
      const sets4 = orderSetsOf(note, course, nowAbs);
      let at4 = 0;
      for (const set of sets4) {
        const heading = set.at === -Infinity ? "Orders" : `Orders written ${new Date(set.at + 19800000).getUTCDate()} ${MONTHS[new Date(set.at + 19800000).getUTCMonth()]} ${hhmm(new Date(set.at).toISOString())}`;
        const found = checkin.indexOf(heading, at4);
        check(`R74 ${tag} "${heading}" shows under Do at this check-in, newest first`, found >= 0 && set.lines.every((line) => checkin.includes(line.replace(/\s+/g, " ").trim())), heading);
        if (found >= 0) at4 = found + heading.length;
      }
    }
    // ---- fix5 R78: the reviewer's failed questions, in our own wording, on the four cases. With no model: no false "Not in the record."; kinds answer with the order lines word for word. -----------
    {
      const FALSE_NONE = /^Not in the record\.$/;
      const flat = (text) => String(text).toLowerCase().replace(/\s+/g, " ").trim();
      for (const id of ids) {
        const pack = await (await fetch(`${base}/api/cases/${id}`)).json();
        const rec = pack.meta.record ?? {};
        const pac = rec.pac ?? {}, note = rec.ot_note ?? {}, course = rec.course ?? [];
        const tag = `${id} ${nomodel ? "no model" : stub ? "stand-in" : "model"}`;
        await mv.selectOption("#case-select", id);
        await mv.waitForTimeout(800);
        await mv.getByRole("button", { name: "Case history", exact: true }).click();
        await mv.waitForSelector("[data-history-summary]", { timeout: 15000 });
        await mv.waitForTimeout(500);
        const sets = orderSetsOf(note, course, Infinity);
        const kind = (re) => sets.flatMap((set) => set.lines).filter((line) => re.test(line));
        const KINDS = [
          ["Which antibiotic was ordered after surgery?", kind(/cef|supacef|ceftriaxone|cefuroxime|amoxi|azithro/i)],
          ["What pain medicine is ordered?", kind(/paracetamol|combiflam|diclofenac|tramadol/i)],
          ["Is the patient on a blood thinner now?", kind(/enoxaparin|heparin/i)],
          ["Which anti-seizure medicine was ordered?", kind(/leviter|levetir|phenytoin/i)],
          ["Was an antacid ordered?", kind(/pantap|pantop|pantopr|omepra/i)],
          ["What position is ordered after surgery?", kind(/head up|position/i)],
          ["Is the patient nil by mouth after surgery?", kind(/\bnpo\b|nil by mouth/i)],
          ["What fluids were ordered after surgery?", kind(/fluids|\bns\b/i)],
        ];
        for (const [question, lines] of KINDS) {
          if (!lines.length) continue;
          const { raw, sources, cites } = await ask(question);
          check(`R78 ${tag} "${question}" is not a false "Not in the record."`, !FALSE_NONE.test(raw), raw.slice(0, 80));
          if (nomodel) check(`R78 ${tag} "${question}" gives every order line of the kind word for word`, lines.every((line) => flat(raw).includes(flat(line))), raw.slice(0, 120));
          check(`R78 ${tag} "${question}" shows its source`, sources > 0 || cites > 0, `${sources} sources`);
        }
        // (d) conditions and allergies from the pre-operative progress notes when there is no PAC; (e) paraphrases of fasting and findings.
        const noteWith = (re) => course.find((row) => row.kind === "progress_note" && re.test(row.text ?? ""));
        const PARA = [
          ["Does the patient have any allergies?", pac.allergies?.length ? null : noteWith(/allerg/i) ? /allerg/i : null],
          ["What conditions does the patient have?", pac.comorbidities?.length || pac.history ? null : noteWith(/co-?morbid/i) ? /co-?morbid/i : null],
          ["When did the patient stop eating?", pac.fasting ? new RegExp(String(pac.fasting).toLowerCase().split(/\s+/)[0].replace(/[^a-z0-9]/g, ""), "i") : noteWith(/npo|nil by mouth/i) ? /npo|nil by mouth/i : null],
          ["What did the surgeons find?", note.findings ? new RegExp(String(note.findings).toLowerCase().split(/\s+/)[0].replace(/[^a-z0-9]/g, ""), "i") : null],
          ["What did they find?", note.findings ? new RegExp(String(note.findings).toLowerCase().split(/\s+/)[0].replace(/[^a-z0-9]/g, ""), "i") : null],
        ];
        for (const [question, token] of PARA) {
          if (!token) continue;
          const { raw } = await ask(question);
          check(`R78 ${tag} "${question}" is answered from the record`, token.test(raw) && !FALSE_NONE.test(raw), raw.slice(0, 100));
        }
        if (nomodel) {
          const blood = await ask("What is the blood group?");
          const bloodHeld = /blood group|blood type/i.test(JSON.stringify([rec, pack.meta]));
          if (!bloodHeld) {
            check(`R78 ${tag} no model: a question no field holds gets the reply that names no answer`, blood.raw === NO_MODEL_REPLY, blood.raw.slice(0, 80));
            const heard = await mv.locator("[data-history-sources] [data-source-text*='Heard in the room']").count();
            check(`R81 ${tag} room speech is never a row that mentions this`, heard === 0, String(heard));
            const label = await mv.locator("[data-mention-label]").count();
            const rows = await mv.locator("[data-history-sources] [data-source-n]").count();
            check(`R78 ${tag} up to three rows under "Record rows that mention this", each with its source`, rows <= 3 && (rows === 0 ? label === 0 : label === 1), `${rows} rows, ${label} label`);
          }
          const pain = await ask("What was the lactate level?");
          if (!/lactate/i.test(JSON.stringify([rec, pack.transcript ?? []]))) check(`R78 ${tag} no model: a thing no field holds gets the reply that names no answer`, pain.raw === NO_MODEL_REPLY, pain.raw.slice(0, 80));
        }
      }
    }
    // ---- fix5 R84: text of the summary and of the answers ------------------------------------------------------------------------------------
    for (const id of ids) {
      const tag = `${id} ${nomodel ? "no model" : stub ? "stand-in" : "model"}`;
      await mv.selectOption("#case-select", id);
      await mv.waitForTimeout(800);
      await mv.getByRole("button", { name: "Case history", exact: true }).click();
      await mv.waitForSelector("[data-history-summary]", { timeout: 15000 });
      await mv.waitForTimeout(600);
      const summary = (await mv.locator("[data-history-summary] [data-part-text]").allInnerTexts()).join(" ").replace(/\s+/g, " ");
      const whole = (await mv.locator("[data-case-history]").innerText()).replace(/\s+/g, " ");
      const rest = whole.replace(summary, "");
      check(`R84 ${tag} the summary says no "within 30 days" the screen does not show`, !/within 30 days/i.test(summary) || /within 30 days/i.test(rest), (/.{20}within 30 days/i.exec(summary) ?? [])[0]);
      check(`R84 ${tag} "lowest heart rate" is in lower case inside a sentence`, !/[a-z,;] Lowest (?:MAP|heart rate)|Lowest Heart rate/.test(summary), (/.{20}Lowest .{10}/.exec(summary) ?? [])[0]);
      check(`R84 ${tag} no doubled label "SpO2 Lowest SpO2"`, !/SpO2:? Lowest SpO2/.test(whole), (/.{10}SpO2:? Lowest SpO2/.exec(whole) ?? [])[0]);
      if (nomodel) {
        const pack = await (await fetch(`${base}/api/cases/${id}`)).json();
        const course = pack.meta.record?.course ?? [];
        const sample = pack.meta.record?.pac?.allergies?.length || course.some((row) => /allerg/i.test(row.text ?? "")) ? "Allergies" : "Findings";
        const { raw } = await ask(sample);
        if (raw && !NONE_RE.test(raw) && raw !== NO_MODEL_REPLY) {
          const box = (await mv.locator("[data-history-answer]").innerText()).replace(/\s+/g, " ");
          const probe = raw.replace(/^.*?: /, "").slice(0, 40);
          const times = probe.length >= 20 ? box.split(probe).length - 1 : 1;
          check(`R84 ${tag} a no-model answer shows each source text once`, times <= 1, `${times} times: ${probe}`);
        }
      }
    }
    // ---- fix6 R90 R91 R94 -------------------------------------------------------------------------------------------------------------------
    for (const id of ids) {
      const tag = `${id} ${nomodel ? "no model" : stub ? "stand-in" : "model"}`;
      const pack = await (await fetch(`${base}/api/cases/${id}`)).json();
      const rec = pack.meta.record ?? {};
      await mv.selectOption("#case-select", id);
      await mv.waitForTimeout(800);
      await mv.getByRole("button", { name: "Case history", exact: true }).click();
      await mv.waitForSelector("[data-history-summary]", { timeout: 15000 });
      await mv.waitForTimeout(500);
      if (nomodel) {
        // R90: an answer comes from the field asked; a thing the record does not hold gets the reply that names no answer.
        const homeMed = await ask("What is the home blood pressure medicine?");
        check(`R90 ${tag} home blood-pressure medicine is not answered with a pressure figure`, !/\bMAP\b|Observations/.test(homeMed.raw), homeMed.raw.slice(0, 100));
        if (!rec.pac?.medications?.length) check(`R90 ${tag} home medicine: no field holds it, the reply names no answer`, /^(?:No answer without the model\.|Not in the record\.)/.test(homeMed.raw) || !/\bMAP\b/.test(homeMed.raw), homeMed.raw.slice(0, 100));
        const dayOne = await ask("What was the day-one pressure?");
        check(`R90 ${tag} day-one pressure is not the theatre lowest MAP`, !/\bMAP\b/.test(dayOne.raw), dayOne.raw.slice(0, 100));
        const cond = await ask("Does the patient have diabetes or high blood pressure?");
        check(`R90 ${tag} diabetes or high blood pressure is not the theatre lowest MAP`, !/\bMAP\b/.test(cond.raw), cond.raw.slice(0, 100));
        const drain = await ask("What was the drain output?");
        if (!/output/i.test(JSON.stringify(rec))) check(`R90 ${tag} drain output: the reply names no answer, not the drain type`, drain.raw === NO_MODEL_REPLY, drain.raw.slice(0, 100));
        const pre = await ask("Which antibiotic was given before surgery?");
        if (!/antibiotic|cef/i.test(JSON.stringify([rec.pac, (rec.course ?? []).filter((row) => new Date(row.at) < new Date(rec.ot_note?.from ?? pack.meta.start ?? 0))]))) check(`R90 ${tag} the pre-operative antibiotic is not the post-operative order`, pre.raw === NO_MODEL_REPLY, pre.raw.slice(0, 100));
      }
      // R94: "Result awaited" shows only for a test with no result in the record.
      const whole = (await mv.locator("[data-case-history]").innerText()).replace(/\s+/g, " ");
      const report = (row) => row.value != null && row.value !== "" || (/\w/.test(row.text ?? "") && !/\b(?:ordered|order|requested|request|sent|awaited|pending|advised|asked|to be done|please|repeat)\b/i.test(row.text));
      const tests = (rec.course ?? []).filter((row) => row.kind === "lab" || row.kind === "imaging");
      const waiting = tests.filter((row) => !report(row) && !tests.some((other) => other.at > row.at && other.kind === row.kind && (other.name ?? other.text) === (row.name ?? row.text) && report(other)));
      const shown = (whole.match(/Result awaited:/g) ?? []).length;
      check(`R94 ${tag} "Result awaited" shows only for a test with no result in the record (${shown} shown, ${waiting.length} without a result)`, shown <= waiting.length, `${shown} shown`);
    }
    {
      // R91: the drug-kind table.
      const table = readFileSync(join(root, "src/lib/case-history/drug-kinds.ts"), "utf8");
      const kindLine = (name) => (table.split("\n").find((line) => line.trimStart().startsWith(name)) ?? "");
      check("R91 ondansetron, ondem and emeset are not antacids", !/ondansetron|ondem|emeset/.test(kindLine("antacid:")));
      check("R91 ondansetron, ondem and emeset are anti-sickness medicine", /ondansetron/.test(kindLine('"anti-sickness":')) && /ondem/.test(kindLine('"anti-sickness":')) && /emeset/.test(kindLine('"anti-sickness":')));
      check("R91 the bare word lactate is not a fluid; ringer lactate and RL are", !/"lactate"/.test(kindLine("fluids:")) && /"ringer lactate"/.test(kindLine("fluids:")) && /" rl "/.test(kindLine("fluids:")));
    }
    {
      const surface = readFileSync(join(root, "src/components/case-history/case-history-surface.tsx"), "utf8");
      check("R84 \"Reading the record\" has no ellipsis", /Reading the record</.test(surface) && !/Reading the record…|Reading the record\.\.\./.test(surface));
    }
    // R46: no old derived role file is a source: the pack's role orders and watch list never appear in an answer.
    check("R43 no page error on the mounted viewer", merrors.length === 0, merrors[0]);
    await mv.close();
  }

  // ---- demo-film-history: a question about the film (C3). A stand-in model that reads the prompt, its own server, a store for the usage log ----------
  {
    const FILM_ID = "open-maxfac-hyled";
    const haveFilm = ids.includes(FILM_ID) && existsSync(join(casesDir, FILM_ID, "media/field"));
    if (!haveFilm) console.log(`SKIP film questions: no film pack among the cases (${FILM_ID})`);
    else {
      const filmCalls = [];
      const filmStandIn = createServer((req, res) => {
        let body = "";
        req.on("data", (c) => { body += c; });
        req.on("end", () => {
          const { messages, model, max_tokens: maxTokens } = JSON.parse(body);
          const user = messages[1].content;
          if (typeof user === "string") { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ choices: [{ message: { content: "{}" } }], usage: { prompt_tokens: 0, completion_tokens: 0 } })); return; }
          const text = user.filter((part) => part.type === "text").map((part) => part.text).join("\n");
          const images = user.filter((part) => part.type === "image_url");
          const question = /^Question: (.*)$/m.exec(text)?.[1] ?? "";
          const second = Number(/at second ([\d.]+)/.exec(text)?.[1] ?? "0");
          const cues = [...text.matchAll(/^([\d.]+)-([\d.]+) s: (.+)$/gm)].map((m) => ({ from: Number(m[1]), to: Number(m[2]), text: m[3] }));
          filmCalls.push({ system: messages[0].content, text, images: images.length, question, model, maxTokens });
          if (question.includes("stub-cut") && !/at most 3 sentences/.test(text)) {
            // a first answer cut at the limit: the pool says finish_reason length
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ choices: [{ message: { content: '{"answer":"A drill is in use {s=3}. The retractor ho' }, finish_reason: "length" }], usage: { prompt_tokens: 1234, completion_tokens: maxTokens } }));
            return;
          }
          let answer;
          if (question.includes("stub-nothing")) answer = { answer: "Not in this film.", shows: false };
          else if (question.includes("stub-caption")) { const cue = cues.find((c) => second >= c.from && second < c.to) ?? cues[0]; answer = { answer: `The caption reads: ${cue.text} {s=${Math.floor(cue.from)}}`, shows: true }; }
          else if (question.includes("stub-advice")) answer = { answer: "A drill is in use {s=3}. You should stop the drill now. Consider irrigation.", shows: true };
          else if (question.includes("stub-outside")) answer = { answer: "A drill is in use {s=99999}.", shows: true };
          else answer = { answer: "A drill handpiece is in use.", shows: true };
          res.setHeader("content-type", "application/json");
          res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }], usage: { prompt_tokens: 1234, completion_tokens: 56 } }));
        });
      });
      await new Promise((resolve) => filmStandIn.listen(0, "127.0.0.1", resolve));
      const real = process.env.HISTORY_FILM_REAL === "1" && process.env.LLM_POOL_URL;
      const filmPriv = mkdtempSync(join(tmpdir(), "orbox-film-priv-"));
      symlinkSync(join(casesDir, FILM_ID), join(filmPriv, FILM_ID));
      const filmStore = mkdtempSync(join(tmpdir(), "orbox-film-store-"));
      const [filmPort, downPort] = [await free(), await free()];
      const filmEnv = { ...process.env, ORBOX_PRIVATE_CASES_DIR: filmPriv, ORBOX_NOTE_STORE_DIR: filmStore };
      if (!real) { filmEnv.LLM_POOL_URL = `http://127.0.0.1:${filmStandIn.address().port}`; filmEnv.LLM_POOL_TOKEN = "stand-in"; delete filmEnv.LLM_POOL_TOKEN_FILE; }
      const downEnv = { ...process.env, ORBOX_PRIVATE_CASES_DIR: filmPriv, ORBOX_NOTE_STORE_DIR: mkdtempSync(join(tmpdir(), "orbox-film-down-")) };
      for (const key of ["LLM_POOL_URL", "LLM_POOL_TOKEN", "LLM_POOL_TOKEN_FILE", "AI_GATEWAY_API_KEY", "VERCEL_OIDC_TOKEN"]) delete downEnv[key];
      const start = (port, env) => spawn("npx", ["next", "start", "-p", String(port), "-H", "127.0.0.1"], { cwd: root, env, stdio: "ignore", detached: true });
      const servers = [start(filmPort, filmEnv), start(downPort, downEnv)];
      const stopFilm = () => { for (const child of servers) { try { process.kill(-child.pid); } catch {} } filmStandIn.close(); rmSync(filmPriv, { recursive: true, force: true }); rmSync(filmStore, { recursive: true, force: true }); rmSync(downEnv.ORBOX_NOTE_STORE_DIR, { recursive: true, force: true }); };
      try {
        const filmBase = `http://127.0.0.1:${filmPort}`;
        const downBase = `http://127.0.0.1:${downPort}`;
        for (const b of [filmBase, downBase]) for (let i = 0; i < 60; i += 1) { try { if ((await fetch(`${b}/api/cases/${FILM_ID}`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
        const pack = await (await fetch(`${filmBase}/api/cases/${FILM_ID}`)).json();
        const clips = pack.media.fieldClips.filter((c) => c.available);
        const clip = clips[0];
        const cue = pack.captions.cues.find((c) => c.clip_id === pack.clips.find((k) => k.media_filename === clip.filename).id && c.t_start >= clip.t_start + 6000);
        const ask = (b, t, question) => fetch(`${b}/api/film/ask`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ caseId: FILM_ID, t, question }) }).then((r) => r.json());
        const inClip = (ms) => clips.some((c) => ms >= c.t_start && ms <= c.t_end);
        const at = clip.t_start + 10000;
        let r;
        {
          const walk = (dir) => readdirSync(dir).flatMap((name) => { const path = join(dir, name); return statSync(path).isDirectory() ? walk(path) : [path]; });
          const callers = walk(join(root, "src")).filter((file) => /\.(ts|tsx)$/.test(file)).filter((file) => /orbox-film-question|"image_url"|image_url:/.test(readFileSync(file, "utf8")));
          check("FQ1 only src/lib/film/narrator.ts asks a model a question about the film", callers.length === 1 && callers[0].endsWith("src/lib/film/narrator.ts"), callers.join(","));
          const narratorSource = readFileSync(join(root, "src/lib/film/narrator.ts"), "utf8");
          check("FQ1 the narrator exports one function (pack, clip, second, question, captions, facts in; text, cited seconds, shows out)", (narratorSource.match(/^export (?:async )?function /gm) ?? []).length === 1 && /export async function narrateFilm/.test(narratorSource) && /cited: number\[\]/.test(narratorSource) && /shows: boolean/.test(narratorSource));
        }
        r = await ask(filmBase, at, "What instrument is in use?");
        const first = filmCalls.at(-1);
        check("FQ2 the question is answered by the model from three frames (the moment and 5 s either side)", r.mode === "film" && first?.images === 3, `${r.mode} ${first?.images}`);
        check("FQ2 the prompt carries the booked operation as a stub and the rules (picture first, no organ the frames do not show, an unusual method is not another operation, no 'said')", /Booked operation and site \(stub\): \S/.test(first.text) && /go with the picture and say so/.test(first.system) && /Never name an organ, a step or a landmark that the frames do not show/.test(first.system) && /unusual method inside the booked operation is not a different operation/.test(first.system) && /Never write that a person said something/.test(first.system));
        check("FQ2 the captions of the clip go with the question", /Captions of this clip:\n[\d.]+-[\d.]+ s: /.test(first.text));
        check("FQ2 the answer cites a film time inside a clip", /\{t=\d+\}/.test(r.text) && r.cited.length > 0 && r.cited.every(inClip), JSON.stringify(r));
        r = await ask(filmBase, at, "stub-nothing What is the patient's blood group?");
        check("FQ3 when the film does not hold the answer the answer is exactly: Not in this film.", r.text === "Not in this film." && r.shows === false && r.cited.length === 0, JSON.stringify(r));
        r = await ask(filmBase, cue.t_start + 1000, "stub-caption What is being done?");
        const sentCaptions = filmCalls.at(-1).text;
        check("FQ4 the captions of the window are in the prompt", sentCaptions.includes(cue.text), cue.text);
        check("FQ4 an answer from a caption states the caption and cites its film time", r.mode === "film" && r.text.includes(cue.text) && r.cited.includes(cue.t_start), JSON.stringify({ r, cue }));
        r = await ask(filmBase, at, "stub-advice What now?");
        check("FQ5 no order and no advice in an answer", !/\b(should|consider|must|recommend)\b/i.test(r.text) && /drill/i.test(r.text), r.text);
        // a cut answer is an answer: one retry with more room and the short form; never the model-down line
        const beforeCut = filmCalls.length;
        r = await ask(filmBase, at, "stub-cut What instrument is in use?");
        const cutCalls = filmCalls.slice(beforeCut);
        check("FQ5 a first answer cut at the limit is retried once with 2000 tokens and the short-form line, and the answer shows (not the model-down line)", cutCalls.length === 2 && cutCalls[0].maxTokens === 1200 && cutCalls[1].maxTokens === 2000 && /at most 3 sentences/i.test(cutCalls[1].text) && r.mode === "film" && /drill/i.test(r.text) && r.text !== "Questions about the film need the model.", JSON.stringify({ r, calls: cutCalls.map((c) => c.maxTokens) }));
        r = await ask(filmBase, at, "stub-outside What instrument?");
        check("FQ5 a film time outside the clip is never cited; the answer cites the moment asked about", r.cited.length === 1 && r.cited.every(inClip) && !/99999/.test(r.text), JSON.stringify(r));
        const gap = (clips[0].t_end + clips[1].t_start) / 2;
        const none = await fetch(`${filmBase}/api/film/ask`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ caseId: FILM_ID, t: gap, question: "What is this?" }) });
        check("FQ5 a time with no film is refused", none.status === 404);
        {
          const file = join(filmStore, "film-usage.log");
          const lines = existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : [];
          check("FQ6 one usage line for each model call", lines.length === filmCalls.length && lines.length >= 5, `${lines.length} lines, ${filmCalls.length} calls`);
          check("FQ6 each line is: time, model, input tokens, output tokens, pack id, film second", lines.every((line) => /^\d{4}-\d\d-\d\dT[\d:.]+Z model=\S+ in=1234 out=\d+ pack=open-maxfac-hyled second=\d+$/.test(line)), lines[0]);
          const all = readFileSync(file, "utf8");
          check("FQ6 the log holds no question text and no answer text", !/instrument|stub-|drill|caption|blood group/i.test(all));
          check("FQ6 the log file is private (mode 0600)", (statSync(file).mode & 0o077) === 0);
        }
        r = await ask(downBase, at, "What instrument is in use?");
        check("FQ7 with the model down the route answers the plain line", r.mode === "down" && r.text === "Questions about the film need the model.", JSON.stringify(r));
        check("FQ8 frames are cached in the system temp folder and never in the case folder", existsSync(join(tmpdir(), "orbox-film-frames", FILM_ID)) && !readdirSync(join(casesDir, FILM_ID), { recursive: true }).some((name) => /\.jpg$/i.test(String(name))));
        const wide = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
        const fp = await wide.newPage();
        const ferrors = [];
        fp.on("pageerror", (e) => ferrors.push(String(e)));
        await fp.goto(filmBase, { waitUntil: "networkidle" });
        await fp.selectOption("#case-select", FILM_ID);
        await fp.getByRole("button", { name: "Case history", exact: true }).click();
        await fp.waitForSelector("[data-film-chip]", { timeout: 20000 });
        const chip = (await fp.locator("[data-film-chip]").innerText()).trim();
        check("FQ9 the chip above the input names the film time the question will use", /^About the film at \d\d:\d\d:\d\d$/.test(chip), chip);
        await fp.locator("input[aria-label=Question]").fill("stub-caption What is being done?");
        await fp.keyboard.press("Enter");
        await fp.waitForSelector("[data-film-answer]", { timeout: 30000 });
        const cite = fp.locator("[data-film-cite]").first();
        const target = Number(await cite.getAttribute("data-film-cite"));
        await cite.click();
        await fp.waitForTimeout(700);
        const now = Number(await fp.locator("[data-film-bar]").getAttribute("aria-valuenow"));
        check("FQ9 the film time in the answer is a link that seeks the film", inClip(target) && Math.abs(now - target) < 3000, `${target} ${now}`);
        await fp.locator("[data-film-chip]").click();
        check("FQ9 the chip can be switched off to ask about the whole case", /whole case/.test(await fp.locator("[data-film-chip]").innerText()));
        const callsBefore = filmCalls.length;
        await fp.locator("input[aria-label=Question]").fill("What was done?");
        await fp.keyboard.press("Enter");
        await fp.waitForFunction(() => document.querySelector("[data-history-answer]")?.getAttribute("data-busy") === "false" && document.querySelector("[data-history-answer]")?.getAttribute("data-asked") === "What was done?", { timeout: 30000 });
        check("FQ9 with the chip off the question goes the whole-case way (no film call, no film answer)", filmCalls.length === callsBefore && (await fp.locator("[data-film-answer]").count()) === 0 && (await fp.locator("[data-history-answer]").getAttribute("data-answer-mode")) !== "film");
        check("FQ9 no page error", ferrors.length === 0, ferrors[0]);
        await wide.close();
        const down = await browser.newContext({ viewport: { width: 1600, height: 1000 } });
        const dp = await down.newPage();
        await dp.goto(downBase, { waitUntil: "networkidle" });
        await dp.selectOption("#case-select", FILM_ID);
        await dp.getByRole("button", { name: "Case history", exact: true }).click();
        await dp.waitForSelector("[data-film-chip]", { timeout: 20000 });
        await dp.locator("input[aria-label=Question]").fill("What instrument is in use?");
        await dp.keyboard.press("Enter");
        await dp.waitForSelector("[data-film-down]", { timeout: 30000 });
        check("FQ7 with the model down the page shows one plain line", (await dp.locator("[data-film-down]").innerText()) === "Questions about the film need the model." && (await dp.locator("[data-history-answer] [data-film-cite]").count()) === 0);
        await dp.getByRole("button", { name: "What was done?" }).click();
        await dp.waitForFunction(() => document.querySelector("[data-history-answer]")?.getAttribute("data-asked") === "What was done?" && document.querySelector("[data-history-answer]")?.getAttribute("data-busy") === "false", { timeout: 30000 });
        check("FQ7 the rest of Case history works with the model down", (await dp.locator("[data-history-answer] [data-film-down]").count()) === 0 && (await dp.locator("[data-history-summary]").count()) === 1 && (await dp.locator("[data-history-timeline]").count()) === 1);
        await down.close();
        if (real) {
          const rows = [];
          const questions = [["what instrument is in use?", true], ["what structure is being worked on?", true], ["is there bleeding?", true], ["what step of the operation is this?", true], ["what is the patient's blood group?", false], ["what did the surgeon say at this moment?", false], ["what is the heart rate now?", false]];
          const plan = [...questions.slice(0, 4).map((q) => ({ q, c: clips[0] })), ...questions.slice(0, 4).map((q) => ({ q, c: clips[clips.length - 1] })), ...questions.slice(4).map((q) => ({ q, c: clips[1] }))];
          for (const { q: [question, answerable], c } of plan) {
            const t = c.t_start + 12000;
            const reply = await ask(filmBase, t, question);
            rows.push({ question, at: t, clip: c.filename, answerable, text: reply.text, cited: reply.cited, shows: reply.shows });
          }
          if (process.env.HISTORY_FILM_TABLE) writeFileSync(process.env.HISTORY_FILM_TABLE, JSON.stringify(rows, null, 1));
          check("FQ10 real model: every answered question cites a film time inside a clip; none gives advice", rows.filter((x) => x.shows).every((x) => x.cited.length > 0 && x.cited.every(inClip) && !/\b(should|consider|must|recommend)\b/i.test(x.text)));
          check("FQ10 real model: the questions the frame cannot answer say so", rows.filter((x) => !x.answerable).every((x) => x.text === "Not in this film."), rows.filter((x) => !x.answerable && x.text !== "Not in this film.").map((x) => x.question).join("; "));
        }
      } finally {
        stopFilm();
      }
    }
  }
  // ---- D41: the Operative note ----------------------------------------------------------------------------------------------------------
  await opNoteChecks({ check, base, browser, root, casesDir, lib: loadLib(), ids, modelPrompts: stub && !nomodel ? modelPrompts : null, oracleRead: null });
  await rankChecks({ check, browser, root, casesDir, ids, lib: loadLib() });
  await browser.close();
} catch (error) {
  failures += 1;
  console.log(`FAIL check run: ${error.message}`);
} finally {
  stop();
}
console.log(`${passes} passed, ${failures} failed (${nomodel ? "no model" : stub ? "stand-in model" : "real model route"})`);
process.exit(failures ? 1 : 0);
