import type { NoteAgentState } from "@/lib/note-agent";
import type { SessionAsks, StoredSession } from "@/lib/note-agent-store";

/**
 * The note belongs to the case; the conversation belongs to the person. The stored note holds no waiting question and no question
 * count of its own: each session id (a tab that pressed Talk) has its own, in `asks`. These two functions turn the stored note into
 * the view one session sees, and a session's changed view back into the stored note.
 */
const none: SessionAsks = { pending: null, asked: 0, commits: 0 };

export const asksOf = (stored: StoredSession | null, sessionId: string): SessionAsks => ({ ...none, ...(stored?.asks?.[sessionId] ?? {}) });

/** The note as this session sees it: its own waiting question and question count; "asked" marks only that question's section. */
export function viewFor(state: NoteAgentState, asks: SessionAsks): NoteAgentState {
  const slots = Object.fromEntries(Object.entries(state.slots).map(([id, status]) => [id, status === "asked" ? "empty" : status])) as NoteAgentState["slots"];
  const pending = !state.signed && asks.pending && asks.pending in slots ? asks.pending : null;
  if (pending && slots[pending] === "empty") slots[pending] = "asked";
  return { ...state, slots, pendingQuestionSlot: pending, questionsAsked: asks.asked, askedTimes: pending ? asks.again ?? 1 : undefined };
}

/** What goes to the store after this session changed its view: the note without any session's question, and the session's own record. */
export function splitView(view: NoteAgentState, stored: StoredSession | null, sessionId: string, committed: number): { state: NoteAgentState; asks: Record<string, SessionAsks> } {
  const slots = Object.fromEntries(Object.entries(view.slots).map(([id, status]) => [id, status === "asked" ? "empty" : status])) as NoteAgentState["slots"];
  const prior = asksOf(stored, sessionId);
  const mine: SessionAsks = { pending: view.signed ? null : view.pendingQuestionSlot, asked: view.questionsAsked, commits: prior.commits + committed, ...(view.pendingQuestionSlot && view.askedTimes ? { again: view.askedTimes } : {}) };
  const all = { ...(stored?.asks ?? {}) };
  delete all[sessionId];
  // Newest sessions last; a recorded case that many people open keeps the latest 100.
  const kept = Object.entries(all).slice(-99);
  return { state: { ...view, slots, pendingQuestionSlot: null, questionsAsked: 0, askedTimes: undefined }, asks: { ...Object.fromEntries(kept), [sessionId]: mine } };
}
