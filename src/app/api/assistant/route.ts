import { NextResponse } from "next/server";
import { answerFromSources, summariseFacts } from "@/lib/case-history/ask";

const MAX_QUESTION = 4000;
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

type Numbered = { n: number; text: string };
const numberedList = (value: unknown): Numbered[] | null =>
  Array.isArray(value) && value.length <= 160 && value.every((item) => item && typeof item === "object" && Number.isFinite((item as Numbered).n) && typeof (item as Numbered).text === "string")
    ? (value as Numbered[])
    : null;

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return bad("Send a JSON body");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad("Send a JSON object");
  const { question, fallback, kind, sources, facts } = body as { question?: unknown; fallback?: { answer?: unknown; citations?: unknown } | null; kind?: unknown; sources?: unknown; facts?: unknown };

  // Case history: a summary written from numbered facts, and an answer written from numbered sources. Both return nothing the rules reject.
  if (kind === "history_summary") {
    const list = numberedList(facts);
    if (!list) return bad("Facts are required");
    const parts = await summariseFacts(list);
    return NextResponse.json({ summary: parts ? Object.values(parts).join(" ") : null, parts });
  }
  if (kind === "history_answer") {
    if (typeof question !== "string" || !question.trim()) return bad("Question is required");
    if (question.length > MAX_QUESTION) return bad("Question is too long", 413);
    const list = numberedList(sources);
    if (!list) return bad("Sources are required");
    return NextResponse.json(await answerFromSources(question, list));
  }

  if (typeof question !== "string" || !question.trim()) return bad("Question is required");
  if (question.length > MAX_QUESTION) return bad("Question is too long", 413);
  if (!fallback || typeof fallback !== "object" || typeof fallback.answer !== "string" || !Array.isArray(fallback.citations)) {
    return bad("Pack-grounded fallback is required");
  }
  if (fallback.answer.length > MAX_QUESTION * 4 || fallback.citations.length > 50) return bad("Fallback is too large", 413);
  return NextResponse.json({ answer: fallback.answer, citations: fallback.citations, mode: "extractive" });
}
