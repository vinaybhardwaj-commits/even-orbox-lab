import { parseEblMl } from "@/lib/risk";
import { V2_SECTIONS, type V2Key } from "@/lib/op-note/sections";
import { withIds, type BeatSheet, type NoteAgentState } from "@/lib/note-agent";
import { relayout, slotForFact, type NoteLineEx } from "./extras";
import { CORRECTION, plain, type Fact } from "./sort";

// Placing the facts of one utterance in the note (P3): each fact goes to slotForSection of its section; a "replace" takes out the line it corrects, and everything this session changes is
// kept as a small undo entry (the lines it added, the lines it took out and where they were).

/** What one change of the note did, enough to put it back. */
export type Undo = {
  /** Ids of the lines the change added (or rewrote). */
  added: string[];
  /** The lines the change took out (or rewrote: the old words), each with the id of the line before it. */
  removed: { line: NoteLineEx; after: string | null }[];
  /** Ids of Not placed entries the change added. */
  unplaced: string[];
  /** Not placed entries the change took out (sent to a section). */
  unplacedRemoved?: { id: string; text: string }[];
};

const MAX_UNDO = 10;
/** Sections that hold one value: a replace takes the old line out. */
const SINGLE = new Set<V2Key>(["procedure", "postop_dx", "preop_dx", "times"]);

const NONE_START = /^(?:no|none|nil|nothing|nahi|not any)\b/;
/** A short line that says there is none ("None.", "No drain.", "No complications."). */
export const isNoneLine = (text: string): boolean => { const said = plain(text); return said.split(" ").length <= 6 && (NONE_START.test(said) || /\b(?:none|nil)$/.test(said)); };

const figureOf = (line: { text: string; value?: string }): number | null => parseEblMl(line.value ?? line.text);

/** The lines of a list as the stored ones (ids kept), with picks carried across by line id. */
function rebuild(sheet: BeatSheet, state: NoteAgentState, lines: NoteLineEx[], extra: Partial<NoteAgentState> = {}): NoteAgentState {
  const before = state.lines as NoteLineEx[];
  const picks: Record<string, number> = {};
  for (const [slot, at] of Object.entries(state.picks)) {
    const id = before[at]?.id;
    const now = id ? lines.findIndex((line) => line.id === id) : -1;
    if (now >= 0) picks[slot] = now;
  }
  return relayout(sheet, { ...state, ...extra }, lines, picks);
}

export type Placement = {
  state: NoteAgentState;
  /** Ids of the lines the facts landed in (a fact the note already held counts: its line is shown again). */
  ids: string[];
  sections: V2Key[];
  /** Facts the sheet has no slot for. */
  skipped: Fact[];
};

/** Puts the facts in the note. `utterance` is what the surgeon said (a "correction" word in it makes a second blood-loss figure replace the first). */
export function placeFacts(sheet: BeatSheet, start: NoteAgentState, facts: Fact[], utterance: string): Placement {
  let state = withIds(start);
  let lines = [...(state.lines as NoteLineEx[])];
  let counter = state.nextLineId ?? 1;
  const ids: string[] = [];
  const sections: V2Key[] = [];
  const skipped: Fact[] = [];
  for (const fact of facts) {
    const slot = slotForFact(sheet, fact.section, fact.text);
    if (!slot) { skipped.push(fact); continue; }
    const def = V2_SECTIONS.find((item) => item.key === fact.section);
    const inSlot = lines.filter((line) => line.slot === slot);
    const same = inSlot.find((line) => plain(line.text) === plain(fact.text));
    if (same?.id) { ids.push(same.id); sections.push(fact.section); continue; }
    let remove: NoteLineEx[] = [];
    let value: string | undefined;
    const ml = fact.section === "blood" && slot === "blood_loss" ? parseEblMl(fact.text) : null;
    if (ml !== null) {
      // The surgeon's figure becomes the note's figure: it replaces the line the note held (the hospital's preloaded line, or a figure proposed from the room); the AI draft keeps the room's. A second different figure with no correction word stays beside the first, as a pick.
      value = `${ml} mL`;
      const same = inSlot.find((line) => figureOf(line) === ml);
      if (same?.id) { ids.push(same.id); sections.push(fact.section); continue; }
      const own = inSlot.filter((line) => (line.source === "none" || line.source === "surgeon") && line.value);
      if (!own.length || CORRECTION.test(utterance)) remove = [...inSlot];
    } else {
      const none = isNoneLine(fact.text);
      // A positive fact takes out a "None." the surgeon or the hospital note put there.
      if (def?.noneAllowed && !none) remove.push(...inSlot.filter((line) => isNoneLine(line.text)));
      if (fact.mode === "replace" && (SINGLE.has(fact.section) || (def?.noneAllowed && none))) remove.push(...inSlot);
    }
    if (remove.length) lines = lines.filter((line) => !remove.includes(line));
    const id = `n${counter++}`;
    lines.push({ id, slot, text: fact.text, source: "surgeon", t_rel_ms: null, ...(value ? { value } : {}) });
    ids.push(id);
    sections.push(fact.section);
    state = rebuild(sheet, state, lines, { nextLineId: counter });
    lines = [...(state.lines as NoteLineEx[])];
  }
  return { state: rebuild(sheet, state, lines, { nextLineId: counter }), ids, sections: [...new Set(sections)], skipped };
}

/** What changed between two states of the note, as an undo entry; null when no line and no Not placed entry changed. */
export function diffUndo(before: NoteAgentState, after: NoteAgentState): Undo | null {
  const was = before.lines as NoteLineEx[];
  const now = after.lines as NoteLineEx[];
  const wasById = new Map(was.map((line) => [line.id, line]));
  const nowById = new Map(now.map((line) => [line.id, line]));
  const changed = (a: NoteLineEx, b: NoteLineEx) => a.text !== b.text || a.value !== b.value || a.slot !== b.slot;
  const added = now.filter((line) => line.id && (!wasById.has(line.id) || changed(wasById.get(line.id)!, line))).map((line) => line.id as string);
  const removed = was.flatMap((line, index) => (line.id && (!nowById.has(line.id) || changed(line, nowById.get(line.id)!)) ? [{ line, after: was[index - 1]?.id ?? null }] : []));
  const unplacedBefore = before.unplaced ?? [];
  const unplacedAfter = after.unplaced ?? [];
  const unplaced = unplacedAfter.filter((item) => !unplacedBefore.some((other) => other.id === item.id)).map((item) => item.id);
  const unplacedRemoved = unplacedBefore.filter((item) => !unplacedAfter.some((other) => other.id === item.id));
  if (!added.length && !removed.length && !unplaced.length && !unplacedRemoved.length) return null;
  return { added, removed, unplaced, ...(unplacedRemoved.length ? { unplacedRemoved } : {}) };
}

/** The undo stack after one more entry: the newest ten. */
export const pushUndo = (stack: Undo[] | undefined, entry: Undo | null): Undo[] | undefined => (entry ? [...(stack ?? []), entry].slice(-MAX_UNDO) : undefined);

/** Puts the last change back: the lines it added go, the lines it took out return after the line they followed. */
export function applyUndo(sheet: BeatSheet, state: NoteAgentState, undo: Undo): NoteAgentState {
  const lines = (withIds(state).lines as NoteLineEx[]).filter((line) => !line.id || !undo.added.includes(line.id));
  for (const entry of undo.removed) {
    const at = entry.after ? lines.findIndex((line) => line.id === entry.after) : -1;
    lines.splice(entry.after ? (at >= 0 ? at + 1 : lines.length) : 0, 0, entry.line);
  }
  const unplaced = [...(state.unplaced ?? []).filter((item) => !undo.unplaced.includes(item.id)), ...(undo.unplacedRemoved ?? [])];
  return rebuild(sheet, withIds(state), lines, { unplaced });
}

/** A short account of an undo for the agent to say. `before` is the note as it was before the undo. */
export function undoWords(undo: Undo, before: NoteAgentState): string {
  const clip = (value: string) => (value.length > 70 ? `${value.slice(0, 67)}...` : value);
  const went = (before.lines as NoteLineEx[]).find((line) => undo.added.includes(line.id ?? ""))?.text ?? (before.unplaced ?? []).find((item) => undo.unplaced.includes(item.id))?.text;
  const back = undo.removed[0]?.line.text ?? undo.unplacedRemoved?.[0]?.text;
  return [went ? `Took out: ${clip(went)}` : "", back ? `Put back: ${clip(back)}` : ""].filter(Boolean).join(". ").replace(/^/, "Undone. ");
}
