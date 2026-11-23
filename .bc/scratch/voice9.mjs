import { chromium } from "/home/eta/wt/demo-film-debug/.bc/scratch/node_modules/playwright/index.mjs";
const b = await chromium.launch({ executablePath: process.argv[2], args: ["--no-sandbox", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, permissions: ["microphone"] });
const p = await ctx.newPage(); const errs = []; p.on("pageerror", (e) => errs.push(String(e))); p.on("console", (m) => { if (m.type() === "error") errs.push(m.text().slice(0, 150)); });
await p.goto("http://127.0.0.1:43144/?case=ot3-20261111-case2", { waitUntil: "networkidle" });
await p.getByRole("button", { name: "Surgeon note", exact: true }).first().click();
await p.waitForSelector("[data-talk]");
const secure = await p.evaluate(() => window.isSecureContext);
await p.locator("[data-talk]").click();
let label = ""; for (let i = 0; i < 40; i++) { label = (await p.locator("[data-talk]").textContent()).trim(); if (/Stop listening/.test(label)) break; await p.waitForTimeout(500); }
console.log("secure context:", secure, "| button after Talk:", label, "| insecure notice:", await p.locator("[data-voice-insecure]").count());
await p.screenshot({ path: ".bc/scratch/shots3/p2-voice-listening.png" });
console.log(errs.length ? "ERR " + errs.join(" | ") : "no console errors");
await b.close();
