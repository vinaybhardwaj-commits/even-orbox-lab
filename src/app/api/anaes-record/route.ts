import { NextResponse } from "next/server";
import { RecordError } from "@/lib/anaes-record/model";
import { readRecord, validCaseId, writeRecord } from "@/lib/anaes-record/store";
import type { Action } from "@/lib/anaes-record/apply";

export const dynamic = "force-dynamic";

const fail = (error: unknown) => {
  if (error instanceof RecordError) return NextResponse.json({ error: error.message, ...(error.missing ? { missing: error.missing } : {}) }, { status: error.status });
  console.error("anaes-record:", error instanceof Error ? error.message : "unknown");
  return NextResponse.json({ error: "The record could not be saved just now. Please try again." }, { status: 500 });
};

/** GET ?caseId=: the record of the case (an empty one when none was written). */
export async function GET(request: Request) {
  const caseId = new URL(request.url).searchParams.get("caseId") ?? "";
  if (!validCaseId(caseId)) return NextResponse.json({ error: "Give the case to read." }, { status: 400 });
  try { return NextResponse.json({ record: await readRecord(caseId), now: new Date().toISOString() }, { headers: { "cache-control": "no-store" } }); } catch (error) { return fail(error); }
}

/** POST { caseId, action, ... }: add an entry, void one, set a set-up card, set a part of the close-out, sign, reopen, start over. */
export async function POST(request: Request) {
  let body: (Action & { caseId?: string }) | null = null;
  try { body = (await request.json()) as Action & { caseId?: string }; } catch { /* handled below */ }
  const caseId = typeof body?.caseId === "string" ? body.caseId : "";
  if (!body || !validCaseId(caseId) || typeof body.action !== "string") return NextResponse.json({ error: "Give the case and what to do." }, { status: 400 });
  try { return NextResponse.json({ record: await writeRecord(caseId, body) }, { headers: { "cache-control": "no-store" } }); } catch (error) { return fail(error); }
}
