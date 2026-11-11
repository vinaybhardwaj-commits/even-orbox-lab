import { generateText, isStepCount, tool } from "ai";
import { z } from "zod";
import {
  LAP_SHEET_ID,
  allowedGap,
  bySlot,
  compileVisualList,
  conflicts,
  emptyState,
  keywordUpdate,
  layoutDraft,
  sheetById,
  unresolvedConflicts,
  type BeatSheet,
  type NoteAgentState,
  type NoteLine,
  type SlotStatus,
} from "@/lib/note-agent";
import type { NoteSeed } from "@/lib/case-types";
import { readNoteContext } from "@/lib/read-case";
import { loadSession, saveSession } from "@/lib/note-agent-store";

export const runtime = "nodejs";

const LAP_AGE = 73;
const VALID_STATUSES = new Set<SlotStatus>(["empty", "asked", "heard", "affirmed", "denied"]);

const MAX_TEXT = 4000;
const MAX_SESSION_ID = 100;
const MAX_COMMITS = 200;

/** Sessions are keyed by session id plus case, so one id cannot reach another case's note. */
const sessionKey = (context: Context, sessionId: string) => `${context.noteCase}::${sessionId}`;
const bad = (error: string, status = 400) => Response.json({ error }, { status });

type RequestBody = {
  action?: "commit" | "sign" | "pick";
  sessionId?: string;
  caseId?: string;
  text?: string;
  slot?: string;
  index?: number;
  currentState?: NoteAgentState;
};

type Context = { sheet: BeatSheet; noteCase: string; seed: NoteSeed | null };

/** The sheet and seed come from the pack, never from the request. */
async function contextFor(caseId: string | null | undefined): Promise<Context | null> {
  if (!caseId) return null;
  const found = await readNoteContext(caseId);
  const declared = found?.manifest.note_agent;
  const sheet = sheetById(declared?.sheet);
  if (!found || !declared || !sheet) return null;
  return { sheet, noteCase: declared.case, seed: found.seed };
}

/** Rebuild from the pack, then take over only what is valid in the client's copy. Used when the server has no session. */
function safeClientState(context: Context, value: NoteAgentState | undefined): NoteAgentState {
  const base = emptyState(context.noteCase, context.sheet, context.seed);
  if (!value || value.caseId !== context.noteCase || value.sheetId !== context.sheet.id) return base;
  const known = new Set(context.sheet.slots.map((slot) => slot.id));
  const slots = Object.fromEntries(context.sheet.slots.map((slot) => {
    const status = value.slots?.[slot.id];
    return [slot.id, VALID_STATUSES.has(status) ? status : base.slots[slot.id]];
  })) as NoteAgentState["slots"];
  let lines = base.lines;
  let picks: NoteAgentState["picks"] = {};
  if (bySlot(context.sheet)) {
    const seeded = base.lines.length;
    const typed = (Array.isArray(value.lines) ? value.lines : []).slice(seeded, seeded + 60).flatMap((line): NoteLine[] =>
      line && known.has(line.slot) && line.source === "none" && line.t_rel_ms === null && typeof line.text === "string" && line.text.trim() && line.text.length <= 600
        ? [{ slot: line.slot, text: line.text.trim(), source: "none", t_rel_ms: null, ...(typeof line.value === "string" && line.value ? { value: line.value.slice(0, 600) } : {}) }]
        : []);
    lines = [...base.lines, ...typed];
    picks = Object.fromEntries(Object.entries(value.picks ?? {}).filter(([slot, index]) => known.has(slot) && Number.isInteger(index) && index >= 0 && index < lines.length));
  }
  const next: NoteAgentState = {
    ...base,
    slots,
    lines,
    picks,
    questionsAsked: Math.min(context.sheet.policy.max_gap_questions_per_session, Math.max(0, Number(value.questionsAsked) || 0)),
  };
  if (bySlot(context.sheet)) next.draftNote = layoutDraft(context.sheet, next);
  return next;
}

async function stateFor(sessionId: string, context: Context) {
  const stored = await loadSession(sessionId);
  const usable = stored && stored.state.caseId === context.noteCase && stored.state.sheetId === context.sheet.id ? stored : null;
  return usable;
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const sessionId = params.get("sessionId");
  if (!sessionId) return bad("sessionId is required");
  if (sessionId.length > MAX_SESSION_ID) return bad("sessionId is too long", 413);
  const context = await contextFor(params.get("caseId"));
  if (!context) return Response.json({ error: "This case has no note sheet" }, { status: 404 });
  const stored = await stateFor(sessionKey(context, sessionId), context);
  return Response.json({
    state: stored?.state ?? emptyState(context.noteCase, context.sheet, context.seed),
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
  if (body.action != null && !["commit", "sign", "pick"].includes(body.action)) return bad("Unknown action");
  if (body.slot != null && typeof body.slot !== "string") return bad("slot must be text");
  if (body.index != null && !Number.isInteger(body.index)) return bad("index must be a whole number");
  if (body.currentState != null && (typeof body.currentState !== "object" || Array.isArray(body.currentState))) return bad("currentState must be an object");
  const sessionId = body.sessionId.trim();
  if (!sessionId) return bad("sessionId is required");
  if (sessionId.length > MAX_SESSION_ID) return bad("sessionId is too long", 413);
  if (typeof body.text === "string" && body.text.length > MAX_TEXT) return bad("text is too long", 413);

  const context = await contextFor(body.caseId);
  if (!context) return Response.json({ error: "This case has no note sheet" }, { status: 404 });
  const machineSheet = context.sheet;
  const key = sessionKey(context, sessionId);
  const stored = await stateFor(key, context);
  const baseState = stored?.state ?? safeClientState(context, body.currentState);
  const priorText = stored?.committedText ?? "";

  // A signed note is closed: nothing changes.
  if (baseState.signed && body.action !== "sign") return bad("This note is signed", 409);
  if (baseState.signed) return Response.json({ state: baseState, say: null, mode: "signed" });

  if (body.action === "pick") {
    const option = conflicts(baseState).find((entry) => entry.slot === body.slot)?.options.find((item) => item.index === body.index);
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

  const latestCommit = body.text?.trim();
  if (!latestCommit) return bad("A committed speech segment is required");
  if (stored && stored.commits >= MAX_COMMITS) return bad("Too many lines in this session", 413);
  const committedText = [priorText, latestCommit].filter(Boolean).join(" ");
  let nextState = keywordUpdate(machineSheet, baseState, latestCommit, committedText);
  const fallbackGap = allowedGap(machineSheet, nextState, committedText, machineSheet.id === LAP_SHEET_ID ? LAP_AGE : 0);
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
