import "server-only";

import { access, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type {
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
  ]);

  const transcript = parseJsonl<TranscriptLine>(transcriptText);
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
