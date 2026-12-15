import { readWaveChunk } from "@/lib/waves";

export const runtime = "nodejs";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string; channel: string; chunk: string }> }) {
  const { id, channel, chunk } = await params;
  const bytes = await readWaveChunk(id, channel, chunk);
  if (!bytes) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  return new Response(new Uint8Array(bytes), {
    headers: { "Content-Type": "application/octet-stream", "Content-Length": String(bytes.length), "Cache-Control": "private, max-age=600" },
  });
}
