import { NextResponse } from "next/server";
import { CaseNotFoundError, readCase } from "@/lib/read-case";
import { withGiven } from "@/lib/given/case";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  try {
    return NextResponse.json(await withGiven(await readCase(id)), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof CaseNotFoundError) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }
    console.error(`Failed to read case package "${id}"`, error);
    return NextResponse.json(
      { error: `Case package "${id}" is incomplete or unreadable.` },
      { status: 500 },
    );
  }
}
