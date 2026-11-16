#!/usr/bin/env node
// Handover check, on the MOUNTED viewer (own servers on free ports, no /dev route). The Handover has ONE time cursor; every check moves it the way a person does.
//  W  the old walk, now = cursor, on the four private cases at 30 and 90 minutes, case end and the latest time: nothing shows that was recorded after the cursor;
//     the final blood loss never shows before the case ends; words; off the ventilator; the course after theatre; the warning lines T1 to T4; the rule summary
//     (four sentences at most, in order, no semicolon, no talk of the record); lines and FiO2 marks; no cut text.
//  M  six cases, every 5th minute: the numbers of the monitor equal tracks/physio.csv at that minute; totals never fall; a running figure never moves the wrong way.
//  B  browser: drag the cursor, the arrow keys, every jump chip, play: the state columns change and match.
//  Z  no empty zone and no "N more" on any of the six cases.
//  G  no lane name lies on a trace (the gutter): a label is inside its column and its lane.
//  F  at 1204 x 760 the patient bar, the warning lines, the timeline and the state row are above the fold.
//  I  derived/interventions.json (a fixture on a copy of a pack): totals at the cursor, marks of the Given and lost lane with their hover text, nothing before its time.
//  V  the film panel (sim-lap-chole and open-maxfac-hyled): every minute the picture is at or before the cursor, fresh inside a clip, dimmed with its age outside one, absent before the first film;
//     the video stands at the cursor inside a clip; the panel play button moves the cursor one second per second and stops at the end of the clip; a bar press moves the cursor; no panel on the four
//     other packs and none after theatre. Needs the Chrome that plays H.264 (~/.cache/cft); without it the video steps are skipped.
//  S  with HANDOVER_MODEL=1 and the pool in the environment: the model summary (R60, R61, R65, R68). Without it these checks are skipped and the rule summary is checked.
// Env: HANDOVER_URL=<url> checks a viewer that already runs. HANDOVER_CASES=id1,id2 (private ids). SHOT_DIR=<dir> writes the screenshots (six cases x three times x two sizes).
// HANDOVER_SKIP_MINUTES=1 skips the minute-by-minute walk.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer as netServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { codecChrome, launch, launchCodec } from "./ui-text.mjs";

const PRIVATE = (process.env.HANDOVER_CASES ?? "open-maxfac-hyled,ot3-20261111-case1,ot3-20261111-case2,x7TDbyB4H9FOgRwUZDWl").split(",");
const PUBLIC = ["sim-lap-chole", "track-a"];
const SIX = [...PRIVATE, ...PUBLIC];
const casesRoot = process.env.HANDOVER_CASES_DIR ?? join(homedir(), "eta-data/orbox-staging/demo-three/cases");
const publicRoot = join(process.cwd(), "public/cases");
const MODEL = process.env.HANDOVER_MODEL === "1";
/** Parts to run: E every minute of every case (H1 to H9, H11), W the old walk, M the monitor against the csv, B the browser, Z zones gutter fold, I interventions, R R63, S the model summary. */
const RUN = new Set((process.env.HANDOVER_PARTS ?? "W,M,E,B,Z,I,R,V,S").split(","));

const servers = [];
const dirs = [];
const stopAll = () => { for (const server of servers.splice(0)) { try { process.kill(-server.pid); } catch { /* gone */ } } for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); };
process.on("exit", stopAll);
const freePort = () => new Promise((done) => { const srv = netServer(); srv.listen(0, "127.0.0.1", () => { const p = srv.address().port; srv.close(() => done(p)); }); });

/** A viewer of its own on a free port (`next start`), the private cases linked from `dir`. Stopped by process group, never by name. */
async function startViewer(dir, env = {}) {
  const port = await freePort();
  const server = spawn("npx", ["next", "start", "-p", String(port), "-H", "127.0.0.1"], { cwd: process.cwd(), env: { ...process.env, ORBOX_PRIVATE_CASES_DIR: dir, ORBOX_SURGEON_DEV: "1", NOTE_ANSWER_MODEL_OFF: "1", LLM_POOL_URL: "", LLM_POOL_TOKEN: "", LLM_POOL_TOKEN_FILE: "", ...env }, stdio: "ignore", detached: true });
  servers.push(server);
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i += 1) { try { if ((await fetch(`${url}/api/cases/${PRIVATE[0]}`)).ok) break; } catch { /* starting */ } await new Promise((r) => setTimeout(r, 500)); }
  return url;
}
function linkCases(ids) {
  const dir = mkdtempSync(join(tmpdir(), "orbox-handover-"));
  dirs.push(dir);
  for (const id of ids) symlinkSync(join(casesRoot, id), join(dir, id));
  return dir;
}

const failures = [];
const fail = (where, message) => failures.push(`${where}: ${message}`);
const norm = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
const shots = process.env.SHOT_DIR ? resolve(process.env.SHOT_DIR) : null;
if (shots) mkdirSync(shots, { recursive: true });

// ---- what the files hold -----------------------------------------------------------------------------------------------------------------------------
const caseDir = (id) => (PUBLIC.includes(id) ? join(publicRoot, id) : join(casesRoot, id));
const roundMap = (sys, dia) => Math.round((sys + 2 * dia) / 3);

/** tracks/physio.csv as rows of numbers (null for an empty cell): what the monitor recorded, no bound hides a value (H11). */
function readPhysio(id) {
  const [head, ...lines] = readFileSync(join(caseDir(id), "tracks/physio.csv"), "utf8").trim().split("\n");
  const cols = head.split(",");
  const raw = lines.map((line) => {
    const cells = line.split(",");
    const row = {};
    cols.forEach((col, i) => { const cell = cells[i]; row[col] = cell === undefined || cell === "" ? null : Number.isNaN(Number(cell)) ? cell : Number(cell); });
    return row;
  });
  raw.sort((a, b) => a.t_rel_ms - b.t_rel_ms);
  return raw.map((s) => {
    const standby = String(s.vent_state ?? "").toLowerCase() === "standby" || s.vent_mode === "Standby";
    return {
      t: s.t_rel_ms, hr: s.hr ?? null, pulse: s.pulse ?? null, spo2: s.spo2 ?? null, etco2: standby ? null : s.etco2 ?? null, rr: s.rr ?? null, pi: s.pi ?? null,
      art: s.abp_sys != null && s.abp_dia != null ? { sys: s.abp_sys, dia: s.abp_dia, map: s.abp_map ?? roundMap(s.abp_sys, s.abp_dia) } : null,
      cuff: s.nibp_sys != null && s.nibp_dia != null ? { sys: s.nibp_sys, dia: s.nibp_dia, map: s.nibp_map ?? roundMap(s.nibp_sys, s.nibp_dia) } : null,
    };
  });
}
/** The numbers the monitor column must show at `t`: the latest value of each, none older than 60 s; the cuff up to 15 minutes when no arterial pressure is read. Older numbers: `expectedOld`. */
function expectedMonitor(rows, t) {
  const out = { hr: null, hrFrom: "ecg", pressure: null, map: null, nibp: null, spo2: null, etco2: null, rr: null, pi: null };
  let last = -1;
  for (let i = 0; i < rows.length; i += 1) { if (rows[i].t <= t) last = i; else break; }
  // H24c: a number with two sources is the freshest of the two; the ECG and the arterial line win when both are within 10 s of each other.
  let ecg = null; let pulse = null; let art = null;
  for (let i = last; i >= 0; i -= 1) {
    const row = rows[i];
    const age = t - row.t;
    if (out.nibp === null && row.cuff && age <= 15 * 60000) out.nibp = { text: `${row.cuff.sys}/${row.cuff.dia}`, map: row.cuff.map, min: Math.max(1, Math.round(age / 60000)), age };
    if (age > 60000) { if (out.nibp !== null || age > 15 * 60000) break; continue; }
    if (ecg === null && row.hr !== null) ecg = { v: row.hr, age };
    if (pulse === null && row.pulse !== null) pulse = { v: row.pulse, age };
    if (art === null && row.art) art = { text: `${row.art.sys}/${row.art.dia}`, map: row.art.map, age };
    for (const key of ["spo2", "etco2", "rr", "pi"]) if (out[key] === null && row[key] !== null) out[key] = row[key];
  }
  if (ecg && pulse && ecg.age - pulse.age > 10000) { out.hr = pulse.v; out.hrFrom = "pulse"; }
  else if (ecg) out.hr = ecg.v;
  else if (pulse) { out.hr = pulse.v; out.hrFrom = "pulse"; }
  if (art && !(out.nibp && art.age - out.nibp.age > 10000)) { out.pressure = art.text; out.map = art.map; out.nibp = null; }
  return out;
}
/** P10: the numbers with no fresh value at `t` and their last value of the last 30 minutes, with the age in minutes (at least 1). */
function expectedOld(rows, t, fresh) {
  const out = {};
  let last = -1;
  for (let i = 0; i < rows.length; i += 1) { if (rows[i].t <= t) last = i; else break; }
  let pulse = null;
  const min = (age) => Math.max(1, Math.round(age / 60000));
  for (let i = last; i >= 0; i -= 1) {
    const row = rows[i];
    const age = t - row.t;
    if (age > 30 * 60000) break;
    for (const key of ["spo2", "etco2", "rr", "pi", "hr"]) if (out[key] === undefined && row[key] !== null) out[key] = { text: String(row[key]), min: min(age) };
    if (pulse === null && row.pulse !== null) pulse = { text: String(row.pulse), min: min(age) };
    if (out.pressure === undefined && row.art) out.pressure = { text: `${row.art.sys}/${row.art.dia}`, map: row.art.map, cuff: false, min: min(age) };
    else if (out.pressure === undefined && row.cuff) out.pressure = { text: `${row.cuff.sys}/${row.cuff.dia}`, map: row.cuff.map, cuff: true, min: min(age) };
  }
  if (out.hr === undefined && pulse) out.hr = pulse;
  if (fresh.hr !== null) delete out.hr;
  if (fresh.pressure !== null || fresh.nibp !== null) delete out.pressure;
  for (const key of ["spo2", "etco2", "rr", "pi"]) if (fresh[key] !== null) delete out[key];
  return out;
}

// ---- the browser ------------------------------------------------------------------------------------------------------------------------------------
const browser = await launch();
const perrors = [];
async function newPage(url, viewport = { width: 1204, height: 760 }) {
  const context = await browser.newContext({ viewport });
  // A note saved after surgery is in the store: it must not reach any view before the case ends.
  await context.route(/\/api\/note-agent\?/, (route) => route.fulfill({ json: { state: { lines: [{ slot: "blood_loss", text: "Blood loss 1800 mL", value: "1800 mL", source: "ot_note" }], picks: {} }, saved: true } }));
  const page = await context.newPage();
  page.on("pageerror", (e) => perrors.push(String(e)));
  await page.goto(url, { waitUntil: "networkidle" });
  return page;
}
const settle = async (page) => {
  await page.waitForFunction(() => { const root = document.querySelector("[data-handover]"); const plot = document.querySelector("[data-plot]"); return root && plot && root.getAttribute("data-now") === plot.getAttribute("data-cursor"); }, null, { timeout: 8000 }).catch(() => undefined);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.waitForTimeout(90);
};
async function openCase(page, id) {
  if ((await page.locator("[data-handover]").getAttribute("data-case").catch(() => null)) !== id) {
    await page.selectOption("#case-select", id);
    await page.waitForSelector(`[data-handover][data-case="${id}"]`, { timeout: 20000 });
    await page.waitForTimeout(600);
  }
  await settle(page);
}
/** The cursor to `ms` on the case clock, the way a click does it: a pointer press on the timeline at the matching place. */
async function seekMs(page, ms) {
  // The pointer maps linearly only on the theatre scale (the whole stay has a broken axis).
  if ((await page.locator('[data-zone="timeline"]').getAttribute("data-scale")) === "stay") { await page.locator('[data-scale-option="theatre"]').click(); await settle(page); }
  await page.evaluate((target) => {
    const plot = document.querySelector("[data-plot]");
    const box = plot.getBoundingClientRect();
    const from = Number(plot.getAttribute("data-view-from"));
    const to = Number(plot.getAttribute("data-view-to"));
    const x = box.left + ((target - from) / (to - from)) * box.width;
    for (const type of ["pointerdown", "pointerup"]) plot.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: box.top + 40, button: 0, pointerId: 7, bubbles: true }));
  }, ms);
  await settle(page);
}
const cursorOf = async (page) => Number(await page.locator("[data-plot]").getAttribute("data-cursor"));
const chip = async (page, id) => { await page.locator(`[data-jump="${id}"]`).click(); await settle(page); };
const zoneTexts = (page) => page.evaluate(() => Object.fromEntries([...document.querySelectorAll("[data-zone]")].map((z) => [z.getAttribute("data-zone"), z.innerText])));
const packOf = async (page, base, id) => (await page.request.get(`${base}/api/cases/${id}`)).json();

/** The numbers of the monitor column as the screen shows them. */
const shownMonitor = (page) => page.evaluate(() => {
  const read = (id) => document.querySelector(`[data-number="${id}"] [data-value]`)?.textContent?.trim() || null;
  const label = document.querySelector('[data-number="pressure"] p')?.textContent ?? "";
  const sub = document.querySelector('[data-number="pressure"] [data-number-sub]')?.textContent ?? "";
  const ids = ["hr", "pressure", "spo2", "etco2", "rr", "pi"];
  return {
    hrLabel: document.querySelector('[data-number="hr"] p')?.textContent?.replace(/\/min.*$/, "").trim() ?? null, hr: read("hr"), pressure: read("pressure"), map: /MAP (\d+)/.exec(sub)?.[1] ?? null, nibpMin: /NIBP (\d+) min/.exec(label)?.[1] ?? null, spo2: read("spo2"), etco2: read("etco2"), rr: read("rr"), pi: read("pi"),
    has: Object.fromEntries(ids.map((id) => [id, document.querySelector(`[data-number="${id}"]`) !== null])),
    // P10: a number older than its limit stands in grey with its age under the name.
    old: Object.fromEntries(ids.map((id) => { const el = document.querySelector(`[data-number="${id}"]`); return [id, el && el.hasAttribute("data-old") ? { ago: Number(/(\d+) min ago/.exec(el.querySelector("[data-number-sub]")?.textContent ?? "")?.[1] ?? NaN), cuff: /NIBP/.test(el.querySelector("p")?.textContent ?? "") } : null]; })),
    empty: ids.filter((id) => { const el = document.querySelector(`[data-number="${id}"]`); return el && !(el.querySelector("[data-value]")?.textContent ?? "").trim(); }),
  };
});
/** The monitor column against the csv at the cursor. A number in the file that is missing on the screen fails (EtCO2 aside while the patient is off the ventilator). Returns the cursor read. */
async function checkMonitor(page, rows, where) {
  const cursor = await cursorOf(page);
  const want = expectedMonitor(rows, cursor);
  const wantOld = expectedOld(rows, cursor, want);
  const got = await shownMonitor(page);
  const off = (await page.locator("[data-off-ventilator]").count()) > 0;
  const columnDrawn = (await page.locator('[data-zone="monitor"]').count()) > 0;
  const same = (shown, expected, name) => { if ((shown ?? null) !== (expected === null ? null : String(expected))) fail(where, `${name} shows ${shown}, tracks/physio.csv gives ${expected} at ${cursor}`); };
  if (!columnDrawn) { if (want.hr !== null || want.pressure !== null) fail(where, `the monitor column is not drawn while tracks/physio.csv holds numbers at ${cursor}`); return cursor; }
  // P10: no row without a number.
  if (got.empty.length) fail(where, `P10 a row of the monitor column has no number: ${got.empty.join(", ")} at ${cursor}`);
  const cell = (key, value, name) => { if (value !== null && !got.has[key]) fail(where, `${name} is in tracks/physio.csv at ${cursor} and the screen has no place for it`); };
  cell("hr", want.hr, "heart rate"); cell("spo2", want.spo2, "SpO₂"); cell("rr", want.rr, "respiratory rate"); cell("pi", want.pi, "PI");
  if (want.etco2 !== null && !off) cell("etco2", want.etco2, "EtCO₂");
  if (want.pressure !== null || want.nibp !== null) cell("pressure", want.pressure ?? want.nibp, "pressure");
  // P10: an old number shows its last value in the file, grey, with its age; a row with no value in the last 30 minutes is not drawn.
  const key2 = { hr: "hr", pressure: "pressure", spo2: "spo2", etco2: "etco2", rr: "rr", pi: "pi" };
  for (const key of Object.keys(key2)) {
    if (key === "etco2" && off) continue;
    const fresh = key === "pressure" ? want.pressure !== null || want.nibp !== null : want[key] !== null;
    const old = wantOld[key];
    if (!got.has[key]) { if (!fresh && old) fail(where, `P10 ${key} has a last value (${old.text}, ${old.min} min ago) and no row at ${cursor}`); continue; }
    if (fresh) { if (got.old[key]) fail(where, `P10 ${key} is fresh in the file and shown as old at ${cursor}`); continue; }
    if (!old) { fail(where, `P10 ${key} has no value in the last 30 minutes and its row is drawn at ${cursor}`); continue; }
    if (!got.old[key]) { fail(where, `P10 ${key} is old (${old.min} min) and is not shown as old at ${cursor}`); continue; }
    same(key === "pressure" ? got.pressure : got[key], old.text, `old ${key}`);
    if (got.old[key].ago !== old.min) fail(where, `P10 old ${key} shows ${got.old[key].ago} min ago, the file gives ${old.min} at ${cursor}`);
    if (key === "pressure") { same(got.map, old.map, "old MAP"); if (got.old.pressure.cuff !== old.cuff) fail(where, `P10 old pressure is ${old.cuff ? "a cuff" : "arterial"} in the file at ${cursor}`); }
  }
  if (got.has.hr && !got.old.hr) { same(got.hr, want.hr, "heart rate"); if (got.hrLabel !== (want.hrFrom === "pulse" ? "Pulse" : "Heart rate")) fail(where, `H24c the heart rate row is named "${got.hrLabel}" and the value comes from the ${want.hrFrom} at ${cursor}`); }
  if (got.has.pressure && !got.old.pressure) {
    if (want.pressure !== null) { same(got.pressure, want.pressure, "pressure"); same(got.map, want.map, "MAP"); }
    else if (want.nibp) { same(got.pressure, want.nibp.text, "cuff pressure"); same(got.map, want.nibp.map, "cuff MAP"); same(got.nibpMin, want.nibp.min, "cuff age"); }
    else same(got.pressure, null, "pressure");
  }
  for (const key of ["spo2", "rr", "pi"]) if (got.has[key] && !got.old[key]) same(got[key], want[key], key);
  if (got.has.etco2 && !off && !got.old.etco2) same(got.etco2, want.etco2, "etco2");
  return cursor;
}

/** P9: the patient is under 16 years (the record's age, else the age in the patient label). */
const childPack = (pack) => (pack.meta.record?.age_years ?? 99) < 16 || /\b([0-9]|1[0-5])\s*(?:y|yrs?|years?)?\s*[\/,]?\s*(?:m|f|male|female)\b/i.test(pack.meta.patient ?? "");

/** H21: a read-out pill never covers a trace of its own lane. Returns one line for each pill whose box holds a point of a trace of its svg. */
const pillOverlaps = (page) => page.evaluate(() => {
  const out = [];
  const segments = (d) => {
    const list = [];
    let x = 0; let y = 0;
    for (const m of d.matchAll(/([MLHVh])\s*(-?[\d.]+)(?:[ ,]\s*(-?[\d.]+))?/g)) {
      const [x0, y0] = [x, y];
      if (m[1] === "M") { x = Number(m[2]); y = Number(m[3]); continue; }
      if (m[1] === "L") { x = Number(m[2]); y = Number(m[3]); }
      else if (m[1] === "H") x = Number(m[2]);
      else if (m[1] === "h") x += Number(m[2]);
      else y = Number(m[2]);
      list.push([x0, y0, x, y]);
    }
    return list;
  };
  for (const pill of document.querySelectorAll("[data-readout]")) {
    const svg = pill.ownerSVGElement;
    const rect = pill.querySelector("rect");
    const box = { x: Number(rect.getAttribute("x")), y: Number(rect.getAttribute("y")), w: Number(rect.getAttribute("width")), h: Number(rect.getAttribute("height")) };
    let hits = 0;
    for (const path of svg.querySelectorAll("path[data-trace]")) {
      for (const [x0, y0, x1, y1] of segments(path.getAttribute("d") ?? "")) {
        const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
        for (let i = 0; i <= n; i += 1) {
          const px = x0 + ((x1 - x0) * i) / n; const py = y0 + ((y1 - y0) * i) / n;
          if (px > box.x + 0.5 && px < box.x + box.w - 0.5 && py > box.y + 0.5 && py < box.y + box.h - 0.5) { hits += 1; break; }
        }
      }
    }
    if (hits) out.push(`the ${pill.getAttribute("data-readout")} read-out in ${pill.closest("[data-lane]")?.getAttribute("data-lane")} covers its trace (${hits} segments)`);
    // H24a: never cut at the edge of the lane, and the hover pill never on the cursor pill.
    const laneH = Number(svg.getAttribute("height")); const laneW = Number(svg.getAttribute("width"));
    if (box.y < -0.5 || box.y + box.h > laneH + 0.5 || box.x < -0.5 || box.x + box.w > laneW + 0.5) out.push(`the ${pill.getAttribute("data-readout")} read-out in ${pill.closest("[data-lane]")?.getAttribute("data-lane")} is cut at the edge of its lane`);
    if (pill.getAttribute("data-readout") === "hover") {
      const cursorPill = svg.querySelector("[data-readout=cursor] rect");
      if (cursorPill) { const c = { x: Number(cursorPill.getAttribute("x")), y: Number(cursorPill.getAttribute("y")), w: Number(cursorPill.getAttribute("width")), h: Number(cursorPill.getAttribute("height")) }; if (box.x < c.x + c.w && box.x + box.w > c.x && box.y < c.y + c.h && box.y + box.h > c.y) out.push(`the hover read-out in ${pill.closest("[data-lane]")?.getAttribute("data-lane")} lies on the cursor read-out`); }
    }
  }
  return out;
});

const TECHNIQUE = { general: "General anaesthesia", spinal: "Spinal anaesthesia", epidural: "Epidural anaesthesia", "regional block": "Regional block", sedation: "Sedation", combined: "Combined spinal and epidural anaesthesia" };
/** What an item of derived/interventions.json is called on the screen: a technique names the anaesthesia, a position says position. */
const headOf = (item) => { const key = item.entry.toLowerCase().replace(/[_\s]+/g, " ").trim(); const w = key.charAt(0).toUpperCase() + key.slice(1); return item.group === "technique" ? (TECHNIQUE[key] ?? `${w} anaesthesia`) : item.group === "position" ? `Position ${key}` : w; };
const BANNED = /\b(?:may|might|possibly|consider|appears?|suggests?)\b/i;
const PLACEHOLDER = /not in this (?:pack|record)|none in pack|\bundefined\b|\bnull\b|\bNaN\b|—|…|\.\.\./i;
const STRUCK = /\bSASA\b|Time-adjusted SAS|\bodds\b|Screening|Wanderer|Sobol|Gawande|\bcapture\b|Room capture|Capture gap|\bLowest rate\b|\bmean pressure\b/i;
const RECORD_TALK = /\b(?:the record|this record|monitor export|the export|the data|no data|data holds|record does not|not recorded|missing)\b/i;

const mainDir = linkCases(PRIVATE);
const base = process.env.HANDOVER_URL ?? (await startViewer(mainDir));
const page = await newPage(base);
const summaryBodies = [];
page.on("request", (request) => { if (request.url().endsWith("/api/handover/summary") && request.method() === "POST") summaryBodies.push(request.postData() ?? ""); });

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

/** No fold content is cut: in the first screen (patient bar, warning lines, timeline, state row) no element is wider or taller than its box, except the columns that scroll inside themselves. */
async function cutCheck(where) {
  const found = await page.evaluate(() => {
    const out = { cut: [], page: [document.documentElement.scrollWidth, document.documentElement.scrollHeight, innerWidth, innerHeight], more: [] };
    const fold = document.querySelector("[data-fold]");
    const label = (el) => `${el.closest("[data-zone]")?.getAttribute("data-zone") ?? "page"} ${el.tagName.toLowerCase()}${el.getAttribute("data-row") ? `[${el.getAttribute("data-row")}]` : ""} "${(el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 30)}"`;
    for (const el of fold.querySelectorAll("*")) {
      if (el.closest("svg") || el.closest("[data-wave-strip]")) continue;
      const style = getComputedStyle(el);
      if (style.display === "inline" || style.display === "contents" || style.visibility === "hidden") continue;
      const clips = /(hidden|clip|auto|scroll)/.test(`${style.overflowX} ${style.overflowY}`);
      if (el.hasAttribute("data-scroll")) { if (el.scrollWidth > el.clientWidth + 1) out.cut.push(`${label(el)} is wider than its column`); continue; }
      if (!clips) continue;
      if (el.hasAttribute("data-lanes")) { if (el.scrollHeight > el.clientHeight + 1) out.cut.push(`the lanes do not fit: ${el.scrollHeight} in ${el.clientHeight}`); continue; }
      if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) out.cut.push(`${label(el)} ${el.scrollWidth}x${el.scrollHeight} in ${el.clientWidth}x${el.clientHeight}`);
    }
    out.more = [...document.querySelectorAll("[data-more]")].map((el) => el.textContent);
    if (/\b\d+ more\b/.test(document.querySelector("[data-handover]").innerText)) out.more.push("text");
    return out;
  });
  if (found.page[0] > found.page[2] || found.page[1] > found.page[3]) fail(where, `page scrolls ${found.page.join("/")}`);
  for (const item of found.cut.slice(0, 4)) fail(where, `cut: ${item}`);
  if (found.more.length) fail(where, `"N more" on the screen: ${found.more.join(", ")}`);
}

// =====================================================================================================================================================
// W  the old walk, now = cursor
// =====================================================================================================================================================
for (const id of RUN.has("W") ? PRIVATE : []) {
  await openCase(page, id);
  const pack = await packOf(page, base, id);
  const t0 = pack.manifest.clock.t0;
  const record = pack.meta.record ?? {};
  const start = Date.parse(t0);
  const left = pack.milestones.find((m) => m.kind === "table_empty")?.t_rel_ms ?? pack.physio.at(-1).t;
  const on = pack.milestones.find((m) => m.kind === "patient_on_table")?.t_rel_ms ?? 0;
  const finalEbl = [record.ebl_ml, record.ot_note?.ebl_ml].filter((v) => typeof v === "number");
  const child = (record.age_years ?? 99) < 16 || /\b([0-9]|1[0-5])\s*(?:y|yrs?|years?)?\s*[\/,]?\s*(?:m|f|male|female)\b/i.test(pack.meta.patient ?? "");
  if (record.raw !== undefined) fail(`${id} R54`, "the cases API sends meta.record.raw");

  for (const moment of [{ stop: "In theatre", min: 30 }, { stop: "In theatre", min: 90 }, { stop: "Case end" }, { stop: "After theatre" }]) {
    const where = `${id} ${moment.stop}${moment.min ? ` ${moment.min} min` : ""}`;
    if (moment.stop === "In theatre") await seekMs(page, on + moment.min * 60000);
    else if (moment.stop === "Case end") await chip(page, "case-end");
    else { if (await page.locator('[data-jump="handover"]').count()) await chip(page, "handover"); else continue; }
    const now = await cursorOf(page);
    const zones = await zoneTexts(page);
    const facts = Object.entries(zones).filter(([zone]) => zone !== "timeline");
    const all = facts.map(([, text]) => text).join("\n");
    const ended = now >= left;
    if (moment.stop === "In theatre" && Math.abs(now - (on + moment.min * 60000)) > 3000) fail(where, `the cursor is at ${now}, not ${on + moment.min * 60000}`);

    // 1. Nothing later than the cursor.
    const nowClock = clockMinutes(t0, now);
    const dayStart = clockMinutes(t0, 0);
    for (const [zone, text] of facts) {
      if (zone === "Z2" || zone === "course") continue;
      for (const [, hh, mm] of text.matchAll(/(?<![\d.])(\d\d):(\d\d)(?![\d.])/g)) {
        let m = Number(hh) * 60 + Number(mm);
        while (m < dayStart - 5) m += 1440;
        if (m > nowClock + 1) fail(where, `${zone} shows ${hh}:${mm}, later than the cursor`);
      }
    }
    if (!ended) {
      for (const final of finalEbl) if (new RegExp(`\\b${final} ?mL`).test(all)) fail(where, `the final blood loss ${final} mL is on the screen`);
      const logged = (pack.interventions ?? []).filter((item) => item.group === "loss" && item.entry === "estimated_blood_loss" && item.t_rel_ms <= now && !(item.source === "record" && !/^pac\./.test(item.ref ?? "")));
      const heard = [...(pack.noteSeed?.items ?? []).filter((item) => item.slot === "blood_loss" && item.source === "heard" && item.t_rel_ms !== null && item.t_rel_ms <= now), ...logged];
      if ((await page.locator('[data-row="blood-loss"]').count()) && !heard.length) fail(where, "a blood loss figure shows with no speech before the cursor");
      for (const trigger of ["T1", "T2"]) if (await page.locator(`[data-trigger=${trigger}]`).count()) fail(where, `${trigger} fires before the case ends`);
      if ((await page.locator("[data-trigger=T4]").count()) && !heard.length) fail(where, "T4 fires with no blood loss said before the cursor");
      if (/Surgical Apgar|Calculated chance/.test(all)) fail(where, "a score shows before the case ends");
      if (/Moved to|ICU, Bed|Single Room/.test(all)) fail(where, "a move after the cursor is shown");
    }
    // The cursor splits the timeline: what lies after it is dimmed, and the dimmed part starts at the cursor line.
    const split = await page.evaluate(() => { const line = document.querySelector("[data-cursor-line]"); const dim = document.querySelector("[data-after-cursor]"); return { line: Number(line.getAttribute("x1")), dim: Number(dim.getAttribute("x")) }; });
    if (Math.abs(split.line - split.dim) > 0.6) fail(where, `the dimmed part starts at ${split.dim}, the cursor line is at ${split.line}`);

    // 2. Nothing is cut; nothing scrolls the page; no "N more".
    await cutCheck(where);

    // 3. Words.
    const text = await page.evaluate(() => document.querySelector("[data-handover]").innerText);
    for (const line of text.split("\n")) {
      if (BANNED.test(line)) fail(where, `banned word in "${line.slice(0, 60)}"`);
      if (PLACEHOLDER.test(line)) fail(where, `placeholder or ellipsis in "${line.slice(0, 60)}"`);
      if (STRUCK.test(line)) fail(where, `struck word in "${line.slice(0, 70)}"`);
    }
    const watch = zones.Z7 ?? "";
    const sentencesOver = [...watch.matchAll(/[^.!?\n]+[.!?]/g)].map((m) => m[0].trim()).filter((sentence) => sentence.split(/\s+/).length > 20);
    if (sentencesOver.length) fail(where, `a sentence over 20 words in the warning lines: "${sentencesOver[0].slice(0, 60)}"`);
    const labelsRow = await page.evaluate(() => [...document.querySelectorAll("[data-z5] [data-row] > span:first-child")].map((el) => el.textContent.trim()));
    if (labelsRow.includes("Blood")) fail(where, 'the given column names red cells "Blood"');
    const tileNames = await page.evaluate(() => [...document.querySelectorAll("[data-z3] [data-tile]")].map((el) => el.getAttribute("data-tile")));
    if (tileNames.includes("Rate")) fail(where, 'the airway column names the ventilator rate "Rate"');
    // R42: the figure is named as what it is. Each appears once on the screen outside the summary.
    const countOf = (re) => (all.replace(zones.summary ?? "", "").match(re) ?? []).length;
    if (await page.locator("[data-z4=lowest-map]").count()) {
      if (!/Lowest MAP \(5-minute median\)/.test(zones.monitor ?? zones.ward ?? "")) fail(where, "the monitor does not name the lowest MAP as a 5-minute median");
      if (countOf(/Lowest MAP/g) !== 1) fail(where, `the lowest MAP shows ${countOf(/Lowest MAP/g)} times`);
    }
    if (await page.locator("[data-z4=lowest-rate]").count()) {
      if (!/Lowest heart rate \(5-minute median\)/.test(zones.monitor ?? zones.ward ?? "")) fail(where, "the monitor does not name the lowest heart rate as a 5-minute median");
      if (countOf(/Lowest heart rate/g) !== 1) fail(where, `the lowest heart rate shows ${countOf(/Lowest heart rate/g)} times`);
    }
    if (countOf(/Blood loss/g) > 1) fail(where, `blood loss shows ${countOf(/Blood loss/g)} times outside the summary`);
    if (/Surgical Apgar/.test(zones["Z7-scores"] ?? "") && (await page.locator("[data-trigger=T1]").count()) && (await page.locator("[data-risk=band]").count())) fail(where, "the outcome of the Surgical Apgar Score is stated twice");

    // R51: under 16 there is no warning line.
    if (child && (await page.locator("[data-trigger]").count())) fail(where, "a warning line shows for a patient under 16");

    // R49: a line shows from the first reading of its trace (when the given column is drawn).
    const lines = norm(await page.locator("[data-row=lines]").innerText().catch(() => ""));
    const firstArt = pack.physio.find((row) => row.sys != null && row.dia != null && row.sys >= 40 && row.sys <= 260 && row.dia >= 15 && row.dia <= 140 && row.dia < row.sys)?.t ?? null;
    const until = Math.min(now, left);
    if (await page.locator("[data-zone=given]").count()) {
      if (/Arterial line/.test(lines) && (firstArt === null || firstArt > until)) fail(where, `Arterial line shows at ${until}, the first arterial reading is at ${firstArt}`);
      if (!/Arterial line/.test(lines) && firstArt !== null && firstArt <= until) fail(where, "Arterial line missing after the first arterial reading");
    }

    // The warning lines come first, under the patient bar, and are fully in view.
    if (await page.locator("[data-trigger]").count()) {
      const g1 = await page.evaluate(() => { const strip = document.querySelector('[data-zone="Z7"]'); const bar = document.querySelector('[data-zone="Z1"]'); return { under: bar.nextElementSibling === strip, bottom: strip.getBoundingClientRect().bottom, height: innerHeight, bold: [...strip.querySelectorAll("[data-trigger]")].every((el) => Number(getComputedStyle(el).fontWeight) >= 700) }; });
      if (!g1.under) fail(where, "the warning lines are not directly under the patient bar");
      if (g1.bottom > g1.height) fail(where, "the warning lines are below the fold");
      if (!g1.bold) fail(where, "a warning line is not bold");
    } else if (await page.locator('[data-zone="Z7"]').count()) fail(where, "the warning strip is drawn with no line in it");

    // The spoken summary: four sentences at most, in order, no semicolon, nothing about the record.
    const summary = (await page.locator("[data-summary]").count()) ? norm(await page.locator("[data-summary]").innerText()) : "";
    if (summary && !MODEL) {
      const sentences = summary.split(/(?<=[.!?])\s+/).filter(Boolean);
      if (sentences.length > 4) fail(where, `the summary has ${sentences.length} sentences`);
      if (/;/.test(summary)) fail(where, "the summary has a semicolon");
      if (RECORD_TALK.test(summary)) fail(where, `the summary talks about the record: "${summary.slice(0, 80)}"`);
      for (const sentence of sentences) if (sentence.split(/\s+/).length > 20) fail(where, `a summary sentence is over 20 words: "${sentence.slice(0, 50)}"`);
      const at = (re) => summary.search(re);
      const order = [[/Lowest MAP|MAP \d|[Bb]lood loss|red cells/, "circulation"], [/Check |Plan |for ICU|for [A-Z]/, "plan"]].map(([re, name]) => [name, at(re)]);
      const airway = at(/ventilator|Ventilator|Airway/);
      if (airway >= 0 && order[0][1] >= 0 && airway > order[0][1]) fail(where, "the summary names the airway after the circulation");
      if (order[0][1] >= 0 && order[1][1] >= 0 && order[0][1] > order[1][1]) fail(where, "the summary names the plan before the circulation");
    }

    // Case end: the outcome once; blood loss line states the figure once; PAC rows.
    if (moment.stop === "Case end") {
      if (id.endsWith("case2") && !(await page.locator("[data-trigger=T4]").count())) fail(where, "T4 does not show for blood loss over 1000 mL");
      if (await page.locator("[data-trigger=T4]").count()) {
        const t4 = (await page.locator("[data-trigger=T4]").first().innerText()).replace(/\s+/g, " ");
        const figures = t4.match(/\d[\d,.]*\s?mL/g) ?? [];
        if (figures.length > 1) fail(where, `the blood-loss warning line states the figure ${figures.length} times: ${t4}`);
      }
      const z2 = norm(zones.Z2);
      const pac = record.pac ?? {};
      for (const [field, value] of [["History", pac.history], ["Diagnosis", pac.diagnosis], ["Planned operation", pac.planned_operation], ...(pac.comorbidities ?? []).map((v) => ["Comorbidities", v])]) {
        if (value && !z2.includes(norm(value))) fail(where, `the PAC block lacks ${field}`);
      }
      // The last items: at most three, each with its time and its whole line. With an interventions file the line is that item's; without, a sentence of the room record.
      const rows = await page.evaluate(() => [...document.querySelectorAll('[data-z5] [data-row="last"]')].map((row) => ({ text: row.lastElementChild.textContent, time: row.firstElementChild.textContent })));
      const labels = new Set(pack.events.map((event) => norm(event.label)));
      if (rows.length > 3) fail(where, `${rows.length} last items, three are named`);
      for (const row of rows) {
        if (!/^\d\d:\d\d$/.test(row.time)) fail(where, `a last item has no time: "${row.time}"`);
        if (pack.interventions?.length) {
          const item = pack.interventions.find((i) => stampOf(t0, i.t_rel_ms).slice(-5) === row.time && norm(row.text).startsWith(headOf(i)));
          if (!item) fail(where, `a last item "${norm(row.text).slice(0, 50)}" at ${row.time} is no item of derived/interventions.json`);
        } else if (!labels.has(norm(row.text)) && !/^(?:Norepinephrine|Epinephrine|Vasopressin)$/.test(norm(row.text))) fail(where, `a last item is not a whole sentence: "${norm(row.text).slice(0, 50)}"`);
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
        const z3 = norm(zones.airway);
        if (off && hadBreath) {
          if (!/Off the ventilator since \d\d:\d\d\./.test(z3)) fail(where, "the airway column does not say the patient is off the ventilator");
          const machine = [...rowsTo].reverse().find((row) => row.vent_mode && row.vent_mode !== "Manual" && row.vent_mode !== "Standby" && row.vent_state?.toLowerCase() !== "standby");
          const tiles = await page.evaluate(() => [...document.querySelectorAll("[data-z3] [data-tile]")].map((el) => [el.getAttribute("data-tile"), el.closest("[data-off-ventilator]") !== null, el.textContent]));
          if (machine) {
            const at = stampOf(t0, machine.t).slice(-5);
            if (!z3.includes(`Last machine ventilation ${at}`)) fail(where, `R62 the airway column does not read "Last machine ventilation ${at}" (${z3.slice(0, 120)})`);
            const mode = tiles.find((tile) => tile[0] === "Mode")?.[2]?.trim();
            if (!mode?.endsWith(machine.vent_mode)) fail(where, `R62 the last values are in mode ${mode}, the last machine minute is ${machine.vent_mode}`);
            const minute = rowsTo.filter((row) => row.t <= machine.t && row.t > machine.t - 60000 && row.vent_mode && row.vent_mode !== "Manual" && row.vent_mode !== "Standby");
            const lastPpeak = [...minute].reverse().find((row) => row.ppeak)?.ppeak;
            const shownPpeak = /Ppeak (\d+(?:\.\d+)?)/i.exec(z3)?.[1];
            if (lastPpeak !== undefined && shownPpeak !== undefined && Number(shownPpeak) !== lastPpeak) fail(where, `R62 Ppeak shows ${shownPpeak}, the last machine minute gives ${lastPpeak}`);
          } else if (/Last machine ventilation/.test(z3)) fail(where, "R62 the airway column gives last machine values for a case that never ran in a machine mode");
          for (const [name, inside] of tiles) if (!inside) fail(where, `F3 ${name} shows as a value now`);
        } else if (!off && /Off the ventilator/.test(z3)) fail(where, "F3 the airway column says off the ventilator while the patient breathes on the machine");
        if (summary && /EtCO[₂2] [0-9] /.test(summary)) fail(where, "F3 the summary states an EtCO₂ under 10 as a value now");
      }
    }

    // The lines in place: one for each device. The jump to the lowest MAP shows the lowest MAP. Around this time holds processed room sentences only.
    {
      const lineText = norm(await page.locator("[data-row=lines]").first().innerText().catch(() => ""));
      for (const device of [/Arterial line/g, /Central line/g]) if ((lineText.match(device) ?? []).length > 1) fail(where, `a device is listed twice: "${lineText}"`);
      const around = await page.evaluate(() => [...document.querySelectorAll("[data-around=speech], [data-around=event]")].map((el) => el.lastElementChild.textContent.trim()));
      const allowed = new Set([...pack.timeline.map((l) => norm(l.text)), ...pack.events.map((e) => norm(e.label)), ...pack.phases.map((p) => norm(p.label))]);
      const heads = (pack.interventions ?? []).map((i) => headOf(i));
      const alarmTexts = await page.evaluate(() => [...document.querySelectorAll("[data-around=alarm]")].map((el) => el.textContent.trim()));
      const kinds = alarmTexts.map((text) => text.split(":")[0].split(",")[0]);
      if (new Set(kinds).size !== kinds.length) fail(where, `Q2 an alarm kind is listed twice: ${alarmTexts.join(" | ")}`);
      for (const text of alarmTexts) if (/from \d\d:\d\d|priority/.test(text)) fail(where, `Q2 a raw alarm line: "${text}"`);
      for (const line of around) if (!allowed.has(norm(line)) && !heads.some((head) => norm(line).startsWith(head))) fail(where, `"Around this time" shows a line that is not a processed room sentence: "${norm(line).slice(0, 50)}"`);
    }
    if (moment.stop === "After theatre") {
      if (await page.locator('[data-zone="monitor"]').count()) fail(where, "P3 the monitor column is drawn after theatre");
      if (await page.locator("[data-around=alarm]").count()) fail(where, "P3 an alarm is active after theatre");
      if (!(await page.locator('[data-zone="ward"]').count())) fail(where, "P3 no ward column after theatre");
      else if ((record.course ?? []).some((e) => e.kind === "transfer" && e.ward && Date.parse(e.at) - start <= now) && !/Now in/i.test(zones.ward ?? "")) fail(where, "P3 the ward column does not say where the patient is");
      const big = await page.evaluate(() => [...document.querySelectorAll("[data-zone=airway] [data-tile]")].filter((el) => parseFloat(getComputedStyle(el).fontSize) > 12).length);
      if (big) fail(where, "P3 last ventilator settings are drawn large after theatre");
    }
    // After theatre: the summary says where the patient is and states no ventilator value; the course rows; Z1 and Z8 show the ward and the bed.
    if (moment.stop === "After theatre") {
      const got = await page.waitForSelector("[data-summary]", { timeout: 30000 }).then(() => true).catch(() => false);
      if (got) {
        const sum = norm(await page.locator("[data-summary]").innerText());
        if (/\b(?:Ppeak|Pplat|PEEP|FiO[₂2]|EtCO[₂2]|Vt)\b/i.test(sum)) fail(where, `G2 the summary reads out ventilator values: "${sum.slice(0, 80)}"`);
        const ward = norm((await page.locator('[data-zone="Z1"]').innerText()).split(",").slice(0, 0).join(""));
        void ward;
        const place = norm(await page.locator("[data-z1=stage]").innerText()).replace(/^After theatre,?\s*/, "");
        if (place && !sum.includes(place.split(",")[0])) fail(where, "G2 the summary does not say where the patient is");
      }
      const entries = (record.course ?? []).filter((entry) => Date.parse(entry.at) - start > left && Date.parse(entry.at) - start <= now && (entry.text || entry.ward || entry.bed || entry.name || (entry.value !== null && entry.value !== undefined))).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
      const got2 = await page.evaluate(() => [...document.querySelectorAll("[data-course-row]")].map((row) => ({ at: row.querySelector("[data-course-at]").textContent, kind: row.querySelector("[data-course-kind]").textContent, text: row.querySelector("[data-course-text]").textContent })));
      if (got2.length !== entries.length) fail(where, `F4 ${got2.length} course rows, the record holds ${entries.length}`);
      entries.forEach((entry, i) => {
        const row = got2[i];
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
      const lastMove = moves.at(-1);
      if (lastMove) {
        for (const [name, t] of [["the patient bar", norm(zones.Z1)], ["the ward column", norm(zones.ward)]]) if (!t.includes(norm(lastMove.ward)) || (lastMove.bed && !t.includes(norm(lastMove.bed)))) fail(where, `F4 ${name} does not show the present ward and bed (${lastMove.ward})`);
        for (const move of moves.slice(0, -1)) if (!full.some((t) => t.includes(norm(move.ward)))) fail(where, `F4 the stay in ${move.ward} is not a course row`);
      }
      if (!/\d{1,2} [A-Z][a-z]{2} \d\d:\d\d/.test(norm(zones.Z1)) || /\d{1,2} [A-Z][a-z]{2} \d{4}/.test(norm(zones.Z1))) fail(where, "F4 the patient bar does not show the date and time of the cursor as 11 Nov 12:08");
      // R74: the orders of the hospital OT note and every later order, each under the time it was written, newest first, word for word.
      const note = record.ot_note ?? {};
      const abs = start + now;
      const noteAt = Date.parse(/\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:?\d\d)?/.exec(note.source ?? "")?.[0] ?? note.to ?? "");
      const sets = [];
      if (note.post_op_orders?.length && (!Number.isFinite(noteAt) || noteAt <= abs)) sets.push({ at: Number.isFinite(noteAt) ? noteAt : -Infinity, lines: note.post_op_orders });
      const byTime = new Map();
      for (const row of record.course ?? []) {
        const ms = Date.parse(row.at);
        const isOrder = row.kind === "order" || (row.kind === "progress_note" && /^\s*post-?\s?operative orders?\b/i.test(row.text ?? ""));
        if (!isOrder || ms > abs || (Number.isFinite(noteAt) && ms < noteAt) || !row.text) continue;
        byTime.set(ms, [...(byTime.get(ms) ?? []), row.text.trim()]);
      }
      for (const [at, lines2] of byTime) sets.push({ at, lines: lines2 });
      sets.sort((a, b) => b.at - a.at);
      const z8 = norm(`${zones.ward ?? ""} ${zones.Z8 ?? ""}`);
      let from = 0;
      for (const set of sets) {
        const heading = set.at === -Infinity ? "Orders" : `Orders written ${stampOf(t0, set.at - start)}`;
        const index = z8.toLowerCase().indexOf(heading.toLowerCase(), from);
        if (index < 0) { fail(`${id} R74`, `the plan has no "${heading}" in newest-first order`); continue; }
        from = index + heading.length;
        for (const line of set.lines) if (!z8.includes(norm(line))) fail(`${id} R74`, `the plan does not show an order line word for word under ${heading}: "${norm(line).slice(0, 50)}"`);
      }
      if (!sets.length && /Orders written/.test(z8)) fail(`${id} R74`, "the plan shows orders the record does not hold");
    }
  }

  // P6: the Lowest MAP chip lands on the minute at which the readout shows the lowest value of the case.
  if (await page.locator('[data-jump="lowest-map"]').count()) {
    const readLowest = async () => /([\d.]+) mmHg/.exec(await page.locator("[data-z4=lowest-map]").first().innerText().catch(() => ""))?.[1] ?? null;
    await chip(page, "case-end");
    const final = await readLowest();
    await chip(page, "lowest-map");
    const landed = await readLowest();
    if (landed !== final) fail(`${id} P6`, `after the Lowest MAP chip the readout says ${landed}, the case's lowest is ${final}`);
    const before = await cursorOf(page);
    await seekMs(page, before - 5 * 60000);
    const earlier = await readLowest();
    if (earlier === final && before - 5 * 60000 > on) fail(`${id} P6`, "the readout already shows the lowest a block before the chip");
  }
  // R64: FiO2 marks are changes between plateaus; they are the marks on the ventilator lane.
  {
    await chip(page, "case-end");
    const shown = await page.evaluate(() => [...document.querySelectorAll("[data-vent-mark] title")].map((el) => el.textContent));
    const frames = pack.physio.filter((row) => row.fio2 != null && row.vent_mode !== "Standby" && row.vent_state?.toLowerCase() !== "standby" && row.t <= left);
    if (frames.length) {
      const gap = Math.max(1000, Math.min(...frames.slice(1).map((row, i) => row.t - frames[i].t).filter((d) => d > 0), 10000));
      const plateaus = [];
      for (let i = 0; i < frames.length;) {
        let j = i; let lo = frames[i].fio2; let hi = lo;
        while (j + 1 < frames.length && Math.max(hi, frames[j + 1].fio2) - Math.min(lo, frames[j + 1].fio2) <= 2) { j += 1; lo = Math.min(lo, frames[j].fio2); hi = Math.max(hi, frames[j].fio2); }
        if (frames[j].t - frames[i].t + gap >= 60000) { const v = frames.slice(i, j + 1).map((row) => row.fio2).sort((x, y) => x - y); plateaus.push({ t: frames[i].t, v: v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2 }); }
        i = j + 1;
      }
      const wanted = plateaus.flatMap((pl, i) => (i > 0 && Math.abs(pl.v - plateaus[i - 1].v) >= 5 ? [`${stampOf(t0, pl.t).slice(-5)} ${Math.round(plateaus[i - 1].v)} to ${Math.round(pl.v)}`] : []));
      const seen = shown.flatMap((mark) => [...mark.matchAll(/FiO₂ (\d+) to (\d+) %/g)].map((m) => `${/(\d\d:\d\d)/.exec(mark)?.[1]} ${m[1]} to ${m[2]}`));
      if (wanted.length !== seen.length || wanted.some((w, i) => w !== seen[i])) fail(`${id} R64`, `FiO₂ marks ${JSON.stringify(seen)} but the plateaus of the raw rows give ${JSON.stringify(wanted)}`);
      if (id.endsWith("case2")) {
        if (!seen.some((mark) => /^18:(?:0[5-9]|1[0-2]) 9[3-6] to \d+$/.test(mark))) fail(`${id} R64`, `no FiO₂ mark for the cut from 95 % near 18:07 (${JSON.stringify(seen)})`);
        if (seen.some((mark) => /^18:5\d /.test(mark))) fail(`${id} R64`, `a FiO₂ mark near 18:52 (${JSON.stringify(seen)})`);
      }
    }
  }

  // R49: the central line shows from the first CVP reading, not before.
  {
    const index = await (await page.request.get(`${base}/api/cases/${id}/waves/index`)).json().catch(() => null);
    const cvp = index?.channels?.find((c) => c.id === "cvp");
    if (cvp) {
      for (const [minutes, expected] of [[Math.max(0, cvp.t0_rel_ms / 60000 - 1.5), false], [cvp.t0_rel_ms / 60000 + 1, true]]) {
        await seekMs(page, minutes * 60000);
        const lines = norm(await page.evaluate(() => [...document.querySelectorAll("[data-row=lines]")].map((el) => el.textContent).join(" | ")));
        if (/Central line/.test(lines) !== expected) fail(`${id} R49`, `at ${minutes.toFixed(1)} min the lines read "${lines}", the CVP trace starts at ${(cvp.t0_rel_ms / 60000).toFixed(1)} min`);
      }
    }
  }

  // R41: running figures. A lowest value never rises; minutes under 65 never fall. One minute at a time in theatre.
  if (!process.env.HANDOVER_SKIP_MINUTES) {
    const step = id.endsWith("case2") || id.startsWith("x7T") ? 3 : 5;
    let prev = { map: Infinity, hr: Infinity, under: 0 };
    for (let minutes = Math.ceil(on / 60000) + 1; minutes <= Math.floor(left / 60000); minutes += step) {
      await seekMs(page, minutes * 60000);
      const read = await page.evaluate(() => {
        const num = (selector) => { const text = document.querySelector(selector)?.textContent ?? ""; const m = /([\d.]+) (?:mmHg|per minute|min)\b/.exec(text.replace(/\(5-minute median\)/, "")); return m ? Number(m[1]) : null; };
        return { map: num("[data-z4=lowest-map]"), hr: num("[data-z4=lowest-rate]"), under: num("[data-z4=under-65]") ?? 0 };
      });
      if (read.map !== null && read.map > prev.map) fail(`${id} R41`, `lowest MAP rises from ${prev.map} to ${read.map} at ${minutes} min`);
      if (read.hr !== null && read.hr > prev.hr) fail(`${id} R41`, `lowest heart rate rises from ${prev.hr} to ${read.hr} at ${minutes} min`);
      if (read.under < prev.under && !(await page.locator("[data-trigger=T3]").count())) fail(`${id} R41`, `minutes under 65 fall from ${prev.under} to ${read.under} at ${minutes} min`);
      if (read.map !== null) prev.map = read.map;
      if (read.hr !== null) prev.hr = read.hr;
      prev.under = Math.max(prev.under, read.under);
    }
  }
}

// =====================================================================================================================================================
// M  six cases, every 5th minute: the monitor equals tracks/physio.csv; totals never fall
// =====================================================================================================================================================
const SKIP_MINUTES = Boolean(process.env.HANDOVER_SKIP_MINUTES);
for (const id of RUN.has("M") ? SIX : []) {
  await openCase(page, id);
  const rows = readPhysio(id);
  const pack = await packOf(page, base, id);
  const left = pack.milestones.find((m) => m.kind === "table_empty")?.t_rel_ms ?? pack.physio.at(-1).t;
  const from = Number(await page.locator("[data-plot]").getAttribute("data-view-from"));
  const prev = {};
  let checked = 0;
  for (let t = from + 5 * 60000; t <= left; t += SKIP_MINUTES ? 20 * 60000 : 5 * 60000) {
    await seekMs(page, t);
    await checkMonitor(page, rows, `${id} M at ${(t / 60000).toFixed(0)} min`);
    checked += 1;
    // H21: no read-out pill covers its trace.
    for (const item of (await pillOverlaps(page)).slice(0, 2)) fail(`${id} M at ${(t / 60000).toFixed(0)} min`, `H21 ${item}`);
    // Totals never fall.
    const totals = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll("[data-z5] [data-row]")].filter((row) => row.getAttribute("data-row") !== "last" && row.getAttribute("data-row") !== "lines" && row.getAttribute("data-row") !== "position" && row.getAttribute("data-row") !== "labs").map((row) => [row.getAttribute("data-row"), Number(/[\d.]+/.exec(row.lastElementChild.textContent)?.[0] ?? NaN)])));
    for (const [name, value] of Object.entries(totals)) {
      if (Number.isFinite(prev[name]) && value < prev[name]) fail(`${id} M`, `${name} falls from ${prev[name]} to ${value} at ${(t / 60000).toFixed(0)} min`);
      if (Number.isFinite(value)) prev[name] = value;
    }
    for (const name of Object.keys(prev)) if (!(name in totals)) fail(`${id} M`, `${name} was shown and is gone at ${(t / 60000).toFixed(0)} min`);
  }
  if (!checked) fail(`${id} M`, "no minute was checked");
}

// =====================================================================================================================================================
// E  every minute of every case: the cursor goes through the theatre one minute at a time (and through the stay in ten points). At each stop:
//    H1 no alarm end or length before its time, H2 the stage, H3 nothing planned shown as given, H5 a summary that opens with the patient, H7 the lowest values stay,
//    H8 the lane, the column and the summary say one blood loss and one red-cell figure, H11 every number of the file is on the screen, A2 no 404 but a missing wave minute.
// =====================================================================================================================================================
const dragSteps = {};
const notFound = [];
page.on("response", (response) => { if (response.status() === 404 && !/\/waves\/[a-z0-9_]+\/\d+/i.test(response.url())) notFound.push(response.url()); });
for (const id of RUN.has("E") ? SIX : []) {
  notFound.length = 0;
  await openCase(page, id);
  const rows = readPhysio(id);
  const pack = await packOf(page, base, id);
  const t0 = pack.manifest.clock.t0;
  const left = pack.milestones.find((m) => m.kind === "table_empty")?.t_rel_ms ?? pack.physio.at(-1).t;
  const hasOn = pack.milestones.some((m) => m.kind === "patient_on_table");
  const firstRow = pack.milestones.find((m) => m.kind === "patient_on_table")?.t_rel_ms ?? pack.physio[0].t;
  const items = pack.interventions ?? [];
  const opWord = (/\b(?:export|physio-only)\b/i.test(pack.meta.procedure ?? "") ? "" : (pack.meta.procedure ?? "").toLowerCase().split(/\W+/).find((w) => w.length > 3)) ?? "";
  const clockOf = (ms) => stampOf(t0, ms).slice(-5);
  const secOf = (ms) => { const d = new Date(Date.parse(t0) + ms); const zone = /([+-])(\d\d):?(\d\d)$/.exec(t0); const off = zone ? (zone[1] === "-" ? -1 : 1) * (Number(zone[2]) * 60 + Number(zone[3])) * 60000 : 0; const x = new Date(d.getTime() + off); const p2 = (v) => String(v).padStart(2, "0"); return `${p2(x.getUTCHours())}:${p2(x.getUTCMinutes())}:${p2(x.getUTCSeconds())}`; };
  await page.locator('[data-scale-option="theatre"]').click().catch(() => undefined);
  await chip(page, "start");
  await page.locator("[data-plot]").focus();
  const seen = { map: false, hr: false };
  const child = childPack(pack);
  const waveIndex = pack.hasWaves ? (await (await page.request.get(`${base}/api/cases/${id}/waves/index`)).json().catch(() => ({ channels: [] }))).channels?.filter((c) => c.group !== "other") ?? [] : [];
  let steps = 0;
  for (let ms = await cursorOf(page); ms <= left + 1; ms = await cursorOf(page)) {
    const where = `${id} E at ${(ms / 60000).toFixed(0)} min`;
    steps += 1;
    const read = await page.evaluate(() => {
      const txt = (sel) => document.querySelector(sel)?.textContent?.replace(/\s+/g, " ").trim() ?? null;
      const cursorX = Number(document.querySelector("[data-cursor-line]").getAttribute("x1"));
      const plotLeft = document.querySelector("[data-plot]").getBoundingClientRect().left;
      return {
        stage: txt('[data-z1="stage"]'),
        around: [...document.querySelectorAll("[data-around]")].map((el) => ({ kind: el.getAttribute("data-around"), text: el.lastElementChild.textContent.trim() })),
        bubbles: [...document.querySelectorAll("[data-lane=alarms] [data-alarm-cluster]")].map((el) => ({ n: Number(el.getAttribute("data-alarm-cluster")), x: el.getBoundingClientRect().left - plotLeft })),
        cursorX,
        bars: [...document.querySelectorAll("[data-lane=alarms] [data-alarm-mark]")].map((el) => ({ right: el.getBoundingClientRect().right - plotLeft })),
        summary: txt("[data-summary]"),
        given: document.querySelector('[data-zone="given"]')?.innerText ?? "",
        last: [...document.querySelectorAll('[data-z5] [data-row="last"]')].map((row) => ({ time: row.firstElementChild.textContent, text: row.lastElementChild.textContent })),
        loss: document.querySelector('[data-row="blood-loss"]')?.textContent ?? null,
        blood: document.querySelector('[data-row="blood"]')?.textContent ?? null,
        marks: [...document.querySelectorAll("[data-given]")].map((el) => ({ group: el.getAttribute("data-group"), t: Number(el.getAttribute("data-t")), title: el.querySelector("title")?.textContent ?? "" })),
        lowMap: document.querySelector("[data-z4=lowest-map]") !== null, lowHr: document.querySelector("[data-z4=lowest-rate]") !== null,
        now: Number(document.querySelector("[data-handover]").getAttribute("data-now")),
        zones: Object.fromEntries([...document.querySelectorAll("[data-zone]")].map((z) => [z.getAttribute("data-zone"), z.innerText])),
      };
    });
    // The old rule at every minute: nothing on the screen is later than the cursor, and the hospital OT note's figure is not there before case end.
    {
      const nowClock = clockMinutes(t0, ms);
      const dayStart = clockMinutes(t0, 0);
      for (const [zone, text] of Object.entries(read.zones)) {
        if (zone === "Z2" || zone === "course" || zone === "timeline") continue;
        for (const [, hh, mm] of text.matchAll(/(?<![\d.])(\d\d):(\d\d)(?![\d.])/g)) {
          let m = Number(hh) * 60 + Number(mm);
          while (m < dayStart - 5) m += 1440;
          if (m > nowClock + 1) fail(where, `${zone} shows ${hh}:${mm}, later than the cursor`);
        }
      }
      if (ms < left) for (const final of [pack.meta.record?.ebl_ml, pack.meta.record?.ot_note?.ebl_ml].filter((v) => typeof v === "number")) {
        const spoken = (pack.noteSeed?.items ?? []).some((i) => i.slot === "blood_loss" && i.source === "heard" && i.t_rel_ms <= ms && new RegExp(`\\b${final}\\b`).test(`${i.value ?? ""} ${i.text}`));
        if (!spoken && new RegExp(`\\b${final} ?mL`).test(Object.entries(read.zones).filter(([z]) => z !== "timeline").map(([, x]) => x).join("\n"))) fail(where, `the final blood loss ${final} mL is on the screen before case end`);
      }
    }
    // H1: nothing about an alarm's end or length before its time.
    const nowSec = secOf(ms);
    for (const line of read.around) {
      for (const m of line.text.matchAll(/\b(\d\d:\d\d:\d\d)\b/g)) if (m[1] > nowSec && nowSec > "02:00:00") fail(where, `H1 "Around this time" names ${m[1]}, later than the cursor: "${line.text.slice(0, 70)}"`);
      if (line.kind === "alarm") {
        if (/from \d\d:\d\d|priority/.test(line.text)) fail(where, `H1 a raw alarm line: "${line.text}"`);
        const n = /(\d+) alarms, longest (\d+) s/.exec(line.text);
        const ended = pack.alarms.filter((a) => a.t_end <= ms && a.t_end >= ms - 180000 && !a.still_active);
        if (n && (Number(n[1]) > ended.length || Number(n[2]) > Math.max(...ended.map((a) => Math.round((a.t_end - a.t_start) / 1000)), 0))) fail(where, `H1 "${line.text}" counts more than the alarms that had ended`);
        const since = /active since (\d\d:\d\d:\d\d)/.exec(line.text);
        if (since && !pack.alarms.some((a) => secOf(a.t_start) === since[1] && (a.t_end > ms || a.still_active))) fail(where, `H1 "${line.text}" has no running alarm behind it`);
        if (!since && !n && !/^[^,]+, \d+ s$/.test(line.text)) fail(where, `H1 an alarm line of no known shape: "${line.text}"`);
      }
    }
    for (const b of read.bubbles) if (b.x > read.cursorX + 1) fail(where, `H1 an alarm count bubble (${b.n}) stands after the cursor`);
    for (const b of read.bars) if (b.right > read.cursorX + 4) fail(where, "H1 an alarm bar reaches past the cursor");
    // H2: the stage.
    if (read.stage && ms >= firstRow && /^Before theatre/.test(read.stage)) fail(where, `H2 "${read.stage}" after the first monitor row`);
    if (ms < firstRow - 1 && !/^Before theatre/.test(read.stage ?? "")) fail(where, `H2 "${read.stage}" before the first monitor row`);
    if (!hasOn && ms >= firstRow && !/^In theatre/.test(read.stage ?? "") && ms < left) fail(where, `H2 a pack with no table-on time says "${read.stage}"`);
    // H3: nothing planned is given; the last items are items of the file.
    if (/would be|to be given|will be given|planned/i.test(read.given)) fail(where, `H3 the given column holds a planned or future line: "${read.given.slice(0, 80)}"`);
    if (!items.length && read.last.length) fail(where, "H3 last items with no interventions file");
    for (const row of read.last) if (!items.some((i) => clockOf(i.t_rel_ms) === row.time && i.t_rel_ms <= ms)) fail(where, `H3 a last item "${row.text.slice(0, 40)}" at ${row.time} is no item of the file up to the cursor`);
    // H5: the summary is never empty and opens with the patient and the operation.
    if (!read.summary) fail(where, "H5 the summary is empty");
    else {
      const first = read.summary.split(/(?<=[.!?])\s+/)[0];
      const ok = /\d+-year-old/.test(first) || (opWord && first.toLowerCase().includes(opWord)) || (!opWord && /minutes on the table/.test(first));
      if (!ok) fail(where, `H5 the summary does not open with the patient and the operation: "${first.slice(0, 70)}"`);
    }
    // H17: under 16 a boy or a girl, from 16 a man or a woman. H18: a pack that holds pressure has a circulation sentence.
    {
      const who = /(\d+)-year-old (man|woman|boy|girl|patient)/.exec(read.summary ?? "");
      if (who && ((Number(who[1]) < 16 && /man|woman/.test(who[2])) || (Number(who[1]) >= 16 && /boy|girl/.test(who[2])))) fail(where, `H17 "${who[0]}"`);
      const want = expectedMonitor(rows, ms);
      if ((want.pressure !== null || want.nibp !== null) && !/MAP (?:is )?\d+ now|Lowest MAP|MAP \d+/.test(read.summary ?? "")) fail(where, "H18 the summary has no circulation sentence although the monitor reads a pressure");
    }
    // H7: the lowest values stay from their first value to the end.
    if (read.lowMap) seen.map = true; else if (seen.map) fail(where, "H7 the lowest MAP left the screen");
    if (read.lowHr) seen.hr = true; else if (seen.hr) fail(where, "H7 the lowest heart rate left the screen");
    // H8: the lane, the column and the summary say one blood loss and one red-cell figure.
    const lane = (group) => [...read.marks].filter((m) => m.group === group && m.t <= ms && /^\d\d:\d\d (Blood loss|Red cells given) /.test(m.title)).sort((a, b) => a.t - b.t).at(-1)?.title ?? null;
    const laneLoss = /Blood loss (\d+) mL/.exec(lane("loss") ?? "")?.[1] ?? null;
    const laneBlood = /Red cells given (\d+) units?/.exec(lane("blood") ?? "")?.[1] ?? null;
    const colLoss = /(\d+) mL/.exec(read.loss ?? "")?.[1] ?? null;
    const colBlood = /(\d+) units?/.exec(read.blood ?? "")?.[1] ?? null;
    if (laneLoss !== colLoss) fail(where, `H8 the lane says blood loss ${laneLoss}, the column ${colLoss}`);
    if (laneBlood !== colBlood) fail(where, `H8 the lane says red cells ${laneBlood}, the column ${colBlood}`);
    const sumLoss = /blood loss (\d+) mL/i.exec(read.summary ?? "")?.[1] ?? null;
    const sumBlood = /(\d+) units? of red cells/i.exec(read.summary ?? "")?.[1] ?? null;
    if (sumLoss !== colLoss) fail(where, `H8 the summary says blood loss ${sumLoss}, the column ${colLoss}`);
    if (sumBlood !== colBlood) fail(where, `H8 the summary says red cells ${sumBlood}, the column ${colBlood}`);
    if (colLoss !== null && (await page.locator("[data-trigger=T4]").count()) !== (Number(colLoss) > 1000 && !((pack.meta.record?.age_years ?? 99) < 16) ? 1 : 0) && !/\b([0-9]|1[0-5])\s*(?:y|yrs?|years?)?\s*[\/,]?\s*(?:m|f)\b/i.test(pack.meta.patient ?? "")) fail(where, `H8 Watch for and the column disagree about a blood loss of ${colLoss} mL`);
    // P9: a patient under 16 years has no 65 mmHg line, shading, scale mark or row, and no such words; an adult with a pressure lane has them.
    {
      const p9 = await page.evaluate(() => ({
        lane: document.querySelector("[data-lane=pressure]") !== null,
        line: document.querySelector("[data-pressure] line[stroke-dasharray]") !== null, shade: document.querySelectorAll("[data-under-65]").length,
        mark: [...document.querySelectorAll('[data-lane-label=pressure] [data-scale-tick]')].some((el) => el.getAttribute("data-scale-tick") === "65"),
        row: document.querySelector('[data-z4="under-65"]') !== null,
        words: /\b(?:under|below) 65\b/i.test([...document.querySelectorAll("[data-zone]:not([data-zone=timeline])")].map((z) => z.innerText).join(" ") + " " + (document.querySelector("[data-summary]")?.textContent ?? "")),
        trigger: document.querySelector("[data-trigger=T3]") !== null,
      }));
      if (child) {
        if (p9.line || p9.shade || p9.mark || p9.row || p9.words || p9.trigger) fail(where, `P9 a patient under 16 shows an adult pressure limit: ${JSON.stringify(p9)}`);
      } else if (p9.lane && (!p9.line || !p9.mark)) fail(where, `P9 an adult has no 65 line or mark: ${JSON.stringify(p9)}`);
    }
    // P10: no empty box of waves: the box is drawn only where a wave is recorded at the cursor, and holds whole traces.
    {
      const holder = await page.evaluate(() => { const h = document.querySelector("[data-wave-strip]"); const b = h?.querySelector("[data-wave-box]"); return h ? { height: b?.clientHeight ?? 0, rows: b?.getAttribute("data-wave-rows") ?? null } : null; });
      const covered = waveIndex.some((c) => c.t0_rel_ms <= ms && ms < c.t1_rel_ms);
      if (holder && !covered) fail(where, "P10 a box of waves is drawn where no wave is recorded");
      if (holder && holder.height < 20) fail(where, `P10 an empty box of waves (${holder.height} px high)`);
    }
    // P11: no EtCO₂ read-out on the lane while the patient is off the ventilator (the trace stays).
    if ((await page.locator("[data-off-ventilator]").count()) > 0 && (await page.locator("[data-lane=etco2] [data-readout=cursor]").count())) fail(where, "P11 the EtCO₂ lane shows a read-out while the patient is off the ventilator");
    // H11: every number of the file is on the screen.
    await checkMonitor(page, rows, where);
    if (read.now !== ms) fail(where, `the facts are at ${read.now}, the cursor at ${ms}`);
    if (ms >= left) break;
    await page.keyboard.press("ArrowRight");
    await settle(page);
  }
  if (!steps) fail(`${id} E`, "no minute was visited");
  // After theatre: at the latest time the summary is not empty, no alarm runs, the stage names the ward.
  if (await page.locator('[data-jump="handover"]').count()) {
    await chip(page, "handover");
    const at = await page.evaluate(() => ({ stage: document.querySelector('[data-z1="stage"]')?.textContent ?? "", summary: document.querySelector("[data-summary]")?.textContent ?? "", alarms: document.querySelectorAll("[data-around=alarm]").length }));
    if (!/^After theatre/.test(at.stage)) fail(`${id} E`, `after theatre the stage reads "${at.stage}"`);
    if (!at.summary) fail(`${id} E`, "H5 no summary after theatre");
    if (at.alarms) fail(`${id} E`, "an alarm line after theatre");
  }
  for (const url of notFound) fail(`${id} A2`, `a 404 on ${url}`);
}

// =====================================================================================================================================================
// B  the browser: drag, the arrow keys, every jump chip, play
// =====================================================================================================================================================
for (const id of RUN.has("B") ? ["ot3-20261111-case2", "x7TDbyB4H9FOgRwUZDWl", "track-a"] : []) {
  await openCase(page, id);
  const rows = readPhysio(id);
  const where = `${id} B`;
  const plot = page.locator("[data-plot]");
  const view = async () => ({ from: Number(await plot.getAttribute("data-view-from")), to: Number(await plot.getAttribute("data-view-to")) });
  const { from, to } = await view();
  const box = await plot.boundingBox();
  const timeAtX = (x) => from + ((x - box.x) / box.width) * (to - from);
  // Drag: press at 25 %, move to 60 %; the cursor follows the pointer, the facts follow the cursor.
  await page.mouse.move(box.x + box.width * 0.25, box.y + 80);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.45, box.y + 80, { steps: 4 });
  await page.mouse.move(box.x + box.width * 0.6, box.y + 80, { steps: 4 });
  await page.mouse.up();
  await settle(page);
  const dragged = await checkMonitor(page, rows, `${where} drag`);
  if (Math.abs(dragged - timeAtX(box.x + box.width * 0.6)) > (to - from) / box.width * 2) fail(where, `the drag ended at ${dragged}, the pointer was at ${timeAtX(box.x + box.width * 0.6)}`);
  const nowAfterDrag = Number(await page.locator("[data-handover]").getAttribute("data-now"));
  if (Math.abs(nowAfterDrag - dragged) > 1) fail(where, "the facts did not follow the cursor after a drag");
  // H23: a step of the drag (a pointer move until the state at the cursor stands on the screen) takes under 50 ms; the median of 40 steps is reported.
  {
    const steps = await page.evaluate(async () => {
      const plot = document.querySelector("[data-plot]");
      const root = document.querySelector("[data-handover]");
      const r = plot.getBoundingClientRect();
      const fire = (type, x) => plot.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: r.top + 40, button: 0, pointerId: 11, bubbles: true }));
      const frame = () => new Promise((done) => requestAnimationFrame(() => done()));
      const out = [];
      fire("pointerdown", r.left + r.width * 0.2);
      await frame();
      for (let i = 0; i < 40; i += 1) {
        const began = performance.now();
        fire("pointermove", r.left + r.width * (0.2 + 0.015 * (i + 1)));
        for (let k = 0; k < 60; k += 1) { await frame(); if (root.getAttribute("data-now") === plot.getAttribute("data-cursor")) break; }
        out.push(performance.now() - began);
      }
      fire("pointerup", r.left + r.width * 0.8);
      return out;
    });
    steps.sort((a, b) => a - b);
    dragSteps[id] = Math.round(steps[steps.length >> 1]);
    if (dragSteps[id] > 50) fail(where, `H23 a step of the drag takes ${dragSteps[id]} ms (median of 40), under 50 is wanted`);
  }
  // Click.
  await page.mouse.click(box.x + box.width * 0.3, box.y + 90);
  await settle(page);
  const clicked = await checkMonitor(page, rows, `${where} click`);
  if (Math.abs(clicked - timeAtX(box.x + box.width * 0.3)) > (to - from) / box.width * 2) fail(where, `the click set ${clicked}, the pointer was at ${timeAtX(box.x + box.width * 0.3)}`);
  // H13: the lowest MAP stands in full-size type; marks that share a minute can each be hovered.
  {
    const size = await page.evaluate(() => { const el = document.querySelector("[data-z4=lowest-map]"); return el ? parseFloat(getComputedStyle(el).fontSize) : null; });
    if (size !== null && size < 12) fail(where, `H13 the lowest MAP is ${size} px, 12 is the least`);
    const overlap = await page.evaluate(() => { const hits = [...document.querySelectorAll("[data-lane=given] [data-given] rect[fill=transparent]")].map((r) => r.getBoundingClientRect()); let n = 0; for (let i = 0; i < hits.length; i += 1) for (let j = i + 1; j < hits.length; j += 1) { const a = hits[i]; const b = hits[j]; if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1.5) n += 1; } return n; });
    // H19: no glyph is cut at an edge of its lane; the number and the unit of the lowest MAP stay on one line.
    const cutGlyph = await page.evaluate(() => { const lane = document.querySelector("[data-lane=given]")?.getBoundingClientRect(); if (!lane) return 0; return [...document.querySelectorAll("[data-lane=given] [data-given] rect[fill=transparent]")].filter((r) => { const b = r.getBoundingClientRect(); return b.left < lane.left - 0.5 || b.right > lane.right + 0.5; }).length; });
    if (cutGlyph) fail(where, `H19 ${cutGlyph} glyphs of the given lane are cut at an edge`);
    const wrapped = await page.evaluate(() => [...document.querySelectorAll("[data-z4] b")].filter((b) => b.getBoundingClientRect().height > 18).length);
    if (wrapped) fail(where, "H19 the number and the unit of a lowest value wrap onto two lines");
    if (overlap) fail(where, `H13 ${overlap} marks of the given lane lie on each other and cannot be hovered one by one`);
  }
  // Q6: every trace lane has its scale marks; the value at the cursor stands beside the line; hovering reads another minute without moving the cursor.
  if (id !== "track-a" || true) {
    const laneText = (lane, kind) => page.evaluate(({ lane, kind }) => document.querySelector(`[data-lane="${lane}"] [data-readout="${kind}"]`)?.textContent ?? null, { lane, kind });
    const ticks = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll("[data-lane-label]")].map((l) => [l.getAttribute("data-lane-label"), [...l.querySelectorAll("[data-scale-tick]")].map((g) => g.getAttribute("data-scale-tick"))])));
    // H15: scale numbers stand in the gutter, outside the plot, 12 px apart at the least; the read-out is a pill at the top edge of its lane.
    const h15 = await page.evaluate(() => {
      const out = [];
      const plot = document.querySelector("[data-plot]").getBoundingClientRect();
      for (const label of document.querySelectorAll("[data-lane-label]")) {
        const rects = [...label.querySelectorAll("[data-scale-tick]")].map((el) => el.getBoundingClientRect()).sort((a, b) => a.top - b.top);
        for (const r of rects) if (r.right > plot.left + 0.5) out.push(`a scale number of ${label.getAttribute("data-lane-label")} is inside the plot`);
        for (let i = 1; i < rects.length; i += 1) if (rects[i].top - rects[i - 1].top < 11.5) out.push(`scale numbers of ${label.getAttribute("data-lane-label")} are ${Math.round(rects[i].top - rects[i - 1].top)} px apart`);
      }
      for (const pill of document.querySelectorAll("[data-readout=cursor]")) {
        const lane = pill.closest("[data-lane]").getBoundingClientRect();
        const r = pill.getBoundingClientRect();
        // H15/H21: the pill stands at the top edge or at the bottom edge of its lane (the ventilator lane: under its mode band).
        if (pill.closest("[data-lane]").getAttribute("data-lane") !== "vent" && (r.top - lane.top > 6 ? lane.bottom - r.bottom > 6 : false)) out.push(`the read-out in ${pill.closest("[data-lane]").getAttribute("data-lane")} is at neither edge of its lane`);
      }
      return out;
    });
    for (const item of h15.slice(0, 3)) fail(where, `H15 ${item}`);
    for (const lane of ["pressure", "hr", "spo2", "etco2"]) if (ticks[lane] !== undefined && !ticks[lane].length) fail(where, `Q6 the ${lane} lane has no scale mark`);
    if (ticks.pressure && !ticks.pressure.includes("65") && !childPack(await packOf(page, base, id))) fail(where, "Q6 the pressure lane does not label the 65 line");
    const atCursor = await cursorOf(page);
    const wantCursor = expectedMonitor(rows, atCursor);
    const checkReads = async (kind, want, when) => {
      const hr = await laneText("hr", kind);
      if (want.hr !== null && hr !== String(want.hr)) fail(where, `Q6 the heart rate lane reads ${hr} at the ${kind} (${when}), the file gives ${want.hr}`);
      const sp = await laneText("spo2", kind);
      if (want.spo2 !== null && sp !== String(want.spo2)) fail(where, `Q6 the SpO₂ lane reads ${sp} at the ${kind} (${when}), the file gives ${want.spo2}`);
      const et = await laneText("etco2", kind);
      if (want.etco2 !== null && et !== String(want.etco2)) fail(where, `Q6 the EtCO₂ lane reads ${et} at the ${kind} (${when}), the file gives ${want.etco2}`);
      const pr = await laneText("pressure", kind);
      const wantPr = want.pressure !== null ? `${want.pressure} (${want.map})` : want.nibp ? `${want.nibp.text} (${want.nibp.map})` : null;
      if (wantPr !== null && pr !== wantPr) fail(where, `Q6 the pressure lane reads ${pr} at the ${kind} (${when}), the file gives ${wantPr}`);
    };
    await checkReads("cursor", wantCursor, `${atCursor}`);
    const hoverX = box.x + box.width * 0.7;
    await page.mouse.move(hoverX - 40, box.y + 90);
    await page.mouse.move(hoverX, box.y + 90);
    await page.waitForTimeout(250);
    const hovered = Math.round(timeAtX(hoverX));
    await checkReads("hover", expectedMonitor(rows, hovered), `${hovered}`);
    if ((await cursorOf(page)) !== atCursor) fail(where, "Q6 hovering moved the cursor");
    await page.mouse.move(box.x - 30, box.y - 30);
    await page.waitForTimeout(200);
    if (await page.locator("[data-readout=hover]").count()) fail(where, "Q6 the hover read-out stays after the pointer left");
    // H24a: the hover pill follows the rule of the cursor pill: nine places across the plot, none on a trace, none cut, none on the cursor pill.
    for (const frac of [0.08, 0.2, 0.32, 0.44, 0.56, 0.68, 0.8, 0.92]) {
      await page.mouse.move(box.x + box.width * frac - 20, box.y + 90);
      await page.mouse.move(box.x + box.width * frac, box.y + 90);
      await page.waitForTimeout(120);
      if (!(await page.locator("[data-readout=hover]").count())) continue;
      for (const item of (await pillOverlaps(page)).slice(0, 2)) fail(where, `H24a hover at ${frac}: ${item}`);
    }
    await page.mouse.move(box.x - 30, box.y - 30);
  }
  // Arrow keys: one minute, ten minutes with Shift.
  for (const [key, delta] of [["ArrowRight", 60000], ["ArrowRight", 60000], ["Shift+ArrowRight", 600000], ["ArrowLeft", -60000], ["Shift+ArrowLeft", -600000]]) {
    const before = await cursorOf(page);
    await page.keyboard.press(key);
    await settle(page);
    const after = await checkMonitor(page, rows, `${where} ${key}`);
    if (Math.abs(after - (before + delta)) > 1) fail(where, `${key} moved the cursor from ${before} to ${after}, not by ${delta}`);
  }
  // Every jump chip: the cursor goes to the time on the chip, the screen follows.
  const chips = await page.locator("[data-jump]").evaluateAll((els) => els.map((el) => [el.getAttribute("data-jump"), Number(el.getAttribute("data-jump-at"))]));
  if (!chips.some(([name]) => name === "start") || !chips.some(([name]) => name === "case-end")) fail(where, "the Start and Case end chips are not there");
  for (const [name, at] of chips) {
    await chip(page, name);
    const reached = await checkMonitor(page, rows, `${where} chip ${name}`);
    if (Math.abs(reached - at) > 1) fail(where, `the ${name} chip leads to ${reached}, it says ${at}`);
  }
  // Play: 60 times the speed. The cursor runs, the numbers follow, Pause stops it.
  await chip(page, "start");
  const startedAt = await cursorOf(page);
  await page.locator("[data-play]").click();
  await page.waitForTimeout(1500);
  const running = await cursorOf(page);
  await checkMonitor(page, rows, `${where} play`);
  await page.locator("[data-play]").click();
  const stopped = await cursorOf(page);
  await page.waitForTimeout(400);
  if (running - startedAt < 40000 || running - startedAt > 260000) fail(where, `play moved the cursor by ${running - startedAt} ms in 1.5 s, expected about 60 times the time`);
  if ((await cursorOf(page)) !== stopped) fail(where, "the cursor still runs after Pause");
  // The space bar plays too.
  await plot.focus();
  await page.keyboard.press(" ");
  await page.waitForTimeout(600);
  const spaced = await cursorOf(page);
  await page.keyboard.press(" ");
  if (spaced <= stopped) fail(where, "the space bar does not play");
  // Scale switch: whole stay when the record holds a course after theatre.
  if (await page.locator("[data-scale-option]").count()) {
    await page.locator('[data-scale-option="stay"]').click();
    await settle(page);
    const wide = await view();
    if (!(wide.to > to)) fail(where, "Whole stay does not widen the timeline");
    const axis = await page.evaluate(() => ({ breaks: [...document.querySelectorAll("[data-axis-break] rect")].map((r) => Number(r.getAttribute("x")) + 3).sort((a, b) => a - b), width: document.querySelector("[data-plot]").clientWidth }));
    if (!axis.breaks.length) fail(where, "P8 no break mark on the axis of the whole stay");
    // H13: no clock label is cut by a break or by the edge of the plot.
    const cutTicks = await page.evaluate(() => {
      const plot = document.querySelector("[data-plot]").getBoundingClientRect();
      const breaks = [...document.querySelectorAll("[data-axis-break] rect")].map((r) => r.getBoundingClientRect());
      return [...document.querySelectorAll("[data-tick]")].filter((el) => { const r = el.getBoundingClientRect(); return r.left < plot.left || r.right > plot.right || breaks.some((b) => r.right > b.left && r.left < b.right); }).map((el) => el.textContent);
    });
    if (cutTicks.length) fail(where, `H13 a clock label is cut by a break or the edge: ${cutTicks.join(", ")}`);
    // H23: the first clock label and the flag of the cursor do not touch (the cursor at the start, the first label of the whole stay).
    for (const name of ["start", "handover", "case-end"]) {
      if (!(await page.locator(`[data-jump="${name}"]`).count())) continue;
      await chip(page, name);
      const touching = await page.evaluate(() => {
        const flag = document.querySelector("[data-cursor-flag]").getBoundingClientRect();
        return [...document.querySelectorAll("[data-tick]")].filter((el) => { const r = el.getBoundingClientRect(); return r.right > flag.left - 1 && r.left < flag.right + 1 && r.bottom > flag.top && r.top < flag.bottom; }).map((el) => el.textContent);
      });
      if (touching.length) fail(where, `H23 a clock label touches the flag of the cursor (${name}): ${touching.join(", ")}`);
    }
    const theatre = axis.breaks.length > 1 ? axis.breaks[1] - axis.breaks[0] : axis.breaks[0];
    if (theatre < axis.width * 0.45) fail(where, `P8 the theatre is ${(100 * theatre / axis.width).toFixed(0)} % of the width in the whole stay, at least 45 % is wanted`);
    await chip(page, "handover");
    if ((await cursorOf(page)) <= to) fail(where, "the Handover chip stays inside the theatre");
    await page.locator('[data-scale-option="theatre"]').click();
    await settle(page);
    if ((await cursorOf(page)) > to) fail(where, "Theatre leaves the cursor outside the theatre");
  } else if (!["track-a", "sim-lap-chole"].includes(id)) fail(where, "no scale switch although the record holds a course after theatre");
}

// =====================================================================================================================================================
// Z, G, F  every zone holds something, no "N more"; the gutter; the fold. Six cases, three times (early, lowest MAP, the latest time).
// =====================================================================================================================================================
const publicDir = existsSync(publicRoot);
const timesOf = (jumps) => [["early", jumps.find((j) => j[0] === "start")?.[1] + 10 * 60000], ["lowest", jumps.find((j) => j[0] === "lowest-map")?.[1] ?? jumps.find((j) => j[0] === "case-end")?.[1]], ["handover", (jumps.find((j) => j[0] === "handover") ?? jumps.find((j) => j[0] === "case-end"))?.[1]]];
for (const size of RUN.has("Z") ? [{ width: 1204, height: 760, tag: "1204" }, { width: 1600, height: 1000, tag: "1600" }] : []) {
  const pg = await newPage(base, { width: size.width, height: size.height });
  for (const id of SIX) {
    if (!publicDir && PUBLIC.includes(id)) continue;
    await openCase(pg, id);
    const jumps = await pg.locator("[data-jump]").evaluateAll((els) => els.map((el) => [el.getAttribute("data-jump"), Number(el.getAttribute("data-jump-at"))]));
    for (const [name, at] of timesOf(jumps)) {
      if (!Number.isFinite(at)) continue;
      const where = `${id} ${name} ${size.tag}`;
      if (name === "handover") { await pg.locator('[data-jump="handover"], [data-jump="case-end"]').last().click(); await settle(pg); } else { if (await pg.locator('[data-scale-option="theatre"]').count()) { await pg.locator('[data-scale-option="theatre"]').click(); await settle(pg); } await seekMs(pg, at); }
      if (shots) await pg.screenshot({ path: join(shots, `${id}-${name}-${size.tag}.png`) });
      // Z: no empty zone, no empty lane, no "N more".
      const empty = await pg.evaluate(() => {
        const out = [];
        for (const zone of document.querySelectorAll("[data-zone]")) if (!zone.innerText.trim() && !zone.querySelector("svg, canvas, video")) out.push(`zone ${zone.getAttribute("data-zone")}`);
        for (const lane of document.querySelectorAll("[data-lane]")) {
          const id2 = lane.getAttribute("data-lane");
          const drawn = lane.querySelector("svg path[d]:not([d=''])") || lane.querySelector("svg g, svg rect, svg circle") || lane.querySelector("button") || lane.querySelector("[data-alarm-ahead]");
          const path = [...lane.querySelectorAll("svg path")].some((p) => (p.getAttribute("d") ?? "").length > 3);
          if (!drawn || (!path && !lane.querySelector("svg g, svg rect, svg circle, button, [data-alarm-ahead]"))) out.push(`lane ${id2}`);
        }
        if (/\b\d+ more\b/.test(document.querySelector("[data-handover]").innerText) || document.querySelector("[data-more]")) out.push("N more");
        for (const el of document.querySelectorAll("[data-scroll]")) if (!el.innerText.trim()) out.push(`column ${el.closest("[data-zone]")?.getAttribute("data-zone")}`);
        return out;
      });
      for (const item of empty) fail(where, `Z empty: ${item}`);
      // H22: the box of waves holds whole traces only (two, one or none) and the window buttons keep their unit. H21: no read-out covers its trace.
      {
        const h22 = await pg.evaluate(() => {
          const holder = document.querySelector("[data-wave-strip]")?.parentElement ?? null;
          if (!holder) return null;
          const box = holder.querySelector("[data-wave-box]");
          const rows = JSON.parse(box?.getAttribute("data-wave-rows") ?? "[]");
          const buttons = [...holder.querySelectorAll("[data-wave-window-option]")].map((b) => ({ text: b.textContent.trim(), cut: b.scrollWidth > b.clientWidth + 1 || b.getBoundingClientRect().right > holder.getBoundingClientRect().right + 0.5 }));
          return { height: box?.clientHeight ?? 0, rows: rows.map((r) => r.id), buttons, over: box ? box.scrollHeight : 0 };
        });
        if (h22) {
          const index = await (await pg.request.get(`${base}/api/cases/${id}/waves/index`)).json().catch(() => ({ channels: [] }));
          const rowH = { ecg: 64, pleth: 36, abp: 52, co2: 40, resp: 32, other: 36 };
          const heights = h22.rows.map((rid) => rowH[index.channels.find((c) => c.id === rid)?.group] ?? 36);
          let sum = 0; const stops = heights.map((h) => (sum += h));
          if (!stops.some((stop) => Math.abs(stop - h22.height) <= 1)) fail(where, `H22 the box of waves is ${h22.height} px high: it cuts a trace (whole traces end at ${stops.join(", ")})`);
          for (const b of h22.buttons) if (!/^\d+ s$/.test(b.text) || b.cut) fail(where, `H22 a window button reads "${b.text}"${b.cut ? " and is cut" : ""}`);
        }
        for (const item of (await pillOverlaps(pg)).slice(0, 2)) fail(where, `H21 ${item}`);
        // H24b: after Leads is pressed the box still holds whole traces only (the channels that are on are counted).
        if (h22 && (await pg.locator("[data-wave-leads]").count())) {
          await pg.locator("[data-wave-leads]").click();
          await pg.waitForTimeout(300);
          const on = await pg.evaluate(() => { const box = document.querySelector("[data-wave-box]"); return { height: box?.clientHeight ?? 0, rows: JSON.parse(box?.getAttribute("data-wave-rows") ?? "[]").map((r) => r.id) }; });
          const idx = await (await pg.request.get(`${base}/api/cases/${id}/waves/index`)).json().catch(() => ({ channels: [] }));
          const rh = { ecg: 64, pleth: 36, abp: 52, co2: 40, resp: 32, other: 36 };
          let acc = 0; const ends = on.rows.map((rid) => (acc += rh[idx.channels.find((c) => c.id === rid)?.group] ?? 36));
          if (on.rows.length < 3 || !ends.some((end) => Math.abs(end - on.height) <= 1)) fail(where, `H24b with Leads on the box is ${on.height} px high: it cuts a trace (${on.rows.length} channels on, whole traces end at ${ends.join(", ")})`);
          await pg.locator("[data-wave-leads]").click();
          await pg.waitForTimeout(200);
        }
      }
      // G: a lane name stays in its column and its lane; nothing but the mode names is written on the lanes.
      const gutter = await pg.evaluate(() => {
        const out = [];
        const col = document.querySelector("[data-gutter]").getBoundingClientRect();
        const plot = document.querySelector("[data-plot]").getBoundingClientRect();
        if (col.right > plot.left + 0.5) out.push("the gutter overlaps the plot");
        for (const label of document.querySelectorAll("[data-lane-label]")) {
          const r = label.getBoundingClientRect();
          const lane = document.querySelector(`[data-lane="${label.getAttribute("data-lane-label")}"]`).getBoundingClientRect();
          if (r.right > col.right + 0.5 || label.scrollWidth > label.clientWidth + 1) out.push(`the name ${label.getAttribute("data-lane-label")} is wider than the column`);
          if (Math.abs(r.top - lane.top) > 1.5 || Math.abs(r.bottom - lane.bottom) > 1.5) out.push(`the name ${label.getAttribute("data-lane-label")} is not level with its lane`);
          if (label.scrollHeight > label.clientHeight + 1) out.push(`the name ${label.getAttribute("data-lane-label")} is cut at the bottom`);
        }
        for (const text of document.querySelectorAll("[data-plot] svg text")) if (!text.closest("[data-mode-segment], [data-scale-tick]") && !text.closest("[data-readout]")) out.push(`text "${text.textContent}" is written on a lane`);
        return out;
      });
      for (const item of gutter) fail(where, `G ${item}`);
      // P7: a column sizes to its content; a pack with only monitor numbers has one column, not near-empty panels.
      const columns = await pg.evaluate(() => [...document.querySelectorAll("[data-state-row] > section")].map((s) => ({ zone: s.getAttribute("data-zone"), h: s.getBoundingClientRect().height, content: s.scrollHeight })));
      for (const c of columns) if (c.h > c.content + 3) fail(where, `P7 the ${c.zone} column is ${c.h}px for ${c.content}px of content`);
      // H14: everything a handover needs is above the fold, at both sizes: the state row, the numbers of the monitor, the rows lowest MAP, lowest heart rate and minutes under 65,
      // the ventilator numbers (none hidden in the column's own scroll), Given and lost, Around this time.
      {
        const need = await pg.evaluate(() => {
          const h = innerHeight;
          const out = [];
          const row = document.querySelector("[data-state-row]");
          if (row && row.getBoundingClientRect().bottom > h + 0.5) out.push(`the state row ends at ${Math.round(row.getBoundingClientRect().bottom)} of ${h}`);
          for (const el of document.querySelectorAll("[data-state-row] [data-number], [data-state-row] [data-z4], [data-state-row] [data-tile], [data-state-row] [data-row=last]")) {
            const r = el.getBoundingClientRect();
            const box = el.closest("[data-scroll]");
            const label = el.getAttribute("data-number") ?? el.getAttribute("data-z4") ?? el.getAttribute("data-tile") ?? el.getAttribute("data-row");
            if (r.bottom > h + 0.5) out.push(`${label} ends at ${Math.round(r.bottom)} of ${h}`);
            if (box && r.bottom > box.getBoundingClientRect().bottom + 1.5) out.push(`${label} is hidden in the column's own scroll`);
          }
          for (const section of document.querySelectorAll("[data-state-row] > section")) if (section.getBoundingClientRect().bottom > h + 0.5) out.push(`the ${section.getAttribute("data-zone")} column ends at ${Math.round(section.getBoundingClientRect().bottom)} of ${h}`);
          return out;
        });
        for (const item of need.slice(0, 3)) fail(where, `H14 ${item}`);
      }
      // F: the first screen at 1204 x 760 holds the patient bar, the warning lines, the timeline and the state row.
      const fold = await pg.evaluate(() => {
        const bottom = (sel) => document.querySelector(sel)?.getBoundingClientRect().bottom ?? null;
        const top = (sel) => document.querySelector(sel)?.getBoundingClientRect().top ?? null;
        const tl = document.querySelector('[data-zone="timeline"]').getBoundingClientRect();
        const area = document.querySelector("[data-handover]").getBoundingClientRect();
        return { bar: bottom('[data-zone="Z1"]'), watch: bottom('[data-zone="Z7"]'), timeline: bottom('[data-zone="timeline"]'), row: bottom("[data-state-row]"), rowTop: top("[data-state-row]"), share: tl.height / area.height, tlh: tl.height, h: innerHeight, lanes: Object.fromEntries([...document.querySelectorAll("[data-lane]")].map((l) => [l.getAttribute("data-lane"), l.getBoundingClientRect().height])) };
      });
      // Q1: the lanes are readable on every screen; the timeline takes the free height.
      if (fold.lanes.pressure !== undefined && fold.lanes.pressure < 71.5) fail(where, `Q1 the pressure lane is ${fold.lanes.pressure} px high, 72 is the least`);
      for (const lane of ["hr", "spo2", "etco2"]) if (fold.lanes[lane] !== undefined && fold.lanes[lane] < 35.5) fail(where, `Q1 the ${lane} lane is ${fold.lanes[lane]} px high, 36 is the least`);
      if (size.tag === "1600" && fold.tlh / fold.h < 0.449) fail(where, `Q1 the timeline is ${(100 * fold.tlh / fold.h).toFixed(0)} % of the 1600 x 1000 viewport`);
      if (size.tag === "1204") {
        for (const key of ["bar", "timeline"]) if (fold[key] === null) fail(where, `F ${key} is not drawn`); else if (fold[key] > fold.h + 0.5) fail(where, `F the ${key} ends at ${Math.round(fold[key])}, below the fold at ${fold.h}`);
        if (fold.rowTop !== null && fold.rowTop >= fold.h - 40) fail(where, `F the state row starts at ${Math.round(fold.rowTop)}, nothing of it is above the fold at ${fold.h}`);
        if (fold.watch !== null && fold.watch > fold.h) fail(where, "F the warning lines are below the fold");
        console.log(`F ${id} ${name}: timeline ${(fold.share * 100).toFixed(0)} % of the screen, state row ends at ${fold.row === null ? "-" : Math.round(fold.row)} of ${fold.h}`);
        await cutCheckOn(pg, where);
      }
    }
  }
  await pg.context().close();
}
/** cutCheck for another page. */
async function cutCheckOn(pg, where) {
  const keep = page;
  void keep;
  const found = await pg.evaluate(() => {
    const out = [];
    const fold = document.querySelector("[data-fold]");
    for (const el of fold.querySelectorAll("*")) {
      if (el.closest("svg") || el.closest("[data-wave-strip]")) continue;
      const style = getComputedStyle(el);
      if (style.display === "inline" || style.display === "contents" || style.visibility === "hidden") continue;
      const clips = /(hidden|clip|auto|scroll)/.test(`${style.overflowX} ${style.overflowY}`);
      if (el.hasAttribute("data-scroll")) { if (el.scrollWidth > el.clientWidth + 1) out.push("a column is wider than its box"); continue; }
      if (!clips) continue;
      if (el.hasAttribute("data-lanes")) { if (el.scrollHeight > el.clientHeight + 1) out.push(`the lanes do not fit: ${el.scrollHeight} in ${el.clientHeight}`); continue; }
      if (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1) out.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 30)}" ${el.scrollWidth}x${el.scrollHeight} in ${el.clientWidth}x${el.clientHeight}`);
    }
    return out;
  });
  for (const item of found.slice(0, 3)) fail(where, `cut: ${item}`);
}

// =====================================================================================================================================================
// I  derived/interventions.json on a copy of a pack
// =====================================================================================================================================================
if (RUN.has("I")) {
  const fixture = JSON.parse(readFileSync(join(process.cwd(), "scripts/fixtures/handover-interventions.json"), "utf8")).items;
  const id = "ot3-20261111-case2";
  const work = mkdtempSync(join(tmpdir(), "orbox-interventions-"));
  dirs.push(work);
  mkdirSync(join(work, id, "derived"), { recursive: true });
  for (const name of readdirSync(join(casesRoot, id))) if (name !== "derived") symlinkSync(join(casesRoot, id, name), join(work, id, name));
  // The pack folder itself is never written: the copy links every file but derived/interventions.json, which the check writes into the copy.
  for (const name of readdirSync(join(casesRoot, id, "derived"))) if (name !== "interventions.json") symlinkSync(join(casesRoot, id, "derived", name), join(work, id, "derived", name));
  const t0 = JSON.parse(readFileSync(join(casesRoot, id, "manifest.json"), "utf8")).clock.t0;
  const items = fixture.map(({ offset_min, ...item }) => ({ ...item, t: new Date(Date.parse(t0) + offset_min * 60000).toISOString() }));
  writeFileSync(join(work, id, "derived/interventions.json"), JSON.stringify(items));
  const url = await startViewer(work);
  const pg = await newPage(url);
  await openCase(pg, id);
  const pack = await packOf(pg, url, id);
  if ((pack.interventions ?? []).length !== fixture.length) fail("I loader", `the pack holds ${(pack.interventions ?? []).length} interventions, the file holds ${fixture.length}`);
  // The contract totals, worked out here from the file.
  const totalsAt = (minute) => {
    const known = fixture.filter((item) => item.offset_min <= minute);
    const sum = (list) => (list.length ? list.reduce((a, b) => a + b, 0) : null);
    const fluid = (kind) => sum(known.filter((i) => i.group === "fluid" && i.entry === kind && (i.status !== "started" || !known.some((o) => o.status === "completed" && o.entry === kind && (o.name ?? "") === (i.name ?? "") && o.offset_min > i.offset_min))).map((i) => i.volume_ml));
    const latest = (entry) => { const list = known.filter((i) => i.group === "loss" && i.entry === entry); return list.length ? list.at(-1).volume_ml : null; };
    return { crystalloid: fluid("crystalloid"), colloid: fluid("colloid"), blood: sum(known.filter((i) => i.group === "blood" && i.entry === "red_cells").map((i) => i.units)), loss: latest("estimated_blood_loss"), urine: latest("urine_output"), boluses: known.filter((i) => i.group === "drug" && i.entry === "vasopressor").length || null };
  };
  const on = pack.milestones.find((m) => m.kind === "patient_on_table")?.t_rel_ms ?? 0;
  let prevTotals = {};
  for (const minute of [0, 2, 5, 12, 20, 26, 31, 36, 52, 56, 61, 71, 81, 91, 96, 101, 110, 150]) {
    await seekMs(pg, on + minute * 60000);
    const want = totalsAt(minute);
    const shown = await pg.evaluate(() => Object.fromEntries([...document.querySelectorAll("[data-z5] [data-row]")].map((row) => [row.getAttribute("data-row"), row.lastElementChild.textContent])));
    const pairs = [["crystalloid", "crystalloid", (v) => `${v} mL`], ["colloid", "colloid", (v) => `${v} mL`], ["urine", "urine", (v) => `${v} mL`], ["vasopressor", "boluses", (v) => String(v)]];
    for (const [row, key, text] of pairs) {
      const expected = want[key] === null ? undefined : text(want[key]);
      if (shown[row] !== expected && !(row === "blood-loss" || row === "blood") ) fail(`I ${minute} min`, `${row} shows ${JSON.stringify(shown[row])}, the file gives ${JSON.stringify(expected)}`);
      if ((row === "blood-loss" || row === "blood") && want[key] !== null && shown[row] !== expected) fail(`I ${minute} min`, `${row} shows ${JSON.stringify(shown[row])}, the file gives ${JSON.stringify(expected)}`);
      const n = Number(/[\d.]+/.exec(shown[row] ?? "")?.[0] ?? NaN);
      if (Number.isFinite(prevTotals[row]) && n < prevTotals[row]) fail(`I ${minute} min`, `${row} falls from ${prevTotals[row]} to ${n}`);
      if (Number.isFinite(n)) prevTotals[row] = n;
    }
    // Nothing before its time: no item of the file later than the cursor is in the last items.
    const last = await pg.evaluate(() => [...document.querySelectorAll('[data-z5] [data-row="last"]')].map((row) => ({ time: row.firstElementChild.textContent, title: row.getAttribute("title") })));
    if (last.length > 3) fail(`I ${minute} min`, `${last.length} last items`);
    const nowClock = clockMinutes(t0, on + minute * 60000);
    const dayStart = clockMinutes(t0, 0);
    for (const row of last) {
      const [hh, mm] = row.time.split(":").map(Number);
      let m = hh * 60 + mm;
      while (m < dayStart - 5) m += 1440;
      if (m > nowClock + 1) fail(`I ${minute} min`, `a last item at ${row.time} is later than the cursor`);
    }
  }
  // The lane: one mark per item, a glyph for each group, the hover text holds the whole line and its source.
  await chip(pg, "case-end");
  const marks = await pg.evaluate(() => [...document.querySelectorAll("[data-given]")].map((el) => ({ id: el.getAttribute("data-given"), group: el.getAttribute("data-group"), title: el.querySelector("title")?.textContent ?? "" })));
  // Blood loss and red cells are drawn from the facts (a mark at each change), not from the file: those items are not marks of their own.
  const fromFacts = (item) => (item.group === "loss" && item.entry === "estimated_blood_loss") || (item.group === "blood" && item.entry === "red_cells");
  const own = fixture.filter((item) => !fromFacts(item));
  if (marks.filter((m) => !m.id.startsWith("fact-")).length !== own.length) fail("I lane", `${marks.filter((m) => !m.id.startsWith("fact-")).length} marks, the file holds ${own.length} items that are marks of their own`);
  for (const item of own) {
    const mark = marks.find((m) => m.id === item.id);
    if (!mark) { fail("I lane", `no mark for ${item.id}`); continue; }
    if (mark.group !== item.group) fail("I lane", `${item.id} has group ${mark.group}, the file says ${item.group}`);
    const source = { log: "Anaesthesia log", chart: "Chart", record: "Hospital record", heard: "Heard in the room" }[item.source];
    if (!mark.title.includes(source)) fail("I lane", `the hover text of ${item.id} lacks its source "${source}": ${mark.title}`);
    for (const part of [item.name, item.dose !== undefined ? String(item.dose) : null, item.volume_ml !== undefined ? `${item.volume_ml} mL` : null, item.site, item.text].filter(Boolean)) if (!mark.title.includes(part)) fail("I lane", `the hover text of ${item.id} lacks "${part}": ${mark.title}`);
  }
  if (new Set(marks.map((m) => m.group)).size < 8) fail("I lane", "the lane does not use a glyph for each group");
  // The marks sit at their time on the lane.
  const placed = await pg.evaluate(() => { const lane = document.querySelector('[data-lane="given"]').getBoundingClientRect(); const plot = document.querySelector("[data-plot]"); const from = Number(plot.getAttribute("data-view-from")); const to = Number(plot.getAttribute("data-view-to")); return [...document.querySelectorAll("[data-given]")].map((el) => { const r = el.getBoundingClientRect(); return { id: el.getAttribute("data-given"), t: from + (((r.left + r.right) / 2 - lane.left) / lane.width) * (to - from) }; }); });
  for (const item of own) { const at = placed.find((p) => p.id === item.id); if (at && Math.abs(at.t - (item.offset_min * 60000)) > 15 * 60000) fail("I lane", `${item.id} sits at ${(at.t / 60000).toFixed(1)} min, the file says ${item.offset_min}`); }
  await pg.context().close();
}

// =====================================================================================================================================================
// R63  T3 compares the measured minutes as they are (10 or more), not rounded: the FESS pack read as an adult (age 40)
// =====================================================================================================================================================
const inRange = (v, lo, hi) => v != null && v >= lo && v <= hi;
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
if (RUN.has("R") && PRIVATE.includes("ot3-20261111-case1")) {
  const id = "ot3-20261111-case1";
  const work = mkdtempSync(join(tmpdir(), "orbox-age40-"));
  dirs.push(work);
  mkdirSync(join(work, id));
  for (const name of readdirSync(join(casesRoot, id))) if (name !== "meta.json") symlinkSync(join(casesRoot, id, name), join(work, id, name));
  const meta = JSON.parse(readFileSync(join(casesRoot, id, "meta.json"), "utf8"));
  meta.record = { ...(meta.record ?? {}), age_years: 40 };
  writeFileSync(join(work, id, "meta.json"), JSON.stringify(meta));
  const url = await startViewer(work);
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
  const second = await newPage(url);
  await openCase(second, id);
  for (const [moment, expected] of [[under, false], [over, true]]) {
    if (moment === null) continue;
    await seekMs(second, Math.round(moment / 1000) * 1000);
    const shown = await second.locator("[data-trigger=T3]").count();
    if ((shown > 0) !== expected) fail("R63", `at ${(moment / 60000).toFixed(2)} min (${exactUnder65(pack, on, moment).toFixed(2)} measured minutes under 65) the T3 line is ${shown > 0 ? "shown" : "absent"}`);
  }
  await second.context().close();
}

// =====================================================================================================================================================
// S  the summary with the model (HANDOVER_MODEL=1 and the pool in the environment): R60, R61, R65, R68
// =====================================================================================================================================================
if (RUN.has("S")) {
  if (!MODEL) console.log("S skipped: HANDOVER_MODEL is not 1 (the rule summary was checked in W)");
  else {
    const IMPERATIVE = /^(?:please\s+)?(?:check|monitor|give|plan|consider|repeat|ensure|watch|start|stop|order|send|call|review|keep|make sure|look|tell|ask|verify|confirm|assess|continue|maintain|arrange|prepare|treat|transfuse|recheck|measure|observe|note|remember|do|use|take|reassess)\b/i;
    const FORBIDDEN = /\b(?:none|not available|unavailable|no data|unknown|record|records|recorded|missing|n\/a|yourself)\b/i;
    const url = await startViewer(linkCases(PRIVATE), { NOTE_ANSWER_MODEL_OFF: "", LLM_POOL_URL: process.env.LLM_POOL_URL ?? "", LLM_POOL_TOKEN_FILE: process.env.LLM_POOL_TOKEN_FILE ?? "" });
    const pg = await newPage(url);
    const replies = [];
    const bodies = [];
    pg.on("request", (request) => { if (request.url().endsWith("/api/handover/summary") && request.method() === "POST") bodies.push(request.postData() ?? ""); });
    pg.on("response", async (response) => { if (response.url().endsWith("/api/handover/summary") && response.request().method() === "POST") replies.push(await response.json().catch(() => ({ sentences: [] }))); });
    let modelSeen = 0; let refused = 0; let screens = 0;
    const emptyKeys = (value) => value === null || value === "" || (Array.isArray(value) && value.length === 0) || (value && typeof value === "object" && !Array.isArray(value) && (Object.keys(value).length === 0 || Object.values(value).some(emptyKeys)));
    for (const id of SIX) {
      await openCase(pg, id);
      const jumps = await pg.locator("[data-jump]").evaluateAll((els) => els.map((el) => [el.getAttribute("data-jump"), Number(el.getAttribute("data-jump-at"))]));
      const start = jumps.find((j) => j[0] === "start")?.[1] ?? 0;
      const caseEnd = jumps.find((j) => j[0] === "case-end")?.[1] ?? start;
      const five = [["early", start + 10 * 60000], ["middle", Math.round((start + caseEnd) / 2)], ["lowest", jumps.find((j) => j[0] === "lowest-map")?.[1] ?? Math.round((start + caseEnd) * 0.7)], ["case-end", caseEnd], ["handover", jumps.find((j) => j[0] === "handover")?.[1] ?? caseEnd]];
      for (const [name, at, reader] of five.flatMap(([n, a]) => [[n, a, "anaesthetist"], [n, a, "intensivist"]])) {
        const where = `${id} S ${name} ${reader}`;
        if (reader === "anaesthetist") {
          if (name === "handover") await pg.locator('[data-jump="handover"], [data-jump="case-end"]').last().click(); else if (name === "case-end") await pg.locator('[data-jump="case-end"]').click(); else { if (await pg.locator('[data-scale-option="theatre"]').count()) await pg.locator('[data-scale-option="theatre"]').click(); await seekMs(pg, at); }
          await settle(pg);
        }
        await pg.getByRole("button", { name: `For the ${reader}`, exact: true }).click();
        await settle(pg);
        bodies.length = 0; replies.length = 0;
        // A request goes out once the cursor has stood still; a pack with no operation is never sent to the model.
        for (let i = 0; i < 12 && !bodies.length; i += 1) await pg.waitForTimeout(500);
        for (let i = 0; i < 120 && bodies.length && !replies.length; i += 1) await pg.waitForTimeout(500);
        const fired = (await pg.locator("[data-trigger]").allInnerTexts()).flatMap((text) => text.split(/(?<=[.!?])\s+/)).map((text) => text.toLowerCase().replace(/[.!?\s]+$/g, "").trim());
        for (const raw of bodies.slice(-1)) {
          const facts = JSON.parse(raw).facts;
          const text = JSON.stringify(facts);
          if ([...text.matchAll(/(?<![\d.:])\d{6,}(?![\d:])/g)].length) fail(where, "R61 the facts sent to the model hold a number of 6 digits or more");
          if (/"t":/.test(text) || /\d{4}-\d\d-\d\d/.test(text)) fail(where, "R61 the facts hold a time key or an ISO stamp");
          if (/"[a-z_]*":0[,}]/.test(text)) fail(where, "R65 the facts hold a zero");
          if (emptyKeys(facts)) fail(where, `Q5 the facts sent to the model hold an empty key: ${text.slice(0, 120)}`);
          if (!Array.isArray(facts.order_of_sentences) || facts.order_of_sentences.length !== 4) fail(where, "the facts do not name the four parts of the summary");
        }
        const reply = replies.at(-1)?.sentences ?? [];
        if (reply.length) modelSeen += 1; else refused += 1;
        const shownSummary = (await pg.locator("[data-summary]").count()) ? norm(await pg.locator("[data-summary]").innerText()) : "";
        // The model text (when the route sent one) and the text on the screen obey the same rules.
        for (const [label, sentences] of [["model", reply], ["screen", shownSummary.split(/(?<=[.!?])\s+/).filter(Boolean)]]) {
          if (sentences.length > 4) fail(where, `${label} summary has ${sentences.length} sentences`);
          for (const sentence of sentences) {
            if (/;/.test(sentence)) fail(where, `${label} summary has a semicolon`);
            if (FORBIDDEN.test(sentence.replace(/minutes on the table/i, ""))) fail(where, `Q5 the ${label} summary holds a word about a missing value or the record: "${sentence.slice(0, 80)}"`);
            if (sentence.split(/\s+/).length > 20) fail(where, `R68 a ${label} sentence is over 20 words: "${sentence.slice(0, 50)}"`);
            if (IMPERATIVE.test(sentence)) {
              const key = sentence.toLowerCase().replace(/[.!?\s]+$/g, "");
              const parts = key.split(/,\s*|\s+and\s+/).filter((part) => IMPERATIVE.test(part.trim()));
              if (!(fired.some((line) => key.includes(line)) || parts.every((part) => fired.some((line) => line.includes(part.trim()) || part.includes(line))))) fail(where, `Q5 the ${label} summary gives an instruction no warning line gave: "${sentence.slice(0, 80)}"`);
            }
          }
        }
        screens += 1;
        {
          const first = shownSummary.split(/(?<=[.!?])\s+/)[0] ?? "";
          const op = (/\b(?:export|physio-only)\b/i.test((await packOf(pg, url, id)).meta.procedure ?? "") ? "" : ((await packOf(pg, url, id)).meta.procedure ?? "").toLowerCase().split(/\W+/).find((w) => w.length > 3)) ?? "";
          if (!shownSummary) fail(where, "H5 empty summary");
          else if (!(/\d+-year-old/.test(first) || (op && first.toLowerCase().includes(op)) || (!op && /minutes on the table/.test(first)))) fail(where, `H5 the summary does not open with the patient and the operation: "${first.slice(0, 60)}"`);
          if (reply.length && !/[.!?]$/.test(reply[reply.length - 1])) fail(where, "H4 a model reply that was cut was shown");
        }
        if (reply.length) {
          const zones = await zoneTexts(pg);
          const shown = new Set([...Object.entries(zones).filter(([zone]) => zone !== "summary").map(([, text]) => text).join(" ").replace(/\b(\d{1,2}):(\d\d)\b/g, " $1:$2 ").matchAll(/\d{1,2}:\d\d|\d+(?:\.\d+)?/g)].map((m) => m[0].replace(/^0+(?=\d)/, "")));
          for (const token of reply.join(" ").replace(/\(5-minute median\)/g, "").matchAll(/\d{1,2}:\d\d|\d+(?:[.,]\d+)*/g)) {
            const value = token[0].replace(/,/g, "").replace(/^0+(?=\d)/, "");
            if (value === "0") fail(where, "R65 the model summary states a zero");
            else if (!shown.has(value)) fail(where, `R65 the model summary states ${value}, which no zone shows`);
          }
        }
      }
    }
    console.log(`S: ${screens} samples (six cases x five times x two readers), ${modelSeen} model summaries kept, ${refused} fell back to the rule path`);
  }
}

// =====================================================================================================================================================
// V  the film panel: F1 to F6
// =====================================================================================================================================================
if (RUN.has("V")) {
  const FILM = ["sim-lap-chole", "open-maxfac-hyled"];
  const OTHERS = ["ot3-20261111-case1", "ot3-20261111-case2", "x7TDbyB4H9FOgRwUZDWl", "track-a"];
  const exe = codecChrome();
  const filmBrowser = exe ? await launchCodec(exe) : null;
  if (!filmBrowser) console.log("V: no Chrome that plays H.264 (~/.cache/cft): the video steps are skipped");
  const url = await startViewer(linkCases(PRIVATE));
  const clockOf = (pack, ms, seconds) => {
    const t0 = pack.manifest.clock.t0;
    const zone = /([+-])(\d\d):?(\d\d)$/.exec(t0);
    const off = zone ? (zone[1] === "-" ? -1 : 1) * (Number(zone[2]) * 60 + Number(zone[3])) * 60000 : 0;
    const d = new Date(Date.parse(t0) + ms + off);
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}${seconds ? `:${pad(d.getUTCSeconds())}` : ""}`;
  };
  const readFilm = (page) => page.evaluate(() => {
    const card = document.querySelector("[data-film-card]");
    if (!card) return null;
    const pic = card.querySelector("[data-film-picture]");
    const video = pic?.querySelector("video") ?? null;
    const text = (sel) => card.querySelector(sel)?.textContent?.trim() ?? null;
    const box = pic?.getBoundingClientRect();
    const image = pic?.querySelector("[data-film-image]");
    const filter = image ? getComputedStyle(image).filter : null;
    return { empty: card.querySelector("[data-film-empty]")?.innerText?.replace(/\s+/g, " ").trim() ?? null, filter, age: pic?.querySelector("[data-film-age]")?.textContent?.trim() ?? null, state: card.getAttribute("data-film-state"), camera: text("[data-film-camera]"), hasPicture: Boolean(pic), dim: pic ? pic.hasAttribute("data-film-dim") : null, time: text("[data-film-time]"), title: text("[data-film-title]"), caption: text("[data-film-caption]"), src: video?.getAttribute("src") ?? null, vt: video ? video.currentTime : null, seeking: video ? video.seeking : null, ready: video ? video.readyState : null, muted: video ? video.muted : null, paused: video ? video.paused : null, pw: box?.width ?? 0, ph: box?.height ?? 0, pressed: card.querySelector("[data-film-play]")?.getAttribute("aria-pressed") };
  });
  for (const id of FILM) {
    const pg = await (filmBrowser ?? browser).newContext({ viewport: { width: 1204, height: 760 } }).then(async (context) => { const page = await context.newPage(); page.on("pageerror", (e) => perrors.push(String(e))); await page.goto(url, { waitUntil: "networkidle" }); return page; });
    await openCase(pg, id);
    const pack = await packOf(pg, url, id);
    const clips = pack.media.fieldClips.filter((clip) => clip.available).sort((a, b) => a.t_start - b.t_start);
    const proxy = pack.media.fieldProxy?.available;
    if (!clips.length && !proxy) { fail(`V ${id}`, "the pack holds no film (the clips of the pack are not served here)"); continue; }
    const phaseAt = (t) => pack.phases.filter((p) => t >= p.t_start && t < p.t_end).sort((a, b) => (a.t_end - a.t_start) - (b.t_end - b.t_start))[0]?.label ?? null;
    const captionAt = (t) => pack.captions?.cues.find((cue) => t >= cue.t_start && t < cue.t_end)?.text ?? null;
    // F5: the film frame of "Around this time" is gone, the panel is the full height of the timeline row at about 30 % of its width.
    if ((await pg.locator("[data-film-frame]").count()) > 0) fail(`V ${id}`, "F5 the film frame is still in the state row");
    if ((await pg.locator('[data-zone="around"] video').count()) > 0) fail(`V ${id}`, "F5 a video is still in Around this time");
    const geometry = await pg.evaluate(() => { const row = document.querySelector("[data-timeline-row]")?.getBoundingClientRect(); const card = document.querySelector("[data-film-card]")?.getBoundingClientRect(); const tl = document.querySelector('[data-zone="timeline"]')?.getBoundingClientRect(); return row && card && tl ? { share: card.width / row.width, dh: Math.abs(card.height - tl.height), dt: Math.abs(card.top - tl.top) } : null; });
    if (!geometry) fail(`V ${id}`, "F1 no film panel beside the timeline");
    else if (geometry.share < 0.27 || geometry.share > 0.33 || geometry.dh > 1.5 || geometry.dt > 1.5) fail(`V ${id}`, `F1 the panel is ${(geometry.share * 100).toFixed(0)} % of the row wide and ${geometry.dh.toFixed(1)} px off the timeline height`);
    const lanePx = (await pg.locator("[data-film-bar]").count());
    if (!lanePx) fail(`V ${id}`, "F4 the film lane has no bar");
    // F1, F2, F6: every minute of the case.
    const left = pack.manifest.clock.duration_ms;
    const first = clips[0]?.t_start ?? 0;
    const counts = { fresh: 0, old: 0, none: 0 };
    const probes = new Set();
    for (let t = 0; t <= left; t += 60000) probes.add(t);
    for (const clip of clips) { probes.add(clip.t_start + Math.round((clip.t_end - clip.t_start) / 2)); probes.add(clip.t_end + 20000); probes.add(clip.t_end + 70000); }
    for (const target of [...probes].sort((a, b) => a - b)) {
      await seekMs(pg, target);
      const t = await cursorOf(pg);
      const film = await readFilm(pg);
      const where = `V ${id} at ${clockOf(pack, t, true)}`;
      const after = /After theatre/.test(await pg.locator('[data-z1="stage"]').innerText());
      if (after) { if (film) fail(where, "F6 the panel is drawn after theatre"); continue; }
      if (!film) { fail(where, "F1 no panel in theatre"); continue; }
      if (film.camera !== pack.video.label) fail(where, `F1 the camera reads "${film.camera}", the pack says "${pack.video.label}"`);
      const inside = proxy ? { t_start: 0, t_end: left } : clips.find((clip) => t >= clip.t_start && t < clip.t_end);
      const before = clips.filter((clip) => clip.t_end <= t).at(-1);
      counts[inside ? "fresh" : before ? "old" : "none"] += 1;
      if (inside) {
        if (film.state !== "fresh" || !film.hasPicture || film.dim) fail(where, `F1 inside a clip the panel is "${film.state}"${film.dim ? " and dimmed" : ""}`);
        if (film.time !== clockOf(pack, t, true)) fail(where, `F1 the picture time reads "${film.time}", the cursor is at ${clockOf(pack, t, true)}`);
        if ((film.title ?? null) !== phaseAt(t)) fail(where, `F1 the title reads "${film.title}", the phase is "${phaseAt(t)}"`);
        if ((film.caption ?? null) !== captionAt(t)) fail(where, `F1 the caption reads "${film.caption}", the cue is "${captionAt(t)}"`);
      } else if (before) {
        const at = before.t_end - 500;
        const age = t - at;
        const mins = Math.floor(age / 60000);
        const ago = age < 60000 ? `${Math.max(1, Math.floor(age / 1000))} s ago` : mins >= 60 ? `${Math.floor(mins / 60)} h${mins % 60 ? ` ${mins % 60} min` : ""} ago` : `${mins} min ago`;
        if (film.state !== "old" || !film.hasPicture || !film.dim) fail(where, `F2 outside a clip after film the panel is "${film.state}"${film.dim ? "" : " and not dimmed"}`);
        if (film.time !== `Picture from ${clockOf(pack, at, false)} · ${ago}`) fail(where, `F2 the line reads "${film.time}", it must read "Picture from ${clockOf(pack, at, false)} · ${ago}"`);
        if (film.caption) fail(where, "F2 a caption stands under an old picture");
        if (at > t) fail(where, "F2 a picture from after the cursor");
      } else {
        if (film.state !== "none" || film.hasPicture || film.time || film.title || film.caption) fail(where, `F2 before the first film the panel shows more than the camera name: ${JSON.stringify(film)}`);
        if (t >= first) fail(where, "F2 test error: a time at or after the first clip counted as before it");
      }
      // The old picture is plainly dimmed (grey, dark) with its age on the picture; the current one has no filter and no age.
      if (inside && (film.filter !== "none" || film.age)) fail(where, `F2 a current picture has a filter "${film.filter}" or an age "${film.age}"`);
      if (!inside && before) {
        const m = /grayscale\(1\) brightness\(0?\.([0-9]+)\)/.exec(film.filter ?? "");
        if (!m || Number(`0.${m[1]}`) > 0.5) fail(where, `F2 the old picture is not plainly dimmed: filter "${film.filter}"`);
        if (!/^\d+ s ago$|^\d+ min ago$|^\d+ h( \d+ min)? ago$/.test(film.age ?? "")) fail(where, `F2 the age is not on the old picture: "${film.age}"`);
      }
      // Around this time: a film phase shows once, at the minute it starts, as its title; no caption sentence; no two film lines for one minute.
      {
        const lines = await pg.evaluate(() => [...document.querySelectorAll('[data-zone="around"] [data-around]')].map((el) => ({ kind: el.getAttribute("data-around"), at: el.children[0]?.textContent?.trim() ?? "", text: el.children[1]?.textContent?.trim() ?? "" })));
        const labels = new Map(pack.phases.map((p) => [p.label.trim().toLowerCase(), p]));
        const filmShown = lines.filter((line) => line.kind !== "alarm" && labels.has(line.text.toLowerCase()));
        const perMinute = new Map();
        for (const line of filmShown) {
          perMinute.set(line.at, (perMinute.get(line.at) ?? 0) + 1);
          const phase = labels.get(line.text.toLowerCase());
          if (line.at !== clockOf(pack, phase.t_start, false)) fail(where, `F5 the film phase "${line.text}" is listed at ${line.at}, it starts at ${clockOf(pack, phase.t_start, false)}`);
        }
        for (const [at, n] of perMinute) if (n > 1) fail(where, `F5 ${n} film lines at ${at} in Around this time`);
        const cues = new Set((pack.captions?.cues ?? []).map((cue) => cue.text.trim().toLowerCase()));
        const starts = pack.phases.map((phase) => phase.t_start);
        for (const sentence of pack.timeline.filter((item) => starts.some((start) => Math.abs(start - item.t_start) <= 1000))) {
          if (lines.some((line) => line.kind === "speech" && line.text.toLowerCase() === sentence.text.trim().toLowerCase())) fail(where, `F5 the film sentence of a phase is listed in Around this time: "${sentence.text.slice(0, 50)}"`);
        }
        for (const line of lines) if (line.kind !== "alarm" && cues.has(line.text.toLowerCase())) fail(where, `F5 a caption sentence is listed in Around this time: "${line.text.slice(0, 50)}"`);
      }
      // Before the first film: two lines say so and give the clock time of the first clip; with a picture on show the lines are absent.
      if (!inside && !before) { const want = `No picture yet First picture at ${clockOf(pack, first, false)}`; if (film.empty !== want) fail(where, `F2 before the first film the panel reads "${film.empty}", it must read "${want}"`); }
      else if (film.empty) fail(where, `F2 a picture is on show and the panel says "${film.empty}"`);
      const shownClip = inside ?? before;
      if (shownClip && !proxy && !film.src?.endsWith(shownClip.url.split("/").pop())) fail(where, `F1 the picture is ${film.src}, the clip is ${shownClip.url}`);
      if (film.hasPicture && (film.pw < 250 || film.ph < 100)) fail(where, `F1 the picture is ${Math.round(film.pw)} x ${Math.round(film.ph)} px, 250 x 100 is the least`);
    }
    if (!proxy && (!counts.fresh || !counts.old)) fail(`V ${id}`, `the walk met ${JSON.stringify(counts)}: it must meet fresh and old pictures`);
    console.log(`V ${id}: ${probes.size} cursor times, ${JSON.stringify(counts)} (fresh, old, none)`);

    // F1: inside a clip the video stands at the cursor (within 1 s) and the picture is the file of that clip.
    if (filmBrowser) {
      for (const clip of clips) {
        await seekMs(pg, clip.t_start + Math.round((clip.t_end - clip.t_start) / 2));
        const t = await cursorOf(pg);
        const here = clips.find((item) => t >= item.t_start && t < item.t_end);
        if (!here) { fail(`V ${id}`, `a press at the middle of a clip put the cursor outside every clip (${clockOf(pack, t, true)})`); continue; }
        let film = null;
        for (let i = 0; i < 80; i += 1) { film = await readFilm(pg); if (film?.vt !== null && film?.ready >= 2 && !film.seeking && Math.abs(film.vt - (t - here.t_start) / 1000) <= 1) break; await pg.waitForTimeout(250); }
        const want = (t - here.t_start) / 1000;
        if (!film || film.vt === null || Math.abs(film.vt - want) > 1) fail(`V ${id} ${clockOf(pack, t, true)}`, `F1 the video stands at ${film?.vt?.toFixed(1)} s, the cursor is at ${want.toFixed(1)} s of the clip`);
        if (film && !film.src?.endsWith(here.url.split("/").pop())) fail(`V ${id} ${clockOf(pack, t, true)}`, `F1 the picture is ${film.src}, the clip is ${here.url}`);
      }
      // F3: the panel play button moves the cursor one second per second, sound off.
      const clip = clips[Math.min(1, clips.length - 1)];
      await seekMs(pg, clip.t_start + Math.round((clip.t_end - clip.t_start) * 0.3));
      const start = await cursorOf(pg);
      for (let i = 0; i < 40; i += 1) { const film = await readFilm(pg); if (film && film.ready >= 2 && !film.seeking) break; await pg.waitForTimeout(250); }
      await pg.locator("[data-film-play]").click();
      await pg.waitForTimeout(600);
      const c1 = await cursorOf(pg); const w1 = Date.now();
      await pg.waitForTimeout(3000);
      const c2 = await cursorOf(pg); const w2 = Date.now();
      const rate = (c2 - c1) / (w2 - w1);
      if (rate < 0.85 || rate > 1.15) fail(`V ${id}`, `F3 the cursor moved ${((c2 - c1) / 1000).toFixed(2)} s in ${((w2 - w1) / 1000).toFixed(2)} s (rate ${rate.toFixed(2)})`);
      const playing = await readFilm(pg);
      if (!playing?.muted) fail(`V ${id}`, "F3 the film plays with sound");
      if (playing?.pressed !== "true") fail(`V ${id}`, "F3 the play button does not read as pressed while the film plays");
      if (c1 < start) fail(`V ${id}`, "F3 the cursor moved back when the film started");
      await pg.locator("[data-film-play]").click();
      await pg.waitForTimeout(500);
      const p1 = await cursorOf(pg); await pg.waitForTimeout(1200); const p2 = await cursorOf(pg);
      if (p2 !== p1) fail(`V ${id}`, "F3 the cursor still moves after the film was paused");
      // The Play 60x control keeps moving the cursor, and the panel follows by frames.
      await pg.locator("[data-play]").click();
      await pg.waitForTimeout(900);
      const s1 = await cursorOf(pg);
      await pg.waitForTimeout(900);
      const s2 = await cursorOf(pg);
      await pg.locator("[data-play]").click();
      if (s2 - s1 < 30000) fail(`V ${id}`, `F3 Play 60x moved the cursor ${((s2 - s1) / 1000).toFixed(1)} s in 0.9 s`);
      // The film stops at the end of the clip: start in the last third of the shortest clip and wait.
      const shortest = clips.slice().sort((a, b) => (a.t_end - a.t_start) - (b.t_end - b.t_start))[0];
      let placed = false;
      for (const share of [0.85, 0.8, 0.75, 0.7]) {
        await seekMs(pg, shortest.t_start + Math.round((shortest.t_end - shortest.t_start) * share));
        const t = await cursorOf(pg);
        if (t >= shortest.t_start && t < shortest.t_end && shortest.t_end - t < 25000) { placed = true; break; }
      }
      if (placed) {
        await pg.locator("[data-film-play]").click();
        let ended = false;
        for (let i = 0; i < 70 && !ended; i += 1) { await pg.waitForTimeout(500); ended = (await readFilm(pg))?.pressed === "false"; }
        const t = await cursorOf(pg);
        if (!ended) fail(`V ${id}`, "F3 the film did not stop at the end of the clip");
        else if (t < shortest.t_end - 2500 || t >= shortest.t_end) fail(`V ${id}`, `F3 the film stopped at ${((t - shortest.t_start) / 1000).toFixed(1)} s of a clip of ${((shortest.t_end - shortest.t_start) / 1000).toFixed(1)} s`);
        await pg.waitForTimeout(1200);
        if ((await cursorOf(pg)) !== t) fail(`V ${id}`, "F3 the cursor moved on after the end of the clip");
      } else fail(`V ${id}`, "F3 test error: could not place the cursor in the last seconds of a clip");
    }
    // F4: a press on a bar moves the cursor (no player opens); a press on the picture opens the large film at that time.
    {
      const clip = clips[Math.min(2, clips.length - 1)];
      await seekMs(pg, 0);
      const bars = pg.locator("[data-film-bar]");
      const n = await bars.count();
      let moved = 0;
      for (let i = 0; i < n; i += 1) {
        await seekMs(pg, 0);
        const bar = bars.nth(i);
        const box = await bar.boundingBox();
        const plot = await pg.locator("[data-plot]").evaluate((el) => ({ from: Number(el.getAttribute("data-view-from")), to: Number(el.getAttribute("data-view-to")), left: el.getBoundingClientRect().left, width: el.getBoundingClientRect().width }));
        if (!box) continue;
        await pg.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await settle(pg);
        const t = await cursorOf(pg);
        const wantT = plot.from + ((box.x + box.width / 2 - plot.left) / plot.width) * (plot.to - plot.from);
        if (Math.abs(t - wantT) > 2 * (plot.to - plot.from) / plot.width + 1000) fail(`V ${id}`, `F4 a press on bar ${i + 1} put the cursor ${((t - wantT) / 1000).toFixed(1)} s from the press`);
        else moved += 1;
        if ((await pg.locator("[data-film-panel]").count()) > 0) fail(`V ${id}`, "F4 a press on a bar opened the large film player");
      }
      if (!moved) fail(`V ${id}`, "F4 no bar press could be checked");
      await seekMs(pg, clip.t_start + Math.round((clip.t_end - clip.t_start) / 2));
      if ((await pg.locator("[data-film-panel]").count()) > 0) fail(`V ${id}`, "F4 the large player was open before the press");
      await pg.locator("[data-film-picture]").click();
      await pg.waitForTimeout(800);
      if ((await pg.locator("[data-film-panel]").count()) === 0) fail(`V ${id}`, "F4 a press on the picture did not open the large film player");
      await pg.reload({ waitUntil: "networkidle" });
      await openCase(pg, id);
    }
    // F6: after theatre the panel is not drawn.
    if (await pg.locator('[data-jump="handover"]').count()) {
      await chip(pg, "handover");
      const stage = await pg.locator('[data-z1="stage"]').innerText();
      const drawn = await pg.locator("[data-film-card]").count();
      if (/After theatre/.test(stage) && drawn) fail(`V ${id}`, "F6 the panel is drawn on the ward");
      console.log(`V ${id}: handover chip, stage "${/After theatre/.test(stage) ? "after theatre" : "in theatre"}", panel ${drawn ? "drawn" : "not drawn"}`);
    }
    await pg.context().close();
  }
  // F5: a pack with no film has no panel, no row wrapper and no box.
  {
    const context = await browser.newContext({ viewport: { width: 1204, height: 760 } });
    const pg = await context.newPage();
    pg.on("pageerror", (e) => perrors.push(String(e)));
    await pg.goto(url, { waitUntil: "networkidle" });
    for (const id of OTHERS) {
      await openCase(pg, id);
      const pack = await packOf(pg, url, id);
      const left = pack.manifest.clock.duration_ms;
      for (const share of [0.1, 0.5, 0.9]) {
        await seekMs(pg, Math.round(left * share));
        if ((await pg.locator("[data-film-card], [data-timeline-row], [data-film-frame]").count()) > 0) fail(`V ${id}`, "F5 a pack with no film shows a film panel, a row wrapper or a film frame");
      }
    }
    await context.close();
  }
  await filmBrowser?.close();
}

if (perrors.length) failures.push(`page errors: ${perrors.slice(0, 3).join(" | ")}`);
await browser.close();
console.log(`drag step median (ms): ${JSON.stringify(dragSteps)}`);
if (failures.length) { console.error(failures.join("\n")); console.error(`${failures.length} failures`); stopAll(); process.exit(1); }
console.log(`handover check passed on the mounted viewer. Parts run: ${[...RUN].join(" ")} (W old walk at 4 moments, M every 5th minute against the file, E every minute of six cases, B drag keys chips play, Z zones gutter fold, I interventions, R R63, S model summary). ${SIX.length} cases.`);
stopAll();
process.exit(0);
