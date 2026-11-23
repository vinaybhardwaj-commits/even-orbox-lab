import "server-only";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { privateCaseBase } from "@/lib/read-case";
import { V2_SECTIONS, type V2Key } from "@/lib/op-note/sections";
import { askModel, modelRoute } from "./answer";
import type { RoomClassName, RoomEntry, RoomLookup } from "./extras";
import { jsonValues } from "./sort";

// The room classifier (Surgeon note v2, P3). Every candidate line of room speech (event spans, transcript lines, monitor notes, the AI draft's HEARD lines) is classified once by the model as
// fact, question, order, plan or chat, with the section of the note it belongs to. The verdicts are kept per case in a JSON file keyed by a hash of the line and the model, so the model is asked once
// for a line. A line with no verdict (model down, no cache) is nothing: no rule stands in for it.

const CLASSES = new Set<RoomClassName>(["fact", "question", "order", "plan", "chat"]);
const SECTION_KEYS = new Set<string>(V2_SECTIONS.map((section) => section.key));
/** Changes when the prompt or its classes change, so older verdicts are not read. */
const PROMPT_VERSION = "p3c-1";
const BATCH = 20;
const PARALLEL = 3;
const CALL_MS = 45_000;
const CALL_TOKENS = 3000;

const modelId = () => process.env.NOTE_ANSWER_MODEL?.trim() || "sonnet";
/** Texts that differ only in case, spacing or punctuation are one text: one verdict. */
const norm = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** A line that ends in a question mark is a question, by code, before the model. */
const isQuestionMark = (text: string) => /\?["”')\s]*$/.test(text.trim());
const keyOf = (text: string) => createHash("sha1").update(`${PROMPT_VERSION}|${modelId()}|${norm(text)}`).digest("hex").slice(0, 20);

type Held = { items: Map<string, RoomEntry>; file: string | null; loaded: boolean };
const held = new Map<string, Held>();
const inflight = new Map<string, Promise<void>>();
/** After a failed call the model is not asked again for a while, so a request never waits on a route that is down. */
let downUntil = 0;

const SYSTEM = [
  "You sort lines spoken in an operating theatre, for an operative note. For each numbered line give its class and, for a fact, plan or order, the section of the note it belongs to.",
  "Classes:",
  "fact: states something found, done, used, measured or given in this operation (a finding, a step, a figure, a drug and its dose, a count, blood loss, a specimen, an implant, a drain, a complication, a closure).",
  "question: asks something (with or without a question mark, \"how many swabs\", \"is it done\").",
  "order: tells or asks someone to do something now (\"give me two units\", \"suction here\", \"clip the artery\").",
  "An estimate or an expectation said before or during the operation (\"expected\", \"around\", \"should be\", \"about to\") is chat, unless the line reports what was done. \"would be given\", \"to be given\", \"will give\" are plans, never facts.",
  "plan: something to be done later or after the operation, or a stated intention to do something that is not yet done (\"we will remove the drain tomorrow\", \"continue antibiotics for three days\", \"I'll give a gram now\", \"need to give another dose\").",
  "chat: anything else: greetings, small talk, remarks about people or the room, thanks, filler, a name only, an opinion, a request about equipment or the music.",
  "Sections (key: what belongs there): procedure: the operation done. team: people (rarely right). times: clock times. preop_dx: the diagnosis before. postop_dx: the diagnosis after. approach: incision, position, side, ports, access. findings: what was seen or found. steps: what was done in the operation. extra: an extra procedure and why. specimens: tissue removed or sent. implants: implants, prostheses, cement, sizes. closure: sutures, layers closed, counts, dressings. drains: drains and packing. blood: blood loss, blood and fluids given. complications: complications. prophylaxis: antibiotic, tranexamic acid, thromboprophylaxis. postop: orders and instructions after the operation.",
  "Give section null for question and chat. Judge only the words of each line. When in doubt choose chat.",
  "Reply with a JSON array only, written once with no remark before or after it, one object per line, in order, for example [{\"n\":1,\"class\":\"fact\",\"section\":\"findings\"},{\"n\":2,\"class\":\"chat\",\"section\":null}]. No other text.",
].join("\n");

function parse(raw: string, count: number): (RoomEntry | null)[] {
  const out: (RoomEntry | null)[] = Array(count).fill(null);
  // The last complete array in the text: the model sometimes writes an answer, a remark and the answer again.
  const list = (jsonValues(raw, "[") as unknown[]).filter((value): value is unknown[] => Array.isArray(value) && value.some((item) => item && typeof item === "object" && "n" in (item as object))).at(-1);
  if (!list) return out;
  for (const item of list) {
    const row = item as { n?: unknown; class?: unknown; section?: unknown };
    const at = typeof row?.n === "number" ? row.n - 1 : -1;
    if (at < 0 || at >= count || typeof row.class !== "string" || !CLASSES.has(row.class as RoomClassName)) continue;
    const section = typeof row.section === "string" && SECTION_KEYS.has(row.section) ? (row.section as V2Key) : null;
    out[at] = { class: row.class as RoomClassName, section };
  }
  return out;
}

/** One model call for up to BATCH lines. A line the model left out, or answered badly, is null (asked again next time). Throws when the call fails. */
async function classifyBatch(texts: string[]): Promise<(RoomEntry | null)[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CALL_MS);
  try {
    const prompt = texts.map((text, index) => `${index + 1}. ${JSON.stringify(text)}`).join("\n");
    const raw = await askModel(SYSTEM, prompt, controller.signal, { maxTokens: CALL_TOKENS, caller: "orbox-room-class" });
    return parse(raw, texts.length);
  } finally {
    clearTimeout(timer);
  }
}

async function fileFor(caseId: string): Promise<string | null> {
  const base = await privateCaseBase(caseId).catch(() => null);
  if (base) return join(base, "derived", "room-classes.json");
  const dir = process.env.ORBOX_NOTE_STORE_DIR?.trim();
  return dir ? join(dir, `room-classes-${caseId.replace(/[^A-Za-z0-9._-]/g, "_")}.json`) : null;
}

async function holdFor(caseId: string): Promise<Held> {
  let entry = held.get(caseId);
  if (entry?.loaded) return entry;
  entry ??= { items: new Map(), file: null, loaded: false };
  entry.file = await fileFor(caseId);
  if (entry.file) {
    try {
      const data = JSON.parse(await readFile(entry.file, "utf8")) as { items?: Record<string, [string, string | null]> };
      for (const [key, value] of Object.entries(data.items ?? {})) {
        if (Array.isArray(value) && CLASSES.has(value[0] as RoomClassName)) entry.items.set(key, { class: value[0] as RoomClassName, section: value[1] && SECTION_KEYS.has(value[1]) ? (value[1] as V2Key) : null });
      }
    } catch { /* no file yet */ }
  }
  entry.loaded = true;
  held.set(caseId, entry);
  return entry;
}

async function save(entry: Held): Promise<void> {
  if (!entry.file) return;
  try {
    await mkdir(join(entry.file, ".."), { recursive: true });
    const items = Object.fromEntries([...entry.items].map(([key, value]) => [key, [value.class, value.section]]));
    const tmp = `${entry.file}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify({ version: 1, prompt: PROMPT_VERSION, model: modelId(), items }));
    await rename(tmp, entry.file);
  } catch { /* the verdicts stay in memory */ }
}

/** The file the verdicts of a case are kept in (null: memory only). */
export const roomClassFile = async (caseId: string): Promise<string | null> => (await holdFor(caseId)).file;

/** NOTE_ANSWER_MODEL_OFF=1 turns the model off for the whole note agent: no verdict is read, kept ones included, so no room line is offered. */
const modelOff = () => process.env.NOTE_ANSWER_MODEL_OFF === "1";
const lookupOf = (entry: Held): RoomLookup => (text) => (modelOff() ? null : entry.items.get(keyOf(text)) ?? (isQuestionMark(text) ? { class: "question", section: null } : null));

/** The verdicts a case holds now, without asking the model (empty until `ensureRoomClasses` has run for the case in this process or the file exists). */
export function roomLookup(caseId: string): RoomLookup {
  const entry = held.get(caseId);
  return entry ? lookupOf(entry) : () => null;
}

/**
 * Makes sure every text has a verdict, asking the model for the ones it has not seen (batched, a few at a time), and returns the lookup.
 * `deadlineMs`: how long this call waits for the model; the work goes on in the background and its verdicts are kept for the next call.
 */
export async function ensureRoomClasses(caseId: string, texts: string[], options: { deadlineMs?: number; force?: boolean } = {}): Promise<RoomLookup> {
  const entry = await holdFor(caseId);
  const lookup = lookupOf(entry);
  // One verdict for texts that are the same after tidying; a question mark is a question without the model.
  const todo = () => [...new Map(texts.map((text) => text.replace(/\s+/g, " ").trim()).filter(Boolean).filter((text) => !isQuestionMark(text) && !entry.items.has(keyOf(text))).map((text) => [keyOf(text), text])).values()];
  if (!todo().length || !modelRoute() || (Date.now() < downUntil && !options.force)) return lookup;
  const work = (async () => {
    // One worker per case at a time; whatever it did not reach is taken by the next call.
    const running = inflight.get(caseId);
    if (running) await running;
    const pending = todo();
    if (!pending.length) return;
    const batches: string[][] = [];
    for (let at = 0; at < pending.length; at += BATCH) batches.push(pending.slice(at, at + BATCH));
    let next = 0;
    let failed = false;
    const worker = async () => {
      while (next < batches.length && !failed) {
        const batch = batches[next++];
        try {
          const verdicts = await classifyBatch(batch);
          batch.forEach((text, index) => { const verdict = verdicts[index]; if (verdict) entry.items.set(keyOf(text), verdict); });
        } catch {
          failed = true;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, batches.length) }, worker));
    if (failed) downUntil = Date.now() + 30_000;
    await save(entry);
  })();
  const tracked = work.catch(() => undefined).finally(() => { if (inflight.get(caseId) === tracked) inflight.delete(caseId); });
  inflight.set(caseId, tracked);
  await (options.deadlineMs ? Promise.race([tracked, new Promise((resolve) => setTimeout(resolve, options.deadlineMs))]) : tracked);
  return lookup;
}

/** Classes of free texts that belong to no case (the probe rows of a bench): asked every time, never kept. */
export async function classifyProbe(texts: string[]): Promise<(RoomEntry | null)[]> {
  if (!modelRoute()) return texts.map(() => null);
  const out: (RoomEntry | null)[] = [];
  for (let at = 0; at < texts.length; at += BATCH) out.push(...(await classifyBatch(texts.slice(at, at + BATCH)).catch(() => texts.slice(at, at + BATCH).map(() => null))));
  return out;
}
