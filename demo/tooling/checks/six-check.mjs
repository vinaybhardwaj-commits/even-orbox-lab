// Six-case check (rewritten 2 Dec 2026 after the old scratch copy was removed). Usage: node six-check.mjs <chrome> <base> [outdir]
// For each demo case: open it, read the risk figures from Surgeon note, Handover and Case history, record page errors, compare with the expected set.
import { chromium } from "playwright-core";
import { writeFileSync, mkdirSync } from "node:fs";
const [chrome, base, out] = process.argv.slice(2);
const CASES = {
  cranio: ["ot3-20261111-case2", ["Surgical Apgar Score 4 / 10", "Surgical Apgar Score with ASA 10 / 20", "Surgical Apgar Score, time-adjusted 3 / 10", "unplanned ICU admission 47.4 %"]],
  blend: ["open-maxfac-hyled", ["Surgical Apgar Score 4 / 10", "Surgical Apgar Score with ASA 10 / 20", "Surgical Apgar Score, time-adjusted 3 / 10", "unplanned ICU admission 40.5 %"]],
  knee: ["x7TDbyB4H9FOgRwUZDWl", ["Surgical Apgar Score 7 / 10", "Surgical Apgar Score with ASA 15 / 20", "Surgical Apgar Score, time-adjusted 5 / 10", "unplanned ICU admission 1.2 %"]],
  fess: ["ot3-20261111-case1", ["aged 10", "Adult scores not applied"]],
  lap: ["sim-lap-chole", ["Surgical Apgar Score 8 / 10", "Surgical Apgar Score with ASA 16 / 20", "unplanned ICU admission 4.0 %"]],
  tracka: ["track-a", []],
};
const FIG = /Surgical Apgar Score(?: with ASA|, time-adjusted)? \d+(?:–\d+)? \/ (?:10|20)|unplanned ICU admission(?: is)? \d+(?:\.\d+)? %|aged \d+|Adult scores not applied/g;
const b = await chromium.launch({ executablePath: chrome });
const res = {}; let ok = true;
for (const [name, [id, want]] of Object.entries(CASES)) {
  const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
  const errs = []; p.on("pageerror", (e) => errs.push(String(e).slice(0, 160)));
  const figs = new Set(); const tabs = {};
  try {
    await p.goto(`${base}/?case=${id}`, { waitUntil: "load", timeout: 60000 }); await p.waitForTimeout(3000);
    for (const tab of ["Surgeon note", "Handover", "Case history"]) {
      const t = p.getByRole("button", { name: tab, exact: true }).first();
      if (await t.count()) { await t.click(); await p.waitForTimeout(2500); }
      const txt = await p.evaluate(() => document.body.innerText);
      tabs[tab] = txt.length;
      for (const m of txt.matchAll(FIG)) figs.add(m[0].replace("admission is", "admission"));
    }
  } catch (e) { errs.push("load: " + String(e).slice(0, 160)); }
  const got = [...figs].sort(); const exp = [...want].sort();
  const pass = JSON.stringify(got) === JSON.stringify(exp) && errs.length === 0 && Object.values(tabs).every((n) => n > 500);
  if (!pass) ok = false;
  res[name] = { pass, figs: got, expected: exp, tabs, errs };
  await p.close();
}
await b.close();
const report = JSON.stringify({ base, at: new Date().toISOString(), ok, res }, null, 1);
if (out) { mkdirSync(out, { recursive: true }); writeFileSync(`${out}/out.json`, report); }
console.log(report); process.exit(ok ? 0 : 1);
