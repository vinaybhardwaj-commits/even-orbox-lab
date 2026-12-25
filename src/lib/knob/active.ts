import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { changeOf, wasActive } from "./late-rule";

// The active case of each OT: a small JSON file { "<ot>": "<caseId>" } in the bench state dir (ORBOX_NOTE_STORE_DIR; memory when unset).
// The OR Box sets it; a knob is bound to one OT and follows it. No OT in the file means "No active case".

const memory = new Map<string, string>();
/** The history lines when there is no store dir (with one, they are in knob-active-audit.jsonl). */
const memoryHistory: string[] = [];
let queue: Promise<unknown> = Promise.resolve();
const dir = () => process.env.ORBOX_NOTE_STORE_DIR?.trim() || null;
const file = (root: string) => join(root, "knob-active-cases.json");
const auditFile = (root: string) => join(root, "knob-active-audit.jsonl");
/** The OTs that may have an active case (demo level): ORBOX_KNOB_OTS, comma separated; OT1, OT2, OT3 by default. */
export const allowedOts = (): string[] => (process.env.ORBOX_KNOB_OTS?.trim() || "OT1,OT2,OT3").split(",").map((x) => x.trim()).filter(Boolean);
/** The Host header must be on the list: ORBOX_ALLOWED_HOSTS (comma separated; "host" matches any port, "host:port" that port only). Default: localhost, 127.0.0.1, [::1] and the bench tailnet address. Blocks DNS rebinding. */
export const allowedHosts = (): string[] => (process.env.ORBOX_ALLOWED_HOSTS?.trim() || "localhost,127.0.0.1,[::1],100.86.4.104").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
export function hostAllowed(host: string | null): boolean {
  if (!host) return false;
  const h = host.trim().toLowerCase();
  const bare = h.startsWith("[") ? h.slice(0, h.indexOf("]") + 1) : h.split(":")[0]!;
  return allowedHosts().some((entry) => (/:\d+$/.test(entry) ? entry === h : entry === bare));
}
export const otShaped = (ot: unknown): ot is string => typeof ot === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,15}$/.test(ot);

async function load(): Promise<Record<string, string>> {
  const root = dir();
  if (!root) return Object.assign(Object.create(null) as Record<string, string>, Object.fromEntries(memory));
  try {
    const parsed = JSON.parse(await readFile(file(root), "utf8")) as Record<string, unknown>;
    return Object.assign(Object.create(null) as Record<string, string>, Object.fromEntries(Object.entries(parsed).filter(([k, v]) => otShaped(k) && typeof v === "string")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return Object.create(null) as Record<string, string>;
    throw new Error("The active cases could not be read.");
  }
}

export async function activeOf(ot: string): Promise<string | null> { return (await load())[ot] ?? null; }

/** Set (caseId) or clear (null) the active case of an OT. One case is active in one OT only: it is cleared from any other OT. One audit line per change (OT, old case, new case, time; ids only). */
export function setActive(ot: string, caseId: string | null): Promise<void> {
  const run = queue.then(async () => {
    const all = await load();
    const old = all[ot] ?? null;
    const changes: { ot: string; old: string | null; new: string | null }[] = [];
    if (caseId !== null) for (const [other, held] of Object.entries(all)) if (other !== ot && held === caseId) { delete all[other]; changes.push({ ot: other, old: held, new: null }); }
    if (caseId === null) delete all[ot]; else all[ot] = caseId;
    if (old !== caseId) changes.push({ ot, old, new: caseId });
    const audit = changes.map((c) => JSON.stringify({ ev: "active-set", ...c, at: new Date().toISOString() })).join("\n");
    const root = dir();
    if (!root) { memory.clear(); for (const [k, v] of Object.entries(all)) memory.set(k, v); if (audit) for (const line of audit.split("\n")) { console.log(line); memoryHistory.push(line); } return; }
    await mkdir(root, { recursive: true });
    // The history first: madeWhileActive judges late knob entries by it. If the app stops between the two writes, the old case stays active and the history already ends it, so nothing gets
    // into a wrong record. The line starts on a line of its own, also after a write that was cut short.
    if (audit) { for (const line of audit.split("\n")) console.log(line); await appendFile(auditFile(root), `\n${audit}\n`, "utf8"); }
    const tmp = `${file(root)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    await writeFile(tmp, JSON.stringify(all, null, 1), "utf8");
    await rename(tmp, file(root));
  });
  queue = run.catch(() => undefined);
  return run;
}

/** The lines of the history, oldest first; [] when there is no file, null when the file is there and cannot be read. */
async function historyLines(): Promise<string[] | null> {
  const root = dir();
  if (!root) return [...memoryHistory];
  try { return (await readFile(auditFile(root), "utf8")).split("\n").filter((line) => line !== ""); } catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : null; }
}

/** Was `caseId` the active case of `ot` at the press (late-rule.ts)? It waits its turn in the queue of setActive, so it never reads between the two writes of a change. */
export function madeWhileActive(ot: string, caseId: string, earliestMs: number, latestMs: number): Promise<boolean> {
  const run = queue.then(async () => {
    const activeNow = (await activeOf(ot)) === caseId;
    const lines = await historyLines();
    if (lines === null) {
      // The history cannot be read. The case on the table still takes its entries, as with no history. For any other case nobody can tell, so the caller gets an error and tries again.
      if (activeNow) return Number.isFinite(earliestMs) && Number.isFinite(latestMs);
      throw new Error("The history of the active cases could not be read.");
    }
    return wasActive(lines.map(changeOf).filter((step) => step === null || step.ot === ot), caseId, activeNow, earliestMs, latestMs, Date.now());
  });
  queue = run.catch(() => undefined);
  return run;
}
