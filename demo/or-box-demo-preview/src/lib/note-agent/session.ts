import type { NoteAgentState } from "@/lib/note-agent";
import type { SessionAsks, StoredSession } from "@/lib/note-agent-store";
import type { Undo } from "./place";

/**
 * The note belongs to the case; the conversation belongs to the person. The stored note holds no waiting question and no question
 * count of its own: each session id (a tab that pressed Talk) has its own, in `asks`. These two functions turn the stored note into
 * the view one session sees, and a session's changed view back into the stored note.
 */
const none: SessionAsks = { pending: null, asked: 0, commits: 0 };

/** What a session keeps besides its waiting question (P3): the changes it made, newest last, and the sections the missing-items pass has asked about. Stored inside the session's `asks` entry. */
export type SessionExtra = { undo?: Undo[]; passed?: string[] };
export type SessionAsksEx = SessionAsks & SessionExtra;

export const asksOf = (stored: StoredSession | null, sessionId: string): SessionAsksEx => ({ ...none, ...(stored?.asks?.[sessionId] ?? {}) });

/** The note as this session sees it: its own waiting question and question count; "asked" marks only that question's section. */
export function viewFor(state: NoteAgentState, asks: SessionAsks): NoteAgentState {
  const slots = Object.fromEntries(Object.entries(state.slots).map(([id, status]) => [id, status === "asked" ? "empty" : status])) as NoteAgentState["slots"];
  const pending = !state.signed && asks.pending && asks.pending in slots ? asks.pending : null;
  if (pending && slots[pending] === "empty") slots[pending] = "asked";
  return { ...state, slots, pendingQuestionSlot: pending, questionsAsked: asks.asked, askedTimes: pending ? asks.again ?? 1 : undefined };
}

/** What goes to the store after this session changed its view: the note without any session's question, and the session's own record. `extra` replaces the session's undo stack or missing-pass list; a key left out keeps what the session had. */
export function splitView(view: NoteAgentState, stored: StoredSession | null, sessionId: string, committed: number, extra: SessionExtra = {}): { state: NoteAgentState; asks: Record<string, SessionAsks> } {
  const slots = Object.fromEntries(Object.entries(view.slots).map(([id, status]) => [id, status === "asked" ? "empty" : status])) as NoteAgentState["slots"];
  const prior = asksOf(stored, sessionId);
  const undo = "undo" in extra ? extra.undo : prior.undo;
  const passed = "passed" in extra ? extra.passed : prior.passed;
  const mine: SessionAsksEx = { pending: view.signed ? null : view.pendingQuestionSlot, asked: view.questionsAsked, commits: prior.commits + committed, ...(view.pendingQuestionSlot && view.askedTimes ? { again: view.askedTimes } : {}), ...(undo?.length ? { undo } : {}), ...(passed?.length ? { passed } : {}) };
  const all = { ...(stored?.asks ?? {}) };
  delete all[sessionId];
  // Newest sessions last; a recorded case that many people open keeps the latest 100.
  const kept = Object.entries(all).slice(-99);
  return { state: { ...view, slots, pendingQuestionSlot: null, questionsAsked: 0, askedTimes: undefined }, asks: { ...Object.fromEntries(kept), [sessionId]: mine } };
}
