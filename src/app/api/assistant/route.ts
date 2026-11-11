import { NextResponse } from "next/server";

const MAX_QUESTION = 4000;
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return bad("Send a JSON body");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad("Send a JSON object");
  const { question, fallback } = body as { question?: unknown; fallback?: { answer?: unknown; citations?: unknown } | null };
  if (typeof question !== "string" || !question.trim()) return bad("Question is required");
  if (question.length > MAX_QUESTION) return bad("Question is too long", 413);
  if (!fallback || typeof fallback !== "object" || typeof fallback.answer !== "string" || !Array.isArray(fallback.citations)) {
    return bad("Pack-grounded fallback is required");
  }
  if (fallback.answer.length > MAX_QUESTION * 4 || fallback.citations.length > 50) return bad("Fallback is too large", 413);
  return NextResponse.json({ answer: fallback.answer, citations: fallback.citations, mode: "extractive" });
}
