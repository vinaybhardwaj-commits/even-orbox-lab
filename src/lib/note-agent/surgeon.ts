import type { BeatSheet, BeatSlot, NoteAgentState } from "@/lib/note-agent";
import { bySlot, layoutDraft, withIds } from "@/lib/note-agent";
import { openProposals, resolveSheet, type Candidate, type NoteLineEx } from "@/lib/note-agent/extras";
import type { CaseManifest } from "@/lib/case-types";
import { recordOfMeta, type OtNoteFacts, type PacFacts } from "@/lib/record-v2";

/**
 * The surgeon's note agent: the same session logic for voice and for typing. This file holds what both share:
 * the record as the agent reads it, the one field list, the sheets extended to hold every field, the opening line and the next question.
 * It imports no server code, so the page and the route use the same functions.
 */

// ---- The record, read through one narrow accessor (record contract v2) ---------------------------------------------

export type OtNote = Partial<OtNoteFacts>;
export type Pac = Partial<PacFacts>;

export type SurgeonFacts = {
  patient: string | null;
  age: number | null;
  sex: "male" | "female" | null;
  operation: string | null;
  booking: string | null;
  team: { role: string; name?: string }[];
  start: string | null;
  end: string | null;
  ot: OtNote;
  pac: Pac;
  eblMl: number | null;
  rbcUnits: number | null;
  drain: string | null;
};

type MetaLike = { patient?: string | null; procedure?: string; start?: string | null; end?: string | null; team?: { role: string; name?: string }[] | null; record?: unknown } | null | undefined;

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
const num = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

/** Overlay for the /dev route: made-up record fields laid over a case's meta. Never used on any other route. */
export type Overlay = Record<string, { patient?: string; record?: Record<string, unknown> }>;
export function withOverlay<T extends MetaLike>(meta: T, caseId: string, overlay: Overlay | null | undefined): T {
  const found = overlay?.[caseId] ?? overlay?.["*"];
  if (!found || !meta) return meta;
  return { ...meta, ...(found.patient ? { patient: found.patient } : {}), record: { ...((meta.record as object) ?? {}), ...(found.record ?? {}) } } as T;
}

export function surgeonFacts(manifest: Pick<CaseManifest, "procedure">, meta: MetaLike): SurgeonFacts {
  const record = ((meta?.record && typeof meta.record === "object" ? meta.record : {}) as Record<string, unknown>);
  const { otNote, pac: pacRead } = recordOfMeta(meta);
  const sex = text(record.sex)?.toLowerCase();
  const ot: OtNote = otNote ?? {};
  const pac: Pac = pacRead ?? {};
  return {
    patient: text(meta?.patient) ?? null,
    age: num(record.age_years) ?? null,
    sex: sex?.startsWith("m") ? "male" : sex?.startsWith("f") ? "female" : null,
    operation: ot.procedure ?? text(record.procedure_from_note) ?? text(meta?.procedure) ?? text(manifest.procedure) ?? null,
    booking: text((record.booking as { procedure?: unknown } | undefined)?.procedure) ?? null,
    team: meta?.team ?? [],
    start: text(meta?.start) ?? null,
    end: text(meta?.end) ?? null,
    ot,
    pac,
    eblMl: ot.ebl_ml ?? num(record.ebl_ml) ?? null,
    rbcUnits: num(record.rbc_units) ?? null,
    drain: ot.drains ?? text(record.drain) ?? null,
  };
}

/** The agent's first line: the patient and the operation, as facts. */
export function openingLine(facts: SurgeonFacts): string {
  const who = [facts.patient, [facts.age != null ? `${facts.age}-year-old` : null, facts.sex].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  const what = facts.operation ? `Operation: ${facts.operation.replace(/[.!?]+$/, "")}.` : "";
  return [who ? `${who}.` : "", what].filter(Boolean).join(" ") || "This is the note for the operation just done.";
}

// ---- The sheets, extended so that every field has a place ----------------------------------------------------------

const extraSlot = (id: string, label: string, say: string, listen: string[]): BeatSlot => ({ id, label, open_q: `${label}?`, listen, vlp: false, mouth: { allowed_if: "the field is empty", say } });

const EXTRA_SLOTS: { id: string; make: () => BeatSlot; when: (slots: Set<string>) => boolean }[] = [
  { id: "procedure_performed", make: () => extraSlot("procedure_performed", "Operation", "What operation did you do?", ["procedure", "operation", "performed", "surgery"]), when: (s) => !s.has("procedure_performed") },
  { id: "surgeon", make: () => extraSlot("surgeon", "Surgeon", "Who was the surgeon?", []), when: () => true },
  { id: "assistant", make: () => extraSlot("assistant", "Assistant", "Who assisted the surgeon?", []), when: () => true },
  { id: "anaesthetist", make: () => extraSlot("anaesthetist", "Anaesthetist", "Who was the anaesthetist?", []), when: () => true },
  { id: "steps", make: () => extraSlot("steps", "Steps of the operation", "What were the main steps of the operation?", ["steps of the operation", "main steps"]), when: (s) => !s.has("steps") },
  { id: "blood_given", make: () => extraSlot("blood_given", "Blood given", "Was any blood given?", ["transfus", "prbc", "prpc", "packed cell", "blood bag", "units of blood", "blood given", "red cell"]), when: (s) => !s.has("transfusion") },
  { id: "operation_times", make: () => extraSlot("operation_times", "Start and end time", "What time did the operation start and end?", ["started at", "ended at", "finished at", "start time", "end time"]), when: () => true },
];

/** Fields in the order they are asked. `cover` lists the slots that hold the field on a sheet; `match` narrows a shared slot. */
type Cover = { slot: string; match?: RegExp };
type Field = { id: string; label: string; ask: string[]; cover: Cover[]; record?: (facts: SurgeonFacts) => boolean };

const has = (value: unknown) => value !== undefined && value !== null && value !== "";

export const FIELDS: Field[] = [
  { id: "surgeon", label: "Surgeon", ask: ["surgeon"], cover: [{ slot: "surgeon" }, { slot: "surgeon_assistants", match: /(?:^|;\s*)surgeon\s*:/i }] },
  { id: "assistant", label: "Assistant", ask: ["assistant"], cover: [{ slot: "assistant" }, { slot: "surgeon_assistants", match: /assistant[^:;]*:/i }], record: (facts) => has(facts.ot.assistants) },
  { id: "anaesthetist", label: "Anaesthetist", ask: ["anaesthetist"], cover: [{ slot: "anaesthetist" }, { slot: "surgeon_assistants", match: /anaesthetist\s*:/i }, { slot: "anaesthesia", match: /anaesthetist|anesthetist/i }], record: (facts) => has(facts.ot.anaesthetist) },
  { id: "anaesthesia", label: "Type of anaesthesia", ask: ["anaesthesia", "anaesthesia_airway"], cover: [{ slot: "anaesthesia" }, { slot: "anaesthesia_airway" }] },
  { id: "preop", label: "Pre-operative diagnosis", ask: ["pre_op_diagnosis", "indication_side", "indication_wound", "diagnosis"], cover: [{ slot: "pre_op_diagnosis" }, { slot: "indication_side" }, { slot: "indication_wound" }], record: (facts) => has(facts.pac.diagnosis) },
  { id: "operation", label: "Operation", ask: ["procedure_performed"], cover: [{ slot: "procedure_performed" }] },
  { id: "findings", label: "Findings", ask: ["findings", "exploration"], cover: [{ slot: "findings" }, { slot: "exploration" }] },
  { id: "steps", label: "Steps", ask: ["steps"], cover: [{ slot: "steps" }, { slot: "approach" }, { slot: "bone_cuts" }, { slot: "extra_procedures" }, { slot: "debridement_irrigation" }, { slot: "bone_dental" }, { slot: "mucosal_repair" }, { slot: "deep_repair" }, { slot: "skin_closure" }] },
  { id: "implants", label: "Implants", ask: ["implants", "implant"], cover: [{ slot: "implants" }, { slot: "implant" }] },
  { id: "specimens", label: "Specimens", ask: ["specimens"], cover: [{ slot: "specimens" }] },
  { id: "drains", label: "Drains", ask: ["drains", "drain", "packing_drain"], cover: [{ slot: "drains" }, { slot: "drain" }, { slot: "packing_drain", match: /drain/i }], record: (facts) => has(facts.drain) },
  { id: "blood_loss", label: "Blood loss", ask: ["blood_loss"], cover: [{ slot: "blood_loss" }] },
  // "No blood given" is an answer: false in the record closes the field, as true does.
  { id: "blood_given", label: "Red cells given", ask: ["blood_given", "transfusion"], cover: [{ slot: "blood_given" }, { slot: "transfusion" }], record: (facts) => facts.ot.blood_given === true || facts.ot.blood_given === false || facts.rbcUnits != null },
  { id: "counts", label: "Counts correct", ask: ["counts"], cover: [{ slot: "counts" }] },
  { id: "complications", label: "Complications", ask: ["complications"], cover: [{ slot: "complications" }] },
  { id: "postop_dx", label: "Post-operative diagnosis", ask: ["postop_diagnosis"], cover: [{ slot: "postop_diagnosis" }] },
  { id: "postop_orders", label: "Post-operative plan", ask: ["postop_plan"], cover: [{ slot: "postop_plan" }] },
  { id: "times", label: "Start and end time", ask: ["operation_times"], cover: [{ slot: "operation_times" }], record: (facts) => has(facts.start) && has(facts.end) },
];

/** The sheet with a place for every field. Same id, so a stored note stays valid. More questions are allowed than the voice-only sheet allows. */
export function extendSheet(sheet: BeatSheet): BeatSheet {
  if (!bySlot(sheet)) return sheet;
  const ids = new Set(sheet.slots.map((slot) => slot.id));
  const added = EXTRA_SLOTS.filter((entry) => !ids.has(entry.id) && entry.when(ids)).map((entry) => entry.make());
  const slots = [...sheet.slots, ...added].map((slot) => (slot.id === "steps" && !slot.mouth.say ? { ...slot, open_q: slot.open_q ?? "Steps of the operation?", mouth: { ...slot.mouth, say: "What were the main steps of the operation?" } } : slot.id === "transfusion" && !slot.mouth.say ? { ...slot, mouth: { ...slot.mouth, say: "Was any blood given?" } } : slot));
  const never = sheet.policy.never_mouth.filter((id) => id !== "steps" && id !== "transfusion").concat("surgeon_assistants");
  const order = ["surgeon", "assistant", "anaesthetist", ...sheet.policy.mouth_priority.filter((id) => id !== "surgeon_assistants"), "steps", "blood_given", "transfusion", "operation_times"];
  return { ...sheet, slots, policy: { ...sheet.policy, max_gap_questions_per_session: 60, never_mouth: never, mouth_priority: order } };
}

/** The extended sheet and note ids for a manifest, or null when the case has no note sheet. */
export function resolveSurgeonSheet(manifest: Pick<CaseManifest, "note_agent" | "flag" | "procedure" | "case_id">) {
  const resolved = resolveSheet(manifest);
  return resolved ? { ...resolved, sheet: extendSheet(resolved.sheet) } : null;
}

/** Every line the surgeon agent may speak, for the speech route. */
export function surgeonLines(): Set<string> {
  return new Set(EXTRA_SLOTS.map((entry) => entry.make().mouth.say!).concat("Was any blood given?", "What were the main steps of the operation?"));
}

// ---- What the record already says, as sentences of the note ------------------------------------------------------

const slotOf = (sheet: BeatSheet, ids: string[]) => ids.find((id) => sheet.slots.some((slot) => slot.id === id)) ?? null;
const sentence = (value: string) => `${value.trim().replace(/[.!?]+$/, "")}.`;
const upper = (value: string) => value.replace(/^./, (c) => c.toUpperCase());
const mlText = (ml: number) => `${ml} mL`;

/** Sentences from the record (the OT note, the PAC, the bed transfer and the old flat keys), each aimed at the slot that holds its field. Source: the Hospital OT note. */
export function recordCandidates(sheet: BeatSheet, facts: SurgeonFacts): Candidate[] {
  const out: Candidate[] = [];
  const add = (id: string, ask: string[], line: string | null) => {
    const slot = slotOf(sheet, ask);
    if (slot && line) out.push({ id: `rec-${id}`, slot, text: line, source: "ot_note", t_rel_ms: null, cites: [] });
  };
  const named = facts.team.filter((member) => member.name?.trim());
  const roleName = (pattern: RegExp) => named.find((member) => pattern.test(member.role))?.name?.trim();
  const surgeon = facts.ot.surgeon ?? roleName(/^surgeon$/i);
  const assistant = facts.ot.assistants ?? roleName(/^assistant/i);
  const anaesthetist = facts.ot.anaesthetist ?? roleName(/^anaesthetist/i);
  add("surgeon", ["surgeon"], surgeon ? sentence(surgeon) : null);
  add("assistant", ["assistant"], assistant ? sentence(assistant) : null);
  add("anaesthetist", ["anaesthetist"], anaesthetist ? sentence(anaesthetist) : null);
  add("anaesthesia", ["anaesthesia", "anaesthesia_airway"], facts.pac.anaesthesia_plan ? sentence(`${upper(facts.pac.anaesthesia_plan)} planned at the PAC`) : null);
  add("operation", ["procedure_performed"], facts.operation ? sentence(upper(facts.operation)) : null);
  add("findings", ["findings", "exploration"], facts.ot.findings ? sentence(upper(facts.ot.findings)) : null);
  add("steps", ["steps"], facts.ot.steps ? sentence(upper(facts.ot.steps)) : null);
  add("implants", ["implants", "implant"], facts.ot.implants ? sentence(upper(facts.ot.implants)) : null);
  add("specimens", ["specimens"], facts.ot.specimens ? sentence(upper(facts.ot.specimens)) : null);
  add("drains", ["drains", "drain", "packing_drain"], facts.drain ? sentence(`Drain: ${facts.drain}`) : null);
  add("blood_loss", ["blood_loss"], facts.eblMl != null ? `Blood loss ${mlText(facts.eblMl)}.` : null);
  add("blood_given", ["blood_given", "transfusion"], facts.rbcUnits != null ? (facts.rbcUnits === 0 ? "No blood given." : `${facts.rbcUnits} ${facts.rbcUnits === 1 ? "unit" : "units"} of red cells given.`) : facts.ot.blood_given === false ? "No blood given." : facts.ot.blood_given === true ? "Blood given." : null);
  add("preop", ["pre_op_diagnosis", "indication_side", "indication_wound", "diagnosis"], facts.pac.diagnosis ? sentence(upper(facts.pac.diagnosis)) : null);
  add("complications", ["complications"], facts.ot.complications ? sentence(upper(facts.ot.complications)) : null);
  add("postop_orders", ["postop_plan"], facts.ot.post_op_orders?.length ? facts.ot.post_op_orders.map(sentence).join(" ") : null);
  return out;
}

function relaid(sheet: BeatSheet, state: NoteAgentState): NoteAgentState {
  return withIds({ ...state, draftNote: layoutDraft(sheet, state) });
}

/** The record's sentences, put in the note once. A slot that already has a sentence is left as it is. */
export function preload(sheet: BeatSheet, state: NoteAgentState, records: Candidate[]): NoteAgentState {
  const lines = state.lines as NoteLineEx[];
  const next: NoteLineEx[] = [...lines];
  const slots = { ...state.slots };
  for (const candidate of records) {
    // Complications from the Hospital OT note are offered, not filled in: the surgeon accepts or answers.
    if (!candidate.slot || candidate.slot === "complications" || next.some((line) => line.from === candidate.id || line.slot === candidate.slot)) continue;
    next.push({ slot: candidate.slot, text: candidate.text, source: candidate.source, t_rel_ms: null, cites: [], from: candidate.id });
    if (slots[candidate.slot] === "empty") slots[candidate.slot] = "heard";
  }
  if (next.length === lines.length) return state;
  return relaid(sheet, { ...state, lines: next, slots });
}

// ---- The fields, their state and the next question ---------------------------------------------------------------

export type FieldState = { id: string; label: string; status: "note" | "proposal" | "open"; slot: string | null };

function coveredBy(sheet: BeatSheet, field: Field) {
  return field.cover.filter((cover) => sheet.slots.some((slot) => slot.id === cover.slot));
}

/** For each field: in the note, waiting as a proposal from the room speech or the film, or open. A field the sheet has no place for is left out. */
export function fieldStates(sheet: BeatSheet, state: NoteAgentState, candidates: Candidate[], facts: SurgeonFacts): FieldState[] {
  const lines = state.lines as NoteLineEx[];
  const { bySlot: waiting } = openProposals(candidates, state);
  return FIELDS.flatMap((field): FieldState[] => {
    const covers = coveredBy(sheet, field);
    const slot = slotOf(sheet, field.ask);
    if (!covers.length || !slot) return [];
    if (field.record?.(facts)) return [{ id: field.id, label: field.label, status: "note", slot }];
    // A sentence the surgeon gave to the question of this field closes it, whatever its words: "romovac, left flank" answers "Did you leave a drain?" without the word drain.
    const inNote = covers.some((cover) => lines.some((line) => line.slot === cover.slot && (!cover.match || cover.match.test(line.text) || (line.source === "none" && field.ask.includes(cover.slot)))));
    if (inNote) return [{ id: field.id, label: field.label, status: "note", slot }];
    const held = covers.some((cover) => (waiting[cover.slot] ?? []).some((candidate) => !cover.match || cover.match.test(candidate.text)));
    return [{ id: field.id, label: field.label, status: held ? "proposal" : "open", slot }];
  });
}

/** The next question: the first open field, one at a time. Null when every field has a value or a proposal waiting for it. */
export function nextFieldQuestion(sheet: BeatSheet, state: NoteAgentState, candidates: Candidate[], facts: SurgeonFacts): BeatSlot | null {
  if (!bySlot(sheet) || state.signed || state.pendingQuestionSlot) return null;
  for (const field of fieldStates(sheet, state, candidates, facts)) {
    // Complications are asked even with a proposal waiting: the surgeon answers or accepts it.
    if ((field.status !== "open" && !(field.id === "complications" && field.status === "proposal")) || !field.slot) continue;
    const slot = sheet.slots.find((item) => item.id === field.slot);
    if (slot?.mouth.say && !sheet.policy.never_mouth.includes(slot.id) && state.slots[slot.id] !== "asked" && state.slots[slot.id] !== "left") return slot;
  }
  return null;
}

/** "None", "nil", "no one": the surgeon says the field has nothing. It is written as a line, so the field is closed. */
export function noneAnswer(reply: string): boolean {
  return /^\s*(?:no|none|nil|nothing|nobody|no one|not any|not applicable|n\/a|nahi|nahin)\b[\s.!,]*(?:given|used|sent|left|done|applicable)?[\s.!]*$/i.test(reply);
}

/** The words that say "the same as the pre-operative diagnosis". */
const SAME_BARE = /^\s*(?:(?:it(?:'s| is)?|this is|that(?:'s| is)?|all)\s+)?(?:(?:the\s+)?same(?:\s+(?:thing|one|diagnosis))?|no\s+change|unchanged|(?:just\s+)?as\s+before|ditto)\s*[.!]*\s*$/i;
/**
 * The head of a pointer reply ("same as pre-op", "no change", "as before"). It ends at the pointer's own words: whatever follows is the surgeon's
 * content, never part of the pointer (R101).
 */
const POINTER_HEAD = /^\s*(?:(?:it(?:'s| is)?|this is|that(?:'s| is)?)\s+)?(?:(?:the\s+)?same(?:\s+(?:as|like))?(?:\s+(?:the\s+)?(?:pre[- ]?op(?:erative)?(?:\s+diagnosis)?|before|above|earlier|what i said|that|it|thing|one|diagnosis|usual))?|no\s+change|unchanged|(?:just\s+)?as\s+(?:before|usual|above)|like before|ditto)(?![\w'-])/i;

/** The words after a pointer: "same as pre-op plus a dural tear" -> "a dural tear". Null when the reply is no pointer; "" when nothing follows it. */
export function pointerTail(reply: string): string | null {
  const head = POINTER_HEAD.exec(reply);
  if (!head) return null;
  const rest = reply.slice(head[0].length).replace(/^[\s,;:.\-\u2013]*(?:(?:along with|plus|with|but|and|except|also|including|however)\b[\s,;:.\-\u2013]*)?/i, "");
  return trimFiller(rest).replace(/^[\s,;:.\-\u2013]+|[\s,;:\-\u2013]+$/g, "").replace(/[.!?]+$/, "").trim();
}

/** Leading and trailing courtesy and filler words come off ("um, none", "None, thanks."); the surgeon's own words stay. */
export function trimFiller(reply: string): string {
  const word = "(?:um+|uh+|er+m?|ah+|oh+|hm+|well|so|please|thanks|thank you|sir|madam)";
  const lead = new RegExp(`^(?:\\s*${word}(?![\\w'-])[\\s,.;:!-]*)+`, "i");
  const tail = new RegExp(`(?:[\\s,.;:!-]*(?<![\\w'-])${word})+[\\s.!]*$`, "i");
  return reply.replace(lead, "").replace(tail, "").trim();
}

/** Plain units: "400 millilitres" is "400 mL". */
const plainUnits = (reply: string) => reply.replace(/\b(\d+(?:\.\d+)?)\s*(?:millilit(?:re|er)s?|mls?|cc|ccs)\b/gi, "$1 mL");

/**
 * The note line for an answer given to a question. The reply IS the answer to that field, in the surgeon's words: "none" gets the field's name,
 * "same as pre-op" copies the pre-operative diagnosis (`preop`), anything else is taken as given with its units written plainly.
 */
export function answerText(slot: BeatSlot, reply: string, preop?: string | null): string | null {
  if (noneAnswer(reply)) return `${fieldOfSlot(slot.id)?.label ?? slot.label ?? slot.id}: none.`;
  if (isDiagnosisSlot(slot) && saysSame(reply)) return preop ?? null;
  return plainUnits(reply);
}

/** A slot that holds a diagnosis (pre- or post-operative). */
export const isDiagnosisSlot = (slot: BeatSlot) => /diagnosis/i.test(`${slot.id} ${slot.label ?? ""}`);
/** True when the reply says "same as before" and the like: a pointer to the pre-operative diagnosis, never a diagnosis in itself. */
export const saysSame = (reply: string) => SAME_BARE.test(reply) || pointerTail(reply) === "";
/** Slots whose first plain reply is taken at once: the diagnosis and a quantity (blood loss, blood given, times, counts). */
export const PLAIN_FIRST = /diagnosis|blood_loss|blood_given|transfusion|operation_times|counts/i;

/** The pre-operative diagnosis the note holds (a line of its slot), else the PAC's. */
export function preopDiagnosis(sheet: BeatSheet, state: NoteAgentState, facts: SurgeonFacts): string | null {
  const ids = ["pre_op_diagnosis", "indication_side", "indication_wound", "diagnosis"];
  const operation = norm(facts.operation ?? "");
  // The surgeon's own answer to a diagnosis question (a line with no proposal behind it), else the PAC's. Proposals of the record in the indication slots hold the operation or the age: not a diagnosis.
  const diagnosisLike = (item: NoteLineEx) => !item.from && !/:\s*none\.?$/i.test(item.text) && !(operation && (norm(item.text).includes(operation) || operation.includes(norm(item.text))));
  const line = (state.lines as NoteLineEx[]).find((item) => ids.includes(item.slot) && sheet.slots.some((slot) => slot.id === item.slot) && diagnosisLike(item));
  const own = line?.text ?? facts.pac.diagnosis ?? null;
  return own && !saysSame(own) ? own : null;
}
const norm = (text: string) => text.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

/**
 * Film captions that show the thing asked, offered as proposals with the film time (source "film"), so the agent does not ask as if nothing is known:
 * a plate with screws for implants, a drain for drains.
 */
export function filmCandidates(sheet: BeatSheet, cues: { t_start: number; text: string }[] | null | undefined): Candidate[] {
  const out: Candidate[] = [];
  const kinds: { id: string; ask: string[]; match: RegExp; say: (seen: string) => string }[] = [
    { id: "implants", ask: ["implants", "implant"], match: /\b(?:plate|screws?|implant|mesh|prosthesis|nail|rod)\b/i, say: (seen) => (/plate/i.test(seen) && /screw/i.test(seen) ? "Metal plate with screws." : /plate/i.test(seen) ? "Metal plate." : /screw/i.test(seen) ? "Screws." : /mesh/i.test(seen) ? "Mesh." : "Implant seen on the film.") },
    { id: "drains", ask: ["drains", "drain", "packing_drain"], match: /\bdrain\b/i, say: () => "Drain seen on the film." },
  ];
  for (const kind of kinds) {
    const slot = slotOf(sheet, kind.ask);
    const hits = (cues ?? []).filter((cue) => kind.match.test(cue.text)).sort((a, b) => a.t_start - b.t_start);
    if (!slot || !hits.length) continue;
    out.push({ id: `film-${kind.id}`, slot, text: kind.say(hits.map((cue) => cue.text).join(" ")), source: "film", t_rel_ms: hits[0].t_start, cites: [] });
  }
  return out;
}

/** Every proposal for a slot with no sentence yet goes in the note (the first one per slot): the end of the session. */
export function acceptProposals(sheet: BeatSheet, state: NoteAgentState, candidates: Candidate[]): NoteAgentState {
  const { bySlot: waiting } = openProposals(candidates, state);
  const lines = state.lines as NoteLineEx[];
  const next = [...lines];
  const slots = { ...state.slots };
  for (const [slot, list] of Object.entries(waiting)) {
    const first = list[0];
    if (!first || slot === "complications" || next.some((line) => line.slot === slot)) continue;
    next.push({ slot, text: first.text, source: first.source, t_rel_ms: first.t_rel_ms, ...(first.cite ? { cite: first.cite } : {}), ...(first.value ? { value: first.value } : {}), cites: first.cites, from: first.id });
    if (slots[slot] === "empty") slots[slot] = "heard";
  }
  return next.length === lines.length ? state : relaid(sheet, { ...state, lines: next, slots });
}

// ---- One guard for every field: reply words are never a field's text ---------------------------------------------

/** What a reply is, by its words alone: a pointer ("same"), an acceptance ("yes"), a none word, bare filler, or content. */
export type ReplyClass = "pointer" | "accept" | "none" | "empty" | "content";

const POINTER_PHRASES = ["it's the same", "that's the same", "same as before", "same as usual", "same as above", "same thing", "same one", "the same", "same", "no change", "unchanged", "as before", "as usual", "as above", "like before", "just as before", "ditto"];
const ACCEPT_PHRASES = ["that's right", "that's correct", "that is right", "that is correct", "accept that", "accept it", "that one", "take it", "yes please", "accept", "yes", "yeah", "yep", "yup", "ok", "okay", "correct", "right", "fine", "confirmed", "sure", "alright", "go ahead"];
const EMPTY_WORDS = ["hmm", "hm", "hmmm", "um", "umm", "uh", "er", "erm", "ah", "oh", "well", "so", "then", "please", "just", "and", "thanks", "thank you"];
const NONE_PHRASES = ["not applicable", "not any", "not used", "skip it", "no one", "n/a", "nobody", "nothing", "none", "nope", "nil", "nahi", "nahin", "skip", "no"];
const NONE_TAIL = ["given", "used", "sent", "left", "done", "applicable", "at all"];
const wordsOf = (reply: string) => reply.toLowerCase().replace(/[’]/g, "'").replace(/[^a-z0-9'/\s]/g, " ").replace(/\s+/g, " ").trim();

/** Takes the longest phrase from the list at the front of the words; null when none fits. */
function consume(words: string, list: string[]): string | null {
  for (const phrase of list) if (words === phrase || words.startsWith(`${phrase} `)) return phrase;
  return null;
}

/** True when the words are only none words ("no", "none", "no, none", "nil given"), with filler already taken out (G-8). */
function onlyNone(words: string): boolean {
  let rest = words;
  let seen = false;
  const nones = [...NONE_PHRASES].sort((a, b) => b.length - a.length);
  while (rest) {
    const n = consume(rest, nones);
    const t = n ? null : consume(rest, NONE_TAIL);
    const hit = n ?? t;
    if (!hit) return false;
    if (n) seen = true;
    rest = rest.slice(hit.length).trim();
  }
  return seen;
}

export function replyClass(reply: string): ReplyClass {
  const pure = pointerTail(reply) === "";
  let rest = wordsOf(trimFiller(reply));
  if (!rest) return "empty";
  if (onlyNone(rest)) return "none";
  if (SAME_BARE.test(reply) || pure) return "pointer";
  rest = wordsOf(reply);
  const found = { pointer: false, accept: false, empty: false };
  const sorted = (list: string[]) => [...list].sort((a, b) => b.length - a.length);
  const pointers = sorted(POINTER_PHRASES);
  const accepts = sorted(ACCEPT_PHRASES);
  const empties = sorted(EMPTY_WORDS);
  const nones = sorted(NONE_PHRASES);
  let none = false;
  while (rest) {
    const p = consume(rest, pointers);
    const a = p ? null : consume(rest, accepts);
    const e = p || a ? null : consume(rest, empties);
    const n = p || a || e ? null : consume(rest, nones);
    const hit = p ?? a ?? e ?? n;
    if (!hit) return "content";
    if (p) found.pointer = true;
    else if (a) found.accept = true;
    else if (n) none = true;
    else found.empty = true;
    rest = rest.slice(hit.length).trim();
  }
  // A mix of a none word with a pointer or an acceptance ("yes, none") says nothing sure: it is asked for.
  if (none) return found.pointer || found.accept ? "empty" : "none";
  return found.pointer ? "pointer" : found.accept ? "accept" : "empty";
}

/** The field a slot holds (the first field that asks or covers it). */
export function fieldOfSlot(slotId: string): Field | undefined {
  return FIELDS.find((field) => field.ask.includes(slotId)) ?? FIELDS.find((field) => field.cover.some((cover) => cover.slot === slotId));
}

/** Fields where "none" is not an answer: asked again with "State the ...". */
const CANNOT_BE_NONE = new Set(["operation", "preop", "postop_dx", "anaesthesia", "findings", "steps", "surgeon", "anaesthetist", "times"]);
/** Fields where "none" is an answer and is stored as "None". */
const CAN_BE_NONE = new Set(["complications", "implants", "drains", "specimens", "blood_given", "assistant", "blood_loss", "postop_orders"]);

/** "State the diagnosis." / "State the type of anaesthesia.": the field's name in the order. */
export function stateLine(slot: BeatSlot): string {
  const field = fieldOfSlot(slot.id);
  if (field?.id === "preop" || field?.id === "postop_dx") return "State the diagnosis.";
  const name = (field?.label ?? slot.label ?? slot.id).replace(/^./, (c) => c.toLowerCase());
  return `State the ${name}.`;
}

/** The question read out when the Hospital OT note holds a complication line: the surgeon accepts it or states one. */
export function complicationsQuestion(proposal: string): string {
  return `The Hospital OT note says: ${proposal.trim().replace(/\s+/g, " ")} Accept it, or state the complication.`;
}
export const COMPLICATIONS_READOUT = /^The Hospital OT note says: .{1,600} Accept it, or state the complication\.$/;

export type Guard =
  | { act: "pass" }
  /** Store this text as the field's answer. */
  | { act: "store"; text: string }
  /** Take the first open proposal for the slot, with its source. */
  | { act: "accept" }
  /** Ask once "State the <field>."; the second reply of this kind leaves the field empty. */
  | { act: "ask"; say: string };

/** What a listed class does for a field: a pointer copies the held twin, an acceptance takes the first proposal, anything else is asked for once. */
export function classGuard(slot: BeatSlot, cls: Exclude<ReplyClass, "content">, held: { twin: string | null; proposal: boolean }, reply = ""): Guard {
  const field = fieldOfSlot(slot.id);
  const ask: Guard = { act: "ask", say: stateLine(slot) };
  if (cls === "none") {
    if (field && CANNOT_BE_NONE.has(field.id)) return ask;
    if (field && CAN_BE_NONE.has(field.id)) return { act: "store", text: `${field.label}: none.` };
    if (field?.id === "counts") return { act: "store", text: "Counts not correct." };
    return ask;
  }
  if (cls === "pointer") return held.twin ? { act: "store", text: held.twin } : ask;
  if (cls === "accept") {
    if (held.proposal) return { act: "accept" };
    // "Counts correct?" answered with an explicit yes or "correct" is the answer, written as a sentence. "Ok", "fine" and "go ahead" are not: the counts are never stated correct by a nod.
    if (field?.id === "counts" && COUNTS_YES.test(wordsOf(reply))) return { act: "store", text: "Counts correct." };
    return ask;
  }
  return ask;
}

/**
 * The listed words, the fast path: a reply made only of pointer, acceptance, none or filler words is never a field's text, typed or voice, with or without a model.
 * "No", "none", "nil", "nothing", "not used", "skip" are answers where the field can be none. Any other reply is "pass": it needs one of the ways of G-7.
 */
export function guardReply(slot: BeatSlot, reply: string, held: { twin: string | null; proposal: boolean }): Guard {
  const cls = replyClass(reply);
  return cls === "content" ? { act: "pass" } : classGuard(slot, cls, held, reply);
}

// ---- G-7 (a): a closed shape. One row per field that has one. ---------------------------------------------------------------------------------------

/** An explicit yes for the counts: "yes", "yeah", "correct", "confirmed", "that is correct". */
const COUNTS_YES = /\b(?:yes|yeah|yep|yup|correct|confirmed)\b/;
const NUMBER_WORD = "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve";
const CLOCK_TIME = /\b(?:[01]?\d|2[0-3])[:.][0-5]\d\b|\b(?:[01]?\d|2[0-3])[0-5]\d\s*(?:hrs|hours|h)\b|\b(?:1[0-2]|0?[1-9])\s*(?:am|pm|a\.m\.?|p\.m\.?)(?!\w)/i;
const VOLUME = new RegExp(`^(?:[a-z]+\\s+){0,4}(?:\\d+(?:\\.\\d+)?|(?:${NUMBER_WORD}|fifty|hundred)(?:\\s+hundred)?)\\s*(?:ml|mls|millilit(?:re|er)s?|cc|ccs|l|litres?|liters?)(?:\\s+(?:approximately|approx|roughly|total|in all|or so))?$`, "i");
const COUNT_OF_BLOOD = new RegExp(`^(?:[a-z]+\\s+){0,3}(?:\\d+|${NUMBER_WORD})\\s*(?:units?|bags?|pints?|prbcs?)(?:\\s+(?:of\\s+)?(?:blood|red cells?|prbc|packed cells?))?(?:\\s+(?:given|transfused|used))?$|^(?:\\d{1,2}|${NUMBER_WORD})$`, "i");
const COUNTS_OK = /^(?:the\s+)?counts?\s+(?:are\s+|were\s+|is\s+|was\s+)?(?:all\s+)?(?:correct|complete|tallied|matched|ok|okay|right|fine)$/i;
const COUNTS_NOT = /^(?:the\s+)?counts?\s+(?:are\s+|were\s+|is\s+|was\s+)?(?:not\s+(?:correct|tallied|matched|right)|incorrect|short|off)$/i;
const ANAESTHESIA_KIND = /\b(?:general|ga|spinal|epidural|regional|local|sedation|sedated|tiva|cse|mac|block|lma|ett|topical|monitored anaesthesia care|anesthesia|anaesthesia)\b/i;
const TITLE = new Set(["dr", "doctor", "prof", "professor", "mr", "mrs", "ms", "sister", "sr", "nurse"]);
const JOIN = new Set(["and", "&", "with", "aur", "plus"]);
const NEGATION_NOUN: Record<string, RegExp> = {
  drains: /drain/i, implants: /implant|prosthe|hardware/i, specimens: /specimen|histo|sample|tissue/i, blood_given: /blood|unit|transfus|red cell|prbc/i,
  complications: /complication/i, assistant: /assist/i, blood_loss: /blood loss|bleed/i, postop_orders: /order|plan|instruction/i,
};

/** A person's name: a title and a name, or two or more capitalised words. A single capitalised word is not taken as a name. */
function isName(reply: string): boolean {
  const tokens = reply.replace(/[.,;:!?]+/g, " ").split(/\s+/).filter(Boolean);
  if (!tokens.length || tokens.length > 7) return false;
  const titled = tokens.some((token) => TITLE.has(token.toLowerCase()));
  const names = tokens.filter((token) => !TITLE.has(token.toLowerCase()) && !JOIN.has(token.toLowerCase()));
  if (!names.length || !names.every((token) => /^\p{Lu}[\p{L}'-]{1,}$/u.test(token) && replyClass(token) === "content")) return false;
  return titled || names.length >= 2;
}

/** The text a field stores when the reply has the closed shape of that field, else null. Counts is written as a sentence; every other field stores the surgeon's own words. */
export function shapeOf(fieldId: string, reply: string): string | null {
  const own = plainUnits(trimFiller(reply).replace(/\s+/g, " ").trim());
  if (!own || own.split(/\s+/).length > 14) return null;
  const bare = own.replace(/[.!?]+$/, "").trim();
  const negation = NEGATION_NOUN[fieldId];
  if (negation && /^(?:no|nil|nothing|not any|none)\b/i.test(bare) && negation.test(bare) && bare.split(/\s+/).length <= 5 && !/\b(?:but|except|apart|other than|only)\b/i.test(bare)) return own;
  switch (fieldId) {
    case "times": return CLOCK_TIME.test(bare) ? own : null;
    case "blood_loss": return VOLUME.test(bare) || /^(?:blood loss\s+)?(?:minimal|negligible|insignificant|trivial)$/i.test(bare) ? own : null;
    case "blood_given": return COUNT_OF_BLOOD.test(bare) ? own : null;
    case "counts": return COUNTS_OK.test(bare) ? "Counts correct." : COUNTS_NOT.test(bare) ? "Counts not correct." : null;
    case "anaesthesia": return ANAESTHESIA_KIND.test(bare) ? own : null;
    case "surgeon":
    case "assistant":
    case "anaesthetist": return isName(bare) ? own : null;
    default: return null;
  }
}

// ---- G-7 (c): the read-back, and the lines of (d) ------------------------------------------------------------------------------------------------------

/** "Write "<reply>" as <field name>? Say yes, or state it again." The surgeon's own words, read back once before they are stored. */
export function readBackLine(fieldLabel: string, text: string): string {
  return `Write "${text.replace(/\s+/g, " ").trim()}" as ${fieldLabel}? Say yes, or state it again.`;
}
export const READBACK_READOUT = /^(?:No earlier text is held for [^.]{1,80}\. )?Write "[^"]{1,600}" as [^?]{1,80}\? Say yes, or state it again\.$/;
/** "No earlier text is held for <field>. Saved: <text>." with the next question after it. */
export const SAVED_READOUT = /^No earlier text is held for [^.]{1,80}\. Saved: [^\n]{1,900}$/;
export const noTwinLine = (fieldLabel: string) => `No earlier text is held for ${fieldLabel}.`;
/** The held twin and the words after the pointer, as one text: "<twin>, <the words after the pointer>". */
export const withTwin = (twin: string, tail: string) => `${twin.trim().replace(/[.!?]+$/, "")}, ${tail.trim()}`;
export const fieldName = (slot: BeatSlot) => fieldOfSlot(slot.id)?.label ?? slot.label ?? slot.id;
export { plainUnits };

/** The held twin of a field for a pointer reply: the post-operative diagnosis copies the pre-operative one, the anaesthesia type the PAC plan, the operation the booked one. */
export function twinOf(sheet: BeatSheet, state: NoteAgentState, facts: SurgeonFacts, slotId: string): string | null {
  const field = fieldOfSlot(slotId);
  if (field?.id === "postop_dx") return preopDiagnosis(sheet, state, facts);
  if (field?.id === "anaesthesia") return facts.pac.anaesthesia_plan && replyClass(facts.pac.anaesthesia_plan) === "content" ? sentence(upper(facts.pac.anaesthesia_plan)) : null;
  if (field?.id === "operation") return facts.booking && replyClass(facts.booking) === "content" ? sentence(upper(facts.booking)) : null;
  return null;
}

/** Takes the first open proposal of one slot into the note, with its source. */
export function acceptOne(sheet: BeatSheet, state: NoteAgentState, candidates: Candidate[], slotId: string): NoteAgentState {
  const first = openProposals(candidates, state).bySlot[slotId]?.[0];
  if (!first) return state;
  const next: NoteLineEx[] = [...(state.lines as NoteLineEx[]), { slot: slotId, text: first.text, source: first.source, t_rel_ms: first.t_rel_ms, ...(first.cite ? { cite: first.cite } : {}), ...(first.value ? { value: first.value } : {}), cites: first.cites, from: first.id }];
  return relaid(sheet, { ...state, lines: next, slots: { ...state.slots, [slotId]: "heard" }, pendingQuestionSlot: null, askedTimes: undefined });
}

/** True when a sentence a field holds is nothing but reply words (a pointer, an acceptance or filler). */
export const isGuardWordText = (text: string) => replyClass(text) !== "content" && replyClass(text) !== "none";
