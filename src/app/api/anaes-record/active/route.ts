import { NextResponse } from "next/server";
import { activeOf, otShaped, setActive } from "@/lib/knob/active";
import { knownCaseId } from "@/lib/anaes-record/store";
import { listCases } from "@/lib/read-case";
import { knobDevices } from "./knobs";

export const dynamic = "force-dynamic";

const reply = (error: string, status: number) => NextResponse.json({ error }, { status });
const NO_STORE = { "cache-control": "no-store" };
const MAX_BODY = 2048;

async function answer(ot: string) {
  const devices = await knobDevices();
  const knob = devices[ot] ?? null;
  const caseId = await activeOf(ot);
  if (!caseId || !(await knownCaseId(caseId))) return NextResponse.json({ ot, caseId: null, knob }, { headers: NO_STORE });
  const label = (await listCases()).find((item) => item.id === caseId)?.label ?? "Case";
  return NextResponse.json({ ot, caseId, label, knob }, { headers: NO_STORE });
}

/** GET ?ot=: the active case of this OT, as { ot, caseId | null, label?, knob: device | null }. */
export async function GET(request: Request) {
  const ot = (new URL(request.url).searchParams.get("ot") ?? "").toUpperCase();
  if (!otShaped(ot)) return reply("Give the OT to read.", 400);
  try { return await answer(ot); } catch { return reply("The active case could not be read just now. Please try again.", 500); }
}

/** POST { ot, caseId | null }: the OR Box sets (or clears) the active case of an OT. The app has no login layer on the bench write routes, so this route is protected the same way as POST anaes-record: it is as open as that route.
 *  The OT must be one that has a knob; the case must exist (or null). Any other body is a 400. */
export async function POST(request: Request) {
  let text: string;
  try { text = await request.text(); } catch { return reply("The request could not be read.", 400); }
  if (text.length > MAX_BODY) return reply("That request is too large.", 400);
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { return reply("The request could not be read.", 400); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return reply("Give the OT and the case.", 400);
  const body = parsed as { ot?: unknown; caseId?: unknown };
  if (typeof body.ot !== "string" || !otShaped(body.ot)) return reply("Give the OT.", 400);
  const ot = body.ot.toUpperCase();
  if (body.caseId !== null && typeof body.caseId !== "string") return reply("Give a case id, or null for no active case.", 400);
  try {
    if (!(ot in (await knobDevices()))) return reply("That OT has no knob.", 400);
    if (typeof body.caseId === "string" && !(await knownCaseId(body.caseId))) return reply("That case is not known.", 400);
    await setActive(ot, body.caseId);
    return await answer(ot);
  } catch { return reply("The active case could not be saved just now. Please try again.", 500); }
}
