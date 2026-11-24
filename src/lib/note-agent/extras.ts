import nabhJson from "../../../lib/note-agent/nabh-elements.json";
import { parseEblMl } from "@/lib/risk";
import type { CaseEvent, CaseManifest, NoteSeed, NoteSeedSource, TranscriptLine } from "@/lib/case-types";
import { SPEECH_LEAD, classifyRoom, fitsPostop } from "./relevance";
import { NOT_AN_OPERATION, sectionOf, slotForSection, type V2Key } from "@/lib/op-note/sections";
import { englishText, hasEnglish, isClinical } from "@/lib/transcript";
import {
  LAP_SHEET_ID,
  allSheets,
  bySlot,
  emptyState,
  layoutDraft,
  resolveNoteSheet,
  withIds,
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
  /** The record's or the PAC's own mark for a figure the case holds, so a pick names the real source (not "the hospital note"). */
  mark?: "RECORD" | "PAC";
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

/** What the pack's own record (meta, manifest) already says; asked for never, offered as a sentence to confirm. */
export type RecordFacts = { procedure?: string | null; team?: { role: string; name?: string }[] | null };

/** The facts the manifest and meta already hold, in the shape the proposals take them. */
export function recordFacts(manifest: { procedure?: string }, meta?: { procedure?: string; team?: { role: string; name?: string }[] | null } | null): RecordFacts {
  return { procedure: meta?.procedure?.trim() || manifest.procedure?.trim() || null, team: meta?.team ?? null };
}

export type NabhElement = { id: string; element: string; slots?: string[]; by?: "record" | "sign"; match?: string };

type NabhFile = {
  elements: { id: string; element: string; by?: "record" | "sign" }[];
  sheets: Record<string, Record<string, { slots: string[]; match?: string }>>;
};
const NABH = nabhJson as unknown as NabhFile;

/** The sheet a manifest names. The sheets carry their own slots, spoken lines, never-ask list, order and cap. */
export function resolveSheet(manifest: Pick<CaseManifest, "note_agent" | "flag" | "procedure" | "case_id">) {
  return resolveNoteSheet(manifest);
}

/** Every line any sheet may speak, and nothing else. */
export function speakableLines(): Set<string> {
  const lines = new Set<string>();
  for (const sheet of allSheets()) for (const slot of sheet.slots) if (slot.mouth.say) lines.add(slot.mouth.say);
  return lines;
}

/** The required elements as this sheet covers them, in the list's own order. An element the sheet has no slot for is left out. */
export function nabhList(sheet: BeatSheet): NabhElement[] {
  const mapped = NABH.sheets[sheet.id] ?? {};
  // The surgeon-mode sheet adds slots of its own to the elements they belong to.
  const added: Record<string, string[]> = { team: ["surgeon", "assistant", "anaesthetist"], anaesthesia: ["anaesthetist"], procedure: ["steps"], postop_instructions: [] };
  return NABH.elements.flatMap((element): NabhElement[] => {
    if (element.by) return [{ ...element }];
    const cover = mapped[element.id];
    const more = (added[element.id] ?? []).filter((id) => sheet.slots.some((slot) => slot.id === id) && !cover?.slots.includes(id));
    return cover ? [{ id: element.id, element: element.element, slots: [...cover.slots, ...more], ...(cover.match ? { match: cover.match } : {}) }] : [];
  });
}

/** Required elements the sheet has no slot for (reported, never listed as empty). */
export function notOnSheet(sheet: BeatSheet): string[] {
  const mapped = NABH.sheets[sheet.id] ?? {};
  return NABH.elements.filter((element) => !element.by && !mapped[element.id]).map((element) => element.element);
}

/** Every required element name, once. */
export function nabhElementNames(): string[] {
  return NABH.elements.map((element) => element.element);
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
/** A unit alone (mL, cc, mg) never places a sentence: a volume or a dose says nothing about which element it belongs to. */
const UNIT_ONLY = /^(?:m?l|cc|ccs|mls?|mg|mcg|g|kg|mm|cm|units?)$/i;
export function termHits(slot: BeatSlot, text: string) {
  return slot.listen.filter((term) => !UNIT_ONLY.test(term.trim())).filter((term) => {
    const word = escapeRegExp(term.toLowerCase());
    return new RegExp(`\\b${word}${term.length <= 3 ? "\\b" : ""}`, "i").test(text);
  }).length;
}

/** The slot a free sentence belongs to: the most listen terms, the earlier slot on a tie; null when none. */
export function matchSlot(sheet: BeatSheet, text: string, skip?: ReadonlySet<string>): string | null {
  let best: { id: string; hits: number } | null = null;
  for (const slot of sheet.slots) {
    if (skip?.has(slot.id)) continue;
    const hits = termHits(slot, text);
    if (hits > (best?.hits ?? 0)) best = { id: slot.id, hits };
  }
  return best?.id ?? null;
}

/**
 * The element a spoken span belongs to: its listen terms, and Blood loss only when the span is a blood-loss or haemostasis event or says
 * blood, bleeding, loss or EBL. A volume alone (a 30 mL IV order) is never blood loss. A transfusion is not blood loss either.
 */
export function spokenSlot(sheet: BeatSheet, kind: string | undefined, text: string, skip?: ReadonlySet<string>): string | null {
  const slot = matchSlot(sheet, text, skip);
  if (slot !== "blood_loss") return slot;
  const bloodKind = /blood ?loss|haemostasis|hemostasis/i.test(kind ?? "");
  const says = /\b(?:blood|bleed\w*|bled|loss|ebl)\b/i.test(text);
  if (/transfus|\bprbc\b|\bprpc\b|units? of blood|bags? of blood/i.test(text) && sheet.slots.some((item) => item.id === "transfusion")) return "transfusion";
  return bloodKind || says ? slot : null;
}

/**
 * The team slots. Words spoken in the room never place into them: the surgeon, the assistant and the anaesthetist come from the record,
 * the booking and meta.team only (a listen term such as "incision" or "count" also matched a person word and sent operative events to Team).
 */
export const TEAM_SLOTS: ReadonlySet<string> = new Set(["surgeon_assistants", "surgeon", "assistant", "anaesthetist"]);

// ---- The relevance check for room speech (spec 3): a short statement of fact, not chat, a question, an order or a plan ------------------------------------

/** The longest line the note takes from speech, after trimming to the sentence that carries the fact. */
export const MAX_FACT = 200;

/** The first sentence of the text that carries one of the slot's listen terms (the first sentence when the slot is unknown or none carries one). */
function factSentence(text: string, slot?: BeatSlot | null): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const parts = clean.split(/(?<=[.!?])\s+/).filter(Boolean);
  if (parts.length <= 1) return clean;
  return (slot && parts.find((part) => termHits(slot, part) > 0)) || parts[0];
}

/**
 * The fact a line of room speech states for the slot, trimmed to one sentence, or null when the line is a question, an order or request, a plan, too short (under four words) or too long.
 * The rules are classifyRoom's (relevance.ts). A slot that maps to Post-operative instructions takes plans and orders: they are its content; a question never goes in.
 */
export function factOf(text: string, slot?: BeatSlot | null): string | null {
  const fact = factSentence(text, slot);
  const bare = fact.replace(SPEECH_LEAD, "").trim();
  if (!bare || fact.length > MAX_FACT) return null;
  if (slot && sectionOf(slot.id) === "postop") return fitsPostop(fact) ? fact : null;
  return classifyRoom(fact) === "fact" ? fact : null;
}

/**
 * A room line the AI builder already wrote ("Report: dense adhesions here"): kept unless it is a question, an order or request, a plan, or over the limit. The four-word floor of a fact is not
 * applied to it (the builder's own lines are short on purpose: "28 kg"); the proposals from raw speech (buildCandidates) keep the floor.
 */
export function isRoomFact(text: string): boolean {
  const fact = factSentence(text, null);
  if (!fact.replace(SPEECH_LEAD, "").trim() || fact.length > MAX_FACT) return false;
  const kind = classifyRoom(fact);
  return kind === "fact" || kind === "short";
}

/** True when the line states a fact the note can take: short, one sentence of fact, not a question, an order or a plan. */
export const isNoteFact = (text: string, slot?: BeatSlot | null): boolean => factOf(text, slot) !== null;

// ---- Room speech classified by the model (P3): the classes replace the relevance rules for proposals and AI-draft HEARD lines ---------------------------------

export type RoomClassName = "fact" | "question" | "order" | "plan" | "chat";
/** What the room classifier said of one line: its class and the section of the note it belongs to (null: none). */
export type RoomEntry = { class: RoomClassName; section: V2Key | null };
/** The class of a line of room speech by its text, or null when no classification is held for it (no model answer yet): such a line becomes nothing. */
export type RoomLookup = (text: string) => RoomEntry | null;
/** A lookup that holds nothing: used where no classification is available, so no room line is offered. */
export const NO_ROOM_CLASSES: RoomLookup = () => null;

/** The section a classified line goes to, or null. Facts go to their section; plans and orders only to Post-operative instructions. The team and the signature never take room speech. */
export function roomSection(entry: RoomEntry | null): V2Key | null {
  if (!entry?.section || entry.section === "team" || entry.section === "signature") return null;
  if (entry.class === "fact") return entry.section;
  return (entry.class === "plan" || entry.class === "order") && entry.section === "postop" ? "postop" : null;
}

const TRANSFUSION_WORDS = /transfus|\bprbc\b|\bprpc\b|units? of (?:blood|red)|bags? of blood|red cells?|blood given|no blood/i;
/** The slot of the sheet a line of the section goes to; blood given and blood loss share one section, and a transfusion line goes to the blood-given slot when the sheet has one. */
export function slotForFact(sheet: Pick<BeatSheet, "slots">, section: V2Key, text: string): string | null {
  if (section === "blood" && TRANSFUSION_WORDS.test(text)) {
    const given = ["blood_given", "transfusion"].find((id) => sheet.slots.some((slot) => slot.id === id));
    if (given) return given;
  }
  // A team line goes to the slot of the person it names, so the role shown beside it is the right one: the first slot of the section (the surgeon) takes only what names no other role.
  if (section === "team") {
    const has = (id: string) => sheet.slots.some((slot) => slot.id === id);
    if (/\bassistants?\b/i.test(text) && has("assistant")) return "assistant";
    if (/\ban(?:a)?esthetists?\b/i.test(text) && has("anaesthetist")) return "anaesthetist";
    if (/\ban(?:a)?esthesia\b/i.test(text) && !/\bsurgeon\b/i.test(text) && has("anaesthesia")) return "anaesthesia";
    if (/\ban(?:a)?esthesia\b/i.test(text) && !/\bsurgeon\b/i.test(text) && has("anaesthesia_airway")) return "anaesthesia_airway";
  }
  return slotForSection(sheet, section);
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
  record?: RecordFacts | null,
  /** The room classifier's verdicts. Undefined: the relevance rules of relevance.ts (the risk and Case history readers, scripts). Given (even empty): only a line classified as a fact is offered, in its classified section; never a rule. */
  classes?: RoomLookup | null,
): Candidate[] {
  const known = new Set(sheet.slots.map((slot) => slot.id));
  const legacy = classes === undefined;
  const lookup: RoomLookup = classes ?? NO_ROOM_CLASSES;
  /** The slot and the one-sentence fact of a line the classifier took; null when it did not (or no classification is held). */
  const classed = (whole: string): { slot: string; text: string } | null => {
    const section = roomSection(lookup(whole));
    const slot = section ? slotForFact(sheet, section, whole) : null;
    const slotObj = slot ? sheet.slots.find((item) => item.id === slot) : null;
    if (!slot || TEAM_SLOTS.has(slot)) return null;
    const fact = factSentence(whole, slotObj);
    // The sentence that is shown decides: one that ends in "?" is a question, whatever the rest of the line holds (Z10).
    if (/\?["”')\s]*$/.test(fact.trim())) return null;
    return fact.replace(SPEECH_LEAD, "").trim() && fact.length <= MAX_FACT ? { slot, text: fact } : null;
  };
  const out: Candidate[] = [];
  const citedLines = new Set<string>();
  const seededTimes = new Set<number>();
  if (seed && seed.sheet === sheet.id) {
    seed.items.forEach((item, index) => {
      if (!known.has(item.slot)) return;
      if (item.cite) citedLines.add(item.cite);
      // The Surgeon note never offers a line from the monitor.
      if (!legacy && item.source === "monitor") return;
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
  // What the pack's own record already says is offered as a sentence to confirm, so it is never asked for.
  const seededSlots = new Set(out.map((candidate) => candidate.slot));
  const procedure = record?.procedure?.trim();
  if (procedure && !NOT_AN_OPERATION.test(procedure) && known.has("procedure_performed") && !seededSlots.has("procedure_performed")) {
    out.push({ id: "mprocedure", slot: "procedure_performed", text: `${sentenceCase(procedure).replace(/[.!?]+$/, "")}.`, source: "ot_note", t_rel_ms: null, cites: [] });
  }
  const named = (record?.team ?? []).filter((member) => member.name?.trim());
  if (named.length && known.has("surgeon_assistants") && !seededSlots.has("surgeon_assistants")) {
    out.push({ id: "mteam", slot: "surgeon_assistants", text: `${named.map((member) => `${member.role}: ${member.name!.trim()}`).join("; ")}.`, source: "ot_note", t_rel_ms: null, cites: [] });
  }
  // A recorded case with no seed: what was said in the room is read from the pack's spoken spans, each mapped to the sheet's
  // element by its listen terms, so a blood loss said aloud is offered under Blood loss. A span that only repeats a longer one is left out.
  if (!(seed && seed.sheet === sheet.id)) {
    const spans = (events ?? []).filter((event) => event.lines?.length && !MONITOR_EVENT_KINDS.has(event.kind) && event.kind !== "process" && event.label?.trim());
    const slotOfSpan = (event: CaseEvent) => (legacy ? spokenSlot(sheet, event.kind, sentenceCase(event.label), TEAM_SLOTS) : classed(sentenceCase(event.label))?.slot ?? null);
    for (const event of spans) {
      const lines = event.lines as string[];
      const found = legacy ? null : classed(sentenceCase(event.label));
      const slot = legacy ? slotOfSpan(event) : found?.slot ?? null;
      const text = legacy ? (slot ? factOf(sentenceCase(event.label), sheet.slots.find((item) => item.id === slot)) : null) : found?.text ?? null;
      // A slot the record's own facts already fill (the procedure, the team) is not offered a spoken sentence as well.
      if (!slot || !text || text.split(/\s+/).length < 4 || out.some((item) => item.slot === slot && item.source === "ot_note")) continue;
      const longer = spans.some((other) => other !== event && other.lines!.length > lines.length && lines.every((id) => other.lines!.includes(id)) && slotOfSpan(other) === slot);
      if (longer) continue;
      lines.forEach((id) => citedLines.add(id));
      out.push({ id: `v${event.id}`, slot, text, source: "heard", t_rel_ms: event.t_start, cite: lines[0], cites: [event.id, ...lines] });
    }
  }
  for (const line of transcript ?? []) {
    if (!isClinical(line) || citedLines.has(line.id)) continue;
    // Only a line with an English rendering (or one spoken in English) can be a sentence of the note.
    if (!hasEnglish(line) && line.lang !== "en") continue;
    const whole = sentenceCase(withoutProfanity(englishText(line)));
    if (whole.split(/\s+/).length < 4 || !/[a-z]/i.test(whole) || isFiller(whole)) continue;
    const found = legacy ? null : classed(whole);
    const slot = legacy ? matchSlot(sheet, whole, TEAM_SLOTS) : found?.slot ?? null;
    const text = legacy ? factOf(whole, slot ? sheet.slots.find((item) => item.id === slot) : null) : found?.text ?? null;
    if (!text || text.split(/\s+/).length < 4) continue;
    if (!legacy && !slot) continue;
    out.push({ id: `l${line.id}`, slot, text, source: "heard", t_rel_ms: line.t_rel_ms, cite: line.id, cites: [line.id], role: line.role });
  }
  for (const event of events ?? []) {
    if (!MONITOR_EVENT_KINDS.has(event.kind) || !event.note?.trim() || seededTimes.has(event.t_start)) continue;
    // A line from the monitor or an alarm is chat for the Surgeon note: never a proposal (the relevance rules still read it for the risk and Case history readers).
    if (!legacy) continue;
    const found = legacy ? null : classed(sentenceCase(event.note));
    const slot = legacy ? matchSlot(sheet, sentenceCase(event.note), TEAM_SLOTS) : found?.slot ?? null;
    const text = legacy ? (slot ? factOf(sentenceCase(event.note), sheet.slots.find((item) => item.id === slot)) : null) : found?.text ?? null;
    if (!slot || !text) continue;
    out.push({ id: `e${event.id}`, slot, text, source: "monitor", t_rel_ms: event.t_start, cites: [event.id] });
  }
  // Complications are offered only from the Hospital OT note and from a room line: monitor alarms and events never fill them.
  return out.filter((candidate) => candidate.slot !== "complications" || candidate.source === "ot_note" || candidate.source === "heard");
}

/**
 * The lines of room speech buildCandidates may offer, as the exact texts it looks up: event spans (a pack with no seed for the sheet), clinical English transcript lines of four words or more,
 * and monitor notes. These are what the room classifier is asked about.
 */
export function roomLineTexts(
  sheet: BeatSheet,
  seed: NoteSeed | null | undefined,
  transcript: TranscriptLine[] | null | undefined,
  events: CaseEvent[] | null | undefined,
): string[] {
  const out: string[] = [];
  const seeded = Boolean(seed && seed.sheet === sheet.id);
  const seededTimes = new Set<number>(seeded ? (seed!.items.filter((item) => item.source === "monitor" && item.t_rel_ms !== null).map((item) => item.t_rel_ms as number)) : []);
  if (!seeded) {
    for (const event of events ?? []) {
      if (event.lines?.length && !MONITOR_EVENT_KINDS.has(event.kind) && event.kind !== "process" && event.label?.trim()) out.push(sentenceCase(event.label));
    }
  }
  for (const line of transcript ?? []) {
    if (!isClinical(line)) continue;
    if (!hasEnglish(line) && line.lang !== "en") continue;
    const whole = sentenceCase(withoutProfanity(englishText(line)));
    if (whole.split(/\s+/).length < 4 || !/[a-z]/i.test(whole) || isFiller(whole)) continue;
    out.push(whole);
  }
  // Monitor notes and alarms are chat by code: they are not asked about.
  void seededTimes;
  return [...new Set(out)];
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
/** The sentence the caller meant is no longer in the note (another tab or a voice line changed it). The note is left alone. */
export class NoteStaleError extends NoteEditError {}

/** A line of the blood-loss slot whose words carry a figure holds it as `value`, whichever path stored it, so a second different figure opens a pick. */
export function withFigure(line: NoteLineEx): NoteLineEx {
  if (line.slot !== "blood_loss" || line.value) return line;
  const ml = parseEblMl(line.text);
  return ml !== null ? { ...line, value: `${ml} mL` } : line;
}

/** `touched`: the slots whose lines may gain a figure now (a change to one section leaves the lines of the others as they were). All slots when left out. */
export function relayout(sheet: BeatSheet, state: NoteAgentState, lines: NoteLineEx[], picks: Record<string, number>, touched?: ReadonlySet<string>): NoteAgentState {
  lines = lines.map((line) => (!touched || touched.has(line.slot) ? withFigure(line) : line));
  const slots = { ...state.slots };
  for (const slot of sheet.slots) {
    const has = lines.some((line) => line.slot === slot.id);
    if (has && (slots[slot.id] === "empty" || slots[slot.id] === "asked")) slots[slot.id] = "heard";
    if (!has && slots[slot.id] === "heard") slots[slot.id] = "empty";
  }
  const next: NoteAgentState = { ...state, slots, lines, picks };
  next.draftNote = layoutDraft(sheet, next);
  return withIds(next);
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
  const placed = relayout(sheet, state, [...lineOf(state), line], { ...state.picks });
  return candidate.id.startsWith("u") && state.unplaced ? { ...placed, unplaced: state.unplaced.filter((item) => item.id !== candidate.id) } : placed;
}

/** The place of a sentence by its id, or a refusal: a view that is out of date never hits another sentence. */
function placeOf(state: NoteAgentState, lineId: unknown): number {
  const at = typeof lineId === "string" && lineId ? lineOf(state).findIndex((line) => line.id === lineId) : -1;
  if (at < 0) throw new NoteStaleError("That sentence is no longer in the note. Reload to see the current note.");
  return at;
}

/** New wording for a sentence, addressed by its id. Its source, time and citation ids stay. */
export function editLine(sheet: BeatSheet, state: NoteAgentState, lineId: string, text: string, expectedText: string): NoteAgentState {
  assertOpen(sheet, state);
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean || clean.length > MAX_LINE) throw new NoteEditError("A sentence needs 1 to 600 characters");
  const index = placeOf(state, lineId);
  // The view the edit was made on must still be what the note holds: another tab may have changed this sentence since.
  if (lineOf(state)[index].text !== expectedText) throw new NoteStaleError("That sentence was changed by someone else. Reload to see the current note.");
  // A valued line (a blood loss figure) carries the figure of its new wording: the proposal's old figure is dropped, or replaced by the figure the new text states.
  const edited = (line: NoteLineEx): NoteLineEx => {
    if (clean === line.text) return line;
    const { value: _old, ...rest } = line;
    const ml = line.value || line.slot === "blood_loss" ? parseEblMl(clean) : null;
    return { ...rest, text: clean, source: "surgeon" as const, ...(ml !== null ? { value: `${ml} mL` } : {}) };
  };
  return relayout(sheet, state, lineOf(state).map((line, at) => (at === index ? edited(line) : line)), { ...state.picks });
}

/** Take a sentence out, addressed by its id. Its proposal is offered again. */
export function removeLine(sheet: BeatSheet, state: NoteAgentState, lineId: string): NoteAgentState {
  assertOpen(sheet, state);
  const index = placeOf(state, lineId);
  const picks: Record<string, number> = {};
  for (const [slot, at] of Object.entries(state.picks)) {
    if (at === index) continue;
    picks[slot] = at > index ? at - 1 : at;
  }
  return relayout(sheet, state, lineOf(state).filter((_, at) => at !== index), picks);
}

/** The index of the sentence with this id, for a pick; a refusal when it is gone. */
export function lineIndex(state: NoteAgentState, lineId: unknown): number {
  return placeOf(state, lineId);
}

const FILLER_PHRASES: RegExp[] = [
  /\b(?:give|gimme) me (?:just )?(?:a|one|1) (?:second|sec|moment|minute|min)s?\b/gi,
  /\b(?:just |wait |hold on |hang on )?(?:a|one|1) (?:second|sec|moment|minute|min)s?\b/gi,
  /\b(?:hold on|hang on|bear with me|let me (?:think|see|check)|one sec|wait a bit|how do i put it)\b/gi,
];
const FILLER_WORDS = new Set(["okay", "ok", "hmm", "hm", "hmmm", "um", "umm", "uh", "er", "erm", "ah", "so", "well", "right", "alright", "all", "sure", "then", "and", "just", "wait", "please", "sorry", "thanks", "thank", "you", "now", "oh", "like", "the", "a", "me", "give", "haan", "han", "ha", "accha", "achha", "theek", "thik", "hai", "ek", "second", "sec"]);
/** The words with the filler phrases taken out ("Okay, give me one second." leaves "Okay"). */
function withoutFillerPhrases(text: string) {
  return FILLER_PHRASES.reduce((value, pattern) => value.replace(pattern, " "), text);
}

/** Swearing: never part of a note and never listed. Matched as whole words, also with stretched letters ("fuuck"). */
const PROFANITY = /\b(?:f+u+c+k\w*|s+h+i+t+\w*|b+u+l+l+s+h+i+t+|d+a+m+n+\w*|a+s+s+h+o+l+e+s?|b+a+s+t+a+r+d+s?|b+i+t+c+h+\w*|c+r+a+p+|p+i+s+s+\w*|d+i+c+k+h+e+a+d+|m+a+d+a+r+c+h+o+d+|b+e+h+e+n+c+h+o+d+|c+h+u+t+i+y+a+\w*|g+a+a?n+d+u+|b+h+e+n+c+h+o+d+|r+a+n+d+i+|h+a+r+a+m+i+\w*|k+a+m+i+n+\w*)\b/gi;

/** The words with swearing taken out. */
export function withoutProfanity(text: string): string {
  return text.replace(PROFANITY, " ").replace(/\s+([,.;!?])/g, "$1").replace(/\s{2,}/g, " ").replace(/^[\s,.;!?-]+/, "").trim();
}

/** True when the words carry nothing for a note: "okay", "one second", "hmm", swearing on its own. */
export function isFiller(text: string): boolean {
  const clean = withoutProfanity(text);
  const words = withoutFillerPhrases(clean).toLowerCase().replace(/[^\p{L}\p{N}'\s]/gu, " ").split(/\s+/).filter(Boolean);
  // Swearing with at most two words left over ("Oh fuck this.") says nothing for a note.
  if (clean !== text.trim() && clean.split(/\s+/).filter(Boolean).length <= 2) return true;
  return words.every((word) => FILLER_WORDS.has(word));
}

const ACKNOWLEDGEMENTS = new Set(["yes", "yeah", "yep", "yup", "no", "nope"]);

/** Only filler and a yes or a no ("um, yeah"): nothing for a note unless a yes/no question is waiting for it. */
export function isAcknowledgement(text: string): boolean {
  const words = withoutFillerPhrases(text).toLowerCase().replace(/[^\p{L}\p{N}'\s]/gu, " ").split(/\s+/).filter(Boolean);
  return words.every((word) => FILLER_WORDS.has(word) || ACKNOWLEDGEMENTS.has(word));
}

/** Dictated words that fit no section, kept in Not placed with an id of their own (the same counter as the sentences). */
export function keepUnplaced(state: NoteAgentState, text: string): NoteAgentState {
  if (isFiller(text)) return state;
  // The surgeon's own words (typed or said to the agent) are kept whole, every sentence, up to the line limit: the relevance check is for room speech only.
  const clean = sentenceCase(withoutProfanity(text)).slice(0, MAX_LINE);
  const list = state.unplaced ?? [];
  if (!clean || list.length >= 40 || list.some((item) => item.text === clean)) return state;
  const number = state.nextLineId ?? 1;
  return { ...state, unplaced: [...list, { id: `u${number}`, text: clean }], nextLineId: number + 1 };
}

/** The pack's proposals plus the words kept apart, as one list of candidates. */
export function withUnplaced(candidates: Candidate[], state: NoteAgentState): Candidate[] {
  // An entry that is only filler or swearing (kept by an earlier version) is not listed.
  return [...candidates, ...(state.unplaced ?? []).filter((item) => !isFiller(item.text)).map((item): Candidate => ({ id: item.id, slot: null, text: withoutProfanity(item.text), source: "none", t_rel_ms: null, cites: [] }))];
}

/** The surgeon's answer to the question that was asked: it goes in the slot it asked about. */
export function answerQuestion(sheet: BeatSheet, state: NoteAgentState, text: string): NoteAgentState {
  assertOpen(sheet, state);
  const slot = state.pendingQuestionSlot;
  // The surgeon's words keep their own case ("pT2 tumour" stays as said).
  const clean = text.trim().replace(/\s+/g, " ");
  if (!slot || !clean) throw new NoteEditError("No question is waiting");
  const line: NoteLineEx = { slot, text: clean.slice(0, MAX_LINE), source: "none", t_rel_ms: null };
  const next = relayout(sheet, state, [...lineOf(state), line], { ...state.picks });
  return { ...next, pendingQuestionSlot: null, askedTimes: undefined, slots: { ...next.slots, [slot]: "heard" } };
}

/** The waiting question is withdrawn (Stop): the slot is open again and the question is not counted. */
export function dismissQuestion(state: NoteAgentState): NoteAgentState {
  const slot = state.pendingQuestionSlot;
  if (!slot) return state;
  return { ...state, pendingQuestionSlot: null, questionsAsked: Math.max(0, state.questionsAsked - 1), slots: { ...state.slots, [slot]: state.slots[slot] === "asked" ? "empty" : state.slots[slot] } };
}

// ---- Questions --------------------------------------------------------------------------------------------------

/**
 * The next question to speak on a slot sheet. Which slots may be asked is decided by the required elements: the note does not cover
 * the element and the record holds no proposal for it. The order is the order a surgeon dictates (the sheet's own list, team and
 * anaesthesia first, instructions last), not the order of the element list. One question per slot, none past the cap, none while one is waiting.
 */
export function nextQuestion(sheet: BeatSheet, state: NoteAgentState, candidates: Candidate[]): BeatSlot | null {
  if (!bySlot(sheet) || sheet.id === LAP_SHEET_ID || state.signed || state.pendingQuestionSlot) return null;
  if (state.questionsAsked >= sheet.policy.max_gap_questions_per_session) return null;
  const { bySlot: waiting } = openProposals(candidates, state);
  const askable = new Set<string>();
  for (const element of nabhList(sheet)) {
    if (element.by || !element.slots || elementMet(sheet, state, element)) continue;
    const pattern = element.match ? new RegExp(element.match, "i") : null;
    const held = element.slots.some((id) => (waiting[id] ?? []).some((candidate) => !pattern || pattern.test(candidate.text)));
    if (held) continue;
    const slot = element.slots.map((id) => sheet.slots.find((item) => item.id === id)).find((item) => item?.mouth.say && !sheet.policy.never_mouth.includes(item.id) && state.slots[item.id] !== "asked");
    if (slot) askable.add(slot.id);
  }
  const order = [...sheet.policy.mouth_priority, ...sheet.slots.map((slot) => slot.id)];
  const id = order.find((candidate) => askable.has(candidate));
  return sheet.slots.find((slot) => slot.id === id) ?? null;
}

/** Mark the slot as asked and count the question. */
export function markAsked(state: NoteAgentState, slot: BeatSlot): NoteAgentState {
  return { ...state, questionsAsked: state.questionsAsked + 1, pendingQuestionSlot: slot.id, askedTimes: 1, slots: { ...state.slots, [slot.id]: "asked" } };
}

// ---- The header's EBL ---------------------------------------------------------------------------------------------

/** An estimate made beforehand is not a blood loss. */
const EXPECTED = /\b(?:expected|anticipated|estimated|predicted|likely|planned|allowable)\b/i;
const QUANTITY = /(\d+(?:\.\d+)?)\s*(ml|mls|cc|ccs|l|ltr|litre|litres|liter|liters)\b/gi;

/**
 * The blood loss said in the room, for the header: the last quantity in a Blood loss proposal built from the pack, as the words said it.
 * Null when nothing was said (the header then shows nothing). No model is used.
 */
export function saidBloodLoss(
  manifest: Pick<CaseManifest, "note_agent" | "flag" | "procedure" | "case_id">,
  seed: NoteSeed | null | undefined,
  transcript: TranscriptLine[] | null | undefined,
  events: CaseEvent[] | null | undefined,
  record?: RecordFacts | null,
): { value: string; source: NoteSeedSource } | null {
  const resolved = resolveSheet(manifest);
  if (!resolved || !bySlot(resolved.sheet) || !resolved.sheet.slots.some((slot) => slot.id === "blood_loss")) return null;
  const said = buildCandidates(resolved.sheet, seed, transcript, events, record).filter((candidate) => candidate.slot === "blood_loss" && candidate.source !== "monitor" && !EXPECTED.test(candidate.text));
  for (const candidate of [...said].sort((a, b) => (b.t_rel_ms ?? 0) - (a.t_rel_ms ?? 0))) {
    const found = [...candidate.text.matchAll(QUANTITY)].pop();
    if (!found) continue;
    const unit = found[2].toLowerCase();
    const word = unit.startsWith("l") && unit !== "l" ? (found[1] === "1" ? "litre" : "litres") : unit === "l" ? "L" : "ml";
    return { value: `${found[1]} ${unit === "cc" || unit === "ccs" ? "cc" : word}`, source: candidate.source };
  }
  return null;
}
