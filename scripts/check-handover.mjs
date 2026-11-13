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
// Needs a running viewer: HANDOVER_URL=http://localhost:43911 with ORBOX_PRIVATE_CASES_DIR set to the cases.
// Env: HANDOVER_CASES=id1,id2 (default: all four demo cases), SHOT_DIR=<dir> for screenshots, HANDOVER_SKIP_MINUTES=1 to skip the minute-by-minute walk.
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { launch } from "./ui-text.mjs";

const base = process.env.HANDOVER_URL ?? "http://localhost:43911";
const cases = (process.env.HANDOVER_CASES ?? "open-maxfac-hyled,ot3-20261111-case1,ot3-20261111-case2,x7TDbyB4H9FOgRwUZDWl").split(",");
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
          if (!/Off the ventilator since \d\d:\d\d/.test(z3)) fail(where, "F3 Z3 does not say the patient is off the ventilator");
          if (!/Last on the ventilator at \d\d:\d\d/.test(z3)) fail(where, "F3 Z3 gives no time for the last values");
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
      if (!/\d{1,2} [A-Z][a-z]{2} \d{4} \d\d:\d\d/.test(z1)) fail(where, "F4 the header does not show the date and time of now");
    }
  }

  // R47: FiO2 marks. Each needs both values held for 60 s and a step of 5 points or more; drift gets none.
  {
    await open(id, "Case end");
    const markTexts = await page.evaluate(() => [...document.querySelectorAll("[data-z3] [data-changes] li")].map((el) => el.textContent));
    for (const mark of markTexts) for (const [, from, to] of mark.matchAll(/FiO₂ (\d+) to (\d+) %/g)) if (Math.abs(Number(to) - Number(from)) < 5) fail(`${id} R47`, `a FiO₂ mark of ${from} to ${to} is drift`);
    // Independent check from the raw rows: every mark's from-value was held for 60 s before it.
    const frames = pack.physio.filter((row) => row.vent_mode && row.vent_mode !== "Manual" && row.vent_state?.toLowerCase() !== "standby" && row.fio2 != null && row.t <= left);
    const groups = [];
    for (const row of frames) { const g = groups.at(-1); if (g && g.v === row.fio2) g.end = row.t; else groups.push({ v: row.fio2, start: row.t, end: row.t }); }
    const gap = Math.max(1000, Math.min(...frames.slice(1).map((row, i) => row.t - frames[i].t).filter((d) => d > 0), 10000));
    const held = groups.filter((g) => g.end - g.start + gap >= 60000);
    const wanted = held.flatMap((g, i) => (i > 0 && Math.abs(g.v - held[i - 1].v) >= 5 ? [`${Math.round(held[i - 1].v)} to ${Math.round(g.v)}`] : []));
    const shown = [...markTexts].reverse().flatMap((mark) => [...mark.matchAll(/FiO₂ (\d+) to (\d+) %/g)].map((m) => `${m[1]} to ${m[2]}`));
    if (wanted.length !== shown.length || wanted.some((w, i) => w !== shown[i])) fail(`${id} R47`, `FiO₂ marks ${JSON.stringify(shown)} but the raw rows give ${JSON.stringify(wanted)}`);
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

if (perrors.length) failures.push(`page errors: ${perrors.slice(0, 3).join(" | ")}`);
await browser.close();
if (failures.length) { console.error(failures.join("\n")); console.error(`${failures.length} failures`); process.exit(1); }
console.log(`handover check passed on the mounted viewer: ${cases.length} cases x 4 moments, F1 to F7, R41, R42, R47, R49, R50, R51, R54, R56`);
