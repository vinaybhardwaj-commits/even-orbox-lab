import { filmMasks } from "./film-masks";
import { parseFullCaptions, parseFullDecls, type FullFilm } from "./film-full";
import "server-only";
import { plainCaseLabel } from "./case-label";
import { alarmLabel, alarmProse, alarmProseDeep, sentenceLabel } from "./label";
import { parseInterventions } from "./handover/interventions";
import { kindsFromProvenance } from "./pac";

export { alarmLabel };

import { access, readFile, readdir, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import type {
  AlarmSpan,
  Milestone,
  MilestoneKind,
  CaptionTrack,
  CaseEvent,
  CaseListItem,
  CaseManifest,
  CaseMeta,
  CasePack,
  NoteSeed,
  NoteSeedItem,
  Clip,
  DeviceState,
  NumericPhysioKey,
  Phase,
  PhysioSample,
  RoleData,
  VideoSpec,
  TimelineSentence,
  TranscriptLine,
  WatchItem,
} from "./case-types";

const casesRoot = join(process.cwd(), "public", "cases");
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** Server-only, absolute path outside the repo. Never sent to the client. */
export function privateCasesDir(): string | null {
  const value = process.env.ORBOX_PRIVATE_CASES_DIR?.trim();
  return value && value.startsWith("/") ? value : null;
}


async function privateCaseIds(): Promise<string[]> {
  const dir = privateCasesDir();
  if (!dir) return [];
  try {
    const names = await readdir(dir);
    const ids: string[] = [];
    for (const name of names.sort()) {
      if (!SAFE_ID.test(name)) continue;
      // stat follows symlinks, so a linked pack folder counts.
      const info = await stat(join(dir, name)).catch(() => null);
      if (info?.isDirectory() && (await exists(join(dir, name, "manifest.json")))) ids.push(name);
    }
    return ids;
  } catch {
    return [];
  }
}

async function resolveCase(caseId: string): Promise<{ base: string; isPrivate: boolean }> {
  const index = await json<{ cases: string[] }>(join(casesRoot, "index.json"));
  if (index.cases.includes(caseId)) return { base: join(casesRoot, caseId), isPrivate: false };
  const dir = privateCasesDir();
  if (dir && SAFE_ID.test(caseId) && (await privateCaseIds()).includes(caseId)) {
    return { base: join(dir, caseId), isPrivate: true };
  }
  throw new CaseNotFoundError(`Unknown case package: ${caseId}`);
}

/** Absolute base folder of a private case, or null. Used by the media route. */
export async function privateCaseBase(caseId: string): Promise<string | null> {
  const dir = privateCasesDir();
  if (!dir || !SAFE_ID.test(caseId)) return null;
  // Same precedence as resolveCase: a public pack shadows a private folder of the same name.
  const index = await json<{ cases: string[] }>(join(casesRoot, "index.json"));
  if (index.cases.includes(caseId)) return null;
  return (await privateCaseIds()).includes(caseId) ? join(dir, caseId) : null;
}

export function resolveVideo(manifest: CaseManifest, clips: Clip[]): VideoSpec {
  const declared = manifest.video;
  if (declared && (declared.kind === "none" || declared.kind === "lap" || declared.kind === "open")) {
    const masks = filmMasks((declared as { masks?: unknown }).masks, manifest.case_id);
    return { kind: declared.kind, label: declared.label ?? "", camera: declared.camera ?? "", ...(masks.length ? { masks } : {}) };
  }
  return clips.some((clip) => clip.media_filename)
    ? { kind: "lap", label: "Laparoscope", camera: "" }
    : { kind: "none", label: "No surgical video", camera: "" };
}

/** Private packs in manifest order: by the pack's clock start, then by id. A pack with an unreadable start goes last. */
export async function privateCasesInOrder(ids: string[], dir: string): Promise<string[]> {
  const starts = await Promise.all(ids.map(async (id) => {
    const manifest = await json<CaseManifest>(join(dir, id, "manifest.json")).catch(() => null);
    const t = Date.parse(manifest?.clock?.t0 ?? "");
    return { id, t: Number.isFinite(t) ? t : Number.POSITIVE_INFINITY };
  }));
  return starts.sort((a, b) => (a.t === b.t ? a.id.localeCompare(b.id) : a.t - b.t)).map((item) => item.id);
}

export async function listCases(): Promise<CaseListItem[]> {
  const index = await json<{ cases: string[] }>(join(casesRoot, "index.json"));
  const dir = privateCasesDir();
  const privateIds = dir ? await privateCasesInOrder((await privateCaseIds()).filter((id) => !index.cases.includes(id)), dir) : [];
  const entries = [
    ...index.cases.map((id) => ({ id, base: join(casesRoot, id), isPrivate: false })),
    ...privateIds.map((id) => ({ id, base: join(dir!, id), isPrivate: true })),
  ];
  return Promise.all(entries.map(async ({ id, base, isPrivate }) => {
    const manifest = await json<CaseManifest>(join(base, "manifest.json"));
    const meta = await json<CaseMeta>(join(base, "meta.json"));
    const clips = await json<Clip[]>(join(base, "derived", "clips.json")).catch(() => [] as Clip[]);
    return { id, label: plainCaseLabel(meta.case_label?.trim() || manifest.procedure), kind: resolveVideo(manifest, clips).kind, private: isPrivate };
  }));
}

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

const PHYSIO_NUMERIC: Record<string, Exclude<NumericPhysioKey, "t">> = {
  hr: "hr",
  abp_sys: "sys",
  sys: "sys",
  abp_map: "abp_map",
  abp_dia: "dia",
  dia: "dia",
  spo2: "spo2",
  etco2: "etco2",
  temp: "temp",
  nibp_sys: "nibp_sys",
  nibp_dia: "nibp_dia",
  nibp_map: "nibp_map",
  rr: "rr",
  pulse: "pulse",
  pi: "pi",
  fico2: "fico2",
  n2o_et: "n2o_et",
  ppeak: "ppeak",
  pplat: "pplat",
  pmean: "pmean",
  peep: "peep",
  vt_insp: "vt_insp",
  vt_exp: "vt_exp",
  mv: "mv",
  compl: "compl",
  resist: "resist",
  fio2: "fio2",
  vent_rate: "vent_rate",
};
const PHYSIO_TEXT: Record<string, "vent_mode" | "vent_state" | "ie"> = { vent_mode: "vent_mode", vent_state: "vent_state", ie: "ie" };

/** A cell as a number: an empty or blank cell and anything that is not a finite number is null, never 0. */
export function cellNumber(cell: string | undefined): number | null {
  const text = cell?.trim() ?? "";
  if (text === "") return null;
  const number = Number(text);
  return Number.isFinite(number) ? number : null;
}

/** Parse by header name. An empty field is null, never 0. A row with no time is dropped. */
export function parsePhysio(value: string): PhysioSample[] {
  const [header, ...lines] = value.trim().split("\n");
  if (!header) return [];
  const names = header.split(",").map((name) => name.trim().toLowerCase());
  const tIndex = names.indexOf("t_rel_ms") >= 0 ? names.indexOf("t_rel_ms") : names.indexOf("t");
  if (tIndex < 0) return [];
  const rows: PhysioSample[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const cells = line.replace(/\r$/, "").split(",");
    const t = cellNumber(cells[tIndex]);
    if (t === null) continue;
    const sample: PhysioSample = {
      t,
      hr: null, sys: null, dia: null, abp_map: null, spo2: null, etco2: null, temp: null,
      nibp_sys: null, nibp_dia: null, nibp_map: null, rr: null,
      pulse: null, pi: null, fico2: null, n2o_et: null,
      vent_mode: null, vent_state: null, ppeak: null, pplat: null, pmean: null, peep: null,
      vt_insp: null, vt_exp: null, mv: null, ie: null, compl: null, resist: null, fio2: null, vent_rate: null,
    };
    names.forEach((name, index) => {
      if (index === tIndex) return;
      const numeric = PHYSIO_NUMERIC[name];
      const text = PHYSIO_TEXT[name];
      if (numeric) sample[numeric] = cellNumber(cells[index]);
      else if (text) sample[text] = cells[index]?.trim() || null;
    });
    rows.push(sample);
  }
  return rows.sort((a, b) => a.t - b.t);
}

const PRIORITIES = new Set(["high", "medium", "low", "none"]);

type DeviceRow = { t_rel_ms?: unknown; event?: unknown; alarm_key?: unknown; kind?: unknown; label?: unknown; priority?: unknown; device?: unknown; from?: unknown; to?: unknown };

function deviceRows(value: string | null): DeviceRow[] {
  return (value ?? "")
    .split("\n")
    .filter((line) => line.trim())
    .flatMap((line) => {
      try {
        const row = JSON.parse(line) as DeviceRow | null;
        return row && typeof row === "object" ? [row] : [];
      } catch {
        return [];
      }
    })
    .filter((row) => typeof row.t_rel_ms === "number" && Number.isFinite(row.t_rel_ms))
    .sort((a, b) => Number(a.t_rel_ms) - Number(b.t_rel_ms));
}

/**
 * Pair "<word> onset: X" with "<word> end: X" of the same alarm_key, in order (first onset with first end).
 * An end with no onset starts at the first row of the file; an onset with no end runs to the last row and is
 * marked still_active. A line that is not valid JSON is skipped. `word` is "alarm" for alarms and "inop" for
 * technical records (kind inop); each reader ignores the other's rows.
 */
function pairSpans(value: string | null, word: "alarm" | "inop", idPrefix: string): AlarmSpan[] {
  const rows = deviceRows(value).filter((row) => typeof row.event === "string");
  if (!rows.length) return [];
  const first = Number(rows[0].t_rel_ms);
  const last = Number(rows[rows.length - 1].t_rel_ms);
  const open = new Map<string, AlarmSpan[]>();
  const spans: AlarmSpan[] = [];
  const onsetRe = new RegExp(`^${word} onset:\\s*(.+)$`, "i");
  const endRe = new RegExp(`^${word} end:\\s*(.+)$`, "i");
  for (const row of rows) {
    const text = String(row.event);
    const onset = onsetRe.exec(text);
    const end = endRe.exec(text);
    const name = (onset ?? end)?.[1].trim();
    if (!name) continue;
    const key = typeof row.alarm_key === "string" && row.alarm_key ? row.alarm_key : name;
    const t = Number(row.t_rel_ms);
    const priority = typeof row.priority === "string" && PRIORITIES.has(row.priority) ? (row.priority as AlarmSpan["priority"]) : undefined;
    const shown = alarmLabel(typeof row.label === "string" && row.label.trim() ? row.label.trim() : name, word === "alarm" ? "alarm" : "");
    const label = shown.label;
    const extra = { ...(priority ? { priority } : {}), ...(shown.code ? { code: shown.code } : {}) };
    if (onset) {
      const span: AlarmSpan = { id: "", t_start: t, t_end: last, label, still_active: true, ...extra };
      open.set(key, [...(open.get(key) ?? []), span]);
      spans.push(span);
    } else {
      const span = open.get(key)?.shift();
      if (span) { span.t_end = Math.max(span.t_start, t); span.still_active = false; }
      else spans.push({ id: "", t_start: first, t_end: t, label, ...extra });
    }
  }
  spans.sort((a, b) => a.t_start - b.t_start || a.t_end - b.t_end);
  spans.forEach((span, index) => { span.id = `${idPrefix}-${index + 1}`; });
  return spans;
}

export function parseAlarms(value: string | null): AlarmSpan[] {
  return pairSpans(value, "alarm", "alarm");
}

/** Technical alarms (lead off, sensor off): rows "inop onset: X" / "inop end: X". */
export function parseInops(value: string | null): AlarmSpan[] {
  return pairSpans(value, "inop", "inop");
}

const STATE_WORDS: Record<string, string> = { IN_USE: "in use", STREAMING_IDLE: "idle", OFF: "off", ON: "on" };

/** State rows {kind:"state", device, to}: "Monitor in use", "Ventilator idle", "Monitor off". Other rows are skipped. */
export function parseDeviceStates(value: string | null): DeviceState[] {
  const states: DeviceState[] = [];
  for (const row of deviceRows(value)) {
    if (row.kind !== "state" || typeof row.to !== "string" || !row.to) continue;
    const device = typeof row.device === "string" ? row.device : "";
    const noun = /monitor/i.test(device) ? "Monitor" : /vent/i.test(device) ? "Ventilator" : device.replace(/^ot\d+-/i, "") || "Device";
    const word = STATE_WORDS[row.to] ?? row.to.toLowerCase().replace(/_/g, " ");
    states.push({ id: `state-${states.length + 1}`, t: Number(row.t_rel_ms), device, label: `${noun} ${word}` });
  }
  return states;
}

const MILESTONE_LABELS: Record<MilestoneKind, string> = {
  patient_on_table: "Patient on the table.",
  draped: "Draped.",
  table_empty: "Table empty.",
};

/** derived/milestones.json {"items":[{kind,t_rel_ms,label}]}. Missing or malformed is none; a bad item is skipped. */
export function parseMilestones(value: string | null): Milestone[] {
  if (!value) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { return []; }
  const items = (parsed as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];
  return items
    .flatMap<Milestone>((item) => {
      const row = item as { kind?: unknown; t_rel_ms?: unknown; label?: unknown } | null;
      const kind = row?.kind;
      if (kind !== "patient_on_table" && kind !== "draped" && kind !== "table_empty") return [];
      if (typeof row?.t_rel_ms !== "number" || !Number.isFinite(row.t_rel_ms) || row.t_rel_ms < 0) return [];
      const label = typeof row.label === "string" && row.label.trim() ? row.label.trim() : MILESTONE_LABELS[kind];
      return [{ id: "", kind, t_rel_ms: row.t_rel_ms, label }];
    })
    .sort((a, b) => a.t_rel_ms - b.t_rel_ms)
    .map((item, index) => ({ ...item, id: `milestone-${index + 1}` }));
}

function parseCaptionTrack(value: string | null, clips: Clip[]): CaptionTrack | null {
  if (!value) return null;

  try {
    const parsed = JSON.parse(value) as {
      caseId?: unknown;
      source?: unknown;
      model?: unknown;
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
      model: typeof parsed.model === "string" && parsed.model.trim() ? parsed.model.trim() : null,
      cues,
    };
  } catch {
    return null;
  }
}

async function derivedCaptionsFile(base: string): Promise<string | null> {
  try {
    const names = await readdir(join(base, "derived"));
    const name = names.sort().find((item) => /-captions-demo-clips\.json$/.test(item));
    return name ? await readFile(join(base, "derived", name), "utf8") : null;
  } catch {
    return null;
  }
}

function parseRole(value: string | null): RoleData | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as RoleData) : null;
  } catch {
    return null;
  }
}

const SEED_SOURCES = new Set(["ot_note", "heard", "film", "monitor", "none"]);

/** A missing, unparsable or wrongly shaped file is no seed. Single bad items are dropped. */
export function parseNoteSeed(value: string | null, check?: { lineIds: Set<string>; durationMs: number }): NoteSeed | null {
  if (!value) return null;
  try {
    const parsed = JSON.parse(value) as { sheet?: unknown; items?: unknown };
    if (!parsed || typeof parsed.sheet !== "string" || !parsed.sheet || !Array.isArray(parsed.items)) return null;
    const items = parsed.items.flatMap((raw): NoteSeedItem[] => {
      if (!raw || typeof raw !== "object") return [];
      const item = raw as Record<string, unknown>;
      if (typeof item.slot !== "string" || !item.slot) return [];
      if (typeof item.text !== "string" || !item.text.trim()) return [];
      if (typeof item.source !== "string" || !SEED_SOURCES.has(item.source)) return [];
      const t = item.t_rel_ms;
      if (!(t === null || (typeof t === "number" && Number.isFinite(t)))) return [];
      // "Heard" only where a transcript line is cited; without one the item carries no mark.
      const cite = typeof item.cite === "string" && item.cite.trim() ? item.cite.trim() : undefined;
      const source = (item.source === "heard" && !cite ? "none" : item.source) as NoteSeedItem["source"];
      // With the case in hand, a Heard item must cite a line the case holds, at a time inside the case.
      if (check && source === "heard" && (!cite || !check.lineIds.has(cite) || t === null || t < 0 || t > check.durationMs)) return [];
      return [{
        slot: item.slot,
        text: item.text.trim(),
        source,
        t_rel_ms: t,
        ...(cite && source === "heard" ? { cite } : {}),
        ...(typeof item.value === "string" && item.value.trim() ? { value: item.value.trim() } : {}),
      }];
    });
    return { sheet: parsed.sheet, items };
  } catch {
    return null;
  }
}

/** Manifest and seed of one case, for the note-agent API. Null when the case is unknown. */
export async function readNoteContext(caseId: string): Promise<{ manifest: CaseManifest; seed: NoteSeed | null } | null> {
  try {
    const { base } = await resolveCase(caseId);
    const manifest = await json<CaseManifest>(join(base, "manifest.json"));
    const lineIds = new Set((parseJsonl<TranscriptLine>(await optionalText(join(base, "tracks", "transcript.jsonl")).catch(() => null)) ?? []).map((line) => line.id));
    const seed = parseNoteSeed(await optionalText(join(base, "derived", "note_seed.json")).catch(() => null), { lineIds, durationMs: manifest.clock.duration_ms });
    return { manifest, seed };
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
  const { base, isPrivate } = await resolveCase(caseId);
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
    roleText,
    devicesText,
    milestonesText,
    noteSeedText,
    interventionsText,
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
    optionalText(join(base, "tracks", "physio.csv")).then((text) => text ?? ""),
    optionalText(join(base, "derived", "family_summary.md")),
    derivedCaptionsFile(base),
    optionalText(join(base, "captions.json")),
    optionalText(join(base, "derived", "role.json")),
    optionalText(join(base, "tracks", "devices.jsonl")),
    optionalText(join(base, "derived", "milestones.json")),
    optionalText(join(base, "derived", "note_seed.json")).catch(() => null),
    optionalText(join(base, "derived", "interventions.json")).catch(() => null),
  ]);

  const transcript = parseJsonl<TranscriptLine>(transcriptText);
  const clipCaptions = parseCaptionTrack(derivedCaptionsText, clips)
    ?? parseCaptionTrack(fallbackCaptionsText, clips);
  const mediaRoot = join(base, "media", "field");
  const remoteMediaBase = remoteFieldMediaBase();
  const fieldClips = await Promise.all(
    clips.filter((clip) => clip.media_filename).map(async (clip) => {
      const filename = basename(clip.media_filename!);
      const localAvailable = await exists(join(mediaRoot, filename));
      const localUrl = isPrivate
        ? `/api/cases/${encodeURIComponent(caseId)}/media/field/${encodeURIComponent(filename)}`
        : `/cases/${caseId}/media/field/${encodeURIComponent(filename)}`;
      return {
        filename,
        t_start: clip.t_start,
        t_end: clip.t_end,
        available: localAvailable || (Boolean(remoteMediaBase) && !isPrivate),
        url: localAvailable || !remoteMediaBase || isPrivate
          ? localUrl
          : `${remoteMediaBase}/${encodeURIComponent(filename)}`,
      };
    }),
  );
  const fieldFull: FullFilm[] = await Promise.all(parseFullDecls(manifest.film).map(async (decl) => {
    const available = await exists(join(base, decl.media));
    const rest = decl.media.slice("media/".length).split("/").map(encodeURIComponent).join("/");
    return {
      media: decl.media,
      ...(decl.camera ? { camera: decl.camera } : {}),
      available,
      url: isPrivate ? `/api/cases/${encodeURIComponent(caseId)}/media/${rest}` : `/cases/${caseId}/media/${rest}`,
      t_start: decl.t_start_ms,
      t_end: decl.t_start_ms + decl.duration_ms,
    };
  }));
  // Full-film cues (captions.json `full`): from the derived file, else the pack's own; clip cues stay as they are.
  const fullCues = [derivedCaptionsText, fallbackCaptionsText].map((text) => { try { return text ? parseFullCaptions(JSON.parse(text), fieldFull) : []; } catch { return []; } }).find((cues) => cues.length) ?? [];
  const captions = fullCues.length
    ? { ...(clipCaptions ?? { caseId: manifest.case_id, source: "not specified", model: null, cues: [] }), full: fullCues }
    : clipCaptions;
  const proxyFilename = "field-proxy-720p.mp4";
  const proxyAvailable = await exists(join(base, "media", proxyFilename));
  const mediaField = proxyAvailable || fieldClips.some((clip) => clip.available) || fieldFull.some((film) => film.available);
  // The raw export of the hospital record (identifiers, phone and birth-date fields) never goes to the browser.
  const { raw: _raw, ...recordWithoutRaw } = meta.record ?? {};
  void _raw;
  // How each PAC field was made (from the hospital record, or made for the pack): PROVENANCE.json, read here and never shown.
  const recordKinds = meta.record?.pac ? kindsFromProvenance(await optionalText(join(base, "PROVENANCE.json")).then((text) => (text ? JSON.parse(text) : null)).catch(() => null)) : null;
  return {
    manifest,
    meta: meta.record ? { ...meta, record: recordWithoutRaw, ...(recordKinds ? { record_kinds: recordKinds } : {}) } : meta,
    events: events.map((event) => ({ ...event, label: alarmProse(sentenceLabel(event.label)), note: alarmProse(event.note) })),
    clips: clips.map((clip) => ({ ...clip, title: alarmProse(clip.title), note: alarmProse(clip.note) })),
    timeline,
    watchlist,
    handoff,
    phases,
    transcript,
    physio: parsePhysio(physioText),
    alarms: parseAlarms(devicesText),
    inops: parseInops(devicesText),
    deviceStates: parseDeviceStates(devicesText),
    milestones: parseMilestones(milestonesText),
    interventions: parseInterventions(interventionsText, manifest.clock.t0),
    hasWaves: await exists(join(base, "tracks", "waves", "index.json")),
    noteSeed: parseNoteSeed(noteSeedText, { lineIds: new Set((transcript ?? []).map((line) => line.id)), durationMs: manifest.clock.duration_ms }),
    familySummary: familySummary?.trim() ?? "Not in this record.",
    captions,
    role: alarmProseDeep(parseRole(roleText)),
    video: resolveVideo(manifest, clips),
    media: {
      fieldProxy: {
        available: proxyAvailable,
        url: isPrivate
          ? `/api/cases/${encodeURIComponent(caseId)}/media/${proxyFilename}`
          : `/cases/${caseId}/media/${proxyFilename}`,
      },
      fieldClips,
      fieldFull,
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
