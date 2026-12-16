import { chromium } from "playwright-core";
const [chrome, base, out] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: chrome });
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
await p.goto(`${base}/?case=sim-lap-chole`, { waitUntil: "load" }); await p.waitForTimeout(2500);
for (const [name, tab] of [["handover", "Handover"], ["history", "Case history"]]) {
  await p.getByRole("button", { name: tab, exact: true }).first().click(); await p.waitForTimeout(3000);
  await p.screenshot({ path: `${out}-${name}.png` });
}
const info = await p.evaluate(() => ({ bars: document.querySelectorAll("[data-film-bar]").length, hl: document.querySelectorAll("[data-film-highlight]").length }));
console.log(JSON.stringify(info)); await b.close();
