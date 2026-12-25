import { NextResponse } from "next/server";
import { RecordError } from "@/lib/anaes-record/model";
import { knownCaseId, readRecord } from "@/lib/anaes-record/store";
import { listCases, readCase } from "@/lib/read-case";
import { techniqueOf } from "@/lib/anaes-record/technique";
import { buildMenu } from "@/lib/knob/menu";

export const dynamic = "force-dynamic";

const reply = (error: string, status: number) => NextResponse.json({ error }, { status });

/** GET ?caseId=: the menu of the OR Box Knob for this case, from the vocabulary and the case's record as they stand now. */
export async function GET(request: Request) {
  const caseId = new URL(request.url).searchParams.get("caseId") ?? "";
  if (!caseId) return reply("Give the case to read.", 400);
  try {
    if (!(await knownCaseId(caseId))) return reply("That case is not known.", 404);
    const [record, cases] = await Promise.all([readRecord(caseId), listCases()]);
    const label = cases.find((item) => item.id === caseId)?.label ?? "Case";
    // The tray and the events follow the case's technique as the page reads it (Set-up card, else the pack, else the booking), so the knob and the page offer the same tray.
    const tech = techniqueOf(await readCase(caseId), record);
    // late: this app judges an entry by the moment of its press. Added here, not in buildMenu, so the baked menus do not change.
    return NextResponse.json({ ...buildMenu(caseId, label, record, { tech }), late: true }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (error instanceof RecordError) return reply(error.message, error.status);
    console.error("knob-menu:", error instanceof Error ? error.message : "unknown");
    return reply("The menu could not be built just now. Please try again.", 500);
  }
}
