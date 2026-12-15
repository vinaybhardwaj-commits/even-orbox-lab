import beatSheetJson from "../../../../../lib/note-agent/lap-chole-beat-sheet.json";

export const runtime = "nodejs";

export async function POST(request: Request) {
  if (!process.env.ELEVENLABS_API_KEY) {
    return Response.json({ available: false }, { status: 503 });
  }
  const { text } = (await request.json()) as { text?: string };
  const allowed = beatSheetJson.slots.some((slot) => slot.mouth.say === text);
  if (!text || !allowed) {
    return Response.json({ error: "Only a machine-sheet gap line may be spoken" }, { status: 400 });
  }

  const voiceId = process.env.ELEVENLABS_VOICE_ID ?? "21m00Tcm4TlvDq8ikWAM";
  const response = await fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}/stream?output_format=mp3_22050_32`,
    {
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
    },
  );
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
