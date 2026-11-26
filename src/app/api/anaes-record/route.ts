import { NextResponse } from "next/server";
import { RecordError } from "@/lib/anaes-record/model";
import { knownCaseId, readRecord, readUsual, writeRecord, writeUsual } from "@/lib/anaes-record/store";
import type { Action } from "@/lib/anaes-record/apply";
import { activeOf, otShaped } from "@/lib/knob/active";

export const dynamic = "force-dynamic";

/** The largest request body the route reads. */
const MAX_BODY = 64 * 1024;

const reply = (error: string, status: number) => NextResponse.json({ error }, { status });
const fail = (error: unknown) => {
  if (error instanceof RecordError) return NextResponse.json({ error: error.message, ...(error.missing ? { missing: error.missing } : {}) }, { status: error.status });
  console.error("anaes-record:", error instanceof Error ? error.message : "unknown");
  return reply("The record could not be saved just now. Please try again.", 500);
};

/** The body as text, or null when it is over the limit (read piece by piece, so a long body is never held whole). */
async function readBody(request: Request): Promise<string | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BODY) return null;
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY) { void reader.cancel().catch(() => undefined); return null; }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** GET ?caseId=: the record of the case (an empty one when none was written). */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  // ?usual=<name>: the recovery orders kept under that name ("My usual").
  if (params.has("usual")) {
    try { return NextResponse.json({ usual: await readUsual(params.get("usual") ?? "") }, { headers: { "cache-control": "no-store" } }); } catch (error) { return fail(error); }
  }
  const caseId = params.get("caseId") ?? "";
  if (!caseId) return reply("Give the case to read.", 400);
  try {
    if (!(await knownCaseId(caseId))) return reply("That case is not known.", 404);
    return NextResponse.json({ record: await readRecord(caseId), now: new Date().toISOString() }, { headers: { "cache-control": "no-store" } });
  } catch (error) { return fail(error); }
}

/** POST { caseId, action, ... }: add an entry, void one, set a set-up card, set a part of the close-out, sign, reopen, start over. The reply holds the record and `ids`, the ids this write created. */
export async function POST(request: Request) {
  let text: string | null;
  try { text = await readBody(request); } catch { return reply("The request could not be read.", 400); }
  if (text === null) return reply("That request is too large.", 413);
  let parsed: unknown = null;
  try { parsed = JSON.parse(text); } catch { /* handled below */ }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return reply("Give the case and what to do.", 400);
  const body = parsed as Record<string, unknown>;
  if (body.action === "usual_save") {
    try { await writeUsual(typeof body.name === "string" ? body.name : "", body.orders); return NextResponse.json({ ok: true }); } catch (error) { return fail(error); }
  }
  if (typeof body.caseId !== "string" || !body.caseId || typeof body.action !== "string") return reply("Give the case and what to do.", 400);
  try {
    if (!(await knownCaseId(body.caseId))) return reply("That case is not known.", 404);
    // An entry from a knob (its `from` starts with "knob:") goes only to the case that is active for the knob's OT, which the gateway (or the sim) passes as `ot`.
    if (body.action === "add") {
      const items = Array.isArray(body.entries) ? body.entries : [body.entry];
      if (items.some((item) => typeof (item as { from?: unknown } | null)?.from === "string" && ((item as { from: string }).from).startsWith("knob:"))) {
        if (!otShaped(body.ot) || (await activeOf(body.ot)) !== body.caseId) return reply("case_closed", 409);
      }
    }
    const done = await writeRecord(body.caseId, body as unknown as Action);
    return NextResponse.json(done, { headers: { "cache-control": "no-store" } });
  } catch (error) { return fail(error); }
}
