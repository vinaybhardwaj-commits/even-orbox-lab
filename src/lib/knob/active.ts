import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

// The active case of each OT: a small JSON file { "<ot>": "<caseId>" } in the bench state dir (ORBOX_NOTE_STORE_DIR; memory when unset).
// The OR Box sets it; a knob is bound to one OT and follows it. No OT in the file means "No active case".

const memory = new Map<string, string>();
let queue: Promise<unknown> = Promise.resolve();
const dir = () => process.env.ORBOX_NOTE_STORE_DIR?.trim() || null;
const file = (root: string) => join(root, "knob-active-cases.json");
export const otShaped = (ot: unknown): ot is string => typeof ot === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,15}$/.test(ot);

async function load(): Promise<Record<string, string>> {
  const root = dir();
  if (!root) return Object.fromEntries(memory);
  try {
    const parsed = JSON.parse(await readFile(file(root), "utf8")) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(parsed).filter(([k, v]) => otShaped(k) && typeof v === "string")) as Record<string, string>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error("The active cases could not be read.");
  }
}

export async function activeOf(ot: string): Promise<string | null> { return (await load())[ot] ?? null; }

/** Set (caseId) or clear (null) the active case of an OT. */
export function setActive(ot: string, caseId: string | null): Promise<void> {
  const run = queue.then(async () => {
    const all = await load();
    if (caseId === null) delete all[ot]; else all[ot] = caseId;
    const root = dir();
    if (!root) { memory.clear(); for (const [k, v] of Object.entries(all)) memory.set(k, v); return; }
    await mkdir(root, { recursive: true });
    const tmp = `${file(root)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    await writeFile(tmp, JSON.stringify(all, null, 1), "utf8");
    await rename(tmp, file(root));
  });
  queue = run.catch(() => undefined);
  return run;
}
