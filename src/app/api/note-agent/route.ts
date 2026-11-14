import { generateText, isStepCount, tool } from "ai";
import { z } from "zod";
import {
  LAP_SHEET_ID,
  allowedGap,
  withIds,
  bySlot,
  compileVisualList,
  conflicts,
  keywordUpdate,
  layoutDraft,
  unresolvedConflicts,
  type BeatSheet,
  type BeatSlot,
  type NoteAgentState,
  type SlotStatus,
} from "@/lib/note-agent";
import {
  NoteEditError,
  NoteStaleError,
  answerQuestion,
  keepUnplaced,
  withUnplaced,
  dismissQuestion,
  lineIndex,
  buildCandidates,
  editLine,
  insertCandidate,
  markAsked,
  nextQuestion,
  removeLine,
  recordFacts,
  resolveSheet,
  startState,
  type Candidate,
  type NoteLineEx,
} from "@/lib/note-agent/extras";
import { classifyReply } from "@/lib/note-agent/reply";
import { askModel, classifierName, isAnswer as judgeAnswer, isRequest, isStall, modelAnswer, modelRoute, rulesAnswer, termHits as elementHits } from "@/lib/note-agent/answer";
import { isFiller, openProposals } from "@/lib/note-agent/extras";
import { acceptOne, acceptProposals, classGuard, complicationsQuestion, fieldName, filmCandidates, fieldStates, isGuardWordText, nextFieldQuestion, noTwinLine, openingLine, plainUnits, pointerTail, preload, readBackLine, recordCandidates, replyClass, resolveSurgeonSheet, shapeOf, surgeonFacts, trimFiller, twinOf, withOverlay, withTwin, fieldOfSlot, type Guard, type Overlay, type SurgeonFacts } from "@/lib/note-agent/surgeon";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { NoteSeed } from "@/lib/case-types";
import { readCase, readNoteContext } from "@/lib/read-case";
import { NoteFileError, loadSession, saveSession } from "@/lib/note-agent-store";
import { asksOf, splitView, viewFor } from "@/lib/note-agent/session";

export const runtime = "nodejs";

const LAP_AGE = 73;
const VALID_STATUSES = new Set<SlotStatus>(["empty", "asked", "heard", "affirmed", "denied", "left"]);

const MAX_TEXT = 4000;
const MAX_SESSION_ID = 100;
const MAX_COMMITS = 200;

/**
 * The note belongs to the case; the conversation belongs to the person.
 * A recorded case has one note, keyed by the pack's own case id (never a declared alias): a second tab, a reload or a device sees
 * the same note, and a signed note is signed for all of them. The waiting question, the question count and the line cap belong to the
 * session that pressed Talk (kept per session id inside the note), so one person's words are never filed under another's question.
 * A simulated public case (the lap chole demo) gives each visitor session a fresh note of its own, as before.
 * Without DATABASE_URL a note lives in this server's memory, and a recorded case's note also in a small file when ORBOX_NOTE_STORE_DIR is set;
 * with neither, a service restart starts every note again from its pack. Every write is made against the version it read; a stale write is
 * refused and redone from the fresh note, so a signature cannot be undone by a concurrent write.
 */
// ---- G-7 (b): the typed model call. It returns a class; the stored text is always the surgeon's own words. ---------------------------------------------------

const REPLY_CLASSES = ["answer", "pointer", "accept", "none", "not_an_answer"] as const;
type ModelClass = (typeof REPLY_CLASSES)[number];
const CLASS_SYSTEM = [
  "You sort one reply of a surgeon who is dictating an operation note. The note agent asked a question about one field of the note. Return the class of the reply as JSON, {\"class\":\"<class>\"}, and nothing else.",
  "Classes:",
  "answer: the reply itself states the content of that field: a fact, a finding, a name, a value, or a short phrase that names the thing asked for.",
  "pointer: the reply points to an earlier text (\"same again\", \"as we planned\") and holds no content of its own.",
  "accept: the reply agrees or confirms (\"fine by me\", \"that works\", \"haan\", \"yes, correct\") and holds no content of its own.",
  "none: the reply says there is nothing for this field (\"none\", \"no, nothing given\", \"nahi\"), with or without filler.",
  "not_an_answer: anything else: filler, a stall (\"one second\"), a remark about the talk itself, chatter, a request, or words that state nothing for this field.",
  "A reply that mixes agreement or chatter with no content is accept or not_an_answer, never answer. When in doubt choose not_an_answer. Replies may be in English, Hindi or mixed. Never rewrite the reply.",
  "Examples:",
  "Field: Drains. Question: Was a drain left? Reply: \"one drain in the left flank\" -> {\"class\":\"answer\"}",
  "Field: Findings. Question: What were the findings? Reply: \"as we planned\" -> {\"class\":\"pointer\"}",
  "Field: Implants. Question: Any implant? Reply: \"that works for me\" -> {\"class\":\"accept\"}",
  "Field: Specimens. Question: Was a specimen sent? Reply: \"no, nothing was sent\" -> {\"class\":\"none\"}",
  "Field: Steps. Question: What were the main steps? Reply: \"good question, let me think\" -> {\"class\":\"not_an_answer\"}",
].join("\n");
const MODEL_CLASS_MS = 2500;

/** The class of one reply, or null when there is no model, it is slow, it errs or its answer is not one of the five classes. */
async function modelClass(field: string, question: string, reply: string): Promise<ModelClass | null> {
  if (!modelRoute()) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MODEL_CLASS_MS);
  try {
    const raw = await askModel(CLASS_SYSTEM, `Field: ${field}\nQuestion: ${question}\nReply: ${JSON.stringify(reply)}`, controller.signal, { maxTokens: 40 });
    const found = /["']?class["']?\s*:\s*["']?([a-z_]+)/i.exec(raw)?.[1]?.toLowerCase();
    return REPLY_CLASSES.find((name) => name === found) ?? null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** What one session has done with the waiting field and not yet stored: the read-back awaiting a yes, the read-backs made, the stalls waited out. Lost on a restart: the field then simply asks again. */
type Side = { slot: string; stalls: number; readBacks: number; rb: string | null };
const sides = new Map<string, Side>();
/** Typed words may be a short reply; at three words or fewer a model "answer" may be read back too (NOTE_READBACK_SHORT=1). */
const readBackShort = () => process.env.NOTE_READBACK_SHORT === "1";

const sessionKey = (context: Context, sessionId: string) => (context.simulated ? `${context.storeKey}:${sessionId}` : context.storeKey);
const bad = (error: string, status = 400) => Response.json({ error }, { status });

type RequestBody = {
  action?: "commit" | "sign" | "pick" | "insert" | "edit" | "remove" | "ask" | "dismiss" | "open" | "finish";
  /** The surgeon's note agent: the sheet has a place for every field and the questions follow the field list. */
  surgeon?: boolean;
  /** Typed chat asks the next question after every reply; voice asks only after an answer. */
  mode?: "voice" | "type";
  /** The /dev route only: made-up record fields from scripts/fixtures/surgeon-record-sample.json. */
  overlay?: boolean;
  candidateId?: string;
  /** The stable id of a sentence of the note: edit, remove and pick address a sentence by it. */
  lineId?: string;
  sessionId?: string;
  caseId?: string;
  text?: string;
  /** For edit: the sentence as the sender saw it; a note that holds other words refuses the edit. */
  expectedText?: string;
  slot?: string;
  currentState?: NoteAgentState;
};

type Context = { sheet: BeatSheet; noteCase: string; storeKey: string; simulated: boolean; seed: NoteSeed | null; candidates: Candidate[]; surgeon?: { facts: SurgeonFacts; records: Candidate[] } };

/** The fixture overlay is read only when the caller asks for it and this is not a production server (or the check turns it on). */
function overlayFor(on: boolean | undefined): Overlay | null {
  if (!on || (process.env.NODE_ENV === "production" && process.env.ORBOX_SURGEON_DEV !== "1")) return null;
  try {
    return JSON.parse(readFileSync(join(process.cwd(), "scripts/fixtures/surgeon-record-sample.json"), "utf8")) as Overlay;
  } catch {
    return null;
  }
}

/** Proposals come from the pack (seed, transcript, events), never from the request. A pack that cannot be read gives the seed alone. */
async function candidatesFor(caseId: string, sheet: BeatSheet, seed: NoteSeed | null, manifest: { procedure?: string }): Promise<Candidate[]> {
  if (!bySlot(sheet)) return [];
  try {
    const pack = await readCase(caseId);
    return buildCandidates(sheet, seed, pack.transcript, pack.events, recordFacts(manifest, pack.meta));
  } catch {
    return buildCandidates(sheet, seed, null, null, recordFacts(manifest, null));
  }
}

/** The sheet and seed come from the pack, never from the request. */
async function contextFor(caseId: string | null | undefined, surgeon = false, overlay = false): Promise<Context | null> {
  if (!caseId) return null;
  const found = await readNoteContext(caseId);
  const resolved = found ? (surgeon ? resolveSurgeonSheet(found.manifest) : resolveSheet(found.manifest)) : null;
  if (!found || !resolved) return null;
  if (surgeon) {
    const pack = await readCase(caseId).catch(() => null);
    const meta = withOverlay(pack?.meta ?? null, caseId, overlayFor(overlay));
    const facts = surgeonFacts(found.manifest, meta);
    const records = recordCandidates(resolved.sheet, facts);
    // The record's sentences replace the two summary proposals the plain sheet makes from the same facts.
    const base = (await candidatesFor(caseId, resolved.sheet, found.seed, found.manifest)).filter((candidate) => candidate.id !== "mprocedure" && candidate.id !== "mteam");
    const film = filmCandidates(resolved.sheet, pack?.captions?.cues);
    return { sheet: resolved.sheet, noteCase: resolved.noteCase, storeKey: resolved.storeKey, simulated: resolved.simulated, seed: found.seed, candidates: [...base, ...records, ...film], surgeon: { facts, records } };
  }
  return { sheet: resolved.sheet, noteCase: resolved.noteCase, storeKey: resolved.storeKey, simulated: resolved.simulated, seed: found.seed, candidates: await candidatesFor(caseId, resolved.sheet, found.seed, found.manifest) };
}

const startFor = (context: Context) => {
  const start = startState(context.noteCase, context.sheet, context.seed, context.candidates);
  return context.surgeon ? preload(context.sheet, start, context.surgeon.records) : start;
};

/** What the surgeon page needs besides the note: the first line and each field's state. */
const surgeonView = (context: Context, state: NoteAgentState) => context.surgeon ? { opening: openingLine(context.surgeon.facts), fields: fieldStates(context.sheet, state, context.candidates, context.surgeon.facts) } : {};

/** Rebuild from the pack, then take over only what is valid in the client's copy. Used when the server has no session. */
function safeClientState(context: Context, value: NoteAgentState | undefined): NoteAgentState {
  const base = startFor(context);
  if (!value || value.caseId !== context.noteCase || value.sheetId !== context.sheet.id) return base;
  const known = new Set(context.sheet.slots.map((slot) => slot.id));
  const slots = Object.fromEntries(context.sheet.slots.map((slot) => {
    const status = value.slots?.[slot.id];
    return [slot.id, VALID_STATUSES.has(status) ? status : base.slots[slot.id]];
  })) as NoteAgentState["slots"];
  let lines: NoteLineEx[] = base.lines;
  // A sentence id the client sent is kept when it has the shape the server hands out and is used once.
  const usedIds = new Set<string>();
  const keepId = (id: unknown): { id?: string } => {
    if (typeof id !== "string" || !/^n\d{1,6}$/.test(id) || usedIds.has(id)) return {};
    usedIds.add(id);
    return { id };
  };
  let picks: NoteAgentState["picks"] = {};
  if (bySlot(context.sheet)) {
    const byId = new Map(context.candidates.map((candidate) => [candidate.id, candidate]));
    const taken = new Set<string>();
    // A sentence is either one of the pack's proposals (source, time and citations come from the pack, the wording from the client)
    // or typed words (no source, no time).
    const incoming = (Array.isArray(value.lines) ? value.lines : []) as NoteLineEx[];
    lines = incoming.slice(0, 260).flatMap((line): NoteLineEx[] => {
      if (!line || typeof line.text !== "string" || !line.text.trim() || line.text.length > 600 || !known.has(line.slot)) return [];
      const text = line.text.trim();
      if (line.from && !/^u\d+$/.test(line.from)) {
        const candidate = byId.get(line.from);
        if (!candidate || taken.has(candidate.id)) return [];
        taken.add(candidate.id);
        return [{ ...(keepId(line.id)), slot: line.slot, text, source: candidate.source, t_rel_ms: candidate.t_rel_ms, ...(candidate.cite ? { cite: candidate.cite } : {}), ...(candidate.value ? { value: candidate.value } : {}), cites: candidate.cites, from: candidate.id }];
      }
      // A sentence sent from the Not placed list (u<number>) is typed words once its entry is gone.
      if ((line.source !== "none" || line.t_rel_ms !== null)) return [];
      return [{ ...(keepId(line.id)), slot: line.slot, text, source: "none", t_rel_ms: null, ...(typeof line.value === "string" && line.value ? { value: line.value.slice(0, 600) } : {}) }];
    });
    picks = Object.fromEntries(Object.entries(value.picks ?? {}).filter(([slot, index]) => known.has(slot) && Number.isInteger(index) && index >= 0 && index < lines.length));
  }
  const next: NoteAgentState = withIds({
    ...base,
    slots,
    lines,
    picks,
    questionsAsked: Math.min(context.sheet.policy.max_gap_questions_per_session, Math.max(0, Number(value.questionsAsked) || 0)),
    pendingQuestionSlot: typeof value.pendingQuestionSlot === "string" && known.has(value.pendingQuestionSlot) ? value.pendingQuestionSlot : null,
  });
  if (bySlot(context.sheet)) next.draftNote = layoutDraft(context.sheet, next);
  return next;
}

async function stateFor(key: string, context: Context, durable: boolean) {
  const stored = await loadSession(key, durable);
  const usable = stored && stored.state.caseId === context.noteCase && stored.state.sheetId === context.sheet.id ? stored : null;
  // A note stored before sentences had ids gets them now.
  return usable ? { ...usable, state: withIds(usable.state) } : null;
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const sessionId = params.get("sessionId");
  if (!sessionId) return bad("sessionId is required");
  if (sessionId.length > MAX_SESSION_ID) return bad("sessionId is too long", 413);
  const context = await contextFor(params.get("caseId"), params.get("surgeon") === "1", params.get("overlay") === "1");
  if (!context) return Response.json({ error: "This case has no note sheet" }, { status: 404 });
  let stored: Awaited<ReturnType<typeof stateFor>>;
  try {
    stored = await stateFor(sessionKey(context, sessionId), context, !context.simulated);
  } catch (error) {
    if (error instanceof NoteFileError) return bad(error.message, 500);
    throw error;
  }
  const view = stored ? viewFor(stored.state, asksOf(stored, sessionId)) : startFor(context);
  return Response.json({
    // This session's view: its own waiting question and question count.
    state: view,
    ...surgeonView(context, view),
    // True when a note was saved for this case; false when the state is the start of a new one (the risk block reads only a saved note).
    // Opening the note writes the record's lines into it; that is not a saved note. Saved means the surgeon signed, answered or typed a line.
    saved: Boolean(stored) && (stored!.state.signed || stored!.touched === true || (stored!.commits ?? 0) > 0),
    speech: {
      realtime: Boolean(process.env.ELEVENLABS_API_KEY),
      tts: Boolean(process.env.ELEVENLABS_API_KEY),
    },
    gateway: Boolean(process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN),
  });
}

export async function POST(request: Request) {
  let parsed: unknown;
  try {
    parsed = await request.json();
  } catch {
    return bad("Send a JSON body");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return bad("Send a JSON object");
  const body = parsed as RequestBody;
  if (typeof body.sessionId !== "string") return bad("sessionId must be text");
  if (body.caseId != null && typeof body.caseId !== "string") return bad("caseId must be text");
  if (body.text != null && typeof body.text !== "string") return bad("text must be text");
  if (body.expectedText != null && typeof body.expectedText !== "string") return bad("expectedText must be text");
  if (body.action != null && !["commit", "sign", "pick", "insert", "edit", "remove", "ask", "dismiss", "open", "finish"].includes(body.action)) return bad("Unknown action");
  if (body.action === "edit" && typeof body.expectedText !== "string") return bad("expectedText is required to edit a sentence");
  if (body.slot != null && typeof body.slot !== "string") return bad("slot must be text");
  if (body.candidateId != null && typeof body.candidateId !== "string") return bad("candidateId must be text");
  if (body.lineId != null && typeof body.lineId !== "string") return bad("lineId must be text");
  if (body.currentState != null && (typeof body.currentState !== "object" || Array.isArray(body.currentState))) return bad("currentState must be an object");
  const sessionId = body.sessionId.trim();
  if (!sessionId) return bad("sessionId is required");
  if (sessionId.length > MAX_SESSION_ID) return bad("sessionId is too long", 413);
  if (typeof body.text === "string" && body.text.length > MAX_TEXT) return bad("text is too long", 413);

  const context = await contextFor(body.caseId, body.surgeon === true, body.overlay === true);
  if (!context) return Response.json({ error: "This case has no note sheet" }, { status: 404 });
  // Every write is made against the version it read. A refused write means another request got in between: redo this one on the fresh note.
  try {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const response = await applyOnce(body, sessionId, context);
      if (response) return response;
    }
  } catch (error) {
    // A saved note that cannot be read is never replaced by an empty one: the request fails, nothing is written.
    if (error instanceof NoteFileError) return bad(error.message, 500);
    throw error;
  }
  return bad("The note is being changed by someone else. Try again.", 409);
}

/** One try at the request against the note as it is now. Null: the note changed under it, nothing was written, try again. */
async function applyOnce(body: RequestBody, sessionId: string, context: Context): Promise<Response | null> {
  const machineSheet = context.sheet;
  const durable = !context.simulated;
  const key = sessionKey(context, sessionId);
  const stored = await stateFor(key, context, durable);
  const expected = stored ? (stored.version ?? 0) : null;
  const mine = asksOf(stored, sessionId);
  const baseState = stored ? viewFor(stored.state, mine) : safeClientState(context, body.currentState);
  const priorText = stored?.committedText ?? "";
  /** Writes this session's view as the note (false: the note moved on, nothing written). */
  const persist = (view: NoteAgentState, committedText: string, committed = 0, touches = committed > 0) => {
    const { state, asks } = splitView(view, stored, sessionId, committed);
    return saveSession(key, { state, committedText, commits: (stored?.commits ?? 0) + committed, asks, ...(stored?.touched || touches || view.signed ? { touched: true } : {}) }, expected, durable);
  };

  // A signed note is closed: nothing changes.
  if (baseState.signed && body.action !== "sign" && body.action !== "finish") return bad("This note is signed", 409);
  if (baseState.signed) return Response.json({ state: baseState, say: null, mode: "signed", ...surgeonView(context, baseState) });

  const surgeon = context.surgeon;
  const typed = body.mode === "type";
  /** The next question of the field list (surgeon mode) or of the sheet's own rules. */
  const upNext = (state: NoteAgentState) => (surgeon ? nextFieldQuestion(machineSheet, state, withUnplaced(context.candidates, state), surgeon.facts) : nextQuestion(machineSheet, state, withUnplaced(context.candidates, state)));

  /** The words of a question. Complications with a Hospital OT note line waiting: the line is read out, to accept or to answer. */
  const questionLine = (slot: BeatSlot | null | undefined, state: NoteAgentState): string | null => {
    if (!slot?.mouth.say) return null;
    if (surgeon && slot.id === "complications") {
      const first = openProposals(withUnplaced(context.candidates, state), state).bySlot[slot.id]?.find((item) => item.source === "ot_note");
      if (first) return complicationsQuestion(first.text);
    }
    return slot.mouth.say;
  };

  if (body.action === "open") {
    if (!surgeon) return bad("open is for the surgeon note");
    // The record goes in the note first; then the first question. A question already waiting is repeated, not counted again.
    let opened = preload(machineSheet, baseState, surgeon.records);
    const waiting = opened.pendingQuestionSlot ? machineSheet.slots.find((slot) => slot.id === opened.pendingQuestionSlot) : null;
    const question = waiting ?? upNext(opened);
    if (question && question !== waiting) opened = markAsked(opened, question);
    if (opened !== baseState && !(await persist(opened, priorText))) return null;
    return Response.json({ state: opened, say: questionLine(question, opened), mode: "keyword", ...surgeonView(context, opened) });
  }

  if (body.action === "pick") {
    let index = -1;
    try {
      index = lineIndex(baseState, body.lineId);
    } catch (error) {
      if (error instanceof NoteStaleError) return bad(error.message, 409);
      throw error;
    }
    const option = conflicts(baseState).find((entry) => entry.slot === body.slot)?.options.find((item) => item.index === index);
    if (!option || baseState.signed || typeof body.slot !== "string") return Response.json({ error: "That value cannot be picked" }, { status: 400 });
    const picked: NoteAgentState = { ...baseState, picks: { ...baseState.picks, [body.slot]: option.index } };
    picked.draftNote = layoutDraft(machineSheet, picked);
    if (!(await persist(picked, priorText, 0, true))) return null;
    return Response.json({ state: picked, say: null, mode: "keyword" });
  }

  if (body.action === "sign" || body.action === "finish") {
    // The end of a surgeon session: what the room speech and the film hold for a field with no sentence goes in the note, then it is saved.
    const closing = body.action === "finish" && surgeon ? acceptProposals(machineSheet, baseState, withUnplaced(context.candidates, baseState)) : baseState;
    if (unresolvedConflicts(closing).length) {
      return Response.json({ error: "Pick a value for each row that shows two before signing" }, { status: 409 });
    }
    const signed = {
      ...closing,
      signed: true,
      signedClock: new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" }).format(new Date()),
      pendingQuestionSlot: null,
      compiledVisualList: compileVisualList(machineSheet, closing, priorText),
    };
    if (!(await persist(signed, priorText))) return null;
    // The finish step names the fields left empty, in one line.
    const empty = surgeon && body.action === "finish" ? fieldStates(machineSheet, signed, withUnplaced(context.candidates, signed), surgeon.facts).filter((field) => field.status !== "note").map((field) => field.label) : [];
    return Response.json({ state: signed, say: null, mode: "signed", ...(empty.length ? { empty, emptyLine: `Left empty: ${empty.join(", ")}.` } : {}), ...surgeonView(context, signed) });
  }

  const slotQuestions = bySlot(machineSheet) && machineSheet.id !== LAP_SHEET_ID;

  if (body.action === "insert" || body.action === "edit" || body.action === "remove") {
    try {
      let edited: NoteAgentState;
      if (body.action === "insert") {
        const candidate = withUnplaced(context.candidates, baseState).find((entry) => entry.id === body.candidateId);
        if (!candidate) return bad("That sentence is not in this record");
        edited = insertCandidate(machineSheet, baseState, candidate, body.slot ?? null);
      } else if (body.action === "edit") {
        // Reply words (same, yes, hmm) are never a sentence of the note.
        if (surgeon && isGuardWordText(body.text ?? "")) return bad("State the words of the sentence");
        edited = editLine(machineSheet, baseState, body.lineId ?? "", body.text ?? "", body.expectedText ?? "");
      } else {
        edited = removeLine(machineSheet, baseState, body.lineId ?? "");
      }
      if (!(await persist(edited, priorText, 0, true))) return null;
      return Response.json({ state: edited, say: null, mode: "keyword" });
    } catch (error) {
      if (error instanceof NoteStaleError) return bad(error.message, 409);
      if (error instanceof NoteEditError) return bad(error.message);
      throw error;
    }
  }

  if (body.action === "dismiss") {
    // Stop was pressed: a question nobody can answer any more is withdrawn, so no later sentence is filed under it.
    const dismissed = dismissQuestion(baseState);
    if (dismissed !== baseState && !(await persist(dismissed, priorText))) return null;
    return Response.json({ state: dismissed, say: null, mode: "keyword" });
  }

  if (body.action === "ask") {
    // The button opens with the first question the record cannot answer. A question already waiting is repeated, not counted again.
    if (!slotQuestions) return Response.json({ state: baseState, say: null, mode: "keyword" });
    const waiting = baseState.pendingQuestionSlot ? machineSheet.slots.find((slot) => slot.id === baseState.pendingQuestionSlot) : null;
    if (waiting?.mouth.say) return Response.json({ state: baseState, say: questionLine(waiting, baseState), mode: "keyword" });
    const question = upNext(baseState);
    if (!question?.mouth.say) return Response.json({ state: baseState, say: null, mode: "keyword", ...surgeonView(context, baseState) });
    const asked = markAsked(baseState, question);
    if (!(await persist(asked, priorText))) return null;
    return Response.json({ state: asked, say: questionLine(question, asked), mode: "keyword" });
  }

  const latestCommit = body.text?.trim();
  if (!latestCommit) return bad("A committed speech segment is required");
  // The cap is per session (per person), not per case.
  if (mine.commits >= MAX_COMMITS) return bad("Too many lines in this session", 413);
  // G-7: a reply to a waiting question of the Surgeon note becomes a field's text only by a closed shape, a model verdict, a read-back or a pointer with content.
  const guarded = surgeon && baseState.pendingQuestionSlot ? machineSheet.slots.find((item) => item.id === baseState.pendingQuestionSlot) : null;
  if (surgeon && guarded) {
    const sideKey = `${key}|${sessionId}`;
    const prior = sides.get(sideKey);
    const side: Side = prior && prior.slot === guarded.id ? prior : { slot: guarded.id, stalls: 0, readBacks: 0, rb: null };
    const candidates = withUnplaced(context.candidates, baseState);
    const held = { twin: twinOf(machineSheet, baseState, surgeon.facts, guarded.id), proposal: (openProposals(candidates, baseState).bySlot[guarded.id] ?? []).length > 0 };
    const field = fieldOfSlot(guarded.id);
    const fieldId = field?.id ?? guarded.id;
    const name = fieldName(guarded);
    const question = guarded.mouth.say ?? guarded.open_q ?? name;
    const words = (text: string) => text.split(/\s+/).filter(Boolean).length;
    /** A stall: a short request for time or a put-off, with none of the field's own words. */
    const stalls = (text: string) => words(text) <= 10 && (isFiller(text) || ((isStall(text) || isRequest(text)) && elementHits(guarded, text) === 0));
    let verdict: ModelClass | null = null;

    type Outcome = { t: "store"; text: string; lead?: string } | { t: "accept" } | { t: "state"; say: string } | { t: "wait" } | { t: "readback"; text: string; lead?: string } | { t: "left" };
    const fromGuard = (guard: Guard): Outcome => (guard.act === "store" ? { t: "store", text: guard.text } : guard.act === "accept" ? { t: "accept" } : guard.act === "ask" ? { t: "state", say: guard.say } : { t: "left" });
    /** (a), (b) then (c) for words with content. `null` means the words are no answer (the model said so, or it said a listed class). */
    const content = async (text: string, bare: boolean): Promise<Outcome | { t: "class"; cls: Exclude<ModelClass, "answer"> }> => {
      const own = plainUnits(trimFiller(text).replace(/\s+/g, " ").trim());
      if (stalls(text)) return { t: "wait" };
      const shaped = shapeOf(fieldId, text);
      if (shaped) return { t: "store", text: shaped };
      if (modelRoute()) {
        verdict = await modelClass(name, question, bare ? text : own);
        if (verdict === "answer") return words(own) <= 3 && readBackShort() ? { t: "readback", text: own } : { t: "store", text: own };
        if (verdict) return { t: "class", cls: verdict };
      }
      return { t: "readback", text: own };
    };
    const decide = async (): Promise<Outcome> => {
      // A read-back is waiting for a yes: a listed acceptance stores it, new words with content replace it and are read back once, anything else leaves the field empty.
      if (side.rb !== null) {
        const cls = replyClass(latestCommit);
        if (cls === "accept") return { t: "store", text: side.rb };
        if (cls === "content" && stalls(latestCommit)) return { t: "wait" };
        if (cls === "content") {
          const shaped = shapeOf(fieldId, latestCommit);
          if (shaped) return { t: "store", text: shaped };
          if (side.readBacks < 2) return { t: "readback", text: plainUnits(trimFiller(latestCommit).replace(/\s+/g, " ").trim()) };
        }
        return { t: "left" };
      }
      const cls = replyClass(latestCommit);
      if (cls !== "content") return fromGuard(classGuard(guarded, cls, held, latestCommit));
      const tail = pointerTail(latestCommit);
      if (tail !== null) {
        // (d) A pointer with words after it: the words go through (a), (b) or (c); the held twin goes before them.
        const bare = fromGuard(classGuard(guarded, "pointer", held));
        const got = tail ? await content(tail, true) : null;
        if (!got || got.t === "class" || got.t === "wait" || got.t === "state" || got.t === "left" || got.t === "accept") return bare;
        const lead = held.twin ? undefined : noTwinLine(name);
        const joined = held.twin ? withTwin(held.twin, got.text) : got.text;
        return got.t === "store" ? { t: "store", text: joined, lead } : { t: "readback", text: joined, lead };
      }
      const got = await content(latestCommit, false);
      if (got.t !== "class") return got;
      return fromGuard(classGuard(guarded, got.cls === "not_an_answer" ? "empty" : got.cls, held, latestCommit));
    };

    const outcome = await decide();
    const leave = (): NoteAgentState => ({ ...baseState, pendingQuestionSlot: null, askedTimes: undefined, slots: { ...baseState.slots, [guarded.id]: "left" } });
    const reply = (state: NoteAgentState, say: string | null) => Response.json({ state, say, mode: "keyword", ...(process.env.ORBOX_SURGEON_DEV === "1" && verdict ? { verdict } : {}), ...surgeonView(context, state) });
    const closeWith = async (done: NoteAgentState, lead?: string) => {
      // The next question follows; the field's side state is over.
      const following = nextFieldQuestion(machineSheet, done, withUnplaced(context.candidates, done), surgeon.facts);
      if (following) done = markAsked(done, following);
      if (!(await persist(done, priorText, 1))) return null;
      sides.delete(sideKey);
      return reply(done, [lead, questionLine(following, done)].filter(Boolean).join(" ") || null);
    };
    if (outcome.t === "store") {
      const done = answerQuestion(machineSheet, baseState, outcome.text);
      return closeWith(done, outcome.lead ? `${outcome.lead} Saved: ${outcome.text.replace(/[.!?]+$/, "")}.` : undefined);
    }
    if (outcome.t === "accept") return closeWith(acceptOne(machineSheet, baseState, candidates, guarded.id));
    if (outcome.t === "left") return closeWith(leave());
    if (outcome.t === "state") {
      // G-10: "State the <field name>." once; the next such reply leaves the field empty.
      if ((baseState.askedTimes ?? 1) < 2) {
        const again: NoteAgentState = { ...baseState, askedTimes: 2 };
        if (!(await persist(again, priorText))) return null;
        return reply(again, outcome.say);
      }
      return closeWith(leave());
    }
    if (outcome.t === "wait") {
      // G-9: the wait path two times for one field at most; then the field is left empty.
      if (side.stalls >= 2) return closeWith(leave());
      sides.set(sideKey, { ...side, stalls: side.stalls + 1 });
      if (sides.size > 500) sides.delete(sides.keys().next().value as string);
      return reply(baseState, typed ? (side.rb !== null ? readBackLine(name, side.rb) : question) : null);
    }
    // (c): read back once.
    sides.set(sideKey, { ...side, readBacks: side.readBacks + 1, rb: outcome.text });
    if (sides.size > 500) sides.delete(sides.keys().next().value as string);
    return reply(baseState, [outcome.lead, readBackLine(name, outcome.text)].filter(Boolean).join(" "));
  }
  // Filler ("okay", "one second") is nothing for a note: dropped, and a waiting question keeps waiting.
  const pendingNow = machineSheet.slots.find((slot) => slot.id === baseState.pendingQuestionSlot);
  // With a model, the model reads the reply; without one the rules do.
  const judge: typeof judgeAnswer = classifierName() === "rules" && modelRoute() !== null ? async (...args) => { try { return await modelAnswer(...args); } catch { return rulesAnswer(...args); } } : judgeAnswer;
  const kind = slotQuestions ? await classifyReply(machineSheet, baseState, latestCommit, judge) : "dictation";
  if (kind === "filler") return Response.json({ state: baseState, say: surgeon && typed ? (pendingNow?.mouth.say ?? null) : null, mode: "keyword", ...surgeonView(context, baseState) });
  const committedText = [priorText, latestCommit].filter(Boolean).join(" ");
  // On a slot sheet the words said after a question are filed under it only when they are an answer; any other words are placed by
  // their content, or kept in Not placed when they fit nothing, and the question keeps waiting.
  const isAnswer = kind === "answer";
  let nextState = isAnswer
    ? answerQuestion(machineSheet, baseState, latestCommit)
    : keywordUpdate(machineSheet, baseState, latestCommit, committedText, slotQuestions);
  if (slotQuestions && !isAnswer) {
    const placed = nextState.lines.length !== baseState.lines.length || machineSheet.slots.some((slot) => nextState.slots[slot.id] !== baseState.slots[slot.id]);
    if (!placed) nextState = keepUnplaced(nextState, latestCommit);
  }
  // The lap sheet keeps its own gap rules; every other sheet asks for what its required elements still lack.
  // On a slot sheet a question is asked when the surgeon presses Talk and then follows each answer; free dictation is never interrupted.
  const fallbackGap = slotQuestions
    ? (isAnswer || (surgeon && typed && !nextState.pendingQuestionSlot) ? upNext(nextState) : null)
    : allowedGap(machineSheet, nextState, committedText, machineSheet.id === LAP_SHEET_ID ? LAP_AGE : 0);
  let selectedGapId: string | null = fallbackGap?.id ?? null;
  let mode: "gateway" | "keyword" = "keyword";

  // A slot-by-slot note only holds sentences that were typed or said, so the model path is left to the lap sheet.
  if (!bySlot(machineSheet) && (process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN)) {
    try {
      await generateText({
        model: "openai/gpt-5.6-sol-fast",
        system: [
          "You update an operative-note slot machine from one committed surgeon speech segment.",
          "Use updateSlots only for facts explicitly said. Never infer or supply clinical facts.",
          "A negated fact is denied. Do not change an already non-empty slot unless the latest segment directly corrects it.",
          "Never infer a drain from postop instructions to watch, observe, or monitor drain output.",
          "Never ask about CVS. Do not output prose or a transcript.",
          "You may call chooseGap once, only with the supplied eligibleGapId. If it is null, do not call chooseGap.",
          `Machine sheet: ${JSON.stringify(machineSheet)}`,
        ].join("\n"),
        prompt: JSON.stringify({
          case: { id: context.noteCase, age: LAP_AGE, pacDocument: null },
          latestCommit,
          currentSlots: nextState.slots,
          eligibleGapId: fallbackGap?.id ?? null,
          questionsAlreadyAsked: nextState.questionsAsked,
        }),
        tools: {
          updateSlots: tool({
            description: "Update only slots directly supported or negated by this committed speech segment.",
            inputSchema: z.object({
              updates: z.array(z.object({
                id: z.string(),
                status: z.enum(["heard", "affirmed", "denied"]),
              })).max(machineSheet.slots.length),
            }),
            execute: async ({ updates }) => {
              const validIds = new Set(machineSheet.slots.map((slot) => slot.id));
              const slots = { ...nextState.slots };
              for (const update of updates) {
                if (!validIds.has(update.id)) continue;
                if (update.id === "drain" && /\b(?:watch|observe|monitor)\b[^.!?]{0,20}\bdrain|\bdrain output\b/i.test(latestCommit)) continue;
                slots[update.id] = update.status;
              }
              nextState = { ...nextState, slots };
              return { accepted: true };
            },
          }),
          chooseGap: tool({
            description: "Choose the one pre-validated gap question, or do not call this tool.",
            inputSchema: z.object({ id: z.string() }),
            execute: async ({ id }) => {
              selectedGapId = id === fallbackGap?.id ? id : null;
              return { accepted: selectedGapId !== null };
            },
          }),
        },
        stopWhen: isStepCount(2),
      });
      mode = "gateway";
    } catch (error) {
      console.error("Note Agent gateway fallback:", error);
    }
  }

  if (nextState.pendingQuestionSlot) {
    selectedGapId = null;
  }

  const selectedGap = machineSheet.slots.find((slot) => slot.id === selectedGapId) ?? null;
  // Typed chat: a reply that was not the answer gets the waiting question again, so the chat always has a next line.
  // A reply that was not the answer gets the waiting question once more (typed chat and voice); the second reply is stored as given.
  const again = !selectedGap && surgeon && nextState.pendingQuestionSlot ? questionLine(machineSheet.slots.find((slot) => slot.id === nextState.pendingQuestionSlot), nextState) : null;
  const say = questionLine(selectedGap, nextState) ?? again;
  if (again) nextState = { ...nextState, askedTimes: Math.max(2, (nextState.askedTimes ?? 1) + 1) };
  if (say && selectedGap && nextState.questionsAsked < machineSheet.policy.max_gap_questions_per_session) {
    nextState = {
      ...nextState,
      questionsAsked: nextState.questionsAsked + 1,
      pendingQuestionSlot: selectedGap.id,
      slots: { ...nextState.slots, [selectedGap.id]: "asked" },
    };
  } else if (!nextState.pendingQuestionSlot) {
    nextState = { ...nextState, pendingQuestionSlot: null };
  }

  if (!(await persist(nextState, committedText, 1))) return null;
  return Response.json({ state: nextState, say, mode, ...surgeonView(context, nextState) });
}
