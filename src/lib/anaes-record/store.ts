import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { apply, type Action } from "./apply";
import { emptyRecord, RecordError, type AnaesRecord } from "./model";

// One record per case: `anaes-record-<caseId>.json` in ORBOX_NOTE_STORE_DIR (memory when unset). Every write is one step at a time per case,
// written to a temporary file and renamed over the record, so a reader never sees half a file. "Start over" renames the file; nothing is deleted.

const memory = new Map<string, AnaesRecord>();
const queues = new Map<string, Promise<unknown>>();

const dir = () => process.env.ORBOX_NOTE_STORE_DIR?.trim() || null;
export const validCaseId = (id: string) => /^[A-Za-z0-9._-]{1,80}$/.test(id) && !id.includes("..");
const fileOf = (root: string, caseId: string) => join(root, `anaes-record-${caseId}.json`);

function exclusive<T>(key: string, step: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(step, step);
  const tail = run.catch(() => undefined);
  queues.set(key, tail);
  void tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return run;
}

async function load(caseId: string): Promise<AnaesRecord> {
  const root = dir();
  if (!root) return memory.get(caseId) ?? emptyRecord(caseId);
  let body: string;
  try { body = await readFile(fileOf(root, caseId), "utf8"); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyRecord(caseId);
    throw new RecordError("The record could not be read just now. Try again in a moment.", 503);
  }
  try {
    const parsed = JSON.parse(body) as AnaesRecord;
    if (parsed?.v !== 1 || parsed.caseId !== caseId || !Array.isArray(parsed.entries)) throw new Error("shape");
    return { ...emptyRecord(caseId), ...parsed };
  } catch {
    throw new RecordError("The saved record is damaged. Nothing was changed. Ask whoever runs the system to restore it.", 500);
  }
}

async function save(record: AnaesRecord): Promise<void> {
  const root = dir();
  if (!root) { memory.set(record.caseId, record); return; }
  await mkdir(root, { recursive: true });
  const target = fileOf(root, record.caseId);
  const tmp = `${target}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(tmp, JSON.stringify(record, null, 1), "utf8");
  await rename(tmp, target);
}

export const readRecord = (caseId: string) => load(caseId);

export function writeRecord(caseId: string, input: Action): Promise<AnaesRecord> {
  return exclusive(caseId, async () => {
    const held = await load(caseId);
    const now = new Date();
    const next = apply(held, input, now, () => randomUUID().slice(0, 8));
    const root = dir();
    if (input.action === "startover") {
      // The record that was kept goes aside under its stamp; no file is deleted.
      const stamp = now.toISOString().replace(/[:.]/g, "-");
      if (root) { try { await rename(fileOf(root, caseId), join(root, `anaes-record-${caseId}.${stamp}.bak.json`)); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new RecordError("The old record could not be set aside.", 500); } }
      else if (held.rev > 0) memory.set(`${caseId}.${stamp}`, held);
    }
    await save(next);
    return next;
  });
}
