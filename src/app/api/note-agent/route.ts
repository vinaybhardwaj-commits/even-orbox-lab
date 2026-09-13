import { readFile } from "node:fs/promises";
import path from "node:path";
import { generateText, isStepCount, tool } from "ai";
import { z } from "zod";
import {
  allowedGap,
  beatSheet,
  compileVisualList,
  emptyState,
  keywordUpdate,
  type NoteAgentState,
  type SlotStatus,
} from "@/lib/note-agent";
import { loadSession, saveSession } from "@/lib/note-agent-store";

export const runtime = "nodejs";

const CASE_ID = "370124";
const CASE_AGE = 73;
const VALID_STATUSES = new Set<SlotStatus>(["empty", "asked", "heard", "affirmed", "denied"]);

type RequestBody = {
  action?: "commit" | "sign";
  sessionId?: string;
  text?: string;
  currentState?: NoteAgentState;
};

function safeClientState(value: NoteAgentState | undefined) {
  if (!value || value.caseId !== CASE_ID) return null;
  const slots = Object.fromEntries(beatSheet.slots.map((slot) => {
    const status = value.slots?.[slot.id];
    return [slot.id, VALID_STATUSES.has(status) ? status : "empty"];
  })) as NoteAgentState["slots"];
  return {
    ...emptyState(CASE_ID),
    ...value,
    caseId: CASE_ID,
    slots,
    questionsAsked: Math.min(3, Math.max(0, Number(value.questionsAsked) || 0)),
  };
}

export async function GET(request: Request) {
  const sessionId = new URL(request.url).searchParams.get("sessionId");
  if (!sessionId) return Response.json({ error: "sessionId is required" }, { status: 400 });
  const stored = await loadSession(sessionId);
  return Response.json({
    state: stored?.state ?? emptyState(CASE_ID),
    speech: {
      realtime: Boolean(process.env.ELEVENLABS_API_KEY),
      tts: Boolean(process.env.ELEVENLABS_API_KEY),
    },
    gateway: Boolean(process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN),
  });
}

export async function POST(request: Request) {
  const body = (await request.json()) as RequestBody;
  const sessionId = body.sessionId?.trim();
  if (!sessionId) return Response.json({ error: "sessionId is required" }, { status: 400 });

  const machineSheet = JSON.parse(
    await readFile(path.join(process.cwd(), "lib/note-agent/lap-chole-beat-sheet.json"), "utf8"),
  ) as typeof beatSheet;
  if (machineSheet.id !== "even-lap-chole-v0") {
    return Response.json({ error: "Unexpected note-agent artefact" }, { status: 500 });
  }

  const stored = await loadSession(sessionId);
  const baseState = stored?.state ?? safeClientState(body.currentState) ?? emptyState(CASE_ID);
  const priorText = stored?.committedText ?? "";

  if (body.action === "sign") {
    const signed = {
      ...baseState,
      signed: true,
      pendingQuestionSlot: null,
      compiledVisualList: compileVisualList(baseState, priorText),
    };
    await saveSession(sessionId, { state: signed, committedText: priorText });
    return Response.json({ state: signed, say: null, mode: "signed" });
  }

  const latestCommit = body.text?.trim();
  if (!latestCommit) return Response.json({ error: "A committed speech segment is required" }, { status: 400 });
  const committedText = [priorText, latestCommit].filter(Boolean).join(" ");
  let nextState = keywordUpdate(baseState, latestCommit, committedText);
  const fallbackGap = allowedGap(nextState, committedText, CASE_AGE);
  let selectedGapId: string | null = fallbackGap?.id ?? null;
  let mode: "gateway" | "keyword" = "keyword";

  if (process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN) {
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
          case: { id: CASE_ID, age: CASE_AGE, pacDocument: null },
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

  await saveSession(sessionId, { state: nextState, committedText });
  return Response.json({ state: nextState, say, mode });
}
