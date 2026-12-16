import { NextResponse } from "next/server";
import { vocabulary } from "@/lib/anaes-record/vocab";

/** The whole vocabulary of the anaesthesia record, read by the Handover page and the handheld knob device. The same module the During tab reads, so they never differ. */
export function GET() {
  return NextResponse.json(vocabulary(), { headers: { "Cache-Control": "no-store" } });
}
