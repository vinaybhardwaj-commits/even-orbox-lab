import { parseEblMl } from "@/lib/risk";
import { V2_SECTIONS, type V2Key } from "@/lib/op-note/sections";
import { layoutDraft, unresolvedConflicts, withIds, type BeatSheet, type NoteAgentState } from "@/lib/note-agent";
import { relayout, slotForFact, type NoteLineEx } from "./extras";
import { CORRECTION, plain, type Fact } from "./sort";

// Placing the facts of one utterance in the note (P3): each fact goes to slotForSection of its section; a "replace" takes out the line it corrects, and everything this session changes is
// kept as a small undo entry (the lines it added, the lines it took out and where they were).

/** What one change of the note did, enough to put it back. */
export type Undo = {
  /** Ids of the lines the change added (or rewrote). */
  added: string[];
  /** The lines the change took out (or rewrote: the old words), each with the id of the line before it. `quiet`: only its figure changed (no words), so the undo does not name it. */
  removed: { line: NoteLineEx; after: string | null; quiet?: boolean }[];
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
function rebuild(sheet: BeatSheet, state: NoteAgentState, lines: NoteLineEx[], extra: Partial<NoteAgentState> = {}, touched?: ReadonlySet<string>): NoteAgentState {
  const before = state.lines as NoteLineEx[];
  const picks: Record<string, number> = {};
  for (const [slot, at] of Object.entries(state.picks)) {
    const id = before[at]?.id;
    const now = id ? lines.findIndex((line) => line.id === id) : -1;
    if (now >= 0) picks[slot] = now;
  }
  return relayout(sheet, { ...state, ...extra }, lines, picks, touched ?? new Set());
}

export type Placement = {
  state: NoteAgentState;
  /** Ids of the lines the facts landed in (a fact the note already held counts: its line is shown again). */
  ids: string[];
  sections: V2Key[];
  /** Facts the sheet has no slot for. */
  skipped: Fact[];
};

/** The unit a bare figure takes from the line it corrects: litres when that line says litres, else mL. */
const unitOf = (line: { text: string } | undefined) => (line && /\b(?:litres?|liters?)\b|\d\s*l\b/i.test(line.text) ? "litres" : "mL");
const LEAD_CORRECTION = /^(?:actually|correction|sorry|i meant|make that|rather|no wait)\b[\s,.:;-]*/i;

/**
 * Puts the facts in the note. `utterance` is what the surgeon said. A correction word in it makes the fact replace the line it corrects: the line the model named (when it is in that section),
 * else the section's last line placed in this session (`recent`, newest last). A bare figure after a correction word in Blood loss takes the unit of that line.
 * A blood-loss figure that differs from the figure the note holds stays beside it (a pick) unless the surgeon corrects.
 */
export function placeFacts(sheet: BeatSheet, start: NoteAgentState, facts: Fact[], utterance: string, recent: string[] = []): Placement {
  let state = withIds(start);
  let lines = [...(state.lines as NoteLineEx[])];
  let counter = state.nextLineId ?? 1;
  const ids: string[] = [];
  const sections: V2Key[] = [];
  const skipped: Fact[] = [];
  const correcting = CORRECTION.test(utterance);
  const touched = new Set<string>();
  for (const fact of facts) {
    const slot = slotForFact(sheet, fact.section, fact.text);
    if (!slot) { skipped.push(fact); continue; }
    const def = V2_SECTIONS.find((item) => item.key === fact.section);
    const inSlot = lines.filter((line) => line.slot === slot);
    // The line a correction replaces.
    const named = correcting && fact.corrects ? inSlot.find((line) => line.id === fact.corrects) : undefined;
    const latest = correcting ? [...recent].reverse().map((id) => inSlot.find((line) => line.id === id)).find(Boolean) : undefined;
    const target = named ?? latest;
    let text = fact.text;
    if (fact.section === "blood" && slot === "blood_loss" && correcting) {
      // "Actually 400." is a figure in the unit of the line it corrects.
      const bare = /^(\d+(?:\.\d+)?)\.?$/.exec(text.replace(LEAD_CORRECTION, "").trim());
      if (bare) text = `Blood loss ${bare[1]} ${unitOf(target ?? inSlot.find((line) => figureOf(line) !== null))}.`;
    }
    const same = inSlot.find((line) => plain(line.text) === plain(text));
    if (same?.id) { ids.push(same.id); sections.push(fact.section); continue; }
    let remove: NoteLineEx[] = [];
    let value: string | undefined;
    const ml = fact.section === "blood" && slot === "blood_loss" ? parseEblMl(text) : null;
    if (ml !== null) {
      value = `${ml} mL`;
      const equal = inSlot.find((line) => figureOf(line) === ml);
      if (equal?.id) { ids.push(equal.id); sections.push(fact.section); continue; }
      // Two figures from different sources are a pick; a correction word replaces the figure it corrects (the surgeon's own), or every figure when no line was placed this session.
      if (correcting) remove = target && figureOf(target) !== null ? [target] : inSlot.filter((line) => figureOf(line) !== null);
    } else {
      const none = isNoneLine(text);
      // A positive fact takes out a "None." the surgeon or the hospital note put there.
      if (def?.noneAllowed && !none) remove.push(...inSlot.filter((line) => isNoneLine(line.text)));
      if (fact.mode === "replace" && (SINGLE.has(fact.section) || (def?.noneAllowed && none))) remove.push(...inSlot);
      else if (correcting && fact.mode === "replace" && target) remove.push(target);
    }
    if (remove.length) lines = lines.filter((line) => !remove.includes(line));
    const id = `n${counter++}`;
    lines.push({ id, slot, text, source: "surgeon", t_rel_ms: null, ...(value ? { value } : {}) });
    touched.add(slot);
    // A new figure beside the others reopens the pick: the surgeon chooses again among all of them.
    if (value && state.picks[slot] !== undefined) state = { ...state, picks: Object.fromEntries(Object.entries(state.picks).filter(([key]) => key !== slot)) };
    ids.push(id);
    sections.push(fact.section);
    state = rebuild(sheet, state, lines, { nextLineId: counter }, touched);
    lines = [...(state.lines as NoteLineEx[])];
  }
  return { state: rebuild(sheet, state, lines, { nextLineId: counter }, touched), ids, sections: [...new Set(sections)], skipped };
}

/** What changed between two states of the note, as an undo entry; null when no line and no Not placed entry changed. */
export function diffUndo(before: NoteAgentState, after: NoteAgentState): Undo | null {
  const was = before.lines as NoteLineEx[];
  const now = after.lines as NoteLineEx[];
  const wasById = new Map(was.map((line) => [line.id, line]));
  const nowById = new Map(now.map((line) => [line.id, line]));
  const changed = (a: NoteLineEx, b: NoteLineEx) => a.text !== b.text || a.value !== b.value || a.slot !== b.slot;
  const added = now.filter((line) => line.id && (!wasById.has(line.id) || changed(wasById.get(line.id)!, line))).map((line) => line.id as string);
  // A line that only gained its figure (same words) is put back too, but the undo does not name it.
  const removed = was.flatMap((line, index) => (line.id && (!nowById.has(line.id) || changed(line, nowById.get(line.id)!)) ? [{ line, after: was[index - 1]?.id ?? null, ...(nowById.has(line.id) && nowById.get(line.id)!.text === line.text && nowById.get(line.id)!.slot === line.slot ? { quiet: true } : {}) }] : []));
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

/** A short account of an undo for the agent to say, in plain words, with one stop after each part. `before` is the note as it was before the undo. */
export function undoWords(undo: Undo, before: NoteAgentState): string {
  const clip = (value: string) => { const text = value.replace(/[\s.]+$/, ""); return text.length > 70 ? `${text.slice(0, 67)}...` : text; };
  // A line only rewritten for its figure (same words) is not named.
  const quiet = new Set(undo.removed.filter((entry) => entry.quiet).map((entry) => entry.line.id));
  const went = (before.lines as NoteLineEx[]).find((line) => undo.added.includes(line.id ?? "") && !quiet.has(line.id))?.text ?? (before.unplaced ?? []).find((item) => undo.unplaced.includes(item.id))?.text;
  const back = undo.removed.find((entry) => !entry.quiet)?.line.text ?? undo.unplacedRemoved?.[0]?.text;
  const bits = [went ? `Took out: ${clip(went)}.` : "", back ? `Put back: ${clip(back)}.` : ""].filter(Boolean);
  return ["Undone.", ...bits].join(" ");
}

/**
 * A reply that names one of the figures of an open pick ("300", "mine", "the hospital's", "1800") settles it, by code. The pick is for the slot with two valued lines and none chosen.
 * Null when no pick is open or the reply names no one figure.
 */
export function resolvePick(sheet: BeatSheet, state: NoteAgentState, text: string): { state: NoteAgentState; say: string } | null {
  const open = unresolvedConflicts(state)[0];
  if (!open) return null;
  const said = plain(text);
  if (!said || said.split(" ").length > 8) return null;
  const mine = /\b(?:mine|my|surgeon|i said)\b/.test(said);
  const theirs = /\b(?:hospital|hospitals|theirs|their|record|ot note|original)\b/.test(said);
  const early = /\b(?:first|earlier|older|old|previous)\b/.test(said);
  const late = /\b(?:second|later|latest|new|newer|last)\b/.test(said);
  const figure = mine || theirs || early || late ? null : parseEblMl(text);
  const ordered = [...open.options].sort((a, b) => a.index - b.index);
  const chosen = early !== late ? [early ? ordered[0] : ordered[ordered.length - 1]] : open.options.filter((option) => {
    if (mine !== theirs) return mine ? option.line.source === "surgeon" : option.line.source !== "surgeon";
    return figure !== null && figureOf(option.line) === figure;
  });
  if (chosen.length !== 1) return null;
  const picked: NoteAgentState = { ...state, picks: { ...state.picks, [open.slot]: chosen[0].index } };
  picked.draftNote = layoutDraft(sheet, picked);
  return { state: picked, say: `Using ${chosen[0].line.value ?? chosen[0].line.text}.` };
}
