import { NextResponse } from "next/server";
import { access } from "node:fs/promises";
import { basename, join } from "node:path";
import { CaseNotFoundError, privateCaseBase, readCase } from "@/lib/read-case";
import { fullFilmAt } from "@/lib/film-full";
import { MODEL_DOWN_LINE, narrateFilm, narratorReady } from "@/lib/film/narrator";

export const runtime = "nodejs";

const MAX_QUESTION = 1000;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const bad = (error: string, status = 400) => NextResponse.json({ error }, { status });

/**
 * A question about the film at one moment of the case. The frames at that moment (and 5 s either side) go to the pool model with the
 * question; the answer cites film times that seek the film. Nothing here sends a frame to any host but the pool.
 */
export async function POST(request: Request) {
  let body: unknown;
  try { body = await request.json(); } catch { return bad("Send a JSON body"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad("Send a JSON object");
  const { caseId, t, question } = body as { caseId?: unknown; t?: unknown; question?: unknown };
  if (typeof caseId !== "string" || !SAFE_ID.test(caseId)) return bad("Case is required");
  if (typeof t !== "number" || !Number.isFinite(t) || t < 0) return bad("Film time is required");
  if (typeof question !== "string" || !question.trim()) return bad("Question is required");
  if (question.length > MAX_QUESTION) return bad("Question is too long", 413);
  if (!narratorReady()) return NextResponse.json({ mode: "down", text: MODEL_DOWN_LINE });

  let pack;
  try { pack = await readCase(caseId); } catch (error) { return bad(error instanceof CaseNotFoundError ? "Unknown case" : "Case could not be read", error instanceof CaseNotFoundError ? 404 : 500); }
  const base = (await privateCaseBase(caseId)) ?? join(process.cwd(), "public", "cases", caseId);
  // A full film covering the time is the film asked about (its own seconds, the cues inside it); else the clip, as before.
  const full = fullFilmAt(pack, t);
  const clip = full
    ? { id: `full-${basename(full.media)}`, local: join(base, full.media), url: full.url, t_start: full.t_start, t_end: full.t_end }
    : (() => {
        const found = pack.media.fieldClips.find((item) => item.available && t >= item.t_start && t < item.t_end);
        return found ? { id: null, local: join(base, "media", "field", found.filename), url: found.url, t_start: found.t_start, t_end: found.t_end, filename: found.filename } : null;
      })();
  if (!clip) return bad("No film at this time", 404);
  const input = (await access(clip.local).then(() => true, () => false)) ? clip.local : clip.url.startsWith("https://") ? clip.url : null;
  if (!input) return bad("No film at this time", 404);
  const entry = !full && "filename" in clip ? pack.clips.find((item) => item.media_filename && item.media_filename.endsWith(clip.filename)) : undefined;
  const cues = [...(pack.captions?.cues ?? []), ...(full ? pack.captions?.full ?? [] : [])].filter((cue, i, all) => all.findIndex((other) => other.t_start === cue.t_start && other.text === cue.text) === i).filter((cue) => (entry ? cue.clip_id === entry.id : cue.t_start >= clip.t_start && cue.t_end <= clip.t_end));
  const phase = pack.phases.find((item) => t >= item.t_start && t < item.t_end);
  const answer = await narrateFilm({
    packId: caseId,
    clip: { clipId: entry?.id ?? clip.id ?? ("filename" in clip ? clip.filename : "film"), input, masks: pack.video.masks ?? [], lengthS: (clip.t_end - clip.t_start) / 1000 },
    second: (t - clip.t_start) / 1000,
    question: question.trim(),
    captions: cues.map((cue) => ({ from: (cue.t_start - clip.t_start) / 1000, to: (cue.t_end - clip.t_start) / 1000, text: cue.text })),
    facts: phase ? [`Phase of the case at this time: ${phase.label}`] : [],
    booked: pack.meta.procedure ?? "",
  });
  if (!answer) return NextResponse.json({ mode: "down", text: MODEL_DOWN_LINE });
  // Film seconds become case times the page can seek to.
  const text = answer.text.replace(/\{s=(\d+)\}/g, (_whole, second: string) => `{t=${Math.round(clip.t_start + Number(second) * 1000)}}`);
  return NextResponse.json({ mode: "film", text, shows: answer.shows, cited: answer.cited.map((second) => Math.round(clip.t_start + second * 1000)) });
}
