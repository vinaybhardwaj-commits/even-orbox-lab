import { classifyRoom } from "@/lib/note-agent/relevance";
import { buildCandidates, recordFacts, roomLineTexts } from "@/lib/note-agent/extras";
import { classifyProbe, ensureRoomClasses, roomClassFile } from "@/lib/note-agent/room-class";
import { resolveSurgeonSheet } from "@/lib/note-agent/surgeon";
import { readCase, readNoteContext } from "@/lib/read-case";
import { heardTexts, readAiFile } from "@/lib/op-note/server";

export const runtime = "nodejs";

// The room classifier's tool route (P3): classifies every room line of a case (the lines the Surgeon note may offer and the AI draft's HEARD lines), keeps the verdicts in the case's file, and says
// how the classes compare with the relevance rules (relevance.ts). Used by scripts/classify-room.mjs. `probe`: classes of free texts, nothing kept.

const bad = (error: string, status = 400) => Response.json({ error }, { status });

export async function POST(request: Request) {
  let body: { caseId?: unknown; probe?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return bad("Send a JSON body");
  }
  if (Array.isArray(body.probe)) {
    const texts = body.probe.filter((item): item is string => typeof item === "string").slice(0, 100);
    const classes = await classifyProbe(texts);
    return Response.json({ rows: texts.map((text, index) => ({ text, class: classes[index]?.class ?? null, section: classes[index]?.section ?? null })) });
  }
  if (typeof body.caseId !== "string") return bad("caseId must be text");
  const found = await readNoteContext(body.caseId).catch(() => null);
  const resolved = found ? resolveSurgeonSheet(found.manifest) : null;
  const pack = await readCase(body.caseId).catch(() => null);
  if (!found || !resolved || !pack) return bad("Unknown case", 404);
  const ai = await readAiFile(body.caseId);
  const lineTexts = roomLineTexts(resolved.sheet, found.seed, pack.transcript, pack.events);
  const heard = heardTexts(ai);
  const lookup = await ensureRoomClasses(body.caseId, [...lineTexts, ...heard], { force: true });
  const facts = recordFacts(found.manifest, pack.meta);
  const before = buildCandidates(resolved.sheet, found.seed, pack.transcript, pack.events, facts);
  const after = buildCandidates(resolved.sheet, found.seed, pack.transcript, pack.events, facts, lookup);
  const room = (list: typeof before) => list.filter((candidate) => /^[vle]/.test(candidate.id));
  const byClass: Record<string, number> = { fact: 0, question: 0, order: 0, plan: 0, chat: 0, none: 0 };
  const changed: { text: string; old: string; new: string; section: string | null; from: string }[] = [];
  const row = (text: string, from: string) => {
    const entry = lookup(text);
    byClass[entry?.class ?? "none"] += 1;
    const old = classifyRoom(text.replace(/^Report: /, ""));
    const now = entry?.class ?? "none";
    // The rules call a line a fact at four words or more, "short" under four.
    if ((old === "fact" || old === "short") !== (now === "fact") || (now !== "fact" && old !== "fact" && old !== "short" && old !== now)) changed.push({ text, old, new: now, section: entry?.section ?? null, from });
  };
  for (const text of lineTexts) row(text, "room");
  for (const text of heard) row(text, "draft");
  return Response.json({
    caseId: body.caseId,
    file: (await roomClassFile(body.caseId))?.split("/").slice(-2).join("/") ?? null,
    lines: lineTexts.length,
    heard: heard.length,
    byClass,
    proposals: { before: room(before).length, after: room(after).length, beforeAll: before.length, afterAll: after.length },
    changed,
  });
}
