// Full-film check. Usage: node fullfilm-check.mjs <chrome> <base> <outdir>
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "node:fs";
const [chrome, base, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const CASE = "open-maxfac-hyled";
const FILM_AT = 10641000, FILM_CLOCK = 20 * 3600 + 54 * 60 + 50; // the tape starts at 20:54:50 (brief)
const clockOf = (rel) => { const s = Math.round(rel / 1000) + FILM_CLOCK - FILM_AT / 1000; return [Math.floor(s / 3600) % 24, Math.floor(s / 60) % 60, s % 60].map((n) => String(n).padStart(2, "0")).join(":"); };
const relOf = (hms) => { const [h, m, s] = hms.split(":").map(Number); return (h * 3600 + m * 60 + s - FILM_CLOCK) * 1000 + FILM_AT; };
const b = await chromium.launch({ executablePath: chrome, args: ["--autoplay-policy=no-user-gesture-required"] });
const res = { base, at: new Date().toISOString(), handover: [], history: [], net: [], errors: [] };
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
p.on("pageerror", (e) => res.errors.push(String(e).slice(0, 200)));
p.on("request", (r) => { if (r.url().includes("/media/field/full.mp4")) res.net.push({ range: r.headers()["range"] ?? null }); });
const sizes = [];
const cdp = await p.context().newCDPSession(p); await cdp.send("Network.enable");
const reqUrl = new Map(); let received = 0;
cdp.on("Network.requestWillBeSent", (e) => reqUrl.set(e.requestId, e.request.url));
cdp.on("Network.dataReceived", (e) => { if ((reqUrl.get(e.requestId) ?? "").includes("/media/field/full.mp4")) received += e.dataLength; });
p.on("response", (r) => { if (r.url().includes("/media/field/full.mp4")) sizes.push({ status: r.status(), range: r.headers()["content-range"] ?? null, len: r.headers()["content-length"] ?? null }); });
await p.goto(`${base}/?case=${CASE}&record=1`, { waitUntil: "load", timeout: 60000 }); await p.waitForTimeout(3000);
const tab = async (name) => { const t = p.getByRole("button", { name, exact: true }).first(); if (await t.count()) { await t.click(); await p.waitForTimeout(2500); } };
await tab("Handover");
const cursorNow = () => p.evaluate(() => Number(document.querySelector("[data-plot]")?.getAttribute("data-cursor")));
async function setCursor(target) {
  for (let i = 0; i < 6; i += 1) {
    const info = await p.evaluate(() => { const el = document.querySelector("[data-plot]"); const r = el.getBoundingClientRect(); return { l: r.left, w: r.width, y: r.top + r.height * 0.5, from: Number(el.dataset.viewFrom), to: Number(el.dataset.viewTo), cur: Number(el.dataset.cursor) }; });
    if (Math.abs(info.cur - target) <= 1500) return info.cur;
    const x = info.l + ((target - info.from) / (info.to - info.from)) * info.w;
    await p.mouse.click(Math.min(info.l + info.w - 1, Math.max(info.l + 1, x)), info.y);
    await p.waitForTimeout(400);
  }
  return cursorNow();
}
async function shoot(name, cursor) {
  await p.waitForTimeout(2500);
  const s = await p.evaluate(() => {
    const v = document.querySelector("[data-film-image] video");
    return { time: document.querySelector("[data-film-time]")?.textContent ?? null, starts: document.querySelector("[data-film-starts]")?.textContent ?? null, state: document.querySelector("[data-film-card]")?.getAttribute("data-film-state"), ct: v ? v.currentTime : null, ready: v ? v.readyState : null, hasMask: document.querySelectorAll("[data-film-mask]").length };
  });
  const img = p.locator("[data-film-image]").first();
  const path = `${out}/${name}.png`;
  if (await img.count()) await img.screenshot({ path }); else await p.locator("[data-film-card]").first().screenshot({ path });
  // The mask patch: its box, so the checker can read its pixels with and without the patch.
  const box = await p.locator("[data-film-mask]").first().boundingBox().catch(() => null);
  if (box) { await p.screenshot({ path: `${out}/${name}-maskregion.png`, clip: box }); await p.evaluate(() => document.querySelectorAll("[data-film-mask]").forEach((e) => (e.style.display = "none"))); await p.screenshot({ path: `${out}/${name}-nomask.png`, clip: box }); await p.evaluate(() => document.querySelectorAll("[data-film-mask]").forEach((e) => (e.style.display = ""))); }
  await p.screenshot({ path: `${out}/${name}-page.png` });
  return { s, path, box };
}
for (const hms of ["21:00:00", "21:15:00", "21:28:00", "19:00:00"]) {
  const target = relOf(hms); const cur = await setCursor(target);
  const { s, path, box } = await shoot(`handover-${hms.replace(/:/g, "")}`, cur);
  res.handover.push({ want: hms, cursor: cur, cursorClock: clockOf(cur), expectedSeconds: (cur - FILM_AT) / 1000, ...s, path, maskBox: box });
}
await p.getByRole("button", { name: "Hide", exact: true }).count();
res.handoverNet = { requests: res.net.length, withRange: res.net.filter((n) => n.range).length, sizes };
// Jump chip + play 60x keep film in step; film play moves the cursor.
await setCursor(relOf("21:10:00")); await p.waitForTimeout(1500);
const before = await cursorNow();
await p.locator("[data-film-play]").click(); await p.waitForTimeout(4000);
const after = await cursorNow(); await p.locator("[data-film-play]").click();
res.filmPlay = { before, after, advancedMs: after - before };
// Case history
await tab("Case history");
const hp = await p.evaluate(() => ({ video: !!document.querySelector("[data-case-film] video"), marks: document.querySelectorAll("[data-case-film] [data-film-highlight]").length, segs: document.querySelectorAll("[data-case-film] [data-film-segment]").length }));
res.history.push(hp);
await p.screenshot({ path: `${out}/history.png` });
for (const frac of [0.2, 0.5, 0.9]) {
  const bar = p.locator("[data-case-film] [data-film-bar]").first(); const bb = await bar.boundingBox();
  await p.mouse.click(bb.x + bb.width * frac, bb.y + bb.height / 2); await p.waitForTimeout(2500);
  const s = await p.evaluate(() => { const v = document.querySelector("[data-case-film] video"); return { clock: document.querySelector("[data-film-clock]")?.textContent, ct: v?.currentTime ?? null, ready: v?.readyState ?? null }; });
  res.history.push({ frac, ...s, expectedSeconds: frac * 2057.267 }); await p.screenshot({ path: `${out}/history-${Math.round(frac * 100)}.png` });
}
res.net = { bytesReceived: received, fileBytes: 661912442, fractionOfFile: received / 661912442, requests: sizes.length, ranged: sizes.filter((s) => s.status === 206).length, full200: sizes.filter((s) => s.status === 200).length, sizes: sizes.length };
await b.close();
writeFileSync(`${out}/out.json`, JSON.stringify(res, null, 1)); console.log(JSON.stringify(res, null, 1));
