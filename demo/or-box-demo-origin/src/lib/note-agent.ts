import beatSheetJson from "../../lib/note-agent/lap-chole-beat-sheet.json";

export type SlotStatus = "empty" | "asked" | "heard" | "affirmed" | "denied";

export type NoteAgentState = {
  caseId: string;
  slots: Record<string, SlotStatus>;
  draftNote: string;
  compiledVisualList: string[];
  questionsAsked: number;
  pendingQuestionSlot: string | null;
  signed: boolean;
};

export type BeatSlot = {
  id: string;
  listen: string[];
  vlp: boolean;
  vlp_compile?: string;
  mouth: { allowed_if: string; say: string | null; why?: string };
};

export type BeatSheet = {
  id: string;
  procedure: string;
  policy: {
    max_gap_questions_per_session: number;
    mouth_priority: string[];
    never_mouth: string[];
  };
  stt_keyterms: string[];
  slots: BeatSlot[];
};

export const beatSheet = beatSheetJson as BeatSheet;

export function emptyState(caseId: string): NoteAgentState {
  return {
    caseId,
    slots: Object.fromEntries(beatSheet.slots.map((slot) => [slot.id, "empty"])),
    draftNote: formatDraft([]),
    compiledVisualList: [],
    questionsAsked: 0,
    pendingQuestionSlot: null,
    signed: false,
  };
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

export function hasClinicalSignal(state: NoteAgentState, text: string) {
  if (Object.values(state.slots).some((status) => slotClosed(status))) return true;
  return beatSheet.slots.some((slot) => slot.listen.some((term) => containsTerm(text, term)));
}

export function keywordUpdate(
  current: NoteAgentState,
  latestCommit: string,
  committedText: string,
): NoteAgentState {
  const next = { ...current, slots: { ...current.slots } };
  const shortAnswer = normalized(latestCommit).replace(/[.,!?]/g, "").trim();
  const pending = current.pendingQuestionSlot;
  let resolvedPending = false;

  if (pending && /^(no|nope|none|not done|did not|didn't)$/.test(shortAnswer)) {
    next.slots[pending] = "denied";
    resolvedPending = true;
  } else if (pending && /^(yes|yeah|yep|correct|done|affirmative)$/.test(shortAnswer)) {
    next.slots[pending] = "affirmed";
    resolvedPending = true;
  }

  for (const slot of beatSheet.slots) {
    if (slotClosed(next.slots[slot.id])) continue;
    const evidence = evidenceForSlot(slot, latestCommit);
    if (!evidence) continue;
    next.slots[slot.id] = isNegated(evidence, slot.listen) ? "denied" : "heard";
    if (slot.id === pending) resolvedPending = true;
  }

  next.pendingQuestionSlot = resolvedPending ? null : pending;
  next.draftNote = buildDraft(committedText);
  next.compiledVisualList = [];
  next.signed = false;
  return next;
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
    findings || "Not yet stated.",
    "",
    "Procedure",
    procedure || "Not yet stated.",
    "",
    "Postop",
    postop || "Not yet stated.",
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
  state: NoteAgentState,
  committedText: string,
  age: number,
): BeatSlot | null {
  if (!committedText.trim() || state.questionsAsked >= beatSheet.policy.max_gap_questions_per_session) return null;
  if (state.pendingQuestionSlot) return null;
  if (!hasClinicalSignal(state, committedText)) return null;
  const byId = new Map(beatSheet.slots.map((slot) => [slot.id, slot]));
  const ordered = [
    ...beatSheet.policy.mouth_priority,
    ...beatSheet.slots.map((slot) => slot.id).filter((id) => !beatSheet.policy.mouth_priority.includes(id)),
  ];

  for (const id of ordered) {
    const slot = byId.get(id);
    if (!slot?.mouth.say || state.slots[id] !== "empty" || beatSheet.policy.never_mouth.includes(id)) continue;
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

export function compileVisualList(state: NoteAgentState, committedText: string) {
  return beatSheet.slots.flatMap((slot) => {
    if (!slot.vlp || !["heard", "affirmed"].includes(state.slots[slot.id])) return [];
    const evidence = evidenceForSlot(slot, committedText);
    return evidence ? [evidence] : [];
  }).filter((line, index, all) => all.indexOf(line) === index);
}
