#!/usr/bin/env node
// Screenshots: cases x Surgeon/PACU/Night x 1440/390, from a production build (npm run build first).
// Usage: PORT=43895 HOST=100.86.4.104 ORBOX_PRIVATE_CASES_DIR=<dir> SHOT_CASES=id1,id2 node scripts/shots.mjs <outDir>
// SHOT_CASES is a comma list of case ids; default: every pack in the private folder, in the order the viewer lists them.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { launch } from "./ui-text.mjs";

const out = resolve(process.argv[2] ?? ".bc/shots-ui-vent");
mkdirSync(out, { recursive: true });
const port = Number(process.env.PORT ?? 43895);
const host = process.env.HOST ?? "localhost";
const url = `http://${host}:${port}`;
const base = process.env.ORBOX_PRIVATE_CASES_DIR ?? join(homedir(), "eta-data/orbox-private-cases");
const priv = mkdtempSync(join(tmpdir(), "orbox-shots-"));
for (const name of existsSync(base) ? readdirSync(base) : []) symlinkSync(join(base, name), join(priv, name));
const server = spawn("npx", ["next", "start", "-p", String(port), "-H", host], { cwd: process.cwd(), env: { ...process.env, ORBOX_PRIVATE_CASES_DIR: priv }, stdio: "ignore", detached: true });
const stop = () => { try { process.kill(-server.pid); } catch {} rmSync(priv, { recursive: true, force: true }); };
const errors = [];
try {
  for (let i = 0; i < 60; i += 1) { try { if ((await fetch(url)).ok) break; } catch {} await new Promise((r) => setTimeout(r, 500)); }
  const browser = await launch();
  const listPage = await (await browser.newContext()).newPage();
  await listPage.goto(url, { waitUntil: "networkidle" });
  const listed = await listPage.locator("#case-select option").evaluateAll((els) => els.map((el) => el.value));
  const privateIds = existsSync(priv) ? readdirSync(priv) : [];
  const cases = process.env.SHOT_CASES ? process.env.SHOT_CASES.split(",") : listed.filter((id) => privateIds.includes(id));
  for (const width of [1440, 390]) {
    const page = await (await browser.newContext({ viewport: { width, height: width === 1440 ? 900 : 844 } })).newPage();
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    page.on("pageerror", (e) => errors.push(String(e)));
    for (const id of cases) {
      await page.goto(url, { waitUntil: "networkidle" });
      if (id !== listed[0]) await page.selectOption("#case-select", id);
      await page.waitForTimeout(700);
      for (const role of ["Surgeon", "PACU", "Night"]) {
        await page.getByRole("button", { name: role, exact: true }).click();
        await page.waitForTimeout(500);
        await page.screenshot({ path: join(out, `${id}-${role.toLowerCase()}-${width}.png`), fullPage: true });
      }
    }
  }
  await browser.close();
} finally { stop(); }
console.log(`${readdirSync(out).filter((n) => n.endsWith(".png")).length} screenshots, ${errors.length} console errors`);
process.exit(errors.length ? 1 : 0);
