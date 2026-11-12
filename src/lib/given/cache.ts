import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile, chmod } from "node:fs/promises";
import { join } from "node:path";
import { thresholdTag } from "./config";
import { WORDING_VERSION } from "./wording";
import type { GivenCategory, GivenResult } from "./types";

// Results of Jev, one JSON file per case under <ORBOX_NOTE_STORE_DIR>/given-cache/. Only Jev's decisions are kept; a rules fallback is never written, so the next request asks Jev again.

export const cacheKey = (sentence: string, category: GivenCategory) =>
  createHash("sha256").update(`${sentence}\u0000${category}\u0000${WORDING_VERSION}\u0000${thresholdTag()}`).digest("hex");

const dirOf = () => {
  const base = process.env.ORBOX_NOTE_STORE_DIR?.trim();
  return base ? join(base, "given-cache") : null;
};
const fileOf = (dir: string, caseId: string) => join(dir, `${caseId.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80)}.json`);

export type CacheEntry = Pick<GivenResult, "given" | "p" | "ruleYes" | "source" | "count">;

export async function readCache(caseId: string): Promise<Record<string, CacheEntry>> {
  const dir = dirOf();
  if (!dir) return {};
  try {
    const value = JSON.parse(await readFile(fileOf(dir, caseId), "utf8")) as Record<string, CacheEntry>;
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

/** Atomic: written beside the file and renamed over it. The folder is 0700. A write failure is not an error for the page. */
export async function writeCache(caseId: string, entries: Record<string, CacheEntry>): Promise<void> {
  const dir = dirOf();
  if (!dir) return;
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await chmod(dir, 0o700).catch(() => undefined);
    const target = fileOf(dir, caseId);
    const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temp, JSON.stringify(entries), { mode: 0o600 });
    await rename(temp, target);
  } catch (error) {
    console.error("given cache not written:", (error as NodeJS.ErrnoException).code ?? "error");
  }
}
