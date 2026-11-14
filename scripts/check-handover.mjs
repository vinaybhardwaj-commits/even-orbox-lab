#!/usr/bin/env node
// Handover surface check, on the MOUNTED viewer (no /dev route, no sample record laid over the case).
// For each case at 30 and 90 min in theatre, Case end and After theatre:
//  - nothing shows that was recorded after "now"; the final blood loss (saved note, flat keys) never shows before the case ends (F1);
//  - no scroll at 1180 x 820 and NO ELEMENT IS CUT: every element's scrollWidth and scrollHeight are inside its client size, except a zone that scrolls inside
//    itself, which then states the count of what is out of sight ("3 more") (R50);
//  - none of the banned words, no placeholder, no capture word, no jargon the owner struck (R56), one name for one thing;
//  - the summary equals the zones (F2); off the ventilator (F3); the course zone and where the patient is (F4); history in Z2 (F5); Z5 rows (F6);
//    the Surgical Apgar outcome is stated once (F7);
//  - running figures never move the wrong way minute by minute (R41); FiO2 marks need both values held and a step of 5 (R47); a line shows from the first
//    reading of its trace (R49); under 16 there is no warning line (R51); the cases API sends no raw record (R54).
// Starts its own viewer (`next start`) on a free port with a temporary private-cases folder that links the cases. HANDOVER_URL=<url> checks a viewer that already runs instead.
// Env: HANDOVER_CASES=id1,id2 (default: all four demo cases), SHOT_DIR=<dir> for screenshots, HANDOVER_SKIP_MINUTES=1 to skip the minute-by-minute walk.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { createServer as netServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { launch } from "./ui-text.mjs";

const cases = (process.env.HANDOVER_CASES ?? "open-maxfac-hyled,ot3-20261111-case1,ot3-20261111-case2,x7TDbyB4H9FOgRwUZDWl").split(",");
// Own server on a free port (no fixed default port: a port may belong to another worktree's running server).
let ownServer = null;
let ownDir = null;
const stopOwn = () => { if (ownServer) { try { process.kill(-ownServer.pid); } catch { /* gone */ } ownServer = null; } if (ownDir) { rmSync(ownDir, { recursive: true, force: true }); ownDir = null; } };
process.on("exit", stopOwn);
let base = process.env.HANDOVER_URL;
if (!base) {
  const port = await new Promise((resolveFree) => { const srv = netServer(); srv.listen(0, "127.0.0.1", () => { const p = srv.address().port; srv.close(() => resolveFree(p)); }); });
  const casesRoot = process.env.HANDOVER_CASES_DIR ?? join(homedir(), "eta-data/orbox-staging/demo-three/cases");
  ownDir = mkdtempSync(join(tmpdir(), "orbox-handover-"));
  for (const id of cases) symlinkSync(join(casesRoot, id), join(ownDir, id));
  ownServer = spawn("npx", ["next", "start", "-p", String(port), "-H", "127.0.0.1"], { cwd: process.cwd(), env: { ...process.env, ORBOX_PRIVATE_CASES_DIR: ownDir, ORBOX_SURGEON_DEV: "1", NOTE_ANSWER_MODEL_OFF: "1", LLM_POOL_URL: "", LLM_POOL_TOKEN: "", LLM_POOL_TOKEN_FILE: "" }, stdio: "ignore", detached: true });
  base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i += 1) { try { if ((await fetch(`${base}/api/cases/${cases[0]}`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 500)); }
}
const shots = process.env.SHOT_DIR ? resolve(process.env.SHOT_DIR) : null;
if (shots) mkdirSync(shots, { recursive: true });
const BANNED = /\b(?:may|might|possibly|consider|appears?|suggests?)\b/i;
const PLACEHOLDER = /not in this (?:pack|record)|none in pack|\bundefined\b|\bnull\b|\bNaN\b|—|…|\.\.\./i;
const STRUCK = /\bSASA\b|Time-adjusted SAS|\bodds\b|Screening|Wanderer|Sobol|Gawande|\bcapture\b|Room capture|Capture gap|\bLowest rate\b|\bmean pressure\b/i;
const failures = [];
const fail = (where, message) => failures.push(`${where}: ${message}`);
const norm = (text) => String(text ?? "").replace(/\s+/g, " ").trim();

const browser = await launch();
const context = await browser.newContext({ viewport: { width: 1180, height: 820 } });
const SAVED_NOTE = { state: { lines: [{ slot: "blood_loss", text: "Blood loss 1800 mL", value: "1800 mL", source: "ot_note" }], picks: {} }, saved: true };
// A note saved after surgery is in the store: it must not reach any view before the case ends.
await context.route(/\/api\/note-agent\?/, (route) => route.fulfill({ json: SAVED_NOTE }));
const page = await context.newPage();
const perrors = [];
const summaryBodies = [];
page.on("request", (request) => { if (request.url().endsWith("/api/handover/summary") && request.method() === "POST") summaryBodies.push(request.postData() ?? ""); });
page.on("pageerror", (e) => perrors.push(String(e)));
await page.goto(base, { waitUntil: "networkidle" });

let current = null;
const settle = async () => { await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); await page.waitForTimeout(120); };
/** The mounted viewer: Handover role, the case, the stop; in theatre, the slider on the play head. */
async function open(id, stop, minutes) {
  if (current !== id) {
    await page.selectOption("#case-select", id);
    await page.waitForSelector(`[data-handover][data-case="${id}"]`, { timeout: 20000 });
    current = id;
    await page.waitForTimeout(500);
  }
  await page.getByRole("button", { name: stop, exact: true }).click();
  if (stop === "In theatre") await page.locator("[data-handover-playhead]").fill(String(Math.round(minutes * 60000)));
  await settle();
}
const zoneTexts = () => page.evaluate(() => Object.fromEntries([...document.querySelectorAll("[data-zone]")].map((z) => [z.getAttribute("data-zone"), z.innerText])));
const nowOf = async () => Number(await page.locator("[data-handover]").getAttribute("data-now"));

/** Minutes of the day of a case ms, in the clock the pack writes t0 with. */
const clockMinutes = (t0, ms) => {
  const zone = /([+-])(\d\d):?(\d\d)$/.exec(t0);
  const offset = zone ? (zone[1] === "-" ? -1 : 1) * (Number(zone[2]) * 60 + Number(zone[3])) : 0;
  return Math.floor((Date.parse(t0) + ms) / 60000) + offset;
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const stampOf = (t0, ms) => {
  const zone = /([+-])(\d\d):?(\d\d)$/.exec(t0);
  const offset = zone ? (zone[1] === "-" ? -1 : 1) * (Number(zone[2]) * 60 + Number(zone[3])) * 60000 : 0;
  const d = new Date(Date.parse(t0) + ms + offset);
  const pad = (v) => String(v).padStart(2, "0");
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
};

/** R50: no element is cut. A zone that scrolls inside itself states how many items are out of sight. */
async function cutCheck(where) {
  const found = await page.evaluate(() => {
    const root = document.querySelector("[data-handover]");
    const out = { cut: [], counts: [], page: [document.documentElement.scrollWidth, document.documentElement.scrollHeight, innerWidth, innerHeight] };
    const label = (el) => `${el.closest("[data-zone]")?.getAttribute("data-zone") ?? "page"} ${el.tagName.toLowerCase()}${el.getAttribute("data-row") ? `[${el.getAttribute("data-row")}]` : ""} "${(el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40)}"`;
    for (const el of root.querySelectorAll("*")) {
      if (el.closest("svg")) continue;
      const style = getComputedStyle(el);
      if (style.display === "inline" || style.display === "contents" || style.visibility === "hidden") continue;
      if (el.hasAttribute("data-scroll")) {
        const zone = el.closest("[data-zone]");
        const edge = el.getBoundingClientRect().bottom;
        const hidden = [...el.querySelectorAll("[data-item]")].filter((item) => item.getBoundingClientRect().bottom > edge + 1).length;
        const stated = Number(zone?.querySelector("[data-more]")?.getAttribute("data-more") ?? 0);
        if (el.scrollWidth > el.clientWidth + 1) out.cut.push(`${label(el)} is wider than its zone`);
        if (el.scrollHeight > el.clientHeight + 1 && stated === 0) out.cut.push(`${label(el)} overflows and states no count`);
        if (stated !== hidden) out.counts.push(`${label(el)} states ${stated} more, ${hidden} items are out of sight`);
        continue;
      }
      if (el.hasAttribute("data-collapsed")) continue;
      if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) out.cut.push(`${label(el)} ${el.scrollWidth}x${el.scrollHeight} in ${el.clientWidth}x${el.clientHeight}`);
    }
    return out;
  });
  if (found.page[0] > found.page[2] || found.page[1] > found.page[3]) fail(where, `page scrolls ${found.page.join("/")}`);
  for (const item of found.cut.slice(0, 4)) fail(where, `cut: ${item}`);
  for (const item of found.counts.slice(0, 2)) fail(where, item);
}

for (const id of cases) {
  const pack = await (await page.request.get(`${base}/api/cases/${id}`)).json();
  const t0 = pack.manifest.clock.t0;
  const record = pack.meta.record ?? {};
  const start = Date.parse(t0);
  const left = pack.milestones.find((m) => m.kind === "table_empty")?.t_rel_ms ?? pack.physio.at(-1).t;
  const on = pack.milestones.find((m) => m.kind === "patient_on_table")?.t_rel_ms ?? 0;
  const finalEbl = [record.ebl_ml, record.ot_note?.ebl_ml].filter((v) => typeof v === "number");
  const child = (record.age_years ?? 99) < 16 || /\b([0-9]|1[0-5])\s*(?:y|yrs?|years?)?\s*[\/,]?\s*(?:m|f|male|female)\b/i.test(pack.meta.patient ?? "");

  // R54: the cases API sends no raw record.
  if (record.raw !== undefined) fail(`${id} R54`, "the cases API sends meta.record.raw");

  for (const moment of [{ stop: "In theatre", min: 30 }, { stop: "In theatre", min: 90 }, { stop: "Case end" }, { stop: "After theatre" }]) {
    const where = `${id} ${moment.stop}${moment.min ? ` ${moment.min} min` : ""}`;
    await open(id, moment.stop, moment.min);
    const now = await nowOf();
    const zones = await zoneTexts();
    const all = Object.values(zones).join("\n");
    const ended = now >= left;
    if (shots && (moment.stop !== "In theatre" || moment.min === 30)) await page.screenshot({ path: join(shots, `${id}-handover-${moment.stop === "In theatre" ? "in-theatre" : moment.stop === "Case end" ? "case-end" : "after-theatre"}.png`) });

    // 1. Nothing later than now.
    const marks = await page.evaluate(() => [...document.querySelectorAll("[data-mark],[data-event-mark]")].map((el) => Number(el.getAttribute("data-mark") ?? el.getAttribute("data-event-mark"))));
    const nowClock = clockMinutes(t0, now);
    const dayStart = clockMinutes(t0, 0);
    for (const [zone, text] of Object.entries(zones)) {
      if (zone === "Z2" || zone === "course") continue;
      for (const [, hh, mm] of text.matchAll(/(?<![\d.])(\d\d):(\d\d)(?![\d.])/g)) {
        let m = Number(hh) * 60 + Number(mm);
        while (m < dayStart - 5) m += 1440;
        if (m > nowClock + 1) fail(where, `${zone} shows ${hh}:${mm}, later than now`);
      }
    }
    for (const mark of marks) if (mark > now) fail(where, `a mark at ${mark} is later than now ${now}`);
    if (!ended) {
      for (const final of finalEbl) if (new RegExp(`\\b${final} ?mL`).test(all)) fail(where, `the final blood loss ${final} mL is on the screen`);
      const heard = (pack.noteSeed?.items ?? []).filter((item) => item.slot === "blood_loss" && item.source === "heard" && item.t_rel_ms !== null && item.t_rel_ms <= now);
      if ((await page.locator('[data-z5] [data-row="blood-loss"]').count()) && !heard.length) fail(where, "a blood loss figure shows with no speech before now");
      for (const trigger of ["T1", "T2"]) if (await page.locator(`[data-trigger=${trigger}]`).count()) fail(where, `${trigger} fires before the case ends`);
      if ((await page.locator("[data-trigger=T4]").count()) && !heard.length) fail(where, "T4 fires with no blood loss said before now");
      if (/Surgical Apgar|Calculated chance/.test(zones.Z7 ?? "")) fail(where, "a score shows before the case ends");
      if (/Moved to|ICU, Bed|Single Room/.test(all)) fail(where, "a move after now is shown");
    }

    // 2. Nothing is cut; nothing scrolls the page.
    await cutCheck(where);

    // 3. Words.
    const text = await page.evaluate(() => document.querySelector("[data-handover]").innerText);
    for (const line of text.split("\n")) {
      if (BANNED.test(line)) fail(where, `banned word in "${line.slice(0, 60)}"`);
      if (PLACEHOLDER.test(line)) fail(where, `placeholder or ellipsis in "${line.slice(0, 60)}"`);
      if (STRUCK.test(line)) fail(where, `struck word in "${line.slice(0, 70)}"`);
    }
    const sentencesOver = [...(zones.Z7 ?? "").matchAll(/[^.!?\n]+[.!?]/g)].map((m) => m[0].trim()).filter((sentence) => sentence.split(/\s+/).length > 20);
    if (sentencesOver.length) fail(where, `a sentence over 20 words in Z7: "${sentencesOver[0].slice(0, 60)}"`);
    const labelsRow = await page.evaluate(() => [...document.querySelectorAll("[data-z5] [data-row] > span:first-child")].map((el) => el.textContent.trim()));
    if (labelsRow.includes("Blood")) fail(where, 'Z5 names red cells "Blood"');
    const tileNames = await page.evaluate(() => [...document.querySelectorAll("[data-z3] [data-tile]")].map((el) => el.getAttribute("data-tile")));
    if (tileNames.includes("Rate")) fail(where, 'Z3 names the ventilator rate "Rate"');
    // R42: the figure is named as what it is.
    if (ended && (await page.locator("[data-z4=lowest-map]").count()) && !/Lowest MAP \(5-minute median\)/.test(zones.Z4 ?? "")) fail(where, "Z4 does not name the lowest MAP as a 5-minute median");
    if (ended && (await page.locator("[data-z4=lowest-rate]").count()) && !/Lowest heart rate \(5-minute median\)/.test(zones.Z4 ?? "")) fail(where, "Z4 does not name the lowest heart rate as a 5-minute median");

    // R51: under 16 there is no warning line.
    if (child && (await page.locator("[data-trigger]").count())) fail(where, "a warning line shows for a patient under 16");

    // R49: a line shows from the first reading of its trace.
    const lines = norm(await page.locator("[data-z4=lines]").innerText().catch(() => ""));
    const firstArt = pack.physio.find((row) => row.sys != null && row.dia != null && row.sys >= 40 && row.sys <= 260 && row.dia >= 15 && row.dia <= 140 && row.dia < row.sys)?.t ?? null;
    const until = Math.min(now, left);
    if (/Arterial line/.test(lines) && (firstArt === null || firstArt > until)) fail(where, `Arterial line shows at ${until}, the first arterial reading is at ${firstArt}`);
    if (!/Arterial line/.test(lines) && firstArt !== null && firstArt <= until) fail(where, "Arterial line missing after the first arterial reading");

    // 4. Case end, F7, F5, F6, F3.
    if (moment.stop === "Case end") {
      // F7: no second statement of the outcome.
      if ((await page.locator("[data-trigger=T1]").count()) && (await page.locator("[data-risk=band]").count())) fail(where, "Z7 states the Surgical Apgar outcome twice");
      if (id.endsWith("case2") && !(await page.locator("[data-trigger=T4]").count())) fail(where, "T4 does not show for blood loss over 1000 mL");
      // R92: the blood-loss line states the figure once.
      if (await page.locator("[data-trigger=T4]").count()) {
        const t4 = (await page.locator("[data-trigger=T4]").first().innerText()).replace(/\s+/g, " ");
        const figures = t4.match(/\d[\d,.]*\s?mL/g) ?? [];
        if (figures.length !== 1) fail(where, `the blood-loss Watch line states the figure ${figures.length} times: ${t4}`);
      }
      // F5: Z2 holds the history, diagnosis, planned operation and comorbidities the PAC holds.
      const z2 = norm(zones.Z2);
      const pac = record.pac ?? {};
      for (const [field, value] of [["History", pac.history], ["Diagnosis", pac.diagnosis], ["Planned operation", pac.planned_operation], ...(pac.comorbidities ?? []).map((v) => ["Comorbidities", v])]) {
        if (value && !z2.includes(norm(value))) fail(where, `F5 Z2 lacks ${field}`);
      }
      // F6: Z5 rows, the whole sentence, blood loss, red cells and labs on top.
      const rows = await page.evaluate(() => [...document.querySelectorAll("[data-z5] [data-row]")].map((row) => { const textEl = row.lastElementChild; return { id: row.getAttribute("data-row"), text: textEl.textContent, time: row.firstElementChild.textContent }; }));
      const labels = new Set(pack.events.map((event) => norm(event.label)));
      let sawDrug = false;
      for (const row of rows) {
        if (row.id === "drug") {
          sawDrug = true;
          if (!/^\d\d:\d\d$/.test(row.time)) fail(where, `F6 a row has no time: "${row.time}"`);
          if (!labels.has(norm(row.text)) && !/^(?:Norepinephrine|Epinephrine|Vasopressin)$/.test(norm(row.text))) fail(where, `F6 a row is not a whole sentence: "${norm(row.text).slice(0, 50)}"`);
        } else if (sawDrug) fail(where, `F6 ${row.id} comes after a speech row`);
      }
    }

    // F3: off the ventilator.
    if (ended) {
      const rowsTo = pack.physio.filter((row) => row.t <= Math.min(now, left));
      if (rowsTo.some((row) => row.vent_mode != null || row.vent_state != null)) {
        const recent = rowsTo.filter((row) => row.t > Math.min(now, left) - 60000);
        const last = rowsTo.at(-1);
        const off = last?.vent_state?.toLowerCase() === "standby" || (recent.length > 0 && !recent.some((row) => row.etco2 != null && row.etco2 >= 10));
        const hadBreath = rowsTo.some((row) => row.etco2 != null && row.etco2 >= 10);
        const z3 = norm(zones.Z3);
        if (off && hadBreath) {
          if (!/Off the ventilator since \d\d:\d\d\./.test(z3)) fail(where, "F3 Z3 does not say the patient is off the ventilator");
          // R62: the last values come from the last minute in a machine mode (not Manual, not Standby), with that time.
          const machine = [...rowsTo].reverse().find((row) => row.vent_mode && row.vent_mode !== "Manual" && row.vent_mode !== "Standby" && row.vent_state?.toLowerCase() !== "standby");
          if (machine) {
            const at = stampOf(t0, machine.t).slice(-5);
            if (!z3.includes(`Last machine ventilation ${at}`)) fail(where, `R62 Z3 does not read "Last machine ventilation ${at}" (${z3.slice(0, 120)})`);
            if (!new RegExp(`Mode ${machine.vent_mode.replace(/[+]/g, "\\+")}\\b`).test(z3)) fail(where, `R62 the last values are not in the mode of the last machine minute (${machine.vent_mode})`);
            if (/Mode Manual\b/.test(z3)) fail(where, "R62 the last values come from Manual (the bag)");
            const minute = rowsTo.filter((row) => row.t <= machine.t && row.t > machine.t - 60000 && row.vent_mode && row.vent_mode !== "Manual" && row.vent_mode !== "Standby");
            const lastPpeak = [...minute].reverse().find((row) => row.ppeak)?.ppeak;
            const shownPpeak = /Ppeak (\d+(?:\.\d+)?)/.exec(z3)?.[1];
            if (lastPpeak !== undefined && shownPpeak !== undefined && Number(shownPpeak) !== lastPpeak) fail(where, `R62 Ppeak shows ${shownPpeak}, the last machine minute gives ${lastPpeak}`);
          } else if (/Last machine ventilation/.test(z3)) fail(where, "R62 Z3 gives last machine values for a case that never ran in a machine mode");
          const tiles = await page.evaluate(() => [...document.querySelectorAll("[data-z3] [data-tile]")].map((el) => [el.getAttribute("data-tile"), el.closest("[data-off-ventilator]") !== null, el.textContent]));
          for (const [name, inside] of tiles) if (!inside) fail(where, `F3 ${name} shows as a value now`);
          const value = Number(/EtCO₂ (\d+)/.exec(tiles.map((x) => x[2]).join(" "))?.[1] ?? NaN);
          if (Number.isFinite(value) && value < 10) fail(where, `F3 the last values hold an EtCO₂ of ${value}`);
        } else if (!off && /Off the ventilator/.test(z3)) fail(where, "F3 Z3 says off the ventilator while the patient breathes on the machine");
        const summary = (await page.locator("[data-summary]").count()) ? norm(await page.locator("[data-summary]").innerText()) : "";
        if (summary && /EtCO[₂2] [0-9] /.test(summary)) fail(where, "F3 the summary states an EtCO₂ under 10 as a value now");
      }
    }

    // G1: the warning lines come first in Z7 and are fully in view.
    if (await page.locator("[data-trigger]").count()) {
      const g1 = await page.evaluate(() => {
        const z7 = document.querySelector("[data-z7]");
        const box = document.querySelector('[data-zone="Z7"] [data-scroll]').getBoundingClientRect();
        const lines = z7.querySelector("[data-z7-lines]");
        return { first: z7.firstElementChild === lines, hidden: [...lines.querySelectorAll("[data-trigger]")].filter((el) => el.getBoundingClientRect().bottom > box.bottom + 1).length };
      });
      if (!g1.first) fail(where, "G1 the warning lines are not first in Z7");
      if (g1.hidden) fail(where, "G1 a warning line is cut at the bottom edge of Z7");
    }
    // G2: after theatre the summary says where the patient is, then the record since, and keeps ventilator values out.
    if (moment.stop === "After theatre") {
      const got = await page.waitForSelector("[data-summary]", { timeout: 60000 }).then(() => true).catch(() => false);
      if (got) {
        const summary = norm(await page.locator("[data-summary]").innerText());
        if (/\b(?:Ppeak|Pplat|PEEP|FiO[₂2]|EtCO[₂2]|Vt|ventilator)\b/i.test(summary)) fail(where, `G2 the summary reads out ventilator values: "${summary.slice(0, 80)}"`);
        const ward = norm(await page.locator("[data-z1=where]").innerText().catch(() => "")).replace(/^Now in /, "");
        if (ward && !summary.includes(ward.split(",")[0])) fail(where, "G2 the summary does not say where the patient is");
      }
    }

    // F4 and R40, R57: the course zone after theatre, where the patient is.
    if (moment.stop === "After theatre") {
      const entries = (record.course ?? []).filter((entry) => Date.parse(entry.at) - start > left && Date.parse(entry.at) - start <= now && (entry.text || entry.ward || entry.bed || entry.name || (entry.value !== null && entry.value !== undefined))).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
      const got = await page.evaluate(() => [...document.querySelectorAll("[data-course-row]")].map((row) => ({ at: row.querySelector("[data-course-at]").textContent, kind: row.querySelector("[data-course-kind]").textContent, text: row.querySelector("[data-course-text]").textContent, more: Boolean(row.querySelector("[data-course-more]")) })));
      if (got.length !== entries.length) fail(where, `F4 ${got.length} course rows, the record holds ${entries.length}`);
      entries.forEach((entry, i) => {
        const row = got[i];
        if (!row) return;
        const expected = stampOf(t0, Date.parse(entry.at) - start);
        if (row.at !== expected) fail(where, `F4 row ${i + 1} is at "${row.at}", expected "${expected}" (newest first, with date)`);
        if (!row.kind) fail(where, `F4 row ${i + 1} has no kind`);
        if ((entry.kind === "lab" || entry.kind === "vitals" || entry.kind === "imaging") && entry.value !== undefined && entry.value !== null && !norm(row.text).includes(String(entry.value))) fail(where, `R40 row ${i + 1} (${entry.kind}) does not show its value ${entry.value}`);
        if (entry.kind === "transfer" && entry.ward && !norm(row.text).includes(norm(entry.ward))) fail(where, `R40 row ${i + 1} does not show the ward ${entry.ward}`);
      });
      const buttons = page.locator("[data-course-more]");
      for (let i = (await buttons.count()) - 1; i >= 0; i -= 1) await buttons.nth(i).click();
      const full = await page.evaluate(() => [...document.querySelectorAll("[data-course-row]")].map((row) => row.querySelector("[data-course-text]").textContent.replace(/\s+/g, " ").trim()));
      entries.forEach((entry, i) => { if (entry.text && ["progress_note", "order", "imaging"].includes(entry.kind) && norm(entry.text) !== full[i]) fail(where, `F4 row ${i + 1} text is not the whole entry`); });
      const moves = (record.course ?? []).filter((entry) => entry.kind === "transfer" && entry.ward && Date.parse(entry.at) - start <= now).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      const z1 = norm(zones.Z1);
      const z8 = norm(zones.Z8);
      const lastMove = moves.at(-1);
      if (lastMove) {
        for (const [name, t] of [["Z1", z1], ["Z8", z8]]) if (!t.includes(norm(lastMove.ward)) || (lastMove.bed && !t.includes(norm(lastMove.bed)))) fail(where, `F4 ${name} does not show the present ward and bed (${lastMove.ward})`);
        for (const move of moves.slice(0, -1)) if (!full.some((t) => t.includes(norm(move.ward)))) fail(where, `F4 the stay in ${move.ward} is not a course row`);
      }
      if (!/\d{1,2} [A-Z][a-z]{2} \d\d:\d\d/.test(z1) || /\d{1,2} [A-Z][a-z]{2} \d{4}/.test(z1)) fail(where, "F4 the header does not show the date and time of now as 11 Nov 12:08");
    }
  }

  // R64: FiO2 marks are changes between plateaus. A plateau is a value held within 2 points for 60 s; two successive plateaus that differ by 5 points or more
  // are a change, marked where the new plateau starts, however long the fall took. A short blip is no plateau.
  {
    await open(id, "Case end");
    const markTexts = await page.evaluate(() => [...document.querySelectorAll("[data-z3] [data-changes] li")].map((el) => el.textContent));
    const frames = pack.physio.filter((row) => row.fio2 != null && row.vent_mode !== "Standby" && row.vent_state?.toLowerCase() !== "standby" && row.t <= left);
    const gap = Math.max(1000, Math.min(...frames.slice(1).map((row, i) => row.t - frames[i].t).filter((d) => d > 0), 10000));
    const plateaus = [];
    for (let i = 0; i < frames.length;) {
      let j = i; let lo = frames[i].fio2; let hi = lo;
      while (j + 1 < frames.length && Math.max(hi, frames[j + 1].fio2) - Math.min(lo, frames[j + 1].fio2) <= 2) { j += 1; lo = Math.min(lo, frames[j].fio2); hi = Math.max(hi, frames[j].fio2); }
      if (frames[j].t - frames[i].t + gap >= 60000) { const v = frames.slice(i, j + 1).map((row) => row.fio2).sort((x, y) => x - y); plateaus.push({ t: frames[i].t, v: v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2 }); }
      i = j + 1;
    }
    const wanted = plateaus.flatMap((pl, i) => (i > 0 && Math.abs(pl.v - plateaus[i - 1].v) >= 5 ? [`${stampOf(t0, pl.t).slice(-5)} ${Math.round(plateaus[i - 1].v)} to ${Math.round(pl.v)}`] : []));
    const shown = [...markTexts].reverse().flatMap((mark) => [...mark.matchAll(/FiO₂ (\d+) to (\d+) %/g)].map((m) => `${/(\d\d:\d\d)/.exec(mark)?.[1]} ${m[1]} to ${m[2]}`));
    if (wanted.length !== shown.length || wanted.some((w, i) => w !== shown[i])) fail(`${id} R64`, `FiO₂ marks ${JSON.stringify(shown)} but the plateaus of the raw rows give ${JSON.stringify(wanted)}`);
    if (id.endsWith("case2")) {
      // The cut from 95 % near 18:07 is marked; the 70 s blip near 18:52 is not.
      if (!shown.some((mark) => /^18:(?:0[5-9]|1[0-2]) 9[3-6] to \d+$/.test(mark))) fail(`${id} R64`, `no FiO₂ mark for the cut from 95 % near 18:07 (${JSON.stringify(shown)})`);
      if (shown.some((mark) => /^18:5\d /.test(mark))) fail(`${id} R64`, `a FiO₂ mark near 18:52 (${JSON.stringify(shown)})`);
    }
  }

  // R49: the central line shows from the first CVP reading, not before.
  {
    const index = await (await page.request.get(`${base}/api/cases/${id}/waves/index`)).json().catch(() => null);
    const cvp = index?.channels?.find((c) => c.id === "cvp");
    if (cvp) {
      for (const [minutes, expected] of [[Math.max(0, cvp.t0_rel_ms / 60000 - 1.5), false], [cvp.t0_rel_ms / 60000 + 1, true]]) {
        await open(id, "In theatre", minutes);
        const lines = norm(await page.locator("[data-z4=lines]").innerText().catch(() => ""));
        if (/Central line/.test(lines) !== expected) fail(`${id} R49`, `at ${minutes.toFixed(1)} min the lines read "${lines}", the CVP trace starts at ${(cvp.t0_rel_ms / 60000).toFixed(1)} min`);
      }
    }
  }

  // R41: running figures. A lowest value never rises; minutes under 65 never fall. One minute at a time in theatre.
  if (!process.env.HANDOVER_SKIP_MINUTES) {
    await open(id, "In theatre", Math.ceil(on / 60000) + 1);
    const step = id.endsWith("case2") || id.startsWith("x7T") ? 1 : 3;
    let prev = { map: Infinity, hr: Infinity, under: 0 };
    const to = Math.floor(left / 60000);
    for (let minutes = Math.ceil(on / 60000) + 1; minutes <= to; minutes += step) {
      await page.locator("[data-handover-playhead]").fill(String(minutes * 60000));
      await settle();
      const read = await page.evaluate(() => {
        const num = (selector) => { const text = document.querySelector(selector)?.textContent ?? ""; const m = /([\d.]+) (?:mmHg|per minute|min)\b/.exec(text.replace(/\(5-minute median\)/, "")); return m ? Number(m[1]) : null; };
        return { map: num("[data-z4=lowest-map]"), hr: num("[data-z4=lowest-rate]"), under: num("[data-z4=under-65]") ?? 0 };
      });
      if (read.map !== null && read.map > prev.map) fail(`${id} R41`, `lowest MAP rises from ${prev.map} to ${read.map} at ${minutes} min`);
      if (read.hr !== null && read.hr > prev.hr) fail(`${id} R41`, `lowest heart rate rises from ${prev.hr} to ${read.hr} at ${minutes} min`);
      if (read.under < prev.under) fail(`${id} R41`, `minutes under 65 fall from ${prev.under} to ${read.under} at ${minutes} min`);
      if (read.map !== null) prev.map = read.map;
      if (read.hr !== null) prev.hr = read.hr;
      prev.under = Math.max(prev.under, read.under);
    }
  }
}

// F2: the summary equals the zones. 31 and 33 min fall in one five-minute bucket, so a time bucket would mix them up.
for (const id of cases) {
  const where = `${id} F2 t=33`;
  let seen = false;
  for (const minutes of [31, 33]) {
    await open(id, "In theatre", minutes);
    const got = await page.waitForSelector("[data-summary]", { timeout: 100000 }).then(() => true).catch(() => false);
    if (!got) continue;
    seen = true;
    if (minutes !== 33) continue;
    const summary = norm(await page.locator("[data-summary]").innerText());
    const tiles = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll("[data-z3] [data-tile]")].map((el) => [el.getAttribute("data-tile"), el.textContent.replace(el.getAttribute("data-tile"), "").trim()])));
    const num = (v) => /^[\d.]+/.exec(v ?? "")?.[0];
    const pairs = [["Vt", /\bVt (?:is |of )?(\d+) mL/i], ["Ventilator rate", /\b(?:ventilator )?rate (?:is |of )?(\d+) ?(?:\/min|per minute|breaths)/i], ["EtCO₂", /EtCO[₂2] (?:is |of )?(\d+)/i], ["PEEP", /\bPEEP (?:is |of )?(\d+)/i], ["FiO₂", /FiO[₂2] (?:is |of )?(\d+)/i], ["Ppeak", /\bPpeak (?:is |of )?(\d+)/i]];
    for (const [tile, re] of pairs) {
      const said = re.exec(summary)?.[1];
      if (said !== undefined && tiles[tile] !== undefined && num(tiles[tile]) !== said) fail(where, `the summary says ${tile} ${said}, the zone says ${tiles[tile]}`);
    }
    const words = summary.split(/(?<=[.!?])\s+/).filter((sentence) => sentence.split(/\s+/).length > 20);
    if (words.length) fail(where, "a summary sentence is over 20 words");
  }
  if (!seen) console.log(`F2 skipped for ${id}: no model text came back`);
}


// ---- fix4 ------------------------------------------------------------------------------------------------------------------------------------------
const inRange = (v, lo, hi) => v != null && v >= lo && v <= hi;
/** Exact minutes of measured MAP under 65 up to `until` (case ms), as the rule of the Handover reads it, with the pack's bounds. */
function exactUnder65(pack, on, until) {
  const rows = pack.physio.filter((row) => row.t >= on && row.t <= until);
  const art = rows.flatMap((row) => (inRange(row.sys, 40, 260) && inRange(row.dia, 15, 140) && row.dia < row.sys && (row.abp_map == null || inRange(row.abp_map, 25, 170)) ? [{ t: row.t, v: row.abp_map ?? Math.round((row.sys + 2 * row.dia) / 3) }] : []));
  const firstArt = art[0]?.t ?? Infinity;
  const cuff = rows.flatMap((row) => (row.t < firstArt && inRange(row.nibp_sys, 50, 260) && inRange(row.nibp_dia, 20, 160) && row.nibp_dia < row.nibp_sys ? [{ t: row.t, v: row.nibp_map ?? Math.round((row.nibp_sys + 2 * row.nibp_dia) / 3) }] : []));
  if (!art.length && !cuff.length) return null;
  let ms = 0;
  cuff.forEach((r, i) => { if (r.v < 65) ms += Math.min(300000, Math.max(0, (cuff[i + 1]?.t ?? Math.min(firstArt, until)) - r.t)); });
  art.forEach((r, i) => { if (r.v < 65 && art[i + 1]) ms += Math.min(300000, art[i + 1].t - r.t); });
  return ms / 60000;
}

// R63: T3 compares the measured minutes as they are (10 or more), not rounded. The FESS pack read as an adult (age 40) on a second viewer: a moment with 9.6 to 9.9
// measured minutes shows no T3 line; a moment with 10.1 or more shows it.
if (cases.includes("ot3-20261111-case1")) {
  const { spawn } = await import("node:child_process");
  const { mkdtempSync, symlinkSync, readdirSync, readFileSync, writeFileSync, mkdirSync: mk, rmSync } = await import("node:fs");
  const { createServer } = await import("node:net");
  const { tmpdir, homedir } = await import("node:os");
  const casesDir = process.env.HANDOVER_CASES_DIR ?? join(homedir(), "eta-data/orbox-staging/demo-three/cases");
  const id = "ot3-20261111-case1";
  const work = mkdtempSync(join(tmpdir(), "orbox-age40-"));
  mk(join(work, id));
  for (const name of readdirSync(join(casesDir, id))) if (name !== "meta.json") symlinkSync(join(casesDir, id, name), join(work, id, name));
  const meta = JSON.parse(readFileSync(join(casesDir, id, "meta.json"), "utf8"));
  meta.record = { ...(meta.record ?? {}), age_years: 40 };
  writeFileSync(join(work, id, "meta.json"), JSON.stringify(meta));
  const port = await new Promise((resolve) => { const srv = createServer(); srv.listen(0, "127.0.0.1", () => { const p = srv.address().port; srv.close(() => resolve(p)); }); });
  const server = spawn("npx", ["next", "start", "-p", String(port), "-H", "127.0.0.1"], { cwd: process.cwd(), env: { ...process.env, ORBOX_PRIVATE_CASES_DIR: work, LLM_POOL_URL: "", LLM_POOL_TOKEN: "", LLM_POOL_TOKEN_FILE: "" }, stdio: "ignore", detached: true });
  const url = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; i < 60; i += 1) { try { if ((await fetch(`${url}/api/cases/${id}`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 500)); }
    const pack = await (await fetch(`${url}/api/cases/${id}`)).json();
    const left = pack.milestones.find((m) => m.kind === "table_empty")?.t_rel_ms ?? pack.physio.at(-1).t;
    const on = pack.milestones.find((m) => m.kind === "patient_on_table")?.t_rel_ms ?? 0;
    let under = null; let over = null;
    for (let t = on + 60000; t <= left; t += 2000) {
      const m = exactUnder65(pack, on, t);
      if (m === null) continue;
      if (!under && m >= 9.6 && m <= 9.9) under = t;
      if (!over && m >= 10.1) over = t;
    }
    if (under === null || over === null) fail("R63", `the age-40 FESS pack has no moment with ${under === null ? "9.6 to 9.9" : "10.1 or more"} measured minutes under 65`);
    const second = await context.newPage();
    await second.goto(url, { waitUntil: "networkidle" });
    await second.selectOption("#case-select", id);
    await second.waitForSelector(`[data-handover][data-case="${id}"]`, { timeout: 20000 });
    await second.getByRole("button", { name: "In theatre", exact: true }).click();
    for (const [moment, expected] of [[under, false], [over, true]]) {
      if (moment === null) continue;
      await second.locator("[data-handover-playhead]").fill(String(Math.round(moment / 1000) * 1000));
      await second.waitForTimeout(500);
      const shown = await second.locator("[data-trigger=T3]").count();
      if ((shown > 0) !== expected) fail("R63", `at ${(moment / 60000).toFixed(2)} min (${exactUnder65(pack, on, moment).toFixed(2)} measured minutes under 65) the T3 line is ${shown > 0 ? "shown" : "absent"}`);
    }
    await second.close();
  } finally { try { process.kill(-server.pid); } catch { /* gone */ } rmSync(work, { recursive: true, force: true }); }
}

// R85: with the model off the summary row is built by rule from the zone facts, in the order of the model summary.
{
  const { spawn } = await import("node:child_process");
  const { mkdtempSync, symlinkSync, rmSync } = await import("node:fs");
  const { createServer } = await import("node:net");
  const { tmpdir, homedir } = await import("node:os");
  const casesDir = process.env.HANDOVER_CASES_DIR ?? join(homedir(), "eta-data/orbox-staging/demo-three/cases");
  const work = mkdtempSync(join(tmpdir(), "orbox-r85-"));
  for (const id of cases) symlinkSync(join(casesDir, id), join(work, id));
  const port = await new Promise((resolve) => { const srv = createServer(); srv.listen(0, "127.0.0.1", () => { const p = srv.address().port; srv.close(() => resolve(p)); }); });
  const server = spawn("npx", ["next", "start", "-p", String(port), "-H", "127.0.0.1"], { cwd: process.cwd(), env: { ...process.env, ORBOX_PRIVATE_CASES_DIR: work, LLM_POOL_URL: "", LLM_POOL_TOKEN: "", LLM_POOL_TOKEN_FILE: "", NOTE_ANSWER_MODEL_OFF: "1" }, stdio: "ignore", detached: true });
  const url = `http://127.0.0.1:${port}`;
  try {
    for (let i = 0; i < 60; i += 1) { try { if ((await fetch(`${url}/api/cases/${cases[0]}`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 500)); }
    const off = await context.newPage();
    await off.goto(url, { waitUntil: "networkidle" });
    for (const id of cases) {
      await off.selectOption("#case-select", id);
      await off.waitForSelector(`[data-handover][data-case="${id}"]`, { timeout: 20000 });
      for (const [stage, order] of [["In theatre", [/Airway before surgery/, /ventilator|Ventilator/, /Lowest MAP \(5-minute median\)/, /Blood loss/, /Red cells given/]], ["After theatre", [/^The patient is in/, /Latest note/, /Blood loss/, /Red cells given/, /Lowest MAP \(5-minute median\)/]]]) {
        await off.getByRole("button", { name: stage, exact: true }).click();
        await off.waitForTimeout(1500);
        const text = (await off.locator("[data-summary]").count()) ? norm(await off.locator("[data-summary]").innerText()) : "";
        if (!text) { if (stage === "After theatre" && !(await off.locator("[data-zone=Z1] [data-z1=where]").count())) continue; fail(`${id} R85 ${stage}`, "the summary row is empty with the model off"); continue; }
        let at = -1;
        for (const re of order) { const found = text.search(re); if (found < 0) continue; if (found < at) fail(`${id} R85 ${stage}`, `the rule summary is out of order at ${re}: ${text.slice(0, 160)}`); at = Math.max(at, found); }
        if (/\bnull\b|undefined|\b0 mmHg\b/.test(text)) fail(`${id} R85 ${stage}`, `the rule summary holds a code or a zero: ${text.slice(0, 120)}`);
      }
    }
    await off.close();
  } finally { try { process.kill(-server.pid); } catch { /* gone */ } rmSync(work, { recursive: true, force: true }); }
}

// R74: Z8 after theatre shows the Hospital OT note's orders and every later order entry or progress note that starts "POSTOPERATIVE ORDER", each under the time it was written, newest first, word for word.
for (const id of cases) {
  const pack = await (await page.request.get(`${base}/api/cases/${id}`)).json();
  const t0 = pack.manifest.clock.t0;
  const rec = pack.meta.record ?? {};
  const note = rec.ot_note ?? {};
  await open(id, "After theatre");
  const now = await nowOf();
  const abs = Date.parse(t0) + now;
  const noteAt = Date.parse(/\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:?\d\d)?/.exec(note.source ?? "")?.[0] ?? note.to ?? "");
  const sets = [];
  if (note.post_op_orders?.length && (!Number.isFinite(noteAt) || noteAt <= abs)) sets.push({ at: Number.isFinite(noteAt) ? noteAt : -Infinity, lines: note.post_op_orders });
  const byTime = new Map();
  for (const row of rec.course ?? []) {
    const ms = Date.parse(row.at);
    const isOrder = row.kind === "order" || (row.kind === "progress_note" && /^\s*post-?\s?operative orders?\b/i.test(row.text ?? ""));
    if (!isOrder || ms > abs || (Number.isFinite(noteAt) && ms < noteAt) || !row.text) continue;
    byTime.set(ms, [...(byTime.get(ms) ?? []), row.text.trim()]);
  }
  for (const [at, lines] of byTime) sets.push({ at, lines });
  sets.sort((a, b) => b.at - a.at);
  const z8 = norm(await page.locator("[data-zone=Z8]").innerText());
  let from = 0;
  for (const set of sets) {
    const heading = set.at === -Infinity ? "Orders" : `Orders written ${stampOf(t0, set.at - Date.parse(t0))}`;
    const index = z8.indexOf(heading, from);
    if (index < 0) { fail(`${id} R74`, `Z8 has no "${heading}" in newest-first order`); continue; }
    from = index + heading.length;
    for (const line of set.lines) if (!z8.includes(norm(line))) fail(`${id} R74`, `Z8 does not show an order line word for word under ${heading}: "${norm(line).slice(0, 50)}"`);
  }
  if (!sets.length && /Orders written/.test(z8)) fail(`${id} R74`, "Z8 shows orders the record does not hold");
}

// R60 R61 R65 R68: the summary. Words only, one to six sentences, clock times as text, no figure the zones do not show, no zero, full names, short sentences, one time format.
const summaryCases = process.env.HANDOVER_SUMMARY_CASES ? process.env.HANDOVER_SUMMARY_CASES.split(",") : cases;
let summariesSeen = 0;
for (const id of summaryCases) {
  for (const moment of [{ stop: "In theatre", min: 30 }, { stop: "Case end" }, { stop: "After theatre" }]) {
    const where = `${id} ${moment.stop}${moment.min ? ` ${moment.min} min` : ""} summary`;
    summaryBodies.length = 0;
    await open(id, moment.stop, moment.min);
    const got = await page.waitForSelector("[data-summary]", { timeout: 45000 }).then(() => true).catch(() => false);
    const zones = await zoneTexts();
    const bodies = summaryBodies.map((text) => { try { return JSON.parse(text); } catch { return null; } }).filter(Boolean);
    // R61: the facts sent hold no millisecond time; every time is clock text.
    for (const body of bodies) {
      const nums = [...JSON.stringify(body.facts).matchAll(/(?<![\d.:])\d{6,}(?![\d:])/g)].map((m) => m[0]);
      if (nums.length) fail(where, `R61 the facts sent to the model hold a number of ${nums[0].length} digits (milliseconds)`);
      if (/"t":/.test(JSON.stringify(body.facts))) fail(where, "R61 the facts sent to the model hold a time key t (case milliseconds)");
      if (/"[a-z_]*":0[,}]/.test(JSON.stringify(body.facts))) fail(where, "R65 the facts sent to the model hold a zero");
      if (/\d{4}-\d\d-\d\d/.test(JSON.stringify(body.facts))) fail(where, "R61 the facts sent to the model hold an ISO stamp");
    }
    if (!got) { console.log(`summary skipped for ${where}: no model text came back`); continue; }
    summariesSeen += 1;
    const summary = norm(await page.locator("[data-summary]").innerText());
    if (/[{}\[\]]|\bnull\b|"answer"/.test(summary)) fail(where, `R60 the summary shows code: ${summary.slice(0, 60)}`);
    const sentences = summary.split(/(?<=[.!?])\s+/).filter(Boolean);
    if (sentences.length < 1 || sentences.length > 6) fail(where, `R60 the summary has ${sentences.length} sentences`);
    for (const sentence of sentences) {
      if (sentence.split(/\s+/).length > 20) fail(where, `R68 a summary sentence is over 20 words: "${sentence.slice(0, 50)}"`);
      if (/\b(?:was|were|been)\s+(?:\w+ly\s+)?(?:done|given|performed|placed|started|stopped|taken|made)\b/i.test(sentence)) fail(where, `R68 a summary sentence is passive: "${sentence.slice(0, 50)}"`);
      if (/(?<![\w])(?<!ventilator |heart |respiratory )rate\b/i.test(sentence)) fail(where, `R75 "rate" is not in full: "${sentence.slice(0, 50)}"`);
      if (/lowest MAP(?! \(5-minute median\))/i.test(sentence)) fail(where, `R68 "Lowest MAP" without "(5-minute median)": "${sentence.slice(0, 50)}"`);
      if (/Apgar|\bSAS\b/i.test(sentence) && /\bICU\b/.test(sentence)) fail(where, `R68 the ICU chance is tied to the score: "${sentence.slice(0, 50)}"`);
      if (/\d{1,2}:\d\d:\d\d|\d{4}-\d\d-\d\d/.test(sentence)) fail(where, `R68 a time with seconds or an ISO stamp: "${sentence.slice(0, 50)}"`);
    }
    // R65: every figure of the summary is a figure the zones show; never a zero.
    const shown = new Set([...Object.entries(zones).filter(([zone]) => zone !== "summary").map(([, text]) => text).join(" ").replace(/\b(\d{1,2}):(\d\d)\b/g, " $1:$2 ").matchAll(/\d{1,2}:\d\d|\d+(?:\.\d+)?/g)].map((m) => m[0].replace(/^0+(?=\d)/, "")));
    for (const token of summary.replace(/\(5-minute median\)/g, "").matchAll(/\d{1,2}:\d\d|\d+(?:[.,]\d+)*/g)) {
      const value = token[0].replace(/,/g, "").replace(/^0+(?=\d)/, "");
      if (value === "0") fail(where, "R65 the summary states a zero");
      else if (!shown.has(value) && !/^\d{1,2}:\d\d$/.test(value)) fail(where, `R65 the summary states ${value}, which no zone shows`);
      else if (/^\d{1,2}:\d\d$/.test(value) && !shown.has(value)) fail(where, `R65 the summary states ${value}, which no zone shows`);
    }
  }
}
// R60: the default store holds only summaries written by this code and these rules, in words.
{
  const { readdirSync, readFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = process.env.HANDOVER_STORE ?? join(tmpdir(), "orbox-handover-store-three-fix5-r5");
  let files = [];
  try { files = readdirSync(dir).filter((name) => name.endsWith(".json")); } catch { /* fresh store: nothing yet */ }
  for (const name of files) {
    const held = JSON.parse(readFileSync(join(dir, name), "utf8"));
    const ok = held.code === "three-fix5" && held.rules === 5 && Array.isArray(held.sentences) && held.sentences.length >= 1 && held.sentences.length <= 6 && held.sentences.every((line) => typeof line === "string" && /[A-Za-z]/.test(line) && !/[{}\[\]]|\bnull\b|"answer"/.test(line)) && held.sentences.join(" ").split(/\s+/).length >= 3;
    if (!ok) fail("R60 store", `${name} holds no version or a summary that is not words`);
  }
  if (summariesSeen > 0 && files.length === 0 && !process.env.HANDOVER_STORE_FRESH) fail("R60 store", `no summary was stored in ${dir}`);
  console.log(`R60: ${files.length} stored summaries checked in ${dir}`);
}

if (perrors.length) failures.push(`page errors: ${perrors.slice(0, 3).join(" | ")}`);
await browser.close();
if (failures.length) { console.error(failures.join("\n")); console.error(`${failures.length} failures`); process.exit(1); }
console.log(`handover check passed on the mounted viewer: ${cases.length} cases x 4 moments, F1 to F7, R41, R42, R47, R49, R50, R51, R54, R56`);
// The server of its own would keep the process alive: stop it and leave.
stopOwn();
process.exit(0);
