import type {
  CaseEvent,
  CaseManifest,
  CaseMeta,
  CasePack,
  Clip,
  Phase,
  TimelineSentence,
  TranscriptLine,
  WatchItem,
} from "./case-types";

async function required<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Case package is incomplete: ${url}`);
  return response.json() as Promise<T>;
}

async function optionalText(url: string): Promise<string | null> {
  const response = await fetch(url);
  return response.ok ? response.text() : null;
}

async function requiredText(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Case package is incomplete: ${url}`);
  return response.text();
}

function parseJsonl<T>(value: string | null): T[] | null {
  if (!value) return null;
  return value
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as T);
}

function parsePhysio(value: string) {
  const lines = value.trim().split("\n").slice(1);
  const stride = Math.max(1, Math.floor(lines.length / 480));
  return lines.filter((_, index) => index % stride === 0).map((line) => {
    const [t, hr, sys, dia, spo2, etco2, temp] = line.split(",").map(Number);
    return { t, hr, sys, dia, spo2, etco2, temp };
  });
}

export async function loadCase(caseId: string): Promise<CasePack> {
  const base = `/cases/${caseId}`;
  const manifest = await required<CaseManifest>(`${base}/manifest.json`);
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
    required<CaseMeta>(`${base}/meta.json`),
    required<CaseEvent[]>(`${base}/derived/events.json`),
    required<Clip[]>(`${base}/derived/clips.json`),
    required<TimelineSentence[]>(`${base}/derived/timeline.json`),
    required<WatchItem[]>(`${base}/derived/watchlist.json`),
    required<{ summary: string; actions: string[] }>(`${base}/derived/handoff.json`),
    required<Phase[]>(`${base}/derived/phases.json`),
    manifest.sources.includes("transcript")
      ? requiredText(`${base}/tracks/transcript.jsonl`)
      : Promise.resolve(null),
    requiredText(`${base}/tracks/physio.csv`),
    optionalText(`${base}/derived/family_summary.md`),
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
