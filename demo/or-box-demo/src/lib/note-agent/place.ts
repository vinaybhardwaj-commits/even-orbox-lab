import { parseEblMl } from "@/lib/risk";
import { V2_SECTIONS, type V2Key } from "@/lib/op-note/sections";
import { layoutDraft, unresolvedConflicts, withIds, type BeatSheet, type NoteAgentState } from "@/lib/note-agent";
import { relayout, slotForFact, type NoteLineEx } from "./extras";
import { contentWords, correctionFor, isCorrection, plain, type Fact } from "./sort";
import { wordsToDigits } from "./numwords";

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
  /** A pick the change made, settled or switched or reopened: the id of the line the slot's pick was on before (null: no pick, the pick was open). */
  picks?: { slot: string; was: string | null }[];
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
  /** A blood-loss figure above 5000 mL was said: it is never stored silently, the agent asks for it again (Z1). */
  tooBig?: boolean;
  /** A blood line with no figure was said beside a figure: it is not stored, the agent asks for the figure with its unit (W4). */
  noUnit?: boolean;
  /** Sections where a new line was stored (a replace is not one). */
  added: V2Key[];
  /** Lines taken out for the line that replaced them (every replace is named in the reply). */
  replaced: { old: string; now: string; section: V2Key }[];
  /** A figure said after a pick was settled switched the settled figure to another option (W2), as the figures read out. */
  switched?: { from: string; to: string };
  /** The figure an open pick was settled on by a figure in the reply. */
  settled?: string;
};

/** The most blood loss, in millilitres, the note takes without asking again. */
export const MAX_LOSS_ML = 5000;

/** The unit a bare figure takes from the line it corrects: litres when that line says litres, else mL. */
const unitOf = (line: { text: string } | undefined) => (line && /\b(?:litres?|liters?)\b|\d\s*l\b/i.test(line.text) ? "litres" : "mL");
const LEAD_CORRECTION = /^(?:actually|correction|sorry|i meant|make that|no wait)\b[\s,.:;-]*/i;
/** A blood-loss statement that is only a figure ("Blood loss was about 300 ml", "ebl 1.2 litres", "300"): stored as "Blood loss <figure>." (Y10). */
const SIMPLE_LOSS = /^(?:the\s+)?(?:(?:estimated\s+)?blood\s+loss|ebl|bleeding)?\s*(?:was|is|of)?\s*(?:about|around|approximately|approx\.?|~)?\s*(\d+(?:\.\d+)?)\s*(ml|mls|millilit(?:re|er)s?|cc|l|litres?|liters?)?\s*\.?$/i;
/** The blood-loss line as the note stores it: millilitres unit-normalised; litres kept as said. */
export function lossLine(text: string): string {
  const hit = SIMPLE_LOSS.exec(text.trim());
  if (!hit) return text;
  const unit = hit[2]?.toLowerCase();
  if (unit && (unit === "l" || /^lit/.test(unit))) return `Blood loss ${hit[1]} litres.`;
  const ml = parseEblMl(text);
  return ml === null ? text : `Blood loss ${ml} mL.`;
}
/** True when two lines are the same kind of fact (they share a content word that is not a number): "A 14 French drain placed." and "The drain is 16 French.". */
const sameKind = (a: string, b: string) => { const words = new Set(contentWords(a).filter((word) => !/^\d+$/.test(word))); return contentWords(b).some((word) => !/^\d+$/.test(word) && words.has(word)); };

/** A blood figure the case holds that is not in the store (the hospital OT note's, the room's): it takes part in a pick when the surgeon dictates another figure. */
export type CaseFigure = { text: string; ml: number; source: "ot_note" | "heard" | "monitor"; /** The mark the case gives the figure (the record's or the PAC's), so the pick names its real source. */ mark?: "RECORD" | "PAC" };

/**
 * Puts the facts in the note. `utterance` is what the surgeon said. A correction word at the start of a clause (or "not <old>" naming something the section holds) makes the fact replace the line it corrects:
 * the line the model named (when it is in that section), else the section's last line placed in this session (`recent`, newest last). A bare figure after a correction word in Blood loss takes the unit of that line.
 * A blood-loss figure that differs from a figure the note or the case holds stays beside it (a pick) unless the surgeon corrects. A restatement of a line of the same kind (model mode replace with the line's id) replaces it.
 */
export function placeFacts(sheet: BeatSheet, start: NoteAgentState, facts: Fact[], utterance: string, recent: string[] = [], caseFigure?: CaseFigure | null, allowBare = false): Placement {
  let state = withIds(start);
  let lines = [...(state.lines as NoteLineEx[])];
  let counter = state.nextLineId ?? 1;
  const ids: string[] = [];
  const sections: V2Key[] = [];
  const skipped: Fact[] = [];
  const touched = new Set<string>();
  let tooBig = false;
  let noUnit = false;
  const added: V2Key[] = [];
  const replaced: { old: string; now: string; section: V2Key }[] = [];
  let switched: { from: string; to: string } | undefined;
  let settled: string | undefined;
  const sameSection = (section: V2Key) => facts.filter((item) => item.section === section).length;
  for (const fact of facts) {
    // A bare figure ("500.") is a blood-loss figure only as a correction ("Actually 400") or as the answer to the question asked about blood; anywhere else ("Go with 500." with no pick open) it is no fact.
    const bareFigure = fact.section === "blood" && /^\d+(?:\.\d+)?\.?$/.test(wordsToDigits(fact.text).replace(LEAD_CORRECTION, "").trim());
    if (bareFigure && !allowBare && !correctionFor(utterance, fact.text, "", facts.length)) { skipped.push(fact); continue; }
    const slot = slotForFact(sheet, fact.section, bareFigure ? "Blood loss mL" : fact.text);
    if (!slot) { skipped.push(fact); continue; }
    const def = V2_SECTIONS.find((item) => item.key === fact.section);
    const inSlot = lines.filter((line) => line.slot === slot);
    const correcting = correctionFor(utterance, fact.text, inSlot.map((line) => `${line.text} ${line.value ?? ""}`).join(" "), facts.length);
    // The line a correction replaces.
    const named = fact.corrects ? inSlot.find((line) => line.id === fact.corrects) : undefined;
    const latest = correcting ? [...recent].reverse().map((id) => inSlot.find((line) => line.id === id)).find(Boolean) : undefined;
    const target = correcting ? named ?? latest : undefined;
    let text = fact.section === "blood" && slot === "blood_loss" ? wordsToDigits(fact.text) : fact.text;
    if (fact.section === "blood" && slot === "blood_loss") {
      // "Actually 400." is a figure in the unit of the line it corrects (mL when none).
      const bare = /^(\d+(?:\.\d+)?)\.?$/.exec(text.replace(LEAD_CORRECTION, "").trim());
      if (bare) text = `Blood loss ${bare[1]} ${correcting ? unitOf(target ?? inSlot.find((line) => figureOf(line) !== null)) : "mL"}.`;
      text = lossLine(text);
    }
    const ml = fact.section === "blood" && slot === "blood_loss" ? parseEblMl(text) : null;
    // A blood line with no figure is never stored beside a line that has one: the figure is asked for again with its unit (W4).
    if (fact.section === "blood" && slot === "blood_loss" && ml === null && (inSlot.some((line) => figureOf(line) !== null) || caseFigure)) { skipped.push(fact); noUnit = true; continue; }
    // A figure above 5000 mL is a slip of the tongue or of the ear: it goes to Not placed and the surgeon is asked to say it again.
    if (ml !== null && ml > MAX_LOSS_ML) { skipped.push(fact); tooBig = true; continue; }
    // A line the note already holds is shown again; when it is one of the open pick's options it settles the pick.
    const held = (line: NoteLineEx) => {
      const open = unresolvedConflicts(state).find((entry) => entry.slot === slot);
      const option = open?.options.find((entry) => entry.line.id === line.id);
      if (option) { state = rebuild(sheet, { ...state, picks: { ...state.picks, [slot]: option.index } }, lines, { nextLineId: counter }, touched); lines = [...(state.lines as NoteLineEx[])]; settled = pickFigure(line); }
      // A pick already settled: a figure the surgeon says again that equals another option switches the note's figure to it (W2).
      else if (!open && slot === "blood_loss" && figureOf(line) !== null && state.picks[slot] !== undefined) {
        const current = lines[state.picks[slot]];
        const to = lines.findIndex((entry) => entry.id === line.id);
        if (current && current.id !== line.id && to >= 0 && figureOf(current) !== figureOf(line)) {
          switched = { from: pickFigure(current), to: pickFigure(line) };
          state = rebuild(sheet, { ...state, picks: { ...state.picks, [slot]: to } }, lines, { nextLineId: counter }, touched);
          lines = [...(state.lines as NoteLineEx[])];
        }
      }
      ids.push(line.id as string);
      sections.push(fact.section);
    };
    const same = inSlot.find((line) => plain(line.text) === plain(text));
    if (same?.id) { held(same); continue; }
    let remove: NoteLineEx[] = [];
    let value: string | undefined;
    if (ml !== null) {
      value = `${ml} mL`;
      const equal = inSlot.find((line) => figureOf(line) === ml);
      if (equal?.id) { held(equal); continue; }
      // Two figures from different sources are a pick; a correction word replaces the figure it corrects (the surgeon's own), or every figure when no line was placed this session.
      if (correcting) remove = target && figureOf(target) !== null ? [target] : inSlot.filter((line) => figureOf(line) !== null);
      // A figure the case holds (the hospital note, the room) is another source even when the store does not hold it: the first figure that differs opens a pick (Y4).
      else if (caseFigure && caseFigure.ml !== ml && !inSlot.some((line) => figureOf(line) !== null)) {
        lines.push({ id: `n${counter++}`, slot, text: caseFigure.text, source: caseFigure.source, t_rel_ms: null, value: `${caseFigure.ml} mL`, ...(caseFigure.mark ? { mark: caseFigure.mark } : {}) });
      }
    } else {
      const none = isNoneLine(text);
      // A positive fact takes out a "None." the surgeon or the hospital note put there.
      if (def?.noneAllowed && !none) remove.push(...inSlot.filter((line) => isNoneLine(line.text)));
      if (fact.mode === "replace" && (SINGLE.has(fact.section) || (def?.noneAllowed && none))) remove.push(...inSlot);
      else if (correcting) {
        // A correction replaces a line whatever mode the model gave (Z7): the line it named, else the surgeon's own line of the section sharing the most content words (a line of the case is replaced only when the model names it), else (one fact in the section) the section's last line placed this session.
        // Words that count for "the same thing": content words that are not figures and not little words (a figure alone never makes two lines the same thing).
        const mine = new Set(contentWords(text).filter((word) => !/^\d+$/.test(word) && word !== "for"));
        const shared = (line: NoteLineEx) => contentWords(line.text).filter((word) => mine.has(word)).length;
        const best = inSlot.filter((line) => line.source === "surgeon" && !(def?.noneAllowed && isNoneLine(line.text))).map((line) => ({ line, score: shared(line) })).filter((entry) => entry.score > 0).sort((a, b) => b.score - a.score)[0]?.line;
        const hit = (named && shared(named) > 0 ? named : undefined) ?? best ?? (sameSection(fact.section) === 1 ? latest : undefined);
        if (hit && !(def?.noneAllowed && none)) remove.push(hit);
      } else if (fact.mode === "replace") {
        // A restatement with no correction word replaces a line of the same kind that the model named.
        const hit = named && sameKind(named.text, text) ? named : undefined;
        if (hit) remove.push(hit);
      }
    }
    if (remove.length) { replaced.push({ old: remove[0].text, now: text, section: fact.section }); lines = lines.filter((line) => !remove.includes(line)); }
    else added.push(fact.section);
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
  return { state: rebuild(sheet, state, lines, { nextLineId: counter }, touched), ids, sections: [...new Set(sections)], skipped, added: [...new Set(added)], replaced, ...(tooBig ? { tooBig } : {}), ...(noUnit ? { noUnit } : {}), ...(switched ? { switched } : {}), ...(settled ? { settled } : {}) };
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
  // A pick that was settled, switched or reopened (compared by the id of the line it is on).
  const pickId = (state: NoteAgentState, slot: string): string | null => { const at = state.picks[slot]; return at === undefined ? null : ((state.lines as NoteLineEx[])[at]?.id ?? null); };
  const picks = [...new Set([...Object.keys(before.picks), ...Object.keys(after.picks)])].flatMap((slot) => (pickId(before, slot) !== pickId(after, slot) ? [{ slot, was: pickId(before, slot) }] : []));
  if (!added.length && !removed.length && !unplaced.length && !unplacedRemoved.length && !picks.length) return null;
  return { added, removed, unplaced, ...(unplacedRemoved.length ? { unplacedRemoved } : {}), ...(picks.length ? { picks } : {}) };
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
  const rebuilt = rebuild(sheet, withIds(state), lines, { unplaced });
  if (!undo.picks?.length) return rebuilt;
  // The picks the change made go back to what they were.
  const picks = { ...rebuilt.picks };
  for (const pick of undo.picks) {
    const at = pick.was ? (rebuilt.lines as NoteLineEx[]).findIndex((line) => line.id === pick.was) : -1;
    if (at >= 0) picks[pick.slot] = at;
    else delete picks[pick.slot];
  }
  const restored: NoteAgentState = { ...rebuilt, picks };
  restored.draftNote = layoutDraft(sheet, restored);
  return restored;
}

/** A short account of an undo for the agent to say, in plain words, with one stop after each part. `before` is the note as it was before the undo. */
export function undoWords(undo: Undo, before: NoteAgentState): string {
  const clip = (value: string) => { const text = value.replace(/[\s.]+$/, ""); return text.length > 70 ? `${text.slice(0, 67)}...` : text; };
  // A line only rewritten for its figure (same words) is not named. Every other line the undo takes out or puts back is named.
  const quiet = new Set(undo.removed.filter((entry) => entry.quiet).map((entry) => entry.line.id));
  const went = [...(before.lines as NoteLineEx[]).filter((line) => undo.added.includes(line.id ?? "") && !quiet.has(line.id)).map((line) => line.text), ...(before.unplaced ?? []).filter((item) => undo.unplaced.includes(item.id)).map((item) => item.text)];
  const back = [...undo.removed.filter((entry) => !entry.quiet).map((entry) => entry.line.text), ...(undo.unplacedRemoved ?? []).map((item) => item.text)];
  const bits = [...went.map((text) => `Took out: ${clip(text)}.`), ...back.map((text) => `Put back: ${clip(text)}.`)];
  // A pick change on its own: the figure the note goes back to, or the pick open again.
  const pick = undo.picks?.[0];
  if (!bits.length && pick) {
    const line = pick.was ? [...(before.lines as NoteLineEx[]), ...undo.removed.map((entry) => entry.line)].find((item) => item.id === pick.was) : undefined;
    const name = pick.slot === "blood_loss" ? "Blood loss" : "The value";
    bits.push(line ? `${name} back to ${pickFigure(line)}.` : `The ${pick.slot === "blood_loss" ? "blood loss " : ""}pick is open again.`);
  }
  return ["Undone.", ...bits].join(" ");
}

const PICK_FILLER = new Set(["go", "with", "use", "take", "is", "right", "the", "it", "that", "this", "correct", "ok", "okay", "yes", "please", "i", "say", "choose", "pick", "keep", "final", "figure", "blood", "loss", "ebl", "was", "be", "would", "like", "one", "a", "of", "and", "so", "then", "its", "it's", "that's", "thats", "mine", "my", "about", "around", "approximately", "only", "just"]);
/** The words that choose among the options of a pick. */
const CHOICE_WORDS = new Set(["mine", "my", "surgeon", "said", "hospital", "hospitals", "hospital's", "theirs", "their", "record", "records", "record's", "ot", "note", "original", "room", "rooms", "room's", "heard", "first", "second", "third", "earlier", "older", "old", "previous", "later", "latest", "new", "newer", "last"]);

/** How a surgeon line is read out: the unit as said ("1.2 litres"); the other lines as their value. */
export function pickFigure(line: { value?: string; text: string; source?: string }): string {
  const litres = line.source === "surgeon" ? /(\d+(?:\.\d+)?)\s*(?:litres?|liters?|l)\b/i.exec(line.text) : null;
  return litres ? `${litres[1]} ${Number(litres[1]) === 1 ? "litre" : "litres"}` : line.value ?? line.text;
}

/** The options of a pick in the order the agent reads them out (each figure once): "the first one" and "the second one" mean this order (Z4). */
export function readOrder<T extends { line: { value?: string; text: string; source?: string } }>(options: T[]): T[] {
  const seen = new Set<string>();
  return options.filter((option) => { const said = pickFigure(option.line); if (seen.has(said)) return false; seen.add(said); return true; });
}

/** The figures of a reply, as millilitres: each number, and the number times 1000 when it is a small decimal or said in litres. */
function replyFigures(text: string): number[] {
  const out: number[] = [];
  for (const hit of text.matchAll(/(\d+(?:\.\d+)?)\s*(ml|mls|millilit(?:re|er)s?|cc|l|litres?|liters?)?\b/gi)) {
    const n = Number(hit[1]);
    const litres = hit[2] ? /^l/i.test(hit[2]) : false;
    out.push(litres ? Math.round(n * 1000) : Math.round(n));
    if (!hit[2] && !Number.isInteger(n) && n < 20) out.push(Math.round(n * 1000));
  }
  return out;
}

export type PickReply = { state: NoteAgentState; say: string; /** A figure in no option: the agent says the options again. */ repeat?: boolean; /** A new blood-loss figure (a fact line of the surgeon's, to be placed as another option). */ add?: string };

/** Settles the open pick on one option. */
export function settlePick(sheet: BeatSheet, state: NoteAgentState, slot: string, index: number): NoteAgentState {
  const picked: NoteAgentState = { ...state, picks: { ...state.picks, [slot]: index } };
  picked.draftNote = layoutDraft(sheet, picked);
  return picked;
}

/**
 * A short reply (at most 8 words) settles an open pick, by code, only when every word other than the figure or the choice word is pick filler ("300", "go with 500", "500 is right", "the second one", "mine", "the hospital's").
 * Any other word and the reply is sorted as usual (null here). A figure in no option, said with a unit or as "neither, it was N", is a new figure (`add`): it becomes another option and the agent asks again (Z5); a bare figure
 * in no option is not stored: `repeat` is true. first, second and third are the order the agent read the options out (Z4). Null when no pick is open.
 */
export function resolvePick(sheet: BeatSheet, state: NoteAgentState, text: string): PickReply | null {
  const open = unresolvedConflicts(state)[0];
  if (!open) return null;
  const lower = text.toLowerCase();
  const said = plain(text);
  if (!said || said.split(" ").length > 8 || isCorrection(text)) return null;
  const spoken = readOrder([...open.options].sort((a, b) => a.index - b.index));
  const ordered = [...open.options].sort((a, b) => a.index - b.index);
  const rest = plain(lower.replace(/\d+(?:\.\d+)?|\b(?:ml|mls|cc|l|litres?|liters?|millilit(?:re|er)s?)\b/g, " ")).split(" ").filter((word) => word && !PICK_FILLER.has(word) && !CHOICE_WORDS.has(word) && word !== "neither");
  if (rest.length) return null;
  const neither = /\bneither\b/.test(said);
  const mine = /\b(?:mine|my figure|my|surgeon|i said)\b/.test(said);
  const theirs = /\b(?:hospital|hospitals|hospital's|theirs|their|record|records|record's|ot note|original)\b/.test(said);
  const room = /\b(?:room|rooms|room's|heard)\b/.test(said);
  const ordinal = /\b(first|second|third)\b/.exec(said)?.[1];
  const early = /\b(?:earlier|older|old|previous)\b/.test(said);
  const late = /\b(?:later|latest|new|newer|last)\b/.test(said);
  const words = Number(mine) + Number(theirs) + Number(room) + Number(Boolean(ordinal)) + Number(early || late);
  let chosen: typeof ordered = [];
  if (words > 0) {
    if (words > 1 || (early && late) || neither) return null;
    if (ordinal) { const one = spoken[["first", "second", "third"].indexOf(ordinal)]; chosen = one ? [one] : []; }
    else if (early || late) chosen = [early ? ordered[0] : ordered[ordered.length - 1]];
    else if (mine) chosen = ordered.filter((option) => option.line.source === "surgeon");
    else if (room) chosen = ordered.filter((option) => option.line.source === "heard");
    else chosen = ordered.filter((option) => option.line.source !== "surgeon" && option.line.source !== "heard");
  } else {
    const figures = replyFigures(lower);
    if (!figures.length) return null;
    chosen = ordered.filter((option) => { const mlOption = figureOf(option.line); return mlOption !== null && figures.includes(mlOption); });
    if (!chosen.length) {
      const hit = /(\d+(?:\.\d+)?)\s*(ml|mls|millilit(?:re|er)s?|cc|l|litres?|liters?)?\b/i.exec(lower);
      const numbers = new Set([...lower.matchAll(/\d+(?:\.\d+)?/g)].map((item) => item[0]));
      // A new figure: said with a blood unit, or as "neither, it was N". One figure only.
      if (hit && numbers.size === 1 && (hit[2] || neither)) {
        const litres = hit[2] ? /^l/i.test(hit[2]) : !Number.isInteger(Number(hit[1])) && Number(hit[1]) < 20;
        return { state, say: "", add: litres ? `Blood loss ${hit[1]} litres.` : `Blood loss ${Math.round(Number(hit[1]))} mL.` };
      }
      return { state, say: "", repeat: true };
    }
  }
  if (chosen.length !== 1) return null;
  return { state: settlePick(sheet, state, open.slot, chosen[0].index), say: `Using ${chosen[0].line.value ?? chosen[0].line.text}.` };
}
