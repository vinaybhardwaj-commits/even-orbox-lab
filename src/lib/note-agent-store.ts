import { neon } from "@neondatabase/serverless";
import type { NoteAgentState } from "@/lib/note-agent";

type StoredSession = {
  state: NoteAgentState;
  committedText: string;
  /** Committed lines so far; capped by the route. */
  commits: number;
};

// Keyed by the note's case id (one note per case). In memory only without DATABASE_URL: a restart of the server forgets every note.
const memory = new Map<string, StoredSession>();
let tableReady: Promise<void> | null = null;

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
  })();
  await tableReady;
}

export async function loadSession(sessionId: string): Promise<StoredSession | null> {
  const sql = database();
  if (!sql) return memory.get(sessionId) ?? null;
  await ensureTable();
  const rows = await sql`
    SELECT case_id, sheet_id, extra, slot_states, draft_note_text, compiled_visual_list,
      questions_asked, pending_question_slot, committed_text, signed
    FROM ot_note_agent_sessions
    WHERE session_id = ${sessionId}
    LIMIT 1
  `;
  const row = rows[0];
  if (!row) return null;
  const extra = (row.extra ?? {}) as { lines?: unknown; picks?: unknown; commits?: unknown; nextLineId?: unknown };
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
      signed: Boolean(row.signed),
    },
    committedText: String(row.committed_text),
    commits: Number.isFinite(Number(extra.commits)) ? Number(extra.commits) : 0,
  };
}

export async function saveSession(sessionId: string, session: StoredSession) {
  const sql = database();
  if (!sql) {
    memory.set(sessionId, session);
    return;
  }
  await ensureTable();
  const { state, committedText, commits } = session;
  await sql`
    INSERT INTO ot_note_agent_sessions (
      session_id, case_id, sheet_id, extra, slot_states, draft_note_text, compiled_visual_list,
      questions_asked, pending_question_slot, committed_text, signed, updated_at
    ) VALUES (
      ${sessionId}, ${state.caseId}, ${state.sheetId}, ${JSON.stringify({ lines: state.lines, picks: state.picks, commits, nextLineId: state.nextLineId })}::jsonb,
      ${JSON.stringify(state.slots)}::jsonb,
      ${state.draftNote}, ${JSON.stringify(state.compiledVisualList)}::jsonb,
      ${state.questionsAsked}, ${state.pendingQuestionSlot}, ${committedText},
      ${state.signed}, NOW()
    )
    ON CONFLICT (session_id) DO UPDATE SET
      case_id = EXCLUDED.case_id,
      sheet_id = EXCLUDED.sheet_id,
      extra = EXCLUDED.extra,
      slot_states = EXCLUDED.slot_states,
      draft_note_text = EXCLUDED.draft_note_text,
      compiled_visual_list = EXCLUDED.compiled_visual_list,
      questions_asked = EXCLUDED.questions_asked,
      pending_question_slot = EXCLUDED.pending_question_slot,
      committed_text = EXCLUDED.committed_text,
      signed = EXCLUDED.signed,
      updated_at = NOW()
  `;
}
