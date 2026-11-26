import { NextResponse } from "next/server";
import { activeOf, otShaped, setActive } from "@/lib/knob/active";
import { knownCaseId } from "@/lib/anaes-record/store";
import { listCases } from "@/lib/read-case";

export const dynamic = "force-dynamic";

const reply = (error: string, status: number) => NextResponse.json({ error }, { status });
const NO_STORE = { "cache-control": "no-store" };

async function answer(ot: string) {
  const caseId = await activeOf(ot);
  if (!caseId || !(await knownCaseId(caseId))) return NextResponse.json({ ot, caseId: null }, { headers: NO_STORE });
  const label = (await listCases()).find((item) => item.id === caseId)?.label ?? "Case";
  return NextResponse.json({ ot, caseId, label }, { headers: NO_STORE });
}

/** GET ?ot=: the active case of this OT, as { ot, caseId | null, label? }. */
export async function GET(request: Request) {
  const ot = new URL(request.url).searchParams.get("ot") ?? "";
  if (!otShaped(ot)) return reply("Give the OT to read.", 400);
  try { return await answer(ot); } catch { return reply("The active case could not be read just now. Please try again.", 500); }
}

/** POST { ot, caseId | null }: the OR Box sets (or clears) the active case of an OT. The app has no login layer on the bench write routes, so this route is protected the same way as POST anaes-record: it is as open as that route. */
export async function POST(request: Request) {
  let body: { ot?: unknown; caseId?: unknown };
  try { body = (await request.json()) as typeof body; } catch { return reply("The request could not be read.", 400); }
  if (!otShaped(body.ot)) return reply("Give the OT.", 400);
  if (body.caseId !== null && typeof body.caseId !== "string") return reply("Give a case id, or null for no active case.", 400);
  try {
    if (typeof body.caseId === "string" && !(await knownCaseId(body.caseId))) return reply("That case is not known.", 404);
    await setActive(body.ot, body.caseId);
    return await answer(body.ot);
  } catch { return reply("The active case could not be saved just now. Please try again.", 500); }
}
