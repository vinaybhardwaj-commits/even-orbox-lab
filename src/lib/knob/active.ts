import { appendFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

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
    const tmp = `${file(root)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    await writeFile(tmp, JSON.stringify(all, null, 1), "utf8");
    await rename(tmp, file(root));
    if (audit) { for (const line of audit.split("\n")) console.log(line); await appendFile(auditFile(root), `${audit}\n`, "utf8"); }
  });
  queue = run.catch(() => undefined);
  return run;
}

/** How far the clock of a press may differ from the clock of the history. */
export const MADE_SLACK_MS = 15000;

async function historyLines(): Promise<string[]> {
  const root = dir();
  if (!root) return [...memoryHistory];
  try { return (await readFile(auditFile(root), "utf8")).split("\n").filter((line) => line !== ""); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error("The history of the active cases could not be read.");
  }
}

type Change = { ot: string; old: unknown; new: unknown; at: number };
/** A history line, or null when it cannot be read: not JSON, not an object, another `ev`, no OT, or `at` not a date. */
function changeOf(text: string): Change | null {
  let line: Record<string, unknown> | null;
  try { line = JSON.parse(text) as Record<string, unknown> | null; } catch { return null; }
  if (!line || typeof line !== "object" || Array.isArray(line) || line.ev !== "active-set" || typeof line.ot !== "string" || typeof line.at !== "string") return null;
  const at = Date.parse(line.at);
  return Number.isFinite(at) ? { ot: line.ot, old: line.old, new: line.new, at } : null;
}

/**
 * Was `caseId` the active case of `ot` at the press? The press happened at some moment from `earliestMs` to `latestMs` (both the same when it is known).
 * A patient-safety rule: when in doubt the answer is false, so the entry stays on the knob and never reaches another patient's record.
 * It waits its turn in the queue of setActive, so it never reads between the two writes of a change.
 */
export function madeWhileActive(ot: string, caseId: string, earliestMs: number, latestMs: number): Promise<boolean> {
  const run = queue.then(async () => {
    if (!Number.isFinite(earliestMs) || !Number.isFinite(latestMs)) return false;
    const activeNow = (await activeOf(ot)) === caseId;
    const closed: { start: number; end: number }[] = [];
    let open: number | null = null; // the start of the interval of this case that no line has ended yet
    let lastAt: number | null = null; // the time of the last readable line of this OT
    for (const text of await historyLines()) {
      const line = changeOf(text);
      if (!line) { open = null; continue; } // it could have been the end of the open interval
      if (line.ot !== ot) continue;
      // The next line of this OT ends the open interval: closed when it names this case as the old one, else dropped. An end before the start is dropped too.
      if (open !== null && line.old === caseId && line.at >= open) closed.push({ start: open, end: line.at });
      open = null;
      if (line.new === caseId) open = line.at; // the same line may end one interval and open the next
      lastAt = line.at;
    }
    // Closed interval: the whole time the press may have happened is inside it.
    if (closed.some(({ start, end }) => start - MADE_SLACK_MS <= earliestMs && latestMs <= end + MADE_SLACK_MS)) return true;
    // Everything below counts only for the case that is active now.
    if (!activeNow) return false;
    // Open interval.
    if (open !== null) return latestMs >= open - MADE_SLACK_MS;
    // Active, but no line opens its present time (the file or a line was lost, or the app stopped between the two writes). It became active after the last change that can be read,
    // or that change is its own opening line. A refusal here would lock the case on the table out until someone sets it again.
    return lastAt === null || latestMs >= lastAt - MADE_SLACK_MS;
  });
  queue = run.catch(() => undefined);
  return run;
}
