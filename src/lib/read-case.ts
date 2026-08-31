import "server-only";

import { readFile } from "node:fs/promises";
import { join } from "node:path";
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
  const lines = value.trim().split("\n").slice(1);
  const stride = Math.max(1, Math.floor(lines.length / 480));
  return lines.filter((_, index) => index % stride === 0).map((line) => {
    const [t, hr, sys, dia, spo2, etco2, temp] = line.split(",").map(Number);
    return { t, hr, sys, dia, spo2, etco2, temp };
  });
}

export class CaseNotFoundError extends Error {}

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
    familySummary: familySummary?.trim() ?? "Not in this film.",
    availability: {
      transcript: Boolean(transcript?.length),
      room: manifest.sources.some((source) => source.includes("room")),
      field: manifest.sources.some((source) => source.includes("field")),
      mediaRoom: manifest.sources.includes("media-room"),
      mediaField: manifest.sources.includes("media-field"),
    },
  };
}
