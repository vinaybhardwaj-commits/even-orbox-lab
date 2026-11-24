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
  roomLineTexts,
  NO_ROOM_CLASSES,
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
import { agentReply } from "@/lib/note-agent/agent-reply";
import { OPENING_LINE } from "@/lib/note-agent/sort";
import { rememberSaid } from "@/lib/note-agent/said";
import { diffUndo, pushUndo } from "@/lib/note-agent/place";
import { ensureRoomClasses } from "@/lib/note-agent/room-class";
import { answerFromSources } from "@/lib/case-history/ask";
import { buildHistory } from "@/lib/case-history/facts";
import { noteNow } from "@/lib/op-note/hard";
import { askModel, classifierName, isAnswer as judgeAnswer, modelAnswer, modelRoute, rulesAnswer } from "@/lib/note-agent/answer";
import { openProposals } from "@/lib/note-agent/extras";
import { acceptOne, acceptProposals, addSectionLine, classGuard, complicationsQuestion, fieldName, filmCandidates, fieldStates, isGuardWordText, nextFieldQuestion, openingLine, pointerContent, preload, recordCandidates, replyClass, resolveSurgeonSheet, shapeOf, surgeonFacts, twinOf, withOverlay, withTwin, fieldOfSlot, type Guard, type Overlay, type SurgeonFacts } from "@/lib/note-agent/surgeon";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { NoteSeed } from "@/lib/case-types";
import { readCase, readNoteContext } from "@/lib/read-case";
import { NoteFileError, loadSession, saveSession } from "@/lib/note-agent-store";
import { asksOf, splitView, viewFor, type SessionExtra } from "@/lib/note-agent/session";
import { opNoteFor, readRawNote } from "@/lib/op-note/server";
import { workingNoteFor } from "@/lib/op-note/working";
import { V2_SECTIONS, type V2Key } from "@/lib/op-note/sections";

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
// ---- The model, S-1 step 3: one typed call per reply. It returns a class; the stored text is always the surgeon's own words. -------------------------------------

const REPLY_CLASSES = ["answer", "pointer", "pointer_with_addition", "accept", "none", "not_an_answer"] as const;
type ModelClass = (typeof REPLY_CLASSES)[number];
const CLASS_SYSTEM = [
  "You sort one reply of a surgeon who is dictating an operation note. The note agent asked a question about one field of the note. Return the class of the reply as JSON, {\"class\":\"<class>\"}, and nothing else: no explanation before or after it. Answer at once and keep the reply short.",
  "Classes:",
  "answer: the reply itself states the content of that field: a fact, a finding, a name, a value, a plan, or a short phrase that names the thing asked for. A reply that begins with the word same, no or none and goes on to state content is an answer (\"no change to the medications\", \"same day discharge\", \"none of the screws were loose\").",
  "pointer: the whole reply points to an earlier text (\"same again\", \"as we planned\") and holds no content of its own. A hedge or a remark after the pointer adds no fact (\"same as pre-op, I suppose\", \"probably the same\") and is still a pointer.",
  "pointer_with_addition: the reply points to an earlier text AND adds a fact of its own (\"same as pre-op plus a dural tear\", \"as planned but with a drain\").",
  "accept: the whole reply agrees or confirms (\"fine by me\", \"that works\", \"haan ji\", \"yes yes\") and holds no content of its own.",
  "none: the whole reply says there is nothing for this field (\"none\", \"no, nothing given\", \"nahi\"), with or without filler.",
  "not_an_answer: anything else: filler, a stall (\"one second\"), a remark about the talk itself, chatter, a request or an order to someone, a reply that names the field but states nothing about it (\"ask the anaesthesia team\", \"no idea about the drain\", \"I will check the implants later\"), or words that state nothing for this field.",
  "A reply that mixes agreement or chatter with no content is accept or not_an_answer, never answer. When in doubt choose not_an_answer. Replies may be in English, Hindi or mixed. Never rewrite the reply.",
  "Examples:",
  "Field: Drains. Question: Was a drain left? Reply: \"one drain in the left flank\" -> {\"class\":\"answer\"}",
  "Field: Post-operative plan. Question: What is the plan? Reply: \"no change to the medications\" -> {\"class\":\"answer\"}",
  "Field: Findings. Question: What were the findings? Reply: \"as we planned\" -> {\"class\":\"pointer\"}",
  "Field: Post-operative diagnosis. Question: What is the diagnosis? Reply: \"same as pre-op, I suppose\" -> {\"class\":\"pointer\"}",
  "Field: Post-operative diagnosis. Question: What is the diagnosis? Reply: \"same as pre-op plus a dural tear\" -> {\"class\":\"pointer_with_addition\"}",
  "Field: Implants. Question: Any implant? Reply: \"that works for me\" -> {\"class\":\"accept\"}",
  "Field: Specimens. Question: Was a specimen sent? Reply: \"no, nothing was sent\" -> {\"class\":\"none\"}",
  "Field: Type of anaesthesia. Question: What anaesthesia was used? Reply: \"ask the anaesthesia team\" -> {\"class\":\"not_an_answer\"}",
  "Field: Steps. Question: What were the main steps? Reply: \"good question, let me think\" -> {\"class\":\"not_an_answer\"}",
].join("\n");
const MODEL_CLASS_MS = 8000;
/** The pool spends hidden thinking tokens before the JSON: 200 stopped 11 % of calls with an empty reply. */
const CLASS_MAX_TOKENS = 1000;

/** One try at the class of one reply: null when the call fails, is slow or its answer is not one of the five classes. */
async function modelClassOnce(field: string, question: string, reply: string): Promise<ModelClass | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MODEL_CLASS_MS);
  try {
    const raw = await askModel(CLASS_SYSTEM, `Field: ${field}\nQuestion: ${question}\nReply: ${JSON.stringify(reply)}`, controller.signal, { maxTokens: CLASS_MAX_TOKENS });
    // Tolerant: the first of the six class words anywhere in the text (a cut or loose JSON still gives its class).
    const found = /not_an_answer|pointer_with_addition|answer|pointer|accept|none/i.exec(raw)?.[0].toLowerCase();
    if (!found && process.env.ORBOX_SURGEON_DEV === "1") console.error("note class call: unreadable:", JSON.stringify(raw).slice(0, 120));
    return REPLY_CLASSES.find((name) => name === found) ?? null;
  } catch (error) {
    if (process.env.ORBOX_SURGEON_DEV === "1") console.error("note class call:", error instanceof Error ? error.message : error);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The class of one reply: one try and one retry. Null: no verdict (S-1 step 6). */
async function modelClass(field: string, question: string, reply: string): Promise<ModelClass | null> {
  return (await modelClassOnce(field, question, reply)) ?? (await modelClassOnce(field, question, reply));
}

/** The health test of the model route: one tiny call (one try, 4 s), kept for a minute when it passes and for 15 seconds when it fails. A route that is absent or fails puts every session in form mode (S-2). */
let health: { at: number; up: boolean } | null = null;
async function modelUp(fresh = false): Promise<boolean> {
  if (!modelRoute()) return false;
  if (fresh) health = null;
  if (health && Date.now() - health.at < (health.up ? 60_000 : 15_000)) return health.up;
  let up = false;
  for (let attempt = 0; attempt < 1 && !up; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      up = (await askModel("Return {\"ok\":true} and nothing else.", "ping", controller.signal, { maxTokens: 20, caller: "orbox-note-health" })).length > 0;
    } catch {
      up = false;
    } finally {
      clearTimeout(timer);
    }
  }
  health = { at: Date.now(), up };
  return up;
}

/** Sessions that went to form mode after the model gave no verdict (step 6), and the stalls waited out for the waiting field. Lost on a restart: a restart asks the health test again. */
const formSessions = new Set<string>();
/** How long the last 20 sort calls took, in ms (newest last): the hedge (a second identical call) is made only while their median is under 2 s. */
const sortMs: number[] = [];
const poolIsFast = (): boolean => { if (!sortMs.length) return true; const sorted = [...sortMs].sort((x, y) => x - y); const mid = sorted.length >> 1; return (sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2) < 2_000; };
type Side = { slot: string; stalls: number; misses: number };
const sides = new Map<string, Side>();
const FORM_LINE = "The model is not answering. Type the note.";
const AGAIN_LINE = "Say that again.";

const sessionKey = (context: Context, sessionId: string) => (context.simulated ? `${context.storeKey}:${sessionId}` : context.storeKey);
const bad = (error: string, status = 400) => Response.json({ error }, { status });

type RequestBody = {
  action?: "commit" | "sign" | "pick" | "insert" | "edit" | "remove" | "set" | "add" | "ask" | "dismiss" | "open" | "finish";
  /** For add: the section of the note (sections.ts key) the line goes to; the server picks the slot. */
  section?: string;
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

/**
 * Proposals come from the pack (seed, transcript, events), never from the request. A pack that cannot be read gives the seed alone.
 * `classed` (the Surgeon note): room lines are offered only when the room classifier called them a fact (P3); with no verdict held for a line it is not offered, and no rule stands in for it.
 */
async function candidatesFor(caseId: string, sheet: BeatSheet, seed: NoteSeed | null, manifest: { procedure?: string }, classed = false): Promise<Candidate[]> {
  if (!bySlot(sheet)) return [];
  try {
    const pack = await readCase(caseId);
    const classes = classed ? await ensureRoomClasses(caseId, roomLineTexts(sheet, seed, pack.transcript, pack.events), { deadlineMs: 3_000 }) : undefined;
    return buildCandidates(sheet, seed, pack.transcript, pack.events, recordFacts(manifest, pack.meta), classes);
  } catch {
    return buildCandidates(sheet, seed, null, null, recordFacts(manifest, null), classed ? NO_ROOM_CLASSES : undefined);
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
    const base = (await candidatesFor(caseId, resolved.sheet, found.seed, found.manifest, true)).filter((candidate) => candidate.id !== "mprocedure" && candidate.id !== "mteam");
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

/** The working note of a case for the Surgeon note tab, or null when the pack cannot be read. */
async function workingNote(caseId: string, context: Context, state: NoteAgentState, saved: boolean) {
  const pack = await readCase(caseId).catch(() => null);
  if (!pack) return null;
  const raw = await readRawNote(caseId);
  return workingNoteFor(pack, { rawNote: raw?.note ?? null, rawFields: raw?.fields ?? null }, { sheet: context.sheet, state, saved, candidates: context.candidates });
}

const SAME_AS_PREOP = /^same(?:\s+as\s+pre[\s-]?op(?:erative)?)?\s*[.!]?$/i;

/** Why the note cannot be signed now, in the words the Sign button shows, or null when it can: the one check for the button, the sign action and a spoken "sign". */
async function signBlock(caseId: string, context: Context, state: NoteAgentState): Promise<string | null> {
  if (!context.surgeon) return null;
  const working = await workingNote(caseId, context, state, true);
  return working && !working.canSign ? (working.blocked || "The note cannot be signed yet.") : null;
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  // The operative note of the case (Case history): the signed note, the unsigned draft or the AI draft, one function (lib/op-note). ?ai=1 asks for the AI draft (the demo option ?note=ai).
  if (params.get("opnote") === "1") {
    const caseId = params.get("caseId") ?? "";
    const note = caseId ? await opNoteFor(caseId, (params.get("sessionId") ?? "opnote").slice(0, MAX_SESSION_ID), params.get("ai") === "1") : null;
    return note ? Response.json({ note }, { headers: { "cache-control": "no-store" } }) : bad("Unknown case", 404);
  }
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
  const form = params.get("surgeon") === "1" && (formSessions.has(`${sessionKey(context, sessionId)}|${sessionId}`) || !(await modelUp()));
  const saved = Boolean(stored) && (stored!.state.signed || stored!.touched === true || (stored!.commits ?? 0) > 0);
  // The working note of the Surgeon note tab: the 18 sections from this session's note, the case's own facts and Not recorded.
  const working = context.surgeon ? await workingNote(params.get("caseId") ?? "", context, view, saved) : undefined;
  return Response.json({
    form,
    ...(working ? { working } : {}),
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
  if (body.action != null && !["commit", "sign", "pick", "insert", "edit", "remove", "set", "add", "ask", "dismiss", "open", "finish"].includes(body.action)) return bad("Unknown action");
  if (body.action === "edit" && typeof body.expectedText !== "string") return bad("expectedText is required to edit a sentence");
  if (body.slot != null && typeof body.slot !== "string") return bad("slot must be text");
  if (body.section != null && typeof body.section !== "string") return bad("section must be text");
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
    // A refused edit is the caller's: a plain message, never an empty body.
    if (error instanceof NoteEditError || error instanceof NoteStaleError) return bad(error.message, error instanceof NoteStaleError ? 409 : 400);
    console.error("Note Agent request failed:", error);
    return bad("The note agent could not take that.", 500);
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
  const persist = (view: NoteAgentState, committedText: string, committed = 0, touches = committed > 0, extra: SessionExtra = {}) => {
    const { state, asks } = splitView(view, stored, sessionId, committed, extra);
    return saveSession(key, { state, committedText, commits: (stored?.commits ?? 0) + committed, asks, ...(stored?.touched || touches || view.signed ? { touched: true } : {}) }, expected, durable);
  };

  /** The session's undo stack with this change added (undefined when no line or Not placed entry changed: the stack is kept as it was). */
  const undoExtra = (view: NoteAgentState): SessionExtra => { const stack = pushUndo(mine.undo, diffUndo(baseState, view)); return stack ? { undo: stack } : {}; };

  // A signed note is closed: nothing changes.
  if (baseState.signed && body.action !== "sign" && body.action !== "finish") return bad("This note is signed", 409);
  if (baseState.signed) return Response.json({ state: baseState, say: null, mode: "signed", ...surgeonView(context, baseState) });

  const surgeon = context.surgeon;
  const typed = body.mode === "type";
  /** The next question of the field list (surgeon mode) or of the sheet's own rules. */
  const upNext = (state: NoteAgentState) => (surgeon ? nextFieldQuestion(machineSheet, state, withUnplaced(context.candidates, state), surgeon.facts) : nextQuestion(machineSheet, state, withUnplaced(context.candidates, state)));

  /** This session is a form (S-2): the model is down (no route, or the health test fails), or it gave no verdict for a reply (step 6). */
  const sideKey = `${key}|${sessionId}`;
  const inForm = async () => Boolean(surgeon) && (formSessions.has(sideKey) || !(await modelUp()));
  /** The reply action of a form session: 409, mode "form", nothing stored. After a step 6 failure it carries the one line and the reply's words for the field's box. */
  const formRefusal = (state: NoteAgentState, failed: { say: string; words: string; slot: string } | null) => Response.json({ error: body.mode === "voice" ? "Voice needs the model. Type the note." : "Type the note in the fields.", mode: "form", state, say: failed?.say ?? null, ...(failed ? { words: failed.words, slot: failed.slot } : {}), ...surgeonView(context, state) }, { status: 409 });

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
    // The record goes in the note first. The agent asks nothing at open (P3): its opening line says the draft is ready, and no question is pending.
    const loaded = preload(machineSheet, baseState, surgeon.records);
    const opened: NoteAgentState = loaded.pendingQuestionSlot ? { ...loaded, pendingQuestionSlot: null, askedTimes: undefined } : loaded;
    if (opened !== baseState && !(await persist(opened, priorText, 0, false, { passed: [] }))) return null;
    return Response.json({ state: opened, say: OPENING_LINE, mode: "keyword", ...surgeonView(context, opened) });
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
    if (!(await persist(picked, priorText, 0, true, undoExtra(picked)))) return null;
    return Response.json({ state: picked, say: null, mode: "keyword", ...surgeonView(context, picked) });
  }

  if (body.action === "sign" || body.action === "finish") {
    // The end of a surgeon session: what the room speech and the film hold for a field with no sentence goes in the note, then it is saved.
    if (body.action === "sign") {
      const blocked = await signBlock(body.caseId ?? "", context, baseState);
      if (blocked) return bad(blocked, 409);
    }
    const closing = body.action === "finish" && surgeon ? acceptProposals(machineSheet, baseState, withUnplaced(context.candidates, baseState)) : baseState;
    if (unresolvedConflicts(closing).length) {
      return Response.json({ error: "Pick a value for each row that shows two before signing" }, { status: 409 });
    }
    const signed = {
      ...closing,
      signed: true,
      signedAt: new Date().toISOString(),
      signedClock: new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" }).format(new Date()),
      pendingQuestionSlot: null,
      compiledVisualList: compileVisualList(machineSheet, closing, priorText),
    };
    if (!(await persist(signed, priorText))) return null;
    // The finish step names the fields left empty, in one line.
    const empty = surgeon && body.action === "finish" ? fieldStates(machineSheet, signed, withUnplaced(context.candidates, signed), surgeon.facts).filter((field) => field.status !== "note").map((field) => field.label) : [];
    return Response.json({ state: signed, say: null, mode: "signed", ...(empty.length ? { empty, emptyLine: `Left empty: ${empty.join(", ")}.` } : {}), ...surgeonView(context, signed) });
  }

  // The lap sheet is on the common by-slot model since P2: its replies are sorted like every other sheet's. The beats path below is left in place and is unreachable for it.
  const slotQuestions = bySlot(machineSheet);

  if (body.action === "set") {
    // A form field saved as typed: the text replaces what the field holds, as typed.
    if (!surgeon) return bad("set is for the surgeon note");
    const slotId = body.slot;
    const slot = machineSheet.slots.find((item) => item.id === slotId);
    const typedText = (body.text ?? "").replace(/\s+/g, " ").trim();
    if (!slot || !fieldOfSlot(slot.id)) return bad("That field is not in this note");
    if (!typedText || typedText.length > 600) return bad("A sentence needs 1 to 600 characters");
        try {
      let next = baseState;
      for (const line of withIds(baseState).lines.filter((item) => item.slot === slot.id)) next = removeLine(machineSheet, next, (line as NoteLineEx).id ?? "");
      const waitingSlot = next.pendingQuestionSlot;
      next = answerQuestion(machineSheet, { ...next, pendingQuestionSlot: slot.id }, typedText);
      next = { ...next, pendingQuestionSlot: waitingSlot === slot.id ? null : waitingSlot };
      if (!(await persist(next, priorText, 1, true, undoExtra(next)))) return null;
      return Response.json({ state: next, say: null, mode: "keyword", ...surgeonView(context, next) });
    } catch (error) {
      if (error instanceof NoteStaleError) return bad(error.message, 409);
      if (error instanceof NoteEditError) return bad(error.message);
      throw error;
    }
  }

  if (body.action === "add") {
    // A line for a section of the working note: Add, None, or the edited copy of a line the case holds. Stored as the surgeon's words under the section's slot.
    if (!surgeon) return bad("add is for the surgeon note");
    const section = V2_SECTIONS.find((item) => item.key === body.section)?.key as V2Key | undefined;
    const typedText = (body.text ?? "").replace(/\s+/g, " ").trim();
    if (!section) return bad("That section is not in this note");
    if (!typedText || typedText.length > 600) return bad("A sentence needs 1 to 600 characters");
    // "Same", "Same as preop", "Same as pre-op", "Same as pre-operative" (any case, optional stop) is the post-operative diagnosis "Same as pre-operative."
    const samePreop = section === "postop_dx" && SAME_AS_PREOP.test(typedText);
    if (!samePreop && isGuardWordText(typedText)) return bad("State the words of the sentence");
    try {
      const added = addSectionLine(machineSheet, baseState, section, samePreop ? "Same as pre-operative." : typedText);
      if (!(await persist(added, priorText, 0, true, undoExtra(added)))) return null;
      return Response.json({ state: added, say: null, mode: "keyword", ...surgeonView(context, added) });
    } catch (error) {
      if (error instanceof NoteStaleError) return bad(error.message, 409);
      if (error instanceof NoteEditError) return bad(error.message);
      throw error;
    }
  }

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
      if (!(await persist(edited, priorText, 0, true, undoExtra(edited)))) return null;
      return Response.json({ state: edited, say: null, mode: "keyword", ...surgeonView(context, edited) });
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
    if (surgeon && (await inForm())) return Response.json({ state: baseState, say: null, mode: "form", ...surgeonView(context, baseState) });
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
  // The Surgeon note: a reply to a waiting question becomes a field's text in the ways of S-1 only, in this order:
  //  1. the whole reply is one listed phrase (a pointer, an acceptance, a none word, a stall)   2. the whole reply is a strict format (times, blood loss, red cells, counts)
  //  3. one typed model verdict (the stored text is the surgeon's whole reply; only a pointer_with_addition on a field with a held twin is split, by the fixed form)
  // No verdict after one retry: the reply is not stored and the field is asked once more; the second no verdict in a row, or a failed health test, makes the session a form (S-2).
  // The Surgeon note on a slot sheet (P3): filler, a command, then one model call. A question is answered from the note and never filed; a dictation is placed; anything else, and any failure of the model, is kept whole under Not placed.
  if (surgeon && slotQuestions) {
    const working = async (view: NoteAgentState) => workingNote(body.caseId ?? "", context, view, true);
    // One reply has one time budget of 6 s per reply (5.7 s for the model calls, so the reply itself is under 6 s), shared by the sort and the answer: the sort is tried once (at most 5.3 s, none when under 1.5 s is left), the answer gets what is left, and a call
    // that cannot finish in what is left is not made. The answer says "could not answer" and the question is kept; nothing is held past the budget.
    const deadline = Date.now() + 5_700;
    const left = () => Math.max(0, deadline - Date.now());
    const model = async (system: string, prompt: string): Promise<string | null> => {
      if (!modelRoute() || left() < 1_500) return null;
      const began = Date.now();
      // One call, and when it has not answered in 2.2 s a second identical call beside it (the slowest few calls of the pool take over 5 s, the usual one about 1 s): the first to answer is used.
      const controllers: AbortController[] = [];
      const once = async (): Promise<string | null> => {
        const controller = new AbortController();
        controllers.push(controller);
        const timer = setTimeout(() => controller.abort(), Math.min(5_300, left()));
        try {
          const raw = await askModel(system, prompt, controller.signal, { maxTokens: 1200, caller: "orbox-note-sort" });
          return raw.trim() ? raw : null;
        } catch { return null; } finally { clearTimeout(timer); }
      };
      const winner = await new Promise<string | null>((resolve) => {
        let pending = 1;
        let done = false;
        const finish = (value: string | null) => {
          if (done) return;
          if (value === null && (pending -= 1) > 0) return;
          done = true;
          clearTimeout(hedge);
          resolve(value);
        };
        // The hedge doubles the pool's load, so it is made only while the pool is fast: the median of the last 20 sort calls under 2 s (no calls yet counts as fast).
        const hedge = setTimeout(() => { if (!done && left() >= 1_500 && poolIsFast()) { pending += 1; void once().then(finish); } }, 2_200);
        void once().then(finish);
      });
      controllers.forEach((controller) => controller.abort());
      sortMs.push(Date.now() - began);
      if (sortMs.length > 20) sortMs.shift();
      return winner;
    };
    const answerFrom = async (question: string, sources: { n: number; text: string }[]) => {
      const room = left();
      if (room < 1_000) return { status: "unavailable" } as const;
      return Promise.race([answerFromSources(question, sources), new Promise<{ status: "unavailable" }>((resolve) => setTimeout(() => resolve({ status: "unavailable" }), room))]);
    };
    // The case record the note draws on (hospital OT note fields, PAC, booking, interventions, room clock), one sentence each, for the questions the note's own lines cannot answer.
    const records = async (): Promise<string[]> => {
      const pack = await readCase(body.caseId ?? "").catch(() => null);
      if (!pack) return [];
      const history = buildHistory(pack, noteNow(pack));
      return history.entries.filter((entry) => entry.group !== "speech" && entry.kind !== "speech" && entry.text?.trim()).slice(0, 120).map((entry) => `${entry.label}: ${entry.text}`.slice(0, 400));
    };
    const result = await agentReply({ sheet: machineSheet, state: baseState, extra: { undo: mine.undo, passed: mine.passed }, text: latestCommit, working, model, modelOn: Boolean(modelRoute()), answerFrom, records });
    rememberSaid(result.say);
    const reply = (state: NoteAgentState, over: Record<string, unknown> = {}) => Response.json({
      state, say: result.say, speak: result.speak !== false, kind: result.kind, ...(result.command ? { command: result.command } : {}), ...(result.answer ? { answer: result.answer } : {}),
      ...(result.placed ? { placed: result.placed } : {}), ...(result.why ? { why: result.why } : {}), ...(result.missing ? { missing: result.missing } : {}), mode: "keyword", ...over, ...surgeonView(context, state),
    });
    if (result.sign) {
      // The same checks as the Sign button: nothing blocks it (the working note said so), then the note is signed.
      const blocked = await signBlock(body.caseId ?? "", context, baseState);
      if (blocked) return reply(baseState, { say: blocked, sign: undefined });
      const signed = { ...baseState, signed: true, signedAt: new Date().toISOString(), signedClock: new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" }).format(new Date()), pendingQuestionSlot: null, compiledVisualList: compileVisualList(machineSheet, baseState, priorText) };
      if (!(await persist(signed, priorText))) return null;
      return reply(signed, { mode: "signed" });
    }
    if (!result.write) return reply(result.state);
    const text = result.changed && result.kind !== "command" ? [priorText, latestCommit].filter(Boolean).join(" ") : priorText;
    const committed = result.kind === "dictation" || result.kind === "unplaced" ? 1 : 0;
    if (!(await persist(result.state, text, committed, result.changed || committed > 0, { undo: result.extra.undo, passed: result.extra.passed }))) return null;
    return reply(result.state);
  }
  if (surgeon && (await inForm())) return formRefusal(baseState, null);
  const guarded = surgeon && baseState.pendingQuestionSlot ? machineSheet.slots.find((item) => item.id === baseState.pendingQuestionSlot) : null;
  if (surgeon && guarded && slotQuestions) {
    const prior = sides.get(sideKey);
    const side: Side = prior && prior.slot === guarded.id ? prior : { slot: guarded.id, stalls: 0, misses: 0 };
    const candidates = withUnplaced(context.candidates, baseState);
    const held = { twin: twinOf(machineSheet, baseState, surgeon.facts, guarded.id), proposal: (openProposals(candidates, baseState).bySlot[guarded.id] ?? []).length > 0 };
    const field = fieldOfSlot(guarded.id);
    const fieldId = field?.id ?? guarded.id;
    const name = fieldName(guarded);
    const question = guarded.mouth.say ?? guarded.open_q ?? name;
    let verdict: ModelClass | null = null;
    let classMs: number | null = null;
    let path: "fast" | "strict" | "model" = "fast";

    type Outcome = { t: "store"; text: string } | { t: "accept" } | { t: "state"; say: string } | { t: "wait" } | { t: "left" } | { t: "miss" };
    const fromGuard = (guard: Guard): Outcome => (guard.act === "store" ? { t: "store", text: guard.text } : guard.act === "accept" ? { t: "accept" } : guard.act === "ask" ? { t: "state", say: guard.say } : { t: "left" });
    const decide = async (): Promise<Outcome> => {
      const cls = replyClass(latestCommit);
      if (cls === "stall") return { t: "wait" };
      if (cls !== "content") return fromGuard(classGuard(guarded, cls, held, latestCommit));
      path = "strict";
      const shaped = shapeOf(fieldId, latestCommit);
      if (shaped) return { t: "store", text: shaped };
      path = "model";
      const began = Date.now();
      const got = await modelClass(name, question, latestCommit);
      classMs = Date.now() - began;
      verdict = got;
      if (!got) return { t: "miss" };
      const whole = latestCommit.replace(/\s+/g, " ").trim();
      if (got === "answer") return { t: "store", text: whole };
      if (got === "pointer_with_addition") {
        // The fixed form splits "same as pre-op plus <words>"; a reply it cannot split, or a field with no twin, is stored whole as said.
        const added = held.twin ? pointerContent(latestCommit) : null;
        return { t: "store", text: held.twin && added ? withTwin(held.twin, added) : whole };
      }
      return fromGuard(classGuard(guarded, got === "not_an_answer" ? "empty" : got, held, latestCommit, "model"));
    };

    const leave = (from: NoteAgentState = baseState): NoteAgentState => ({ ...from, pendingQuestionSlot: null, askedTimes: undefined, slots: { ...from.slots, [guarded.id]: "left" } });
    const reply = (state: NoteAgentState, say: string | null) => Response.json({ state, say, mode: "keyword", ...(process.env.ORBOX_SURGEON_DEV === "1" ? { path, ...(verdict ? { verdict } : {}), ...(classMs !== null ? { classMs } : {}) } : {}), ...surgeonView(context, state) });
    const outcome = await decide();
    if (outcome.t === "miss") {
      // No verdict after the retry: the reply is not stored. The first time the field is asked once more (that is one of its two asks); the form comes
      // when the health test fails or a second reply in a row gets no verdict.
      const misses = side.misses + 1;
      if (misses >= 2 || !(await modelUp(true))) {
        formSessions.add(sideKey);
        sides.delete(sideKey);
        return formRefusal(baseState, { say: FORM_LINE, words: latestCommit, slot: guarded.id });
      }
      sides.set(sideKey, { ...side, misses });
      if ((baseState.askedTimes ?? 1) < 2) {
        const again: NoteAgentState = { ...baseState, askedTimes: 2 };
        if (!(await persist(again, priorText))) return null;
        return reply(again, AGAIN_LINE);
      }
      // The field was asked twice already: the reply is the surgeon's words, so it is kept whole under Not placed (v2p1c T6), never dropped.
      const kept = keepUnplaced(baseState, latestCommit);
      if (kept !== baseState && !(await persist(kept, priorText, 1))) return null;
      return reply(kept, null);
    }
    if (side.misses) sides.set(sideKey, { ...side, misses: 0 });
    const closeWith = async (done: NoteAgentState) => {
      // The next question follows; the field's side state is over.
      const following = nextFieldQuestion(machineSheet, done, withUnplaced(context.candidates, done), surgeon.facts);
      if (following) done = markAsked(done, following);
      if (!(await persist(done, priorText, 1))) return null;
      sides.delete(sideKey);
      return reply(done, questionLine(following, done));
    };
    if (outcome.t === "store") return closeWith(answerQuestion(machineSheet, baseState, outcome.text));
    if (outcome.t === "accept") return closeWith(acceptOne(machineSheet, baseState, candidates, guarded.id));
    if (outcome.t === "left") return closeWith(leave());
    if (outcome.t === "state") {
      // "State the <field name>." once; the next such reply leaves the field empty. A reply that does not answer the question is still the surgeon's words: it is kept whole in Not placed.
      const kept = keepUnplaced(baseState, latestCommit);
      if ((baseState.askedTimes ?? 1) < 2) {
        const again: NoteAgentState = { ...kept, askedTimes: 2 };
        if (!(await persist(again, priorText))) return null;
        return reply(again, outcome.say);
      }
      return closeWith(leave(kept));
    }
    // A stall waits two times for one field at most, and it counts as an ask of the field (a field is asked two times in all). Typed chat hears the question once more at the first.
    if (side.stalls >= 2) return closeWith(leave());
    sides.set(sideKey, { ...side, stalls: side.stalls + 1 });
    if (sides.size > 500) sides.delete(sides.keys().next().value as string);
    const fresh = (baseState.askedTimes ?? 1) < 2;
    const waited: NoteAgentState = fresh ? { ...baseState, askedTimes: 2 } : baseState;
    if (fresh && !(await persist(waited, priorText))) return null;
    return reply(waited, typed && fresh ? question : null);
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
  // Private cases never go to the gateway (A1).
  if (!bySlot(machineSheet) && !process.env.ORBOX_PRIVATE_CASES_DIR && (process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN)) {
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
