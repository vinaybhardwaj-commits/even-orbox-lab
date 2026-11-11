import { speakableLines } from "@/lib/note-agent/extras";
import { speechBase } from "@/lib/speech-base";

export const runtime = "nodejs";

export async function POST(request: Request) {
  let text: unknown;
  try {
    text = ((await request.json()) as { text?: unknown } | null)?.text;
  } catch {
    return Response.json({ error: "Send a JSON body" }, { status: 400 });
  }
  // Only a spoken line of a sheet in src/lib/note-agent may be voiced. Anything else is refused before the key is looked at.
  if (typeof text !== "string" || !speakableLines().has(text)) {
    return Response.json({ error: "Only a machine-sheet gap line may be spoken" }, { status: 400 });
  }
  if (!process.env.ELEVENLABS_API_KEY) {
    return Response.json({ available: false }, { status: 503 });
  }

  const voiceId = process.env.ELEVENLABS_VOICE_ID ?? "21m00Tcm4TlvDq8ikWAM";
  // ELEVENLABS_BASE_URL exists so a local check can point this call at a stand-in; speechBase() honours it only for 127.0.0.1 or outside production.
  const base = speechBase();
  const response = await fetch(`${base}/v1/text-to-speech/${voiceId}/stream?output_format=mp3_22050_32`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "xi-api-key": process.env.ELEVENLABS_API_KEY,
    },
    body: JSON.stringify({
      text,
      model_id: "eleven_flash_v2_5",
      optimize_streaming_latency: 3,
    }),
  });
  if (!response.ok || !response.body) {
    return Response.json({ error: "Speech generation unavailable" }, { status: 502 });
  }
  return new Response(response.body, {
    headers: {
      "content-type": response.headers.get("content-type") ?? "audio/mpeg",
      "cache-control": "no-store",
    },
  });
}
