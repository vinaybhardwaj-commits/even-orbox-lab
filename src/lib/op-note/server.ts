import "server-only";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { loadSession } from "@/lib/note-agent-store";
import { resolveSurgeonSheet } from "@/lib/note-agent/surgeon";
import { privateCaseBase, readCase, readNoteContext } from "@/lib/read-case";
import { operativeNoteFor } from "./compose";
import type { AiOpNote, OpLine, OpNote, SurgeonStore } from "./types";

// The server side of the note: reads the Surgeon note store and the AI draft file of the case, and hands both to operativeNoteFor.

const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const MARKS = new Set(["FILM", "HEARD"]);

const validLine = (line: unknown): line is OpLine => Boolean(line) && typeof (line as OpLine).text === "string" && MARKS.has((line as OpLine).source) && typeof (line as OpLine).t_ms === "number";

/** The AI draft of a case: derived/ai-op-note.json of its folder (public case, else private), or null when there is none or it is not the file this code writes. */
export async function readAiFile(caseId: string): Promise<AiOpNote | null> {
  if (!SAFE.test(caseId)) return null;
  const bases = [join(process.cwd(), "public", "cases", caseId), await privateCaseBase(caseId)].filter((base): base is string => Boolean(base));
  for (const base of bases) {
    try {
      const file = JSON.parse(await readFile(join(base, "derived", "ai-op-note.json"), "utf8")) as AiOpNote;
      if (file.version === 1 && Array.isArray(file.steps) && file.steps.every(validLine)) return file;
    } catch { /* not there */ }
  }
  return null;
}

/** The text of the hospital's operative note as the record holds it: the one field of the raw record the card shows. Null when the record has none. */
export async function readRawNote(caseId: string): Promise<{ note: string; fields: Record<string, string> } | null> {
  if (!SAFE.test(caseId)) return null;
  const bases = [join(process.cwd(), "public", "cases", caseId), await privateCaseBase(caseId)].filter((base): base is string => Boolean(base));
  for (const base of bases) {
    try {
      const meta = JSON.parse(await readFile(join(base, "meta.json"), "utf8")) as { record?: { raw?: { ot_note?: Record<string, unknown> } } };
      const raw = meta.record?.raw?.ot_note;
      if (typeof raw?.note === "string" && raw.note.trim()) return { note: raw.note, fields: Object.fromEntries(["scrubbing", "pat-a-drap"].flatMap((k) => (typeof raw[k] === "string" ? [[k, raw[k] as string]] : []))) };
    } catch { /* not there */ }
  }
  return null;
}

/** What the Surgeon note store holds for the case, as the note needs it. Null when the case has no note sheet or no note was started. */
async function readStore(caseId: string, sessionId: string): Promise<SurgeonStore> {
  const context = await readNoteContext(caseId).catch(() => null);
  const resolved = context ? resolveSurgeonSheet(context.manifest) : null;
  if (!resolved) return null;
  const key = resolved.simulated ? `${resolved.storeKey}:${sessionId}` : resolved.storeKey;
  const stored = await loadSession(key, !resolved.simulated).catch(() => null);
  if (!stored || stored.state.caseId !== resolved.noteCase || stored.state.sheetId !== resolved.sheet.id) return null;
  const state = stored.state;
  return {
    signed: state.signed === true,
    saved: state.signed === true || stored.touched === true || (stored.commits ?? 0) > 0,
    signedClock: state.signedClock ?? null,
    signedAt: state.signedAt ?? null,
    lines: state.lines.map((line) => ({ slot: line.slot, text: line.text, value: line.value, source: line.source, t_rel_ms: line.t_rel_ms })),
    picks: state.picks,
  };
}

/** The operative note of a case, or null when the case is unknown. */
export async function opNoteFor(caseId: string, sessionId: string, forceAi: boolean): Promise<OpNote | null> {
  const pack = await readCase(caseId).catch(() => null);
  if (!pack) return null;
  const [surgeon, ai, rawNote] = await Promise.all([readStore(caseId, sessionId), readAiFile(caseId), readRawNote(caseId)]);
  return operativeNoteFor(pack, { surgeon, ai, forceAi, rawNote: rawNote?.note ?? null, rawFields: rawNote?.fields ?? null });
}
