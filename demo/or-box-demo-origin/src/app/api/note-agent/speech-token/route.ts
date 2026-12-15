import { ElevenLabsClient } from "@elevenlabs/elevenlabs-js";

export const runtime = "nodejs";

export async function POST() {
  if (!process.env.ELEVENLABS_API_KEY) {
    return Response.json({ available: false }, { status: 503 });
  }
  const client = new ElevenLabsClient({ apiKey: process.env.ELEVENLABS_API_KEY });
  const token = await client.tokens.singleUse.create("realtime_scribe");
  return Response.json({ available: true, token: token.token });
}
