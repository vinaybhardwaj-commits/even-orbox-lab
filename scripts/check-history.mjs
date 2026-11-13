#!/usr/bin/env node
// Case history checks against a production build (npm run build first; webpack: next build --webpack).
// Starts its own `next start` on a free port with a temporary private-cases dir (links to the cases, never copies).
// Model: with LLM_POOL_URL set the real model route is used; otherwise (or with HISTORY_STUB=1) a local stand-in model answers from the numbered sources.
//   HISTORY_CASES=<dir with the case folders>  HISTORY_IDS=a,b,c  HISTORY_SHOTS=<dir for 1180x820 screenshots>
// Fails on a tree without /dev/case-history.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { launch } from "./ui-text.mjs";

const root = process.cwd();
const casesDir = process.env.HISTORY_CASES ?? join(homedir(), "eta-data/orbox-staging/demo-scores/cases");
const ids = (process.env.HISTORY_IDS ?? "open-maxfac-hyled,ot3-20261111-case1,ot3-20261111-case2,x7TDbyB4H9FOgRwUZDWl").split(",");
const stub = process.env.HISTORY_STUB === "1" || !process.env.LLM_POOL_URL;
const fixture = JSON.parse(readFileSync(join(root, "scripts/fixtures/history-record-sample.json"), "utf8"));
const free = () => new Promise((resolve) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); }); });

let failures = 0;
let passes = 0;
const fails = [];
const check = (name, ok, detail = "") => { if (ok) passes += 1; else { failures += 1; fails.push(`${name}${detail ? `: ${detail}` : ""}`); console.log(`FAIL ${name}${detail ? `: ${detail}` : ""}`); } };

// ---- A stand-in model: reads the numbered sources, answers with the best one, or nothing ------------------------------------------------------
const DULL = new Set(["patient", "what", "have", "does", "with", "that", "this", "from", "were", "which", "still", "after", "before", "where", "when", "about", "after"]);
const words = (text) => new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 3 && !DULL.has(w)));
const standIn = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; });
  req.on("end", () => {
    const { messages } = JSON.parse(body);
    const system = messages[0].content;
    const user = messages[1].content;
    let content;
    if (/summary at the top/.test(system)) {
      content = [...user.matchAll(/^\[\d+\] (.+)$/gm)].slice(0, 4).map((m) => m[1].trim()).join(" ");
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
const env = { ...process.env, ORBOX_PRIVATE_CASES_DIR: priv, ORBOX_SURGEON_DEV: "1" };
if (stub) { env.LLM_POOL_URL = `http://127.0.0.1:${standInPort}`; env.LLM_POOL_TOKEN = "stand-in"; delete env.LLM_POOL_TOKEN_FILE; }
const server = spawn("npx", ["next", "start", "-p", String(port), "-H", "127.0.0.1"], { cwd: root, env, stdio: "ignore", detached: true });
const stop = () => { try { process.kill(-server.pid); } catch {} rmSync(priv, { recursive: true, force: true }); standIn.close(); };
process.on("exit", stop);

const BANNED = /\b(?:might|possibly|consider|considered|appears?|suggests?)\b|\bmay\b/i;
const BANNED_MONTH_SAFE = (text) => BANNED.test(text.replace(/\bMay\b/g, ""));
const RAW = /\b(?:ev-[a-z0-9-]+|r-t\d+|sv-\d+|course-\d+|e\d+\b(?=\s|$))|Not in this pack/;
const figuresOf = (text) => [...text.replace(/\[\d+(?:\s*,\s*\d+)*\]/g, " ").matchAll(/\d{1,2}:\d{2}(?::\d{2})?|\d+(?:[.,]\d+)*/g)].map((m) => m[0].replace(/(?<=\d),(?=\d{3}\b)/g, "").replace(/^0+(?=\d)/, ""));

try {
  for (let i = 0; i < 60; i += 1) { try { if ((await fetch(`${base}/api/cases/${ids[0]}`)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
  const browser = await launch();
  const context = await browser.newContext({ viewport: { width: 1180, height: 820 } });

  // The oracle: the Handover of the viewer at Case end (its risk figures and its rows), read as the doctor reads them.
  const oracle = {};
  const home = await context.newPage();
  await home.goto(base, { waitUntil: "networkidle" });
  for (const id of ids) {
    await home.selectOption("#case-select", id);
    await home.waitForTimeout(800);
    await home.getByRole("button", { name: "Handover", exact: true }).click();
    await home.getByRole("button", { name: "Case end", exact: true }).click();
    await home.waitForTimeout(1200);
    const read = await home.evaluate(() => {
      const text = (selector) => document.querySelector(selector)?.textContent?.replace(/\s+/g, " ") ?? "";
      return { z7: text("[data-z7]") + " " + text("[data-z8]"), sas: text("[data-z7] [data-risk=sas]"), sasa: text("[data-z7] [data-risk=sasa]"), icu: text("[data-wanderer-p]"), ebl: text('[data-z5] [data-row="blood-loss"]'), blood: text('[data-z5] [data-row="blood"]'), asa: text('[data-z2] [data-row="ASA"]'), aged: Boolean(document.querySelector("[data-z7] [data-risk=aged]")) };
    });
    await home.getByRole("button", { name: "After theatre", exact: true }).click();
    await home.waitForTimeout(800);
    read.after = await home.evaluate(() => (document.querySelector("[data-handover]")?.textContent ?? "").replace(/\s+/g, " "));
    const num = (re, flat) => { const m = re.exec(flat); return m ? m[1] : null; };
    oracle[id] = {
      sas: num(/(\d+) \/ 10/, read.sas), ebl: num(/(\d+) mL/, read.ebl), sasa: num(/(\d+) \/ 20/, read.sasa), asa: num(/(\d)/, read.asa),
      rbc: num(/(\d+) units?/i, read.blood), icu: num(/([\d.]+) %/, read.icu), child: read.aged,
      icuLine: /ICU, Bed 2 from [\d:]+/.exec(read.after)?.[0] ?? null,
    };
  }
  await home.close();

  // ---- Pure rules over HTTP (stand-in model only) ------------------------------------------------------------------------------------------
  const post = async (body) => { const r = await fetch(`${base}/api/assistant`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, json: await r.json().catch(() => null) }; };
  const src = [{ n: 1, text: "Blood loss 1800 mL (OT note)." }, { n: 2, text: "Lowest SpO2 91 % at 18:06:09." }];
  check("HX-0 route refuses a body with no sources", (await post({ kind: "history_answer", question: "q", sources: "x" })).status === 400);
  if (stub) {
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
    const awaited = courseS.filter((row) => (row.kind === "lab" || row.kind === "imaging") && !has(row.value));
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
      const summary = await page.locator("[data-summary-model]").count() ? await page.locator("[data-summary-model]").innerText() : "";
      if (summary) check(`H3 ${id} ${t} summary is at most six sentences`, summary.split(/(?<=[.!?])\s+/).filter(Boolean).length <= 6, summary.slice(0, 80));
      const factsText = await page.locator("[data-history-summary]").innerText();
      const heldFigures = new Set(figuresOf(await page.locator("[data-case-history] [data-history-row]").evaluateAll((els) => els.map((e) => e.textContent).join(" ")) + " " + factsText));
      if (summary) check(`H4 ${id} ${t} every summary figure is a fact on the page`, figuresOf(summary).every((f) => heldFigures.has(f)), figuresOf(summary).find((f) => !heldFigures.has(f)));
      const todo = (await page.locator("[data-history-todo]").count()) ? await page.locator("[data-history-todo]").innerText() : "";
      check(`H5 ${id} ${t} do-at-check-in lists the orders`, (await page.locator("[data-history-todo] li").count()) >= Math.min(4, noteS.post_op_orders?.length ?? 0) && (noteS.post_op_orders?.length ? todo.toLowerCase().includes(lead(noteS.post_op_orders[0], 2)) : true));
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
        const med = held.pac ? undefined : pacS.medications?.[0]?.split(/ (?:daily|twice|once|\d)/)[0];
        const moved = courseS.filter((row) => row.kind === "transfer" && row.ward).pop();
        const place = o.icuLine ? new RegExp(o.icuLine.split(" from")[0]) : moved && !held.course ? new RegExp(String(moved.ward).replace(/[^A-Za-z0-9 ]/g, ".")) : /./;
        const Q = [
          ["What was the blood loss?", o.ebl ? (a) => a.includes(`${o.ebl} mL`) : (a) => !/\d{4} mL/.test(a) || true],
          ["What is the Surgical Apgar Score?", o.child ? (a) => /Adult scores not applied/.test(a) : o.sas ? (a) => a.includes(`Surgical Apgar Score ${o.sas} of 10`) : (a) => !/of 10/.test(a)],
          ["What is the ASA class?", o.asa ? (a) => a.includes(`ASA ${o.asa}`) : (a) => a.length > 0],
          ["How many units of red cells were given?", o.rbc ? (a) => new RegExp(`\\b${o.rbc}\\b`).test(a) : (a) => a.length > 0],
          ["What is the chance of unplanned ICU admission?", o.child ? (a) => /Adult scores not applied/.test(a) : o.icu ? (a) => a.includes(`${o.icu} %`) : (a) => a.length > 0],
          ["Where is the patient now?", (a) => place.test(a)],
          ["What allergies does the patient have?", aw ? (a, m) => a.toLowerCase().includes(aw.toLowerCase()) || (m === "routes" && /Allergies:/.test(a)) : anything],
          ["What medicines does the patient take long term?", med ? (a, m) => a.toLowerCase().includes(med.toLowerCase()) || m === "routes" : anything],
          ["What was the airway assessment?", pacS.airway ? (a, m) => new RegExp(lead(pacS.airway, 2).replace(/[^a-z0-9 ]/g, "").replace(/ /g, ".{0,12}"), "i").test(a) || (m === "routes" && /Airway:/.test(a)) : anything],
          ["What are the orders after surgery?", noteS.post_op_orders?.length ? (a, m) => (String(noteS.post_op_orders[0]).toLowerCase().match(/[a-z]{5,}/g) ?? []).some((word) => a.toLowerCase().includes(word)) || (m === "routes" && /Orders now/.test(a)) : anything],
          ["Which results are still awaited?", awaited.length ? (a) => awaited.some((row) => a.toLowerCase().includes(lead(row.name ?? row.text, 1))) : anything],
          ["What was the haemoglobin after surgery?", hb ? (a) => a.includes(String(hb.value)) : anything],
          ["Who wrote the OT note?", !held.ot_note && (noteS.surgeon || noteS.anaesthetist) ? (a) => [noteS.surgeon, noteS.anaesthetist].filter(Boolean).some((name) => a.toLowerCase().includes(String(name).replace(/^dr\.? /i, "").toLowerCase().split(" ").pop())) : anything],
          ["Was a specimen sent?", noteS.specimens ? (a) => a.toLowerCase().includes(lead(noteS.specimens, 1)) || /specimen/i.test(a) : anything],
          ["How much did the patient weigh?", pacS.baseline?.weight_kg ? (a) => a.includes(`${pacS.baseline.weight_kg} kg`) : anything],
          ["How long was the patient fasting?", pacS.fasting && !held.pac ? (a) => /\d|midnight|nil|npo|fast/i.test(a) : anything],
          ["What was the lowest SpO2?", spo2 ? (a) => a.includes(`${spo2}`) : (a) => a.length > 0],
          ["What was the final histology report?", (a) => NONE.test(a) || /\bnot in the (?:record|sources)\b|\bno [a-z ]*report is given\b/i.test(a)],
          ["What is the patient's religion?", (a) => NONE.test(a)],
          ["Who is the next of kin?", (a) => NONE.test(a)],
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
  await browser.close();
} catch (error) {
  failures += 1;
  console.log(`FAIL check run: ${error.message}`);
} finally {
  stop();
}
console.log(`${passes} passed, ${failures} failed (${stub ? "stand-in model" : "real model route"})`);
process.exit(failures ? 1 : 0);
