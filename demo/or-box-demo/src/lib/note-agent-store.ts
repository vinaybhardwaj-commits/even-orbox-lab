import { neon } from "@neondatabase/serverless";
import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { NoteAgentState } from "@/lib/note-agent";

/** What one person (one session id) has asked and said on a note. The conversation belongs to the person, the note to the case. */
export type SessionAsks = { pending: string | null; asked: number; commits: number; /** Times the waiting question has been asked. */ again?: number };

export type StoredSession = {
  state: NoteAgentState;
  committedText: string;
  /** Committed lines so far, all sessions together (kept for the record; the cap is per session, see asks). */
  commits: number;
  /** Per session id: the waiting question, the questions asked and the lines committed. */
  asks?: Record<string, SessionAsks>;
  /** True once the surgeon has said, typed, edited, inserted, picked or signed a line. Opening the note does not set it. */
  touched?: boolean;
  /** Counts every write. A write is accepted only against the version it was read at. */
  version?: number;
};

/**
 * Notes are keyed by the pack's case id (a recorded case) or by case id and session id (a simulated public case).
 * Without DATABASE_URL a note lives in this process's memory; a recorded case's note is also written to a small file under
 * ORBOX_NOTE_STORE_DIR when that is set, so it survives a service restart. With neither, a restart starts every note again.
 */
const memory = new Map<string, StoredSession>();
let tableReady: Promise<void> | null = null;
const queues = new Map<string, Promise<unknown>>();

/** Test-only: a pause on every load and every save, as a network database has, so a write can land between another request's load and save. */
const pause = () => {
  const ms = Number(process.env.ORBOX_NOTE_STORE_LATENCY_MS);
  return Number.isFinite(ms) && ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, Math.min(ms, 2000))) : null;
};

/** Runs one step at a time per key inside this process, so compare-and-write on a file or the memory map is not interleaved. */
function exclusive<T>(key: string, step: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(step, step);
  const tail = run.catch(() => undefined);
  queues.set(key, tail);
  void tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return run;
}

const storeDir = () => (process.env.DATABASE_URL ? null : process.env.ORBOX_NOTE_STORE_DIR?.trim() || null);
const fileFor = (dir: string, key: string) => join(dir, `${key.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80)}-${createHash("sha1").update(key).digest("hex").slice(0, 10)}.json`);

/**
 * A note file that exists but cannot be read or parsed. Nothing is overwritten and no empty note is started in its place: the bad file is
 * kept aside, a marker file closes the case's note to writing, and the request fails with words the screen can show.
 */
export class NoteFileError extends Error {
  readonly status = 500;
}
const CLOSED_WORDS = "This note could not be opened because its saved copy is damaged or cannot be read. Nothing was changed and the saved copy has been kept. Ask whoever runs the system to restore it.";

const markerFor = (target: string) => `${target}.closed`;

/** Read errors that pass: too many open files, a busy or briefly locked file. They are retried and never close a note or move its file. */
const TRANSIENT_READ = new Set(["EMFILE", "ENFILE", "EBUSY", "EAGAIN", "EINTR", "ETIMEDOUT", "ENOMEM"]);
const RETRY_WORDS = "This note could not be read just now. Nothing was changed. Try again in a moment.";

/** The one read of a note file; a check swaps it to raise EMFILE and the like. */
export const noteFileOps = { read: (target: string) => readFile(target, "utf8") };

async function readWithRetry(target: string): Promise<string> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await noteFileOps.read(target);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (!TRANSIENT_READ.has(code)) throw error;
      if (attempt >= 5) {
        console.error(`Note store: ${code} reading the note for ${target} after ${attempt + 1} tries; the file was not touched.`);
        throw new NoteFileError(RETRY_WORDS);
      }
      await new Promise((resolve) => setTimeout(resolve, 25 * 2 ** attempt));
    }
  }
}

/**
 * Missing = a new note. A file that cannot be parsed or has the wrong shape closes the note (see NoteFileError). A transient read error
 * (EMFILE, EBUSY, EAGAIN) is retried and never moves the file; a file that stays unreadable for good (no permission) closes it as before.
 */
async function readFileNote(dir: string, key: string): Promise<StoredSession | null> {
  await prepareDir(dir);
  const target = fileFor(dir, key);
  const marker = markerFor(target);
  let text: string;
  try {
    text = await readWithRetry(target);
  } catch (error) {
    if (error instanceof NoteFileError) throw error;
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      // A closed note stays closed until an operator restores the file or removes the marker.
      if (await stat(marker).then(() => true, () => false)) {
        console.error(`Note store: the note for ${key} is closed (marker present, no readable file).`);
        throw new NoteFileError(CLOSED_WORDS);
      }
      return null;
    }
    await closeBad(target, marker, key, `cannot be read (${(error as NodeJS.ErrnoException).code ?? "error"})`);
    throw new NoteFileError(CLOSED_WORDS);
  }
  let parsed: StoredSession | null = null;
  try {
    const value = JSON.parse(text) as StoredSession;
    if (value && typeof value === "object" && value.state && typeof value.state === "object" && typeof value.committedText === "string") parsed = value;
  } catch {
    parsed = null;
  }
  if (!parsed) {
    await closeBad(target, marker, key, "cannot be parsed");
    throw new NoteFileError(CLOSED_WORDS);
  }
  // A good file is back (restored by an operator): the note opens again.
  await unlink(marker).catch(() => undefined);
  return parsed;
}

/** Keep the bad file under a new name with the time, and leave a marker so the case's note stays closed. */
async function closeBad(target: string, marker: string, key: string, why: string) {
  const aside = `${target}.bad-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  console.error(`Note store: the saved note for ${key} ${why}; kept as ${aside}; the note is closed to writing.`);
  await writeFile(marker, `${new Date().toISOString()} ${why}\n`, { mode: 0o600 }).catch(() => undefined);
  await rename(target, aside).catch((error) => console.error(`Note store: could not move ${target} aside:`, error));
}

const prepared = new Map<string, Promise<void>>();
/** Once per directory and process: mode 0700 even if the directory already existed, and temporary files older than a minute removed. */
function prepareDir(dir: string): Promise<void> {
  let ready = prepared.get(dir);
  if (!ready) {
    ready = (async () => {
      // Best effort: a directory this process cannot fix still reads; a write into it fails on its own and says so.
      await mkdir(dir, { recursive: true, mode: 0o700 }).catch((error) => console.error("Note store: could not create the directory:", error));
      await chmod(dir, 0o700).catch((error) => console.error("Note store: could not set mode 0700 on the directory:", error));
      for (const name of await readdir(dir).catch(() => [] as string[])) {
        if (!name.endsWith(".tmp")) continue;
        const full = join(dir, name);
        const info = await stat(full).catch(() => null);
        if (info && Date.now() - info.mtimeMs > 60_000) await unlink(full).catch(() => undefined);
      }
    })();
    prepared.set(dir, ready);
  }
  return ready;
}

/** Written whole to a temporary file and renamed over the note, mode 0600 in a 0700 directory. */
async function writeFileNote(dir: string, key: string, session: StoredSession) {
  await prepareDir(dir);
  const target = fileFor(dir, key);
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(session), { mode: 0o600 });
    await rename(temp, target);
  } catch (error) {
    await unlink(temp).catch(() => undefined);
    throw error;
  }
}

function database() {
  return process.env.DATABASE_URL ? neon(process.env.DATABASE_URL) : null;
}

async function ensureTable() {
  const sql = database();
  if (!sql) return;
  tableReady ??= (async () => {
    await sql`
      CREATE TABLE IF NOT EXISTS ot_note_agent_sessions (
        session_id TEXT PRIMARY KEY, 
        case_id TEXT NOT NULL,
        slot_states JSONB NOT NULL,
        draft_note_text TEXT NOT NULL,
        compiled_visual_list JSONB NOT NULL DEFAULT '[]'::jsonb,
        questions_asked INTEGER NOT NULL DEFAULT 0,
        pending_question_slot TEXT,
        committed_text TEXT NOT NULL DEFAULT '',
        signed BOOLEAN NOT NULL DEFAULT FALSE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `;
    // Additive columns for sheet-driven notes; older rows read as the lap chole sheet with no lines.
    await sql`ALTER TABLE ot_note_agent_sessions ADD COLUMN IF NOT EXISTS sheet_id TEXT`;
    await sql`ALTER TABLE ot_note_agent_sessions ADD COLUMN IF NOT EXISTS extra JSONB NOT NULL DEFAULT '{}'::jsonb`;
    await sql`ALTER TABLE ot_note_agent_sessions ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 0`;
  })();
  await tableReady;
}

export async function loadSession(key: string, durable = true): Promise<StoredSession | null> {
  const wait = pause();
  if (wait) await wait;
  const sql = database();
  if (!sql) {
    const dir = durable ? storeDir() : null;
    if (dir) return readFileNote(dir, key);
    return memory.get(key) ?? null;
  }
  await ensureTable();
  const rows = await sql`
    SELECT case_id, sheet_id, extra, slot_states, draft_note_text, compiled_visual_list,
      questions_asked, pending_question_slot, committed_text, signed, version
    FROM ot_note_agent_sessions
    WHERE session_id = ${key}
    LIMIT 1
  `;
  const row = rows[0];
  if (!row) return null;
  const extra = (row.extra ?? {}) as { lines?: unknown; picks?: unknown; commits?: unknown; nextLineId?: unknown; asks?: unknown; unplaced?: unknown; touched?: unknown; signedClock?: unknown; signedAt?: unknown };
  return {
    state: {
      caseId: String(row.case_id),
      sheetId: row.sheet_id ? String(row.sheet_id) : "even-lap-chole-v0",
      lines: Array.isArray(extra.lines) ? (extra.lines as NoteAgentState["lines"]) : [],
      picks: extra.picks && typeof extra.picks === "object" ? (extra.picks as NoteAgentState["picks"]) : {},
      slots: row.slot_states as NoteAgentState["slots"],
      draftNote: String(row.draft_note_text),
      compiledVisualList: row.compiled_visual_list as string[],
      questionsAsked: Number(row.questions_asked),
      pendingQuestionSlot: row.pending_question_slot ? String(row.pending_question_slot) : null,
      ...(Number.isInteger(extra.nextLineId) ? { nextLineId: Number(extra.nextLineId) } : {}),
      ...(Array.isArray(extra.unplaced) ? { unplaced: extra.unplaced as NonNullable<NoteAgentState["unplaced"]> } : {}),
      signed: Boolean(row.signed),
      ...(typeof extra.signedClock === "string" && extra.signedClock ? { signedClock: extra.signedClock } : {}),
      ...(typeof extra.signedAt === "string" && extra.signedAt ? { signedAt: extra.signedAt } : {}),
    },
    committedText: String(row.committed_text),
    commits: Number.isFinite(Number(extra.commits)) ? Number(extra.commits) : 0,
    ...(extra.touched === true ? { touched: true } : {}),
    ...(extra.asks && typeof extra.asks === "object" ? { asks: extra.asks as Record<string, SessionAsks> } : {}),
    version: Number(row.version) || 0,
  };
}

/**
 * Saves the note only if it is still at the version it was read at (`expected`; null when the note did not exist).
 * False means another write got there first: the caller reads again and redoes its change on the fresh note.
 */
export async function saveSession(key: string, session: StoredSession, expected: number | null | undefined, durable = true): Promise<boolean> {
  const wait = pause();
  if (wait) await wait;
  const sql = database();
  const next: StoredSession = { ...session, version: (expected ?? 0) + 1 };
  if (!sql) {
    const dir = durable ? storeDir() : null;
    return exclusive(key, async () => {
      const current = dir ? await readFileNote(dir, key) : (memory.get(key) ?? null);
      if ((current ? (current.version ?? 0) : null) !== (expected ?? null)) return false;
      if (dir) await writeFileNote(dir, key, next);
      else memory.set(key, next);
      return true;
    });
  }
  await ensureTable();
  const { state } = next;
  const extra = JSON.stringify({ lines: state.lines, picks: state.picks, commits: next.commits, touched: next.touched === true, nextLineId: state.nextLineId, asks: next.asks ?? {}, unplaced: state.unplaced ?? [], signedClock: state.signedClock ?? null, signedAt: state.signedAt ?? null });
  const version = next.version as number;
  if (expected == null) {
    const rows = await sql`
      INSERT INTO ot_note_agent_sessions (
        session_id, case_id, sheet_id, extra, slot_states, draft_note_text, compiled_visual_list,
        questions_asked, pending_question_slot, committed_text, signed, version, updated_at
      ) VALUES (
        ${key}, ${state.caseId}, ${state.sheetId}, ${extra}::jsonb,
        ${JSON.stringify(state.slots)}::jsonb,
        ${state.draftNote}, ${JSON.stringify(state.compiledVisualList)}::jsonb,
        ${state.questionsAsked}, ${state.pendingQuestionSlot}, ${next.committedText},
        ${state.signed}, ${version}, NOW()
      )
      ON CONFLICT (session_id) DO NOTHING
      RETURNING session_id
    `;
    return rows.length > 0;
  }
  const rows = await sql`
    UPDATE ot_note_agent_sessions SET
      case_id = ${state.caseId},
      sheet_id = ${state.sheetId},
      extra = ${extra}::jsonb,
      slot_states = ${JSON.stringify(state.slots)}::jsonb,
      draft_note_text = ${state.draftNote},
      compiled_visual_list = ${JSON.stringify(state.compiledVisualList)}::jsonb,
      questions_asked = ${state.questionsAsked},
      pending_question_slot = ${state.pendingQuestionSlot},
      committed_text = ${next.committedText},
      signed = ${state.signed},
      version = ${version},
      updated_at = NOW()
    WHERE session_id = ${key} AND version = ${expected}
    RETURNING session_id
  `;
  return rows.length > 0;
}
