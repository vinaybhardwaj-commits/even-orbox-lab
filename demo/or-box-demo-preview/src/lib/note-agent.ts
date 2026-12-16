import lapCholeSheet from "../../lib/note-agent/lap-chole-beat-sheet.json";
import tkrSheet from "../../lib/note-agent/tkr-beat-sheet.json";
import openFacialSheet from "../../lib/note-agent/open-facial-repair-beat-sheet.json";
import genericSheet from "../../lib/note-agent/generic-operative-note-sheet.json";
import type { CaseManifest, NoteSeed, NoteSeedSource } from "./case-types";

/** "left": the surgeon was asked twice and gave no content; the field stays empty and is not asked again. */
export type SlotStatus = "empty" | "asked" | "heard" | "affirmed" | "denied" | "left";

/** One sentence of a note that is laid out slot by slot. */
export type NoteLine = {
  /** Stable for the life of the note: edit and remove address a sentence by this, never by its position. */
  id?: string;
  slot: string;
  text: string;
  source: NoteSeedSource;
  t_rel_ms: number | null;
  value?: string;
  cite?: string;
};

export type NoteAgentState = {
  caseId: string;
  sheetId: string;
  slots: Record<string, SlotStatus>;
  /** Slot-by-slot sentences (seed plus what was said or typed). Empty for a sheet without a slot layout. */
  lines: NoteLine[];
  /** For a slot with conflicting values: index into `lines` of the chosen one. */
  picks: Record<string, number>;
  draftNote: string;
  compiledVisualList: string[];
  questionsAsked: number;
  pendingQuestionSlot: string | null;
  /** How many times the waiting question has been asked (1, then 2 at most). */
  askedTimes?: number;
  /** Next number for a sentence id. Never goes down, so a removed sentence's id is not reused. */
  nextLineId?: number;
  /** Dictated words that fit no section and are not an answer: kept apart (the Not placed list) until the surgeon sends them to a section. */
  unplaced?: { id: string; text: string }[];
  signed: boolean;
  /** The room clock when the note was signed, "HH:MM". */
  signedClock?: string;
  /** The wall-clock moment of signing, ISO (UTC). The note card shows it in IST. */
  signedAt?: string;
};

export type BeatSlot = {
  id: string;
  label?: string;
  /** Short open question shown under the note while the slot is empty. */
  open_q?: string;
  listen: string[];
  vlp: boolean;
  vlp_compile?: string;
  mouth: { allowed_if: string; say: string | null; why?: string };
};

export type BeatSheet = {
  id: string;
  procedure: string;
  /** "by_slot": the note is the slot sentences in sheet order. Absent: the original three-heading draft. */
  layout?: "by_slot";
  policy: {
    max_gap_questions_per_session: number;
    mouth_priority: string[];
    never_mouth: string[];
  };
  stt_keyterms: string[];
  slots: BeatSlot[];
};

export const LAP_SHEET_ID = "even-lap-chole-v0";

// Every sheet is complete in its own file under lib/note-agent: slots (extra ones too), spoken lines, never-ask list,
// dictation order (policy.mouth_priority) and question cap. Nothing is merged in from elsewhere.
const SHEET_LIST = [lapCholeSheet, tkrSheet, openFacialSheet, genericSheet] as BeatSheet[];
const SHEETS: Record<string, BeatSheet> = Object.fromEntries(SHEET_LIST.map((sheet) => [sheet.id, sheet]));

/** Every sheet the app knows. */
export function allSheets(): BeatSheet[] {
  return SHEET_LIST;
}

const lineNumber = (id: string | undefined) => (id && /^n\d+$/.test(id) ? Number(id.slice(1)) : 0);

/** Give every sentence without an id the next one. Ids already there are kept. */
export function withIds<T extends { lines: NoteLine[]; nextLineId?: number }>(state: T): T {
  let next = Math.max(state.nextLineId ?? 1, ...state.lines.map((line) => lineNumber(line.id) + 1));
  const lines = state.lines.map((line) => (line.id ? line : { ...line, id: `n${next++}` }));
  return { ...state, lines, nextLineId: next };
}

/** The sheet a manifest names, or null. */
export function sheetById(id: string | undefined | null): BeatSheet | null {
  return id && Object.hasOwn(SHEETS, id) ? SHEETS[id] : null;
}

export const GENERIC_SHEET_ID = "generic-operative-note-v0";

/** Sheets chosen by procedure label for a recorded case that names none, in order. */
const SHEET_BY_LABEL: [RegExp, string][] = [
  [/cholecystectomy/i, LAP_SHEET_ID],
  [/knee (replacement|arthroplasty)/i, "even-tkr-v0"],
  [/facial|laceration|maxillofacial|wound repair/i, "even-open-facial-repair-v0"],
];

/**
 * The sheet and note-case id for a pack. A manifest that declares a sheet gets it (or nothing, if the name is unknown).
 * A recorded case ("real") that declares none gets the sheet its procedure label matches, else the generic operative-note
 * sheet. Other packs get no note.
 */
export function resolveNoteSheet(manifest: Pick<CaseManifest, "note_agent" | "flag" | "procedure" | "case_id">): { sheet: BeatSheet; noteCase: string; storeKey: string; simulated: boolean } | null {
  const declared = manifest.note_agent;
  // The note is stored under the pack's own case id, never under a declared alias: two packs share a note only if they are the same pack.
  // A simulated public case (flag "simulated") gives each visitor session a note of its own; every other case shares one note per case.
  const simulated = manifest.flag === "simulated";
  if (declared) {
    const sheet = sheetById(declared.sheet);
    return sheet ? { sheet, noteCase: declared.case, storeKey: manifest.case_id, simulated } : null;
  }
  if (manifest.flag !== "real") return null;
  const id = SHEET_BY_LABEL.find(([pattern]) => pattern.test(manifest.procedure ?? ""))?.[1] ?? GENERIC_SHEET_ID;
  const sheet = sheetById(id);
  return sheet ? { sheet, noteCase: manifest.case_id, storeKey: manifest.case_id, simulated: false } : null;
}

export function bySlot(sheet: BeatSheet) {
  return sheet.layout === "by_slot";
}

export function slotLabel(slot: BeatSlot) {
  return slot.label ?? slot.id;
}

const SEED_STATUS: SlotStatus = "heard";

export function emptyState(caseId: string, sheet: BeatSheet, seed?: NoteSeed | null): NoteAgentState {
  const slots: Record<string, SlotStatus> = Object.fromEntries(sheet.slots.map((slot) => [slot.id, "empty"]));
  const lines: NoteLine[] = [];
  if (bySlot(sheet) && seed && seed.sheet === sheet.id) {
    const known = new Set(sheet.slots.map((slot) => slot.id));
    for (const item of seed.items) {
      // Complications are the surgeon's words or a proposal the surgeon accepts: a seed line never fills them.
      if (!known.has(item.slot) || item.slot === "complications") continue;
      lines.push({ slot: item.slot, text: item.text, source: item.source, t_rel_ms: item.t_rel_ms, ...(item.cite ? { cite: item.cite } : {}), ...(item.value ? { value: item.value } : {}) });
      slots[item.slot] = SEED_STATUS;
    }
  }
  const state: NoteAgentState = {
    caseId,
    sheetId: sheet.id,
    slots,
    lines,
    picks: {},
    draftNote: formatDraft([]),
    compiledVisualList: [],
    questionsAsked: 0,
    pendingQuestionSlot: null,
    signed: false,
  };
  if (bySlot(sheet)) state.draftNote = layoutDraft(sheet, state);
  return withIds(state);
}

function valueKey(value: string) {
  return value.toLocaleLowerCase().replace(/\s+/g, " ").trim();
}

/** Lines of one slot that are shown as plain sentences (a valued line that repeats an earlier value is folded away). */
export function slotLines(state: NoteAgentState, slotId: string): { line: NoteLine; index: number }[] {
  const seen = new Set<string>();
  const out: { line: NoteLine; index: number }[] = [];
  state.lines.forEach((line, index) => {
    if (line.slot !== slotId) return;
    if (line.value) {
      const key = valueKey(line.value);
      if (seen.has(key)) return;
      seen.add(key);
    }
    out.push({ line, index });
  });
  return out;
}

/** Slots whose lines carry two or more different values. Each entry lists the candidate lines. */
export function conflicts(state: NoteAgentState): { slot: string; options: { line: NoteLine; index: number }[] }[] {
  const slots = [...new Set(state.lines.map((line) => line.slot))];
  return slots.flatMap((slot) => {
    const options = slotLines(state, slot).filter((entry) => entry.line.value);
    return options.length >= 2 ? [{ slot, options }] : [];
  });
}

export function unresolvedConflicts(state: NoteAgentState) {
  return conflicts(state).filter((entry) => !entry.options.some((option) => option.index === state.picks[entry.slot]));
}

/** Lines the note shows for a slot after conflicts are settled. */
export function shownLines(state: NoteAgentState, slotId: string): { line: NoteLine; index: number }[] {
  const all = slotLines(state, slotId);
  const conflicted = conflicts(state).find((entry) => entry.slot === slotId);
  if (!conflicted) return all;
  const pick = state.picks[slotId];
  return all.filter((entry) => !entry.line.value || entry.index === pick);
}

export function layoutDraft(sheet: BeatSheet, state: NoteAgentState) {
  const blocks = sheet.slots.flatMap((slot) => {
    const shown = shownLines(state, slot.id);
    return shown.length ? [[slotLabel(slot), ...shown.map((entry) => entry.line.text)].join("\n")] : [];
  });
  return blocks.join("\n\n");
}

function normalized(value: string) {
  return value.toLocaleLowerCase().replace(/[’']/g, "'");
}

function sentences(value: string) {
  return value
    .split(/(?<=[.!?])\s+|\n+/)
    .map((item) => item.trim().replace(/\s+/g, " "))
    .filter(Boolean);
}

function containsTerm(text: string, term: string) {
  return normalized(text).includes(normalized(term));
}

function isNegated(text: string, terms: string[]) {
  const lower = normalized(text);
  return terms.some((term) => {
    const escaped = normalized(term).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`\\b(?:no|not|without|did not|didn't)\\b[^.!?]{0,28}\\b${escaped}`, "i").test(lower);
  });
}

function evidenceForSlot(slot: BeatSlot, committedText: string) {
  const candidates = sentences(committedText);
  return candidates.find((sentence) => {
    if (slot.id === "drain" && /\b(?:watch|observe|monitor)\b[^.!?]{0,20}\bdrain|\bdrain output\b/i.test(sentence)) {
      return false;
    }
    if (slot.id === "ca_control" && /\b(?:clip|clipped|ligated)\b/i.test(sentence) && !/\b(?:artery|cystic artery)\b/i.test(sentence)) {
      return false;
    }
    if (slot.id === "cd_control" && /\b(?:clip|clipped|ligated|suture)\b/i.test(sentence) && !/\b(?:duct|stump|cystic)\b/i.test(sentence)) {
      return false;
    }
    return slot.listen.some((term) => containsTerm(sentence, term));
  });
}

function slotClosed(status: SlotStatus) {
  return status === "heard" || status === "affirmed" || status === "denied";
}

export function hasClinicalSignal(sheet: BeatSheet, state: NoteAgentState, text: string) {
  if (Object.values(state.slots).some((status) => slotClosed(status))) return true;
  return sheet.slots.some((slot) => slot.listen.some((term) => containsTerm(text, term)));
}

export function keywordUpdate(
  sheet: BeatSheet,
  current: NoteAgentState,
  latestCommit: string,
  committedText: string,
  /** Words that are not the answer to the waiting question: the question is neither resolved nor filed under by these words. */
  notAnAnswer = false,
): NoteAgentState {
  const next = { ...current, slots: { ...current.slots }, lines: [...current.lines], picks: { ...current.picks } };
  const layout = bySlot(sheet);
  const shortAnswer = normalized(latestCommit).replace(/[.,!?]/g, "").trim();
  const pending = current.pendingQuestionSlot;
  let resolvedPending = false;

  if (notAnAnswer) {
    // handled below: the asked slot is skipped
  } else if (pending && /^(no|nope|none|not done|did not|didn't)$/.test(shortAnswer)) {
    next.slots[pending] = "denied";
    resolvedPending = true;
  } else if (pending && /^(yes|yeah|yep|correct|done|affirmative)$/.test(shortAnswer)) {
    next.slots[pending] = "affirmed";
    resolvedPending = true;
  }

  for (const slot of sheet.slots) {
    if (notAnAnswer && slot.id === pending) continue;
    // A slot that holds record sentences can still take a spoken or typed correction or addition.
    const seeded = layout && next.lines.some((line) => line.slot === slot.id);
    if (slotClosed(next.slots[slot.id]) && !seeded) continue;
    const evidence = evidenceForSlot(slot, latestCommit);
    if (!evidence) continue;
    if (layout) {
      if (next.lines.some((line) => line.slot === slot.id && valueKey(line.text) === valueKey(evidence))) continue;
      // Where the record already holds a value for this slot, what was said is one more value to pick from.
      const valued = next.lines.some((line) => line.slot === slot.id && line.value);
      next.lines.push({ slot: slot.id, text: evidence, source: "none", t_rel_ms: null, ...(valued ? { value: evidence } : {}) });
    }
    if (!slotClosed(next.slots[slot.id]) || layout) {
      next.slots[slot.id] = isNegated(evidence, slot.listen) ? "denied" : "heard";
    }
    if (slot.id === pending) resolvedPending = true;
  }

  next.pendingQuestionSlot = resolvedPending ? null : pending;
  next.draftNote = layout ? layoutDraft(sheet, next) : buildDraft(committedText);
  next.compiledVisualList = [];
  next.signed = false;
  return withIds(next);
}

function formatDraft(parts: { findings?: string; procedure?: string; postop?: string }[]) {
  const findings = parts.map((part) => part.findings).filter(Boolean).join(" ");
  const procedure = parts.map((part) => part.procedure).filter(Boolean).join(" ");
  const postop = parts.map((part) => part.postop).filter(Boolean).join(" ");
  return [
    "Surgery Name",
    "Laparoscopic cholecystectomy",
    "",
    "Findings",
    findings || "",
    "",
    "Procedure",
    procedure || "",
    "",
    "Postop",
    postop || "",
  ].join("\n");
}

export function buildDraft(committedText: string) {
  const parts = sentences(committedText).map((sentence) => {
    if (/\b(?:NPO|Taxim|PAN|continue|GRBS|home meds|post-?op|analges|antiemetic|diet)\b/i.test(sentence)) {
      return { postop: sentence };
    }
    if (/\b(?:gallbladder|distended|inflamed|oedematous|mucocele|pyocele|calculi|Hartmann|adhesion|frozen|Mirizzi)\b/i.test(sentence)
      && !/\b(?:dissect|take down|adhesiolysis|clip|ligat|suture|remove|retriev|place)\b/i.test(sentence)) {
      return { findings: sentence };
    }
    return { procedure: sentence };
  });
  return formatDraft(parts);
}

function hardGallbladder(text: string) {
  return /\b(?:frozen|Mirizzi|pyocele|mucocele|subtotal|dense neck|pulled-up CBD)\b/i.test(text);
}

export function allowedGap(
  sheet: BeatSheet,
  state: NoteAgentState,
  committedText: string,
  age: number,
): BeatSlot | null {
  if (!committedText.trim() || state.questionsAsked >= sheet.policy.max_gap_questions_per_session) return null;
  if (state.pendingQuestionSlot) return null;
  if (!hasClinicalSignal(sheet, state, committedText)) return null;
  const byId = new Map(sheet.slots.map((slot) => [slot.id, slot]));
  const ordered = [
    ...sheet.policy.mouth_priority,
    ...sheet.slots.map((slot) => slot.id).filter((id) => !sheet.policy.mouth_priority.includes(id)),
  ];

  for (const id of ordered) {
    const slot = byId.get(id);
    if (!slot?.mouth.say || state.slots[id] !== "empty" || sheet.policy.never_mouth.includes(id)) continue;
    const heard = (slotId: string) => state.slots[slotId] !== "empty";
    const eligible =
      (id === "drain" && (age >= 65 || hardGallbladder(committedText))) ||
      (id === "adhesions" && (age >= 65 || hardGallbladder(committedText))) ||
      (id === "cd_control" && (heard("calot") || heard("findings"))) ||
      (id === "bailout" && /\b(?:frozen Calot|Mirizzi|pulled-up CBD|dense neck)\b/i.test(committedText)) ||
      (id === "extraction" && heard("gb_off_bed")) ||
      (id === "elective_emergency" && sentences(committedText).length >= 2) ||
      (id === "spill" && hardGallbladder(committedText)) ||
      (id === "ioc" && /\b(?:CBD stones|Mirizzi)\b/i.test(committedText)) ||
      (id === "ports" && (heard("findings") || heard("calot"))) ||
      (id === "findings" && heard("cd_control") && !heard("findings")) ||
      (id === "calot" && heard("cd_control")) ||
      (id === "ca_control" && heard("cd_control")) ||
      (id === "gb_off_bed" && (heard("extraction") || heard("drain")) && !heard("bailout"));
    if (eligible) return slot;
  }
  return null;
}

export function compileVisualList(sheet: BeatSheet, state: NoteAgentState, committedText: string) {
  if (bySlot(sheet)) return [];
  return sheet.slots.flatMap((slot) => {
    if (!slot.vlp || !["heard", "affirmed"].includes(state.slots[slot.id])) return [];
    const evidence = evidenceForSlot(slot, committedText);
    return evidence ? [evidence] : [];
  }).filter((line, index, all) => all.indexOf(line) === index);
}
