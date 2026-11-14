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
import { classifierName, isAnswer as judgeAnswer, modelAnswer, modelRoute, rulesAnswer } from "@/lib/note-agent/answer";
import { isFiller, openProposals } from "@/lib/note-agent/extras";
import { acceptOne, acceptProposals, answerText, complicationsQuestion, guardReply, isGuardWordText, twinOf, fieldStates, PLAIN_FIRST, filmCandidates, nextFieldQuestion, openingLine, preload, preopDiagnosis, recordCandidates, resolveSurgeonSheet, surgeonFacts, withOverlay, type Overlay, type SurgeonFacts } from "@/lib/note-agent/surgeon";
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
  // The one guard: a reply made only of pointer, acceptance or filler words is never a field's text (surgeon note, typed or voice, model on or off).
  const guarded = surgeon && baseState.pendingQuestionSlot ? machineSheet.slots.find((item) => item.id === baseState.pendingQuestionSlot) : null;
  if (surgeon && guarded) {
    const candidates = withUnplaced(context.candidates, baseState);
    const proposal = (openProposals(candidates, baseState).bySlot[guarded.id] ?? []).length > 0;
    const guard = guardReply(guarded, latestCommit, { twin: twinOf(machineSheet, baseState, surgeon.facts, guarded.id), proposal });
    if (guard.act === "ask" && (baseState.askedTimes ?? 1) < 2) {
      const again: NoteAgentState = { ...baseState, askedTimes: 2 };
      if (!(await persist(again, priorText))) return null;
      return Response.json({ state: again, say: guard.say, mode: "keyword", ...surgeonView(context, again) });
    }
    if (guard.act !== "pass") {
      // The answer goes in, or the field is left empty after the second reply with no content; then the next question.
      let done: NoteAgentState;
      if (guard.act === "store") done = answerQuestion(machineSheet, baseState, guard.text);
      else if (guard.act === "accept") done = acceptOne(machineSheet, baseState, candidates, guarded.id);
      else done = { ...baseState, pendingQuestionSlot: null, askedTimes: undefined, slots: { ...baseState.slots, [guarded.id]: "left" } };
      const following = nextFieldQuestion(machineSheet, done, withUnplaced(context.candidates, done), surgeon.facts);
      if (following) done = markAsked(done, following);
      if (!(await persist(done, priorText, 1))) return null;
      return Response.json({ state: done, say: questionLine(following, done), mode: "keyword", ...surgeonView(context, done) });
    }
  }
  // Filler ("okay", "one second") is nothing for a note: dropped, and a waiting question keeps waiting.
  const pendingNow = machineSheet.slots.find((slot) => slot.id === baseState.pendingQuestionSlot);
  // With a model, the model reads the reply; without one the rules do.
  const judge: typeof judgeAnswer = classifierName() === "rules" && modelRoute() !== null ? async (...args) => { try { return await modelAnswer(...args); } catch { return rulesAnswer(...args); } } : judgeAnswer;
  let kind = slotQuestions ? await classifyReply(machineSheet, baseState, latestCommit, judge) : "dictation";
  // The surgeon's reply to the question just asked IS the answer to that field, whatever its wording. A question is asked at most twice: the second reply is
  // stored as given and the agent moves on. Without a model every reply that says something is taken as the field's text at once.
  const waitingSlot = surgeon && baseState.pendingQuestionSlot ? machineSheet.slots.find((item) => item.id === baseState.pendingQuestionSlot) : null;
  if (waitingSlot) {
    const second = (baseState.askedTimes ?? 1) >= 2;
    const noModel = modelRoute() === null && classifierName() === "rules";
    // The first plain reply to the diagnosis or to a quantity is the answer; a question is asked twice only when the reply holds no content.
    const plain = PLAIN_FIRST.test(waitingSlot.id) && !isFiller(latestCommit) && /[a-z0-9]/i.test(latestCommit);
    if (kind === "dictation" && (noModel || second || plain)) kind = "answer";
    else if (kind === "filler" && second && !isFiller(latestCommit)) kind = "answer";
  }
  if (kind === "filler") return Response.json({ state: baseState, say: surgeon && typed ? (pendingNow?.mouth.say ?? null) : null, mode: "keyword", ...surgeonView(context, baseState) });
  const committedText = [priorText, latestCommit].filter(Boolean).join(" ");
  // On a slot sheet the words said after a question are filed under it only when they are an answer; any other words are placed by
  // their content, or kept in Not placed when they fit nothing, and the question keeps waiting.
  const isAnswer = kind === "answer";
  const pendingSlot = machineSheet.slots.find((slot) => slot.id === baseState.pendingQuestionSlot);
  const answered = isAnswer && surgeon && pendingSlot ? answerText(pendingSlot, latestCommit, preopDiagnosis(machineSheet, baseState, surgeon.facts)) : latestCommit;
  // "Same as pre-op" with no pre-operative diagnosis held: ask once "State the diagnosis."; those words are never stored as a diagnosis.
  if (isAnswer && surgeon && pendingSlot && answered === null) {
    if ((baseState.askedTimes ?? 1) < 2) {
      const again: NoteAgentState = { ...baseState, askedTimes: 2 };
      if (!(await persist(again, priorText))) return null;
      return Response.json({ state: again, say: "State the diagnosis.", mode: "keyword", ...surgeonView(context, again) });
    }
    const left: NoteAgentState = { ...baseState, pendingQuestionSlot: null, askedTimes: undefined, slots: { ...baseState.slots, [pendingSlot.id]: "left" } };
    if (!(await persist(left, priorText))) return null;
    return Response.json({ state: left, say: null, mode: "keyword", ...surgeonView(context, left) });
  }
  let nextState = isAnswer
    ? answerQuestion(machineSheet, baseState, answered ?? latestCommit)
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
