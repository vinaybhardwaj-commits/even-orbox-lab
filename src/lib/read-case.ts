import "server-only";

import { access, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type {
  CaptionTrack,
  CaseEvent,
  CaseManifest,
  CaseMeta,
  CasePack,
  Clip,
  Phase,
  PhysioSample,
  TimelineSentence,
  TranscriptLine,
  WatchItem,
} from "./case-types";

const casesRoot = join(process.cwd(), "public", "cases");

async function json<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, "utf8")) as T;
}

async function optionalText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function parseJsonl<T>(value: string | null): T[] | null {
  if (!value) return null;
  return value
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);
}

function parsePhysio(value: string): PhysioSample[] {
  return value
    .trim()
    .split("\n")
    .slice(1)
    .map((line) => {
      const [t, hr, sys, dia, spo2, etco2, temp] = line.split(",").map(Number);
      return { t, hr, sys, dia, spo2, etco2, temp };
    })
    .filter((sample) => Number.isFinite(sample.t))
    .sort((a, b) => a.t - b.t);
}

function parseCaptionTrack(value: string | null, clips: Clip[]): CaptionTrack | null {
  if (!value) return null;

  try {
    const parsed = JSON.parse(value) as {
      caseId?: unknown;
      source?: unknown;
      clips?: unknown;
    };
    if (!Array.isArray(parsed.clips)) return null;

    const cues = parsed.clips.flatMap((captionClip) => {
      if (!captionClip || typeof captionClip !== "object") return [];
      const candidate = captionClip as {
        id?: unknown;
        file?: unknown;
        captions?: unknown;
      };
      const id = typeof candidate.id === "string" ? candidate.id : "";
      const file = typeof candidate.file === "string" ? basename(candidate.file) : "";
      const clip = clips.find((item) => {
        const filename = item.media_filename ? basename(item.media_filename) : "";
        const stem = filename.replace(/\.[^.]+$/, "");
        return item.id === id || filename === file || filename === id || stem === id;
      });
      if (!clip || !Array.isArray(candidate.captions)) return [];

      return candidate.captions.flatMap((caption) => {
        if (!caption || typeof caption !== "object") return [];
        const cue = caption as {
          t_start_s?: unknown;
          t_end_s?: unknown;
          text?: unknown;
        };
        if (
          typeof cue.t_start_s !== "number"
          || typeof cue.t_end_s !== "number"
          || typeof cue.text !== "string"
          || !Number.isFinite(cue.t_start_s)
          || !Number.isFinite(cue.t_end_s)
          || cue.t_end_s <= cue.t_start_s
          || !cue.text.trim()
        ) return [];

        const clipStartS = clip.t_start / 1000;
        const clipEndS = clip.t_end / 1000;
        const clipDurationS = clipEndS - clipStartS;
        const usesAbsoluteCaseTime = cue.t_start_s >= clipStartS && cue.t_end_s <= clipEndS;
        const usesClipLocalTime = cue.t_start_s >= 0 && cue.t_end_s <= clipDurationS;
        if (!usesAbsoluteCaseTime && !usesClipLocalTime) return [];
        const offsetS = usesAbsoluteCaseTime ? 0 : clipStartS;

        return [{
          clip_id: clip.id,
          t_start: (offsetS + cue.t_start_s) * 1000,
          t_end: (offsetS + cue.t_end_s) * 1000,
          text: cue.text.trim(),
        }];
      });
    }).sort((a, b) => a.t_start - b.t_start);

    return {
      caseId: typeof parsed.caseId === "string" ? parsed.caseId : "",
      source: typeof parsed.source === "string" ? parsed.source : "not specified",
      cues,
    };
  } catch {
    return null;
  }
}

export class CaseNotFoundError extends Error {}

async function exists(path: string) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function remoteFieldMediaBase() {
  const value = process.env.ORBOX_FIELD_MEDIA_BASE?.trim();
  if (!value) return null;

  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("ORBOX_FIELD_MEDIA_BASE must be an HTTPS directory URL without credentials, query, or fragment.");
  }

  const pathname = url.pathname.replace(/\/+$/, "");
  return `${url.origin}${pathname}`;
}

export async function readCase(caseId: string): Promise<CasePack> {
  const index = await json<{ cases: string[] }>(join(casesRoot, "index.json"));
  if (!index.cases.includes(caseId)) throw new CaseNotFoundError(`Unknown case package: ${caseId}`);

  const base = join(casesRoot, caseId);
  const manifest = await json<CaseManifest>(join(base, "manifest.json"));
  const [
    meta,
    events,
    clips,
    timeline,
    watchlist,
    handoff,
    phases,
    transcriptText,
    physioText,
    familySummary,
    derivedCaptionsText,
    fallbackCaptionsText,
  ] = await Promise.all([
    json<CaseMeta>(join(base, "meta.json")),
    json<CaseEvent[]>(join(base, "derived", "events.json")),
    json<Clip[]>(join(base, "derived", "clips.json")),
    json<TimelineSentence[]>(join(base, "derived", "timeline.json")),
    json<WatchItem[]>(join(base, "derived", "watchlist.json")),
    json<{ summary: string; actions: string[] }>(join(base, "derived", "handoff.json")),
    json<Phase[]>(join(base, "derived", "phases.json")),
    manifest.sources.includes("transcript")
      ? readFile(join(base, "tracks", "transcript.jsonl"), "utf8")
      : Promise.resolve(null),
    readFile(join(base, "tracks", "physio.csv"), "utf8"),
    optionalText(join(base, "derived", "family_summary.md")),
    caseId === "sim-lap-chole"
      ? optionalText(join(base, "derived", "370124-captions-demo-clips.json"))
      : Promise.resolve(null),
    optionalText(join(base, "captions.json")),
  ]);

  const transcript = parseJsonl<TranscriptLine>(transcriptText);
  const captions = parseCaptionTrack(derivedCaptionsText, clips)
    ?? parseCaptionTrack(fallbackCaptionsText, clips);
  const mediaRoot = join(base, "media", "field");
  const remoteMediaBase = remoteFieldMediaBase();
  const fieldClips = await Promise.all(
    clips.filter((clip) => clip.media_filename).map(async (clip) => {
      const filename = basename(clip.media_filename!);
      const localAvailable = await exists(join(mediaRoot, filename));
      const localUrl = `/cases/${caseId}/media/field/${encodeURIComponent(filename)}`;
      return {
        filename,
        t_start: clip.t_start,
        t_end: clip.t_end,
        available: localAvailable || Boolean(remoteMediaBase),
        url: localAvailable || !remoteMediaBase
          ? localUrl
          : `${remoteMediaBase}/${encodeURIComponent(filename)}`,
      };
    }),
  );
  const proxyFilename = "field-proxy-720p.mp4";
  const proxyAvailable = await exists(join(base, "media", proxyFilename));
  const mediaField = proxyAvailable || fieldClips.some((clip) => clip.available);
  return {
    manifest,
    meta,
    events,
    clips,
    timeline,
    watchlist,
    handoff,
    phases,
    transcript,
    physio: parsePhysio(physioText),
    familySummary: familySummary?.trim() ?? "Not in this record.",
    captions,
    media: {
      fieldProxy: {
        available: proxyAvailable,
        url: `/cases/${caseId}/media/${proxyFilename}`,
      },
      fieldClips,
    },
    availability: {
      transcript: Boolean(transcript?.length),
      room: manifest.sources.some((source) => source.includes("room")),
      field: mediaField,
      mediaRoom: manifest.sources.includes("media-room"),
      mediaField,
    },
  };
}
