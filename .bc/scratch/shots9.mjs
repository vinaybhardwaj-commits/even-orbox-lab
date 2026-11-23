import { chromium } from "/home/eta/wt/demo-film-debug/.bc/scratch/node_modules/playwright/index.mjs";
const b = await chromium.launch({ executablePath: process.argv[2], args: ["--no-sandbox"] });
const ids = ["ot3-20261111-case2","open-maxfac-hyled","x7TDbyB4H9FOgRwUZDWl","sim-lap-chole","ot3-20261111-case1","track-a"];
for (const w of [1440, 1180]) for (const id of ids) {
  const ctx = await b.newContext({ viewport: { width: w, height: 900 } });
  const p = await ctx.newPage();
  const errs = []; p.on("pageerror", (e) => errs.push(String(e).slice(0, 160))); p.on("console", (m) => { if (m.type() === "error") errs.push(m.text().slice(0, 160)); });
  await p.goto(`http://127.0.0.1:43144/?case=${id}`, { waitUntil: "networkidle" });
  await p.getByRole("button", { name: "Surgeon note", exact: true }).first().click();
  await p.waitForSelector("[data-working-note]", { timeout: 15000 }).catch(() => {});
  await p.waitForTimeout(1500);
  const info = await p.evaluate(() => {
    const first = document.querySelector("[data-working-note] [data-note-section]");
    const r = first?.getBoundingClientRect();
    const wn = document.querySelector("[data-working-note]")?.getBoundingClientRect();
    const film = document.querySelector("[data-film-panel]")?.getBoundingClientRect();
    return { sections: document.querySelectorAll("[data-working-note] [data-note-section]").length, firstTop: r ? Math.round(r.top) : null, firstBottom: r ? Math.round(r.bottom) : null, noteW: wn ? Math.round(wn.width) : null, filmW: film ? Math.round(film.width) : null, state: document.querySelector("[data-note-state-line]")?.textContent, blocked: document.querySelector("[data-sign-blocked]")?.textContent, sw: document.documentElement.scrollWidth };
  });
  await p.screenshot({ path: `.bc/scratch/shots3/p2-surgeon-${id}-${w}.png` });
  console.log(w, id, JSON.stringify(info), errs.length ? "ERR " + errs.join(" | ") : "no console errors");
  await ctx.close();
}
await b.close();
