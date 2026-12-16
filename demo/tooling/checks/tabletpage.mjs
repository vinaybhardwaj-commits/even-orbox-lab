import { chromium } from "playwright-core";
const [chrome, base] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: chrome });
const out = {};
for (const [n, vp] of [["800x1280", { width: 800, height: 1280 }], ["600x960", { width: 600, height: 960 }]]) {
  const p = await b.newPage({ viewport: vp }); const errs = []; p.on("pageerror", (e) => errs.push(String(e).slice(0, 140)));
  await p.goto(`${base}/tablet?ot=OT3`, { waitUntil: "load", timeout: 60000 }); await p.waitForTimeout(4000);
  const txt = await p.evaluate(() => document.body.innerText);
  out[n] = { noActive: /No active case/.test(txt), hasDrugs: /Drug/i.test(txt), scrollW: await p.evaluate(() => document.documentElement.scrollWidth), scrollH: await p.evaluate(() => document.documentElement.scrollHeight), vh: vp.height, errs, head: txt.split("\n").filter(Boolean).slice(0, 6).map((s) => s.slice(0, 40)) };
  await p.close();
}
console.log(JSON.stringify(out)); await b.close();
