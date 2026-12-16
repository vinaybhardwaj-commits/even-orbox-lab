import { readFile } from "node:fs/promises";
import { join } from "node:path";

// Which OTs have a tablet: { "OT3": "tab1" }. A small app setting: the env ORBOX_TABLETS (JSON), else tablet-devices.json in the state dir
// (ORBOX_NOTE_STORE_DIR), else the default. A damaged setting reads as the default, so the route never fails on it.

export const DEFAULT_TABLETS: Record<string, string> = { OT3: "tab1" };
const otOk = (ot: string) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,15}$/.test(ot);
const deviceOk = (device: unknown): device is string => typeof device === "string" && /^[A-Za-z0-9-]{1,16}$/.test(device);

function clean(value: unknown): Record<string, string> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out: Record<string, string> = {};
  for (const [ot, device] of Object.entries(value)) if (otOk(ot) && deviceOk(device)) out[ot.toUpperCase()] = device;
  return Object.keys(out).length ? out : null;
}

export async function tabletDevices(): Promise<Record<string, string>> {
  const fromEnv = process.env.ORBOX_TABLETS?.trim();
  if (fromEnv) { try { const parsed = clean(JSON.parse(fromEnv)); if (parsed) return parsed; } catch { /* use the next source */ } }
  const root = process.env.ORBOX_NOTE_STORE_DIR?.trim();
  if (root) { try { const parsed = clean(JSON.parse(await readFile(join(root, "tablet-devices.json"), "utf8"))); if (parsed) return parsed; } catch { /* use the default */ } }
  return DEFAULT_TABLETS;
}
