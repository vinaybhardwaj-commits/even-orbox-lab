// Shared by capture and check scripts: text of the three role views of the lap case,
// with the player, and header removed (those changed on purpose).
import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";

export async function launch() {
  const require = createRequire(join(homedir(), ".cache/eta-browser-check/") );
  const { chromium } = require("playwright");
  const exe = process.env.CHROMIUM ?? `${homedir()}/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome`;
  return chromium.launch({ executablePath: exe });
}

/** A Chrome that plays H.264 (Chrome for Testing in ~/.cache/cft, or CHROME_PATH), or null. */
export function codecChrome() {
  if (process.env.CHROME_PATH) return existsSync(process.env.CHROME_PATH) ? process.env.CHROME_PATH : null;
  const root = join(homedir(), ".cache/cft/chrome");
  if (!existsSync(root)) return null;
  for (const dir of readdirSync(root).sort().reverse()) {
    const exe = join(root, dir, "chrome-linux64/chrome");
    if (existsSync(exe)) return exe;
  }
  return null;
}

export async function launchCodec(exe) {
  const require = createRequire(join(homedir(), ".cache/eta-browser-check/"));
  const { chromium } = require("playwright");
  return chromium.launch({ executablePath: exe, headless: true });
}
