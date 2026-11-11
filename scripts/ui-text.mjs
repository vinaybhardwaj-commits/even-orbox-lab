// Shared by capture and check scripts: text of the three role views of the lap case,
// with the player, header and banner removed (those changed on purpose).
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";

export async function launch() {
  const require = createRequire(join(homedir(), ".cache/eta-browser-check/") );
  const { chromium } = require("playwright");
  const exe = process.env.CHROMIUM ?? `${homedir()}/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome`;
  return chromium.launch({ executablePath: exe });
}

export async function lapRoleText(page, url) {
  const out = {};
  await page.goto(url, { waitUntil: "networkidle" });
  for (const role of ["Surgeon", "PACU", "Night"]) {
    await page.getByRole("button", { name: role, exact: true }).click();
    await page.waitForTimeout(400);
    out[role] = await page.evaluate(() => {
      const main = document.querySelector("main").cloneNode(true);
      main.querySelectorAll("header, section.shadow-2xl, main > div:first-of-type").forEach((n) => n.remove());
      return main.innerText.split("\n").map((s) => s.trim()).filter(Boolean);
    });
  }
  return out;
}
