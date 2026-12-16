#!/usr/bin/env node
// Screenshots of the three surfaces (Surgeon note, Handover, Case history) for each case at 1180x820, from a running viewer.
// Usage: SHOT_URL=http://localhost:43977 node scripts/shots.mjs <outDir>
// Env: SHOT_CASES=id1,id2 (default: every case in the picker), STOPS_CASE=<id> (the case whose Handover is also shot at the three stops; default: the first with ASA and a planned ICU stay, else none).
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { launch } from "./ui-text.mjs";

const out = resolve(process.argv[2] ?? ".bc/shots");
mkdirSync(out, { recursive: true });
const url = process.env.SHOT_URL ?? "http://localhost:43977";
const browser = await launch();
const page = await (await browser.newContext({ viewport: { width: 1180, height: 820 } })).newPage();
const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(url, { waitUntil: "networkidle" });
const listed = await page.locator("#case-select option").evaluateAll((els) => els.map((el) => el.value));
const cases = process.env.SHOT_CASES ? process.env.SHOT_CASES.split(",") : listed;
const slug = (text) => text.toLowerCase().replace(/\s+/g, "-");
for (const id of cases) {
  await page.goto(url, { waitUntil: "networkidle" });
  if (id !== listed[0]) await page.selectOption("#case-select", id);
  await page.waitForTimeout(800);
  for (const role of ["Surgeon note", "Handover", "Case history"]) {
    await page.getByRole("button", { name: role, exact: true }).click();
    await page.waitForTimeout(role === "Handover" ? 4000 : 2500);
    await page.screenshot({ path: `${out}/${id}-${slug(role)}.png` });
    if (role === "Handover" && id === process.env.STOPS_CASE) {
      for (const stop of ["In theatre", "Case end", "After theatre"]) {
        await page.getByRole("button", { name: stop, exact: true }).click();
        await page.waitForTimeout(4000);
        await page.screenshot({ path: `${out}/${id}-handover-${slug(stop)}.png` });
      }
      await page.getByRole("button", { name: "Case end", exact: true }).click();
    }
  }
}
await browser.close();
console.log(errors.length ? `console errors: ${errors.length}\n${errors.slice(0, 5).join("\n")}` : "no console errors");
