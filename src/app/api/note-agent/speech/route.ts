import { speakableLines } from "@/lib/note-agent/extras";
import { openingLine, surgeonFacts, surgeonLines, COMPLICATIONS_READOUT, READBACK_READOUT, SAVED_READOUT, withOverlay, type Overlay } from "@/lib/note-agent/surgeon";
import { readNoteContext, readCase } from "@/lib/read-case";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { speechBase } from "@/lib/speech-base";

export const runtime = "nodejs";

export async function POST(request: Request) {
  let text: unknown;
  let caseId: unknown;
  let overlay: unknown;
  try {
    const body = (await request.json()) as { text?: unknown; caseId?: unknown; overlay?: unknown } | null;
    text = body?.text;
    caseId = body?.caseId;
    overlay = body?.overlay;
  } catch {
    return Response.json({ error: "Send a JSON body" }, { status: 400 });
  }
  // Only a spoken line of a sheet in src/lib/note-agent may be voiced. Anything else is refused before the key is looked at.
  // The surgeon agent adds its own question lines, and its first line: the patient and the operation of the named case, exactly as the page shows it.
  let allowed = typeof text === "string" && (speakableLines().has(text) || surgeonLines().has(text) || COMPLICATIONS_READOUT.test(text) || READBACK_READOUT.test(text) || SAVED_READOUT.test(text) || /^State the [a-z -]{3,60}\.$/.test(text));
  if (!allowed && typeof text === "string" && typeof caseId === "string" && caseId.length < 120) {
    const found = await readNoteContext(caseId).catch(() => null);
    if (found) {
      const pack = await readCase(caseId).catch(() => null);
      let sample: Overlay | null = null;
      if (overlay === true && (process.env.NODE_ENV !== "production" || process.env.ORBOX_SURGEON_DEV === "1")) {
        try { sample = JSON.parse(readFileSync(join(process.cwd(), "scripts/fixtures/surgeon-record-sample.json"), "utf8")) as Overlay; } catch { sample = null; }
      }
      allowed = text === openingLine(surgeonFacts(found.manifest, withOverlay(pack?.meta ?? null, caseId, sample)));
    }
  }
  if (typeof text !== "string" || !allowed) {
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
