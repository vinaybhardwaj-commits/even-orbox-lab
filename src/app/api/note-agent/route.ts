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
  type NoteAgentState,
  type SlotStatus,
} from "@/lib/note-agent";
import {
  NoteEditError,
  NoteStaleError,
  answerQuestion,
  answersPending,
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
import type { NoteSeed } from "@/lib/case-types";
import { readCase, readNoteContext } from "@/lib/read-case";
import { loadSession, saveSession } from "@/lib/note-agent-store";

export const runtime = "nodejs";

const LAP_AGE = 73;
const VALID_STATUSES = new Set<SlotStatus>(["empty", "asked", "heard", "affirmed", "denied"]);

const MAX_TEXT = 4000;
const MAX_SESSION_ID = 100;
const MAX_COMMITS = 200;

/**
 * One note per case. The key is the note's case id alone: a second tab, a reload or a device that opens the case sees the same
 * note, and a signed note is signed for all of them. (The session id the page sends is checked for shape and no longer picks a note.)
 * Without DATABASE_URL the note lives in this server process's memory: a service restart starts every case again from its pack,
 * a signed note included. With DATABASE_URL the note survives a restart.
 */
const sessionKey = (context: Context) => context.noteCase;
const bad = (error: string, status = 400) => Response.json({ error }, { status });

type RequestBody = {
  action?: "commit" | "sign" | "pick" | "insert" | "edit" | "remove" | "ask" | "dismiss";
  candidateId?: string;
  /** The stable id of a sentence of the note: edit, remove and pick address a sentence by it. */
  lineId?: string;
  sessionId?: string;
  caseId?: string;
  text?: string;
  slot?: string;
  currentState?: NoteAgentState;
};

type Context = { sheet: BeatSheet; noteCase: string; seed: NoteSeed | null; candidates: Candidate[] };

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
async function contextFor(caseId: string | null | undefined): Promise<Context | null> {
  if (!caseId) return null;
  const found = await readNoteContext(caseId);
  const resolved = found ? resolveSheet(found.manifest) : null;
  if (!found || !resolved) return null;
  return { sheet: resolved.sheet, noteCase: resolved.noteCase, seed: found.seed, candidates: await candidatesFor(caseId, resolved.sheet, found.seed, found.manifest) };
}

const startFor = (context: Context) => startState(context.noteCase, context.sheet, context.seed, context.candidates);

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
      if (line.from) {
        const candidate = byId.get(line.from);
        if (!candidate || taken.has(candidate.id)) return [];
        taken.add(candidate.id);
        return [{ ...(keepId(line.id)), slot: line.slot, text, source: candidate.source, t_rel_ms: candidate.t_rel_ms, ...(candidate.cite ? { cite: candidate.cite } : {}), ...(candidate.value ? { value: candidate.value } : {}), cites: candidate.cites, from: candidate.id }];
      }
      if (line.source !== "none" || line.t_rel_ms !== null) return [];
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

async function stateFor(key: string, context: Context) {
  const stored = await loadSession(key);
  const usable = stored && stored.state.caseId === context.noteCase && stored.state.sheetId === context.sheet.id ? stored : null;
  // A note stored before sentences had ids gets them now.
  return usable ? { ...usable, state: withIds(usable.state) } : null;
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const sessionId = params.get("sessionId");
  if (!sessionId) return bad("sessionId is required");
  if (sessionId.length > MAX_SESSION_ID) return bad("sessionId is too long", 413);
  const context = await contextFor(params.get("caseId"));
  if (!context) return Response.json({ error: "This case has no note sheet" }, { status: 404 });
  const stored = await stateFor(sessionKey(context), context);
  return Response.json({
    state: stored?.state ?? startFor(context),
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
  if (body.action != null && !["commit", "sign", "pick", "insert", "edit", "remove", "ask", "dismiss"].includes(body.action)) return bad("Unknown action");
  if (body.slot != null && typeof body.slot !== "string") return bad("slot must be text");
  if (body.candidateId != null && typeof body.candidateId !== "string") return bad("candidateId must be text");
  if (body.lineId != null && typeof body.lineId !== "string") return bad("lineId must be text");
  if (body.currentState != null && (typeof body.currentState !== "object" || Array.isArray(body.currentState))) return bad("currentState must be an object");
  const sessionId = body.sessionId.trim();
  if (!sessionId) return bad("sessionId is required");
  if (sessionId.length > MAX_SESSION_ID) return bad("sessionId is too long", 413);
  if (typeof body.text === "string" && body.text.length > MAX_TEXT) return bad("text is too long", 413);

  const context = await contextFor(body.caseId);
  if (!context) return Response.json({ error: "This case has no note sheet" }, { status: 404 });
  const machineSheet = context.sheet;
  const key = sessionKey(context);
  const stored = await stateFor(key, context);
  const baseState = stored?.state ?? safeClientState(context, body.currentState);
  const priorText = stored?.committedText ?? "";

  // A signed note is closed: nothing changes.
  if (baseState.signed && body.action !== "sign") return bad("This note is signed", 409);
  if (baseState.signed) return Response.json({ state: baseState, say: null, mode: "signed" });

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
    await saveSession(key, { state: picked, committedText: priorText, commits: stored?.commits ?? 0 });
    return Response.json({ state: picked, say: null, mode: "keyword" });
  }

  if (body.action === "sign") {
    if (unresolvedConflicts(baseState).length) {
      return Response.json({ error: "Pick a value for each row that shows two before signing" }, { status: 409 });
    }
    const signed = {
      ...baseState,
      signed: true,
      pendingQuestionSlot: null,
      compiledVisualList: compileVisualList(machineSheet, baseState, priorText),
    };
    await saveSession(key, { state: signed, committedText: priorText, commits: stored?.commits ?? 0 });
    return Response.json({ state: signed, say: null, mode: "signed" });
  }

  const slotQuestions = bySlot(machineSheet) && machineSheet.id !== LAP_SHEET_ID;

  if (body.action === "insert" || body.action === "edit" || body.action === "remove") {
    try {
      let edited: NoteAgentState;
      if (body.action === "insert") {
        const candidate = context.candidates.find((entry) => entry.id === body.candidateId);
        if (!candidate) return bad("That sentence is not in this record");
        edited = insertCandidate(machineSheet, baseState, candidate, body.slot ?? null);
      } else if (body.action === "edit") {
        edited = editLine(machineSheet, baseState, body.lineId ?? "", body.text ?? "");
      } else {
        edited = removeLine(machineSheet, baseState, body.lineId ?? "");
      }
      await saveSession(key, { state: edited, committedText: priorText, commits: stored?.commits ?? 0 });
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
    if (dismissed !== baseState) await saveSession(key, { state: dismissed, committedText: priorText, commits: stored?.commits ?? 0 });
    return Response.json({ state: dismissed, say: null, mode: "keyword" });
  }

  if (body.action === "ask") {
    // The button opens with the first question the record cannot answer. A question already waiting is repeated, not counted again.
    if (!slotQuestions) return Response.json({ state: baseState, say: null, mode: "keyword" });
    const waiting = baseState.pendingQuestionSlot ? machineSheet.slots.find((slot) => slot.id === baseState.pendingQuestionSlot) : null;
    if (waiting?.mouth.say) return Response.json({ state: baseState, say: waiting.mouth.say, mode: "keyword" });
    const question = nextQuestion(machineSheet, baseState, context.candidates);
    if (!question?.mouth.say) return Response.json({ state: baseState, say: null, mode: "keyword" });
    const asked = markAsked(baseState, question);
    await saveSession(key, { state: asked, committedText: priorText, commits: stored?.commits ?? 0 });
    return Response.json({ state: asked, say: question.mouth.say, mode: "keyword" });
  }

  const latestCommit = body.text?.trim();
  if (!latestCommit) return bad("A committed speech segment is required");
  if (stored && stored.commits >= MAX_COMMITS) return bad("Too many lines in this session", 413);
  const committedText = [priorText, latestCommit].filter(Boolean).join(" ");
  // On a slot sheet the words said after a question go in the slot it asked about, unless they plainly belong to another section;
  // then they are placed by their words and the question keeps waiting.
  const isAnswer = slotQuestions && Boolean(baseState.pendingQuestionSlot) && answersPending(machineSheet, baseState, latestCommit);
  let nextState = isAnswer
    ? answerQuestion(machineSheet, baseState, latestCommit)
    : keywordUpdate(machineSheet, baseState, latestCommit, committedText);
  // The lap sheet keeps its own gap rules; every other sheet asks for what its required elements still lack.
  // On a slot sheet a question is asked when the surgeon presses Talk and then follows each answer; free dictation is never interrupted.
  const fallbackGap = slotQuestions
    ? (isAnswer ? nextQuestion(machineSheet, nextState, context.candidates) : null)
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
  const say = selectedGap?.mouth.say ?? null;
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

  await saveSession(key, { state: nextState, committedText, commits: (stored?.commits ?? 0) + 1 });
  return Response.json({ state: nextState, say, mode });
}
