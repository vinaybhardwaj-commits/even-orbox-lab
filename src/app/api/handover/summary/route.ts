import { NextResponse } from "next/server";
import { READERS, summaryFor, type Reader } from "@/lib/handover/summary";

export const runtime = "nodejs";

/** POST { caseId, reader, now, facts } -> { sentences }. Empty sentences when there is no model. */
export async function POST(request: Request) {
  let body: { caseId?: unknown; reader?: unknown; now?: unknown; facts?: unknown };
  try { body = await request.json(); } catch { return NextResponse.json({ error: "Bad request." }, { status: 400 }); }
  const { caseId, reader, now, facts } = body;
  if (typeof caseId !== "string" || typeof now !== "number" || !Number.isFinite(now) || !READERS.includes(reader as Reader) || typeof facts !== "object" || facts === null || JSON.stringify(facts).length > 20000) {
    return NextResponse.json({ error: "Bad request." }, { status: 400 });
  }
  const sentences = await summaryFor(caseId, reader as Reader, now, facts);
  return NextResponse.json({ sentences }, { headers: { "Cache-Control": "no-store" } });
}
