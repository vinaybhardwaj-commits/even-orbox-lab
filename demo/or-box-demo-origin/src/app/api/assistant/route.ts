import { NextResponse } from "next/server";

type RequestBody = {
  question: string;
  fallback: { answer: string; citations: unknown[] };
};

export async function POST(request: Request) {
  const body = (await request.json()) as RequestBody;
  if (!body.question?.trim()) return NextResponse.json({ error: "Question is required" }, { status: 400 });
  if (!body.fallback || typeof body.fallback.answer !== "string" || !Array.isArray(body.fallback.citations)) {
    return NextResponse.json({ error: "Pack-grounded fallback is required" }, { status: 400 });
  }
  return NextResponse.json({ ...body.fallback, mode: "extractive" });
}
