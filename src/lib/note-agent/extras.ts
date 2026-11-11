import lapSheet from "../../../lib/note-agent/lap-chole-beat-sheet.json";
import extrasJson from "./sheet-extras.json";
import type { CaseEvent, CaseManifest, NoteSeed, NoteSeedSource, TranscriptLine } from "@/lib/case-types";
import { englishText, hasEnglish, isClinical } from "@/lib/transcript";
import {
  LAP_SHEET_ID,
  bySlot,
  emptyState,
  layoutDraft,
  resolveNoteSheet,
  type BeatSheet,
  type BeatSlot,
  type NoteAgentState,
  type NoteLine,
} from "@/lib/note-agent";

/** A sentence of the note with the ids of the record lines it came from. */
export type NoteLineEx = NoteLine & {
  /** Every record id behind the sentence: transcript lines, events. Kept through edits and into the signed note. */
  cites?: string[];
  /** The proposal this sentence was inserted from. */
  from?: string;
};

/** A sentence the pack already holds for a slot (or for no slot). */
export type Candidate = {
  id: string;
  /** Null: the line belongs to no slot of this sheet. */
  slot: string | null;
  text: string;
  source: NoteSeedSource;
  t_rel_ms: number | null;
  cite?: string;
  cites: string[];
  value?: string;
  role?: string;
};

type Extra = {
  extra_slots: { id: string; label: string; open_q: string; listen: string[] }[];
  say: Record<string, string>;
  never_ask: string[];
  nabh: NabhElement[];
  not_on_sheet?: string[];
};
export type NabhElement = { id: string; element: string; slots?: string[]; by?: "record" | "sign"; match?: string };

const EXTRAS = extrasJson.sheets as unknown as Record<string, Extra>;
export const QUESTION_CAP = extrasJson.cap_per_session;

/** The sheet with its extra slots, its spoken questions and its question policy. The lap sheet keeps its own gap policy. */
export function mergedSheet(sheet: BeatSheet): BeatSheet {
  const extra = EXTRAS[sheet.id];
  if (!extra || sheet.id === LAP_SHEET_ID) return sheet;
  const slots: BeatSlot[] = [
    ...sheet.slots,
    ...extra.extra_slots.filter((add) => !sheet.slots.some((slot) => slot.id === add.id)).map((add): BeatSlot => ({
      id: add.id,
      label: add.label,
      open_q: add.open_q,
      listen: add.listen,
      vlp: false,
      mouth: { allowed_if: "never", say: null },
    })),
  ].map((slot) => {
    const say = extra.say[slot.id] ?? null;
    return say ? { ...slot, mouth: { allowed_if: "record and proposals hold nothing for this required element", say } } : slot;
  });
  const order = (extra.nabh ?? []).flatMap((element) => element.slots ?? []).filter((id, index, all) => all.indexOf(id) === index);
  return {
    ...sheet,
    slots,
    policy: { ...sheet.policy, max_gap_questions_per_session: QUESTION_CAP, mouth_priority: order, never_mouth: extra.never_ask },
  };
}

/** The sheet a manifest names, with the extras applied. */
export function resolveSheet(manifest: Pick<CaseManifest, "note_agent" | "flag" | "procedure" | "case_id">): { sheet: BeatSheet; noteCase: string } | null {
  const found = resolveNoteSheet(manifest);
  return found ? { sheet: mergedSheet(found.sheet), noteCase: found.noteCase } : null;
}

/** Every line any sheet may speak, and nothing else. */
export function speakableLines(): Set<string> {
  const lines = new Set<string>();
  for (const slot of (lapSheet as BeatSheet).slots) if (slot.mouth.say) lines.add(slot.mouth.say);
  for (const extra of Object.values(EXTRAS)) for (const say of Object.values(extra.say)) lines.add(say);
  return lines;
}

export function nabhList(sheet: BeatSheet): NabhElement[] {
  return EXTRAS[sheet.id]?.nabh ?? [];
}

/** NABH elements the lap beat sheet has no slot for (reported, never listed as empty). */
export function notOnSheet(sheet: BeatSheet): string[] {
  return EXTRAS[sheet.id]?.not_on_sheet ?? [];
}

const lineOf = (state: NoteAgentState) => state.lines as NoteLineEx[];

function elementMet(sheet: BeatSheet, state: NoteAgentState, element: NabhElement): boolean {
  if (element.by) return true;
  const slots = element.slots ?? [];
  if (!bySlot(sheet)) return slots.some((id) => state.slots[id] && state.slots[id] !== "empty");
  const pattern = element.match ? new RegExp(element.match, "i") : null;
  return lineOf(state).some((line) => slots.includes(line.slot) && (!pattern || pattern.test(line.text)));
}

/** The required elements nothing in the note covers yet, each with the slot to jump to. */
export function nabhMissing(sheet: BeatSheet, state: NoteAgentState): { id: string; element: string; slot: string }[] {
  return nabhList(sheet).flatMap((element) => (elementMet(sheet, state, element) || !element.slots?.length ? [] : [{ id: element.id, element: element.element, slot: element.slots[0] }]));
}

/** The jump target for an element: the first of its slots that has a label on the sheet. */
export function jumpSlot(sheet: BeatSheet, slotId: string) {
  return sheet.slots.some((slot) => slot.id === slotId) ? slotId : null;
}

// ---- Proposals --------------------------------------------------------------------------------------------------

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** How many of the slot's listen terms the text holds, as word starts ("intubat" matches "intubation"; "ml" needs a whole word). */
function termHits(slot: BeatSlot, text: string) {
  return slot.listen.filter((term) => {
    const word = escapeRegExp(term.toLowerCase());
    return new RegExp(`\\b${word}${term.length <= 3 ? "\\b" : ""}`, "i").test(text);
  }).length;
}

/** The slot a free sentence belongs to: the most listen terms, the earlier slot on a tie; null when none. */
export function matchSlot(sheet: BeatSheet, text: string): string | null {
  let best: { id: string; hits: number } | null = null;
  for (const slot of sheet.slots) {
    const hits = termHits(slot, text);
    if (hits > (best?.hits ?? 0)) best = { id: slot.id, hits };
  }
  return best?.id ?? null;
}

const MONITOR_EVENT_KINDS = new Set(["physio", "alarm"]);
const sentenceCase = (text: string) => text.trim().replace(/\s+/g, " ").replace(/^./, (c) => c.toUpperCase());

/**
 * Every sentence the pack holds that can go in a note: the seed items, the clinical transcript lines the seed does not cite,
 * and monitor events the seed does not already hold. Deterministic ids, so a client and a server agree on them.
 */
export function buildCandidates(
  sheet: BeatSheet,
  seed: NoteSeed | null | undefined,
  transcript: TranscriptLine[] | null | undefined,
  events: CaseEvent[] | null | undefined,
): Candidate[] {
  const known = new Set(sheet.slots.map((slot) => slot.id));
  const out: Candidate[] = [];
  const citedLines = new Set<string>();
  const seededTimes = new Set<number>();
  if (seed && seed.sheet === sheet.id) {
    seed.items.forEach((item, index) => {
      if (!known.has(item.slot)) return;
      if (item.cite) citedLines.add(item.cite);
      if (item.source === "monitor" && item.t_rel_ms !== null) seededTimes.add(item.t_rel_ms);
      out.push({
        id: `s${index}`,
        slot: item.slot,
        text: item.text,
        source: item.source,
        t_rel_ms: item.t_rel_ms,
        ...(item.cite ? { cite: item.cite } : {}),
        cites: item.cite ? [item.cite] : [],
        ...(item.value ? { value: item.value } : {}),
      });
    });
  }
  for (const line of transcript ?? []) {
    if (!isClinical(line) || citedLines.has(line.id)) continue;
    // Only a line with an English rendering (or one spoken in English) can be a sentence of the note.
    if (!hasEnglish(line) && line.lang !== "en") continue;
    const text = sentenceCase(englishText(line));
    if (text.split(/\s+/).length < 4 || !/[a-z]/i.test(text)) continue;
    out.push({ id: `l${line.id}`, slot: matchSlot(sheet, text), text, source: "heard", t_rel_ms: line.t_rel_ms, cite: line.id, cites: [line.id], role: line.role });
  }
  for (const event of events ?? []) {
    if (!MONITOR_EVENT_KINDS.has(event.kind) || !event.note?.trim() || seededTimes.has(event.t_start)) continue;
    const text = sentenceCase(event.note);
    const slot = matchSlot(sheet, text);
    if (!slot) continue;
    out.push({ id: `e${event.id}`, slot, text, source: "monitor", t_rel_ms: event.t_start, cites: [event.id] });
  }
  return out;
}

/** Candidates that are not in the note yet, by slot, and the clinical lines that belong to no slot. */
export function openProposals(candidates: Candidate[], state: NoteAgentState): { bySlot: Record<string, Candidate[]>; notPlaced: Candidate[] } {
  const used = new Set(lineOf(state).flatMap((line) => (line.from ? [line.from] : [])));
  const open = candidates.filter((candidate) => !used.has(candidate.id));
  const grouped: Record<string, Candidate[]> = {};
  for (const candidate of open) if (candidate.slot) (grouped[candidate.slot] ??= []).push(candidate);
  return { bySlot: grouped, notPlaced: open.filter((candidate) => !candidate.slot) };
}

/** Slot ids with no sentence in the note and no proposal waiting: nothing in the record fills them. */
export function slotsWithNothing(sheet: BeatSheet, state: NoteAgentState, candidates: Candidate[]): string[] {
  const { bySlot: waiting } = openProposals(candidates, state);
  return sheet.slots.map((slot) => slot.id).filter((id) => !lineOf(state).some((line) => line.slot === id) && !waiting[id]?.length);
}

/** The state a note opens with: what the seed pre-writes today, each sentence tagged with the proposal it is. */
export function startState(caseId: string, sheet: BeatSheet, seed: NoteSeed | null | undefined, candidates: Candidate[]): NoteAgentState {
  const state = emptyState(caseId, sheet, seed);
  const seeded = new Map(candidates.filter((candidate) => candidate.id.startsWith("s")).map((candidate) => [`${candidate.slot}\u0000${candidate.text}`, candidate]));
  const lines = lineOf(state).map((line): NoteLineEx => {
    const match = seeded.get(`${line.slot}\u0000${line.text}`);
    return match ? { ...line, from: match.id, cites: match.cites } : line;
  });
  return { ...state, lines };
}

// ---- Edits (pure; the route applies them to the stored state) ---------------------------------------------------

const MAX_LINE = 600;
export class NoteEditError extends Error {}

function relayout(sheet: BeatSheet, state: NoteAgentState, lines: NoteLineEx[], picks: Record<string, number>): NoteAgentState {
  const slots = { ...state.slots };
  for (const slot of sheet.slots) {
    const has = lines.some((line) => line.slot === slot.id);
    if (has && (slots[slot.id] === "empty" || slots[slot.id] === "asked")) slots[slot.id] = "heard";
    if (!has && slots[slot.id] === "heard") slots[slot.id] = "empty";
  }
  const next: NoteAgentState = { ...state, slots, lines, picks };
  next.draftNote = layoutDraft(sheet, next);
  return next;
}

function assertOpen(sheet: BeatSheet, state: NoteAgentState) {
  if (state.signed) throw new NoteEditError("This note is signed");
  if (!bySlot(sheet)) throw new NoteEditError("This sheet has no slot layout");
}

/** Put a proposal in a slot. The proposal's own slot unless the surgeon names one. */
export function insertCandidate(sheet: BeatSheet, state: NoteAgentState, candidate: Candidate, slotId?: string | null): NoteAgentState {
  assertOpen(sheet, state);
  const slot = slotId ?? candidate.slot;
  if (!slot || !sheet.slots.some((item) => item.id === slot)) throw new NoteEditError("Choose a slot for this sentence");
  if (lineOf(state).some((line) => line.from === candidate.id)) return state;
  const line: NoteLineEx = {
    slot,
    text: candidate.text,
    source: candidate.source,
    t_rel_ms: candidate.t_rel_ms,
    ...(candidate.cite ? { cite: candidate.cite } : {}),
    ...(candidate.value ? { value: candidate.value } : {}),
    cites: candidate.cites,
    from: candidate.id,
  };
  return relayout(sheet, state, [...lineOf(state), line], { ...state.picks });
}

/** New wording for a sentence. Its source, time and citation ids stay. */
export function editLine(sheet: BeatSheet, state: NoteAgentState, index: number, text: string): NoteAgentState {
  assertOpen(sheet, state);
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean || clean.length > MAX_LINE) throw new NoteEditError("A sentence needs 1 to 600 characters");
  const lines = lineOf(state);
  if (!Number.isInteger(index) || index < 0 || index >= lines.length) throw new NoteEditError("No such sentence");
  return relayout(sheet, state, lines.map((line, at) => (at === index ? { ...line, text: clean } : line)), { ...state.picks });
}

/** Take a sentence out. Its proposal is offered again. */
export function removeLine(sheet: BeatSheet, state: NoteAgentState, index: number): NoteAgentState {
  assertOpen(sheet, state);
  const lines = lineOf(state);
  if (!Number.isInteger(index) || index < 0 || index >= lines.length) throw new NoteEditError("No such sentence");
  const picks: Record<string, number> = {};
  for (const [slot, at] of Object.entries(state.picks)) {
    if (at === index) continue;
    picks[slot] = at > index ? at - 1 : at;
  }
  return relayout(sheet, state, lines.filter((_, at) => at !== index), picks);
}

/** The surgeon's answer to the question that was asked: it goes in the slot it asked about. */
export function answerQuestion(sheet: BeatSheet, state: NoteAgentState, text: string): NoteAgentState {
  assertOpen(sheet, state);
  const slot = state.pendingQuestionSlot;
  const clean = sentenceCase(text);
  if (!slot || !clean) throw new NoteEditError("No question is waiting");
  const line: NoteLineEx = { slot, text: clean.slice(0, MAX_LINE), source: "none", t_rel_ms: null };
  const next = relayout(sheet, state, [...lineOf(state), line], { ...state.picks });
  return { ...next, pendingQuestionSlot: null, slots: { ...next.slots, [slot]: "heard" } };
}

// ---- Questions --------------------------------------------------------------------------------------------------

/**
 * The next question to speak on a slot sheet: the first required element, in dictation order, that the note does not cover
 * and the record does not hold a proposal for. One question per slot, none past the cap, none while one is waiting.
 */
export function nextQuestion(sheet: BeatSheet, state: NoteAgentState, candidates: Candidate[]): BeatSlot | null {
  if (!bySlot(sheet) || sheet.id === LAP_SHEET_ID || state.signed || state.pendingQuestionSlot) return null;
  if (state.questionsAsked >= sheet.policy.max_gap_questions_per_session) return null;
  const { bySlot: waiting } = openProposals(candidates, state);
  for (const element of nabhList(sheet)) {
    if (element.by || !element.slots || elementMet(sheet, state, element)) continue;
    const pattern = element.match ? new RegExp(element.match, "i") : null;
    const held = element.slots.some((id) => (waiting[id] ?? []).some((candidate) => !pattern || pattern.test(candidate.text)));
    if (held) continue;
    const slot = element.slots.map((id) => sheet.slots.find((item) => item.id === id)).find((item) => item?.mouth.say && !sheet.policy.never_mouth.includes(item.id) && state.slots[item.id] !== "asked");
    if (slot) return slot;
  }
  return null;
}

/** Mark the slot as asked and count the question. */
export function markAsked(state: NoteAgentState, slot: BeatSlot): NoteAgentState {
  return { ...state, questionsAsked: state.questionsAsked + 1, pendingQuestionSlot: slot.id, slots: { ...state.slots, [slot.id]: "asked" } };
}
