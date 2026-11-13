#!/usr/bin/env node
// Handover surface check. For each case at t = 30 min, end and after:
//  - no zone shows a time later than "now" (clock text, event marks, change marks), and minutes on the table never pass "now";
//  - no scroll at 1180 x 820 (page and every zone);
//  - the scores at end equal the Handover of the viewer at Case end;
//  - none of the banned words of the COMMON brief, and no placeholder, is on screen.
// Needs a running viewer: HANDOVER_URL=http://localhost:43911 (dev or production build) with ORBOX_PRIVATE_CASES_DIR set to the cases.
// Env: HANDOVER_CASES=id1,id2 (default: all four demo cases), SHOT_DIR=<dir> to save screenshots.
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { launch } from "./ui-text.mjs";

const base = process.env.HANDOVER_URL ?? "http://localhost:43911";
const cases = (process.env.HANDOVER_CASES ?? "open-maxfac-hyled,ot3-20261111-case1,ot3-20261111-case2,x7TDbyB4H9FOgRwUZDWl").split(",");
const shots = process.env.SHOT_DIR ? resolve(process.env.SHOT_DIR) : null;
if (shots) mkdirSync(shots, { recursive: true });
const BANNED = /\b(?:may|might|possibly|consider|appears?|suggests?)\b/i;
const PLACEHOLDER = /not in this (?:pack|record)|none in pack|\bundefined\b|\bnull\b|\bNaN\b|—/i;
const failures = [];
const fail = (where, message) => failures.push(`${where}: ${message}`);

const browser = await launch();
const context = await browser.newContext({ viewport: { width: 1180, height: 820 } });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));

/** Minutes of the day of a case ms, in the clock the pack writes t0 with. */
const clockMinutes = (t0, ms) => {
  const zone = /([+-])(\d\d):?(\d\d)$/.exec(t0);
  const offset = zone ? (zone[1] === "-" ? -1 : 1) * (Number(zone[2]) * 60 + Number(zone[3])) : 0;
  return Math.floor((Date.parse(t0) + ms) / 60000) + offset;
};

for (const id of cases) {
  const pack = await (await page.request.get(`${base}/api/cases/${id}`)).json();
  const t0 = pack.manifest.clock.t0;
  const left = pack.milestones.find((m) => m.kind === "table_empty")?.t_rel_ms ?? pack.physio.at(-1).t;
  const on = pack.milestones.find((m) => m.kind === "patient_on_table")?.t_rel_ms ?? 0;
  for (const moment of ["30", "end", "after", "after+discharged"]) {
    const t = moment.split("+")[0];
    const closed = moment.endsWith("discharged");
    const where = `${id} t=${moment}`;
    await page.goto(`${base}/dev/handover?case=${id}&t=${t}&discharged=${closed ? 1 : 0}`, { waitUntil: "networkidle" });
    const status = await page.locator("[data-handover]").count();
    if (!status) { fail(where, "surface not on the page"); continue; }
    await page.waitForTimeout(400);
    const now = Number(await page.locator("[data-handover]").getAttribute("data-now"));
    if (shots) await page.screenshot({ path: join(shots, `${id}-${moment.replace("+", "-")}.png`) });

    // 1. nothing later than now
    const data = await page.evaluate(() => ({
      text: document.body.innerText,
      zones: [...document.querySelectorAll("[data-zone]")].map((z) => ({ id: z.getAttribute("data-zone"), text: z.innerText })),
      marks: [...document.querySelectorAll("[data-mark]")].map((el) => Number(el.getAttribute("data-mark"))),
      events: [...document.querySelectorAll("[data-event-mark]")].map((el) => Number(el.getAttribute("data-event-mark"))),
      minutes: document.querySelector("[data-z1=minutes]")?.textContent ?? "",
    }));
    const nowClock = clockMinutes(t0, now);
    const dayStart = clockMinutes(t0, 0);
    for (const zone of data.zones) {
      if (zone.id === "Z2") continue;
      for (const [, hh, mm] of zone.text.matchAll(/\b(\d\d):(\d\d)\b/g)) {
        let m = Number(hh) * 60 + Number(mm);
        while (m < dayStart - 5) m += 1440;
        if (m > nowClock + 1) fail(where, `${zone.id} shows ${hh}:${mm}, later than now`);
      }
    }
    for (const mark of [...data.marks, ...data.events]) if (mark > now) fail(where, `a mark at ${mark} is later than now ${now}`);
    const minutes = Number(/(\d+) min on the table/.exec(data.minutes)?.[1] ?? NaN);
    if (Number.isFinite(minutes) && minutes > Math.round((Math.min(now, left) - on) / 60000) + 1) fail(where, `minutes on the table ${minutes} passes now`);
    if (t === "30" && (data.zones.find((z) => z.id === "Z7")?.text ?? "").match(/Surgical Apgar|SASA|Wanderer/)) fail(where, "a score shows before the case ends");

    // 2. no scroll
    const size = await page.evaluate(() => ({
      page: [document.documentElement.scrollWidth, document.documentElement.scrollHeight, innerWidth, innerHeight],
      clipped: [...document.querySelectorAll("[data-zone]")].flatMap((z) => [z, ...z.querySelectorAll(":scope > div")]).filter((el) => el.scrollHeight > el.clientHeight + 1).map((el) => el.closest("[data-zone]")?.getAttribute("data-zone")),
    }));
    if (size.page[0] > size.page[2] || size.page[1] > size.page[3]) fail(where, `page scrolls ${size.page.join("/")}`);
    if (size.clipped.length) fail(where, `content cut in ${[...new Set(size.clipped)].join(", ")}`);

    // 3. words
    for (const line of data.text.split("\n")) {
      if (BANNED.test(line)) fail(where, `banned word in "${line.slice(0, 60)}"`);
      if (PLACEHOLDER.test(line)) fail(where, `placeholder in "${line.slice(0, 60)}"`);
    }
    if (t === "after") {
      if (!(await page.locator("[data-course] li").count())) fail(where, "course strip empty");
      if (closed && !/discharged at \d\d:\d\d/.test(data.text)) fail(where, "discharge time missing");
      if (closed && (await page.locator("form").count())) fail(where, "a discharged note still takes lines");
      if (!closed && !(await page.locator("form").count())) fail(where, "an open note does not take lines");
    }

    // 4. figures at end equal the Handover of the viewer at Case end (one component, one set of figures)
    if (t === "end") {
      const mine = await page.evaluate(() => {
        const get = (name) => document.querySelector(`[data-risk=${name}]`)?.textContent ?? null;
        return { sas: get("sas"), sasa: get("sasa"), msas: get("msas"), p: document.querySelector("[data-wanderer-p]")?.textContent ?? null, rows: Object.fromEntries([...document.querySelectorAll("[data-z7] [data-row]")].map((el) => [el.getAttribute("data-row"), el.textContent])) };
      });
      const live = await context.newPage();
      await live.goto(base, { waitUntil: "networkidle" });
      await live.selectOption("#case-select", id);
      await live.waitForTimeout(600);
      await live.getByRole("button", { name: "Handover", exact: true }).click();
      await live.getByRole("button", { name: "Case end", exact: true }).click();
      await live.waitForSelector("[data-z7]", { timeout: 15000 });
      await live.waitForTimeout(800);
      const block = await live.evaluate(() => {
        const get = (name) => document.querySelector(`[data-z7] [data-risk=${name}]`)?.textContent ?? null;
        const row = (name) => document.querySelector(`[data-z7] [data-row="${name}"]`)?.textContent ?? null;
        return { sas: get("sas"), sasa: get("sasa"), msas: get("msas"), p: document.querySelector("[data-wanderer-p]")?.textContent ?? null, ebl: row("Blood loss"), map: row("Lowest MAP") ?? row("Lowest cuff MAP"), hr: row("Lowest heart rate") };
      });
      await live.close();
      const digits = (value, pattern) => pattern.exec(value ?? "")?.[0] ?? null;
      const same = (name, a, b) => { if (a !== b) fail(where, `${name}: surface ${JSON.stringify(a)} vs viewer Handover ${JSON.stringify(b)}`); };
      same("SAS", digits(mine.sas, /\d+ \/ 10/), digits(block.sas, /\d+ \/ 10/));
      same("SASA", digits(mine.sasa, /\d+ \/ 20/), digits(block.sasa, /\d+ \/ 20/));
      same("time-adjusted", digits(mine.msas, /\d+ \/ 10/), digits(block.msas, /\d+ \/ 10/));
      same("Wanderer", mine.p, block.p);
      same("blood loss", digits(mine.rows["Blood loss"], /\d+ mL/), digits(block.ebl, /\d+ mL/));
      same("lowest MAP", digits(mine.rows["Lowest MAP"] ?? mine.rows["Lowest cuff MAP"], /[\d.]+ mmHg/), digits(block.map, /[\d.]+ mmHg/));
      same("lowest rate", digits(mine.rows["Lowest heart rate"], /[\d.]+ per minute/), digits(block.hr, /[\d.]+ per minute/));
      if (id.endsWith("case2") && !(await page.locator("[data-trigger=T4]").count())) fail(where, "T4 does not show for blood loss over 1000 mL");
    }
  }
}
await browser.close();
if (errors.length) failures.push(`page errors: ${errors.slice(0, 3).join(" | ")}`);
if (failures.length) { console.error(failures.join("\n")); console.error(`${failures.length} failures`); process.exit(1); }
console.log(`handover check passed: ${cases.length} cases x 3 moments`);
