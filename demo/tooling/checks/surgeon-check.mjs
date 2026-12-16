import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
const [chrome, base, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const b = await chromium.launch({ executablePath: chrome, args: ["--autoplay-policy=no-user-gesture-required"] });
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
const errs = []; p.on("pageerror", (e) => errs.push(String(e).slice(0, 200)));
const res = { errors: errs, notes: [] };
for (const [name, id] of [["facial", "open-maxfac-hyled"], ["lap", "sim-lap-chole"]]) {
  await p.goto(`${base}/?case=${id}`, { waitUntil: "load" }); await p.waitForTimeout(2500);
  await p.getByRole("button", { name: "Surgeon note", exact: true }).first().click(); await p.waitForTimeout(3000);
  const info = () => p.evaluate(() => { const v = document.querySelector("[data-player] video"); const cc = document.querySelector('[data-player] button[aria-label*="closed captions"]'); return { scrub: !!document.querySelector("[data-player] [data-film-scrub]"), segs: document.querySelectorAll("[data-player] [data-film-segment]").length, marks: document.querySelectorAll("[data-player] [data-film-highlight]").length, range: !!document.querySelector('[data-player] input[aria-label="Case time"]'), ccPressed: cc?.getAttribute("aria-pressed") ?? null, ccLabel: cc?.getAttribute("aria-label") ?? null, ct: v?.currentTime ?? null, starts: document.querySelector("[data-film-starts]")?.textContent ?? null, clock: document.querySelector("[data-player-clock]")?.textContent ?? null }; });
  res[name] = { initial: await info() };
  await p.screenshot({ path: `${out}/surgeon-${name}.png` });
  if (name === "facial") {
    for (const frac of [0.2, 0.5, 0.9]) {
      const bb = await p.locator("[data-player] [data-film-bar]").first().boundingBox();
      await p.mouse.click(bb.x + bb.width * frac, bb.y + bb.height / 2); await p.waitForTimeout(2500);
      res[name][`scrub${frac}`] = { ...(await info()), expectedSeconds: frac * 2057.267, caption: await p.evaluate(() => document.querySelector("[data-player] [aria-live=off]")?.textContent ?? null) };
      await p.screenshot({ path: `${out}/surgeon-facial-${Math.round(frac * 100)}.png` });
    }
    const m = p.locator("[data-player] [data-film-highlight]").first(); const before = await info(); await m.click(); await p.waitForTimeout(2500); res[name].highlightClick = { before: before.clock, after: (await info()).clock, ct: (await info()).ct };
  }
}
await b.close(); writeFileSync(`${out}/surgeon.json`, JSON.stringify(res, null, 1)); console.log(JSON.stringify(res, null, 1));
