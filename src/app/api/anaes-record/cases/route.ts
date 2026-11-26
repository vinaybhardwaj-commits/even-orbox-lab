import { NextResponse } from "next/server";
import { listCases } from "@/lib/read-case";

export const dynamic = "force-dynamic";

/** GET: the cases of the app in the app's order, as { id, label }. The label is the OT and the operation in general words, as the app shows it publicly; no private field is passed on. */
export async function GET() {
  try {
    const cases = await listCases();
    return NextResponse.json({ cases: cases.map((item) => ({ id: item.id, label: item.label })) }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    console.error("cases:", error instanceof Error ? error.message : "unknown");
    return NextResponse.json({ error: "The cases could not be listed just now. Please try again." }, { status: 500 });
  }
}
