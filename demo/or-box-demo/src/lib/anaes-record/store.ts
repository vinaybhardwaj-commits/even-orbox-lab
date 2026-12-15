import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { apply, createdIds, type Action } from "./apply";
import { listCases } from "@/lib/read-case";
import { emptyRecord, RecordError, type AnaesRecord } from "./model";

// One record per case: `anaes-record-<caseId>.json` in ORBOX_NOTE_STORE_DIR (memory when unset). Every write is one step at a time per case,
// written to a temporary file and renamed over the record, so a reader never sees half a file. "Start over" renames the file; nothing is deleted.

const memory = new Map<string, AnaesRecord>();
const queues = new Map<string, Promise<unknown>>();

const dir = () => process.env.ORBOX_NOTE_STORE_DIR?.trim() || null;
const shaped = (id: string) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(id);
let known: { at: number; ids: Set<string> } | null = null;
/** True for the case ids the app lists (the public cases and the private ones): no other id reads or writes a file. */
export async function knownCaseId(id: unknown): Promise<boolean> {
  if (typeof id !== "string" || !shaped(id)) return false;
  if (!known || Date.now() - known.at > 60000) known = { at: Date.now(), ids: new Set((await listCases()).map((item) => item.id)) };
  return known.ids.has(id);
}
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

export function writeRecord(caseId: string, input: Action): Promise<{ record: AnaesRecord; ids: string[] }> {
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
    return { record: next, ids: createdIds(held, next) };
  });
}

// "My usual": the set of recovery orders a signer stored under their name, kept in one file beside the records (memory when no store is set).
type Usual = Record<string, { name: string; orders: Record<string, unknown>; saved_at: string }>;
let usualMemory: Usual = {};
const usualFile = (root: string) => join(root, "anaes-usual.json");
const usualKey = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 60);

async function loadUsual(): Promise<Usual> {
  const root = dir();
  if (!root) return usualMemory;
  try { return JSON.parse(await readFile(usualFile(root), "utf8")) as Usual; } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new RecordError("The stored orders could not be read just now. Try again in a moment.", 503);
  }
}

export async function readUsual(name: string): Promise<Record<string, unknown> | null> {
  const key = usualKey(name);
  if (!key) return null;
  return (await loadUsual())[key]?.orders ?? null;
}

export function writeUsual(name: string, orders: unknown): Promise<void> {
  return exclusive("usual", async () => {
    const key = usualKey(name);
    if (!key) throw new RecordError("Type the name of the anaesthetist first.");
    if (!orders || typeof orders !== "object" || Array.isArray(orders) || JSON.stringify(orders).length > 8000) throw new RecordError("There are no orders to keep.");
    const held = await loadUsual();
    const next: Usual = { ...held, [key]: { name: name.trim().slice(0, 60), orders: orders as Record<string, unknown>, saved_at: new Date().toISOString() } };
    const root = dir();
    if (!root) { usualMemory = next; return; }
    await mkdir(root, { recursive: true });
    const target = usualFile(root);
    const tmp = `${target}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    await writeFile(tmp, JSON.stringify(next, null, 1), "utf8");
    await rename(tmp, target);
  });
}
