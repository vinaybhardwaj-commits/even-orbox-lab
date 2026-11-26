import { NextResponse } from "next/server";
import { activeOf, allowedOts, hostAllowed, otShaped, setActive } from "@/lib/knob/active";
import { knownCaseId } from "@/lib/anaes-record/store";
import { listCases } from "@/lib/read-case";
import { knobDevices } from "./knobs";

export const dynamic = "force-dynamic";

const reply = (error: string, status: number) => NextResponse.json({ error }, { status });
const NO_STORE = { "cache-control": "no-store" };

async function answer(ot: string) {
  // `knob`: the device bound to this OT (the control shows "No knob in <OT>" when null), from the app setting in ./knobs.ts.
  const knob = (await knobDevices())[ot] ?? null;
  const caseId = await activeOf(ot);
  if (!caseId || !(await knownCaseId(caseId))) return NextResponse.json({ ot, caseId: null, knob }, { headers: NO_STORE });
  const label = (await listCases()).find((item) => item.id === caseId)?.label ?? "Case";
  return NextResponse.json({ ot, caseId, label, knob }, { headers: NO_STORE });
}

/** GET ?ot=: the active case of this OT, as { ot, caseId | null, label? }. */
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  // ?list=1: every OT that has a knob, each with its active case: { knobs: [{ ot, knob, caseId | null, label? }] } (for a case whose OT is not known from its id).
  if (params.has("list")) {
    try {
      const knobs = await Promise.all(Object.keys(await knobDevices()).sort().map(async (key) => (await (await answer(key)).json()) as unknown));
      return NextResponse.json({ knobs }, { headers: NO_STORE });
    } catch { return reply("The knobs could not be read just now. Please try again.", 500); }
  }
  const ot = params.get("ot") ?? "";
  if (!otShaped(ot)) return reply("Give the OT to read.", 400);
  try { return await answer(ot); } catch { return reply("The active case could not be read just now. Please try again.", 500); }
}

/** POST { ot, caseId | null }: the OR Box sets (or clears) the active case of an OT. The app has no login layer on the bench write routes, so this route is protected the same way as POST anaes-record: it is as open as that route. */
export async function POST(request: Request) {
  // JSON only (a form or text/plain post from a web page is refused), and a browser request must come from this app's own origin.
  if (!hostAllowed(request.headers.get("host"))) return reply("That request is not allowed from there.", 403);
  if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return reply("Send JSON.", 415);
  const origin = request.headers.get("origin");
  if (origin !== null) { let same = false; try { same = new URL(origin).host === request.headers.get("host"); } catch { /* not a URL */ } if (!same) return reply("That request is not allowed from there.", 403); }
  let body: { ot?: unknown; caseId?: unknown };
  try { body = (await request.json()) as typeof body; } catch { return reply("The request could not be read.", 400); }
  // Only an object is a body: null, a number, a string or a list is a 400 (checked before the OT is read).
  if (!body || typeof body !== "object" || Array.isArray(body)) return reply("Give the OT and the case.", 400);
  if (!otShaped(body.ot)) return reply("Give the OT.", 400);
  if (!allowedOts().includes(body.ot)) return reply("That OT is not on the list.", 400);
  if (body.caseId !== null && typeof body.caseId !== "string") return reply("Give a case id, or null for no active case.", 400);
  try {
    if (typeof body.caseId === "string" && !(await knownCaseId(body.caseId))) return reply("That case is not known.", 404);
    await setActive(body.ot, body.caseId);
    return await answer(body.ot);
  } catch { return reply("The active case could not be saved just now. Please try again.", 500); }
}
