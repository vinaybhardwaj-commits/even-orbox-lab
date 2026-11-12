import { readWaveIndex } from "@/lib/waves";

export const runtime = "nodejs";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const index = await readWaveIndex(id);
  if (!index) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  return Response.json(index, { headers: { "Cache-Control": "private, max-age=300" } });
}
