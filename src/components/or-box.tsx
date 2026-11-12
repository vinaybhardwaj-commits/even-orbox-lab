"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import {
  Activity,
  ArrowRight,
  Check,
  CircleAlert,
  MessageSquareText,
  Mic2,
  Pause,
  Keyboard,
  Pin,
  Play,
  Search,
  ScanLine,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import NoteAgent from "@/components/note-agent";
import { isMilestoneEcho, lastValueWindow, patientWindowMs, roomClock } from "@/lib/milestones";
import type {
  AlarmSpan,
  AssistantAnswer,
  CaseListItem,
  CasePack,
  Citation,
  Clip,
  NumericPhysioKey,
  PhysioSample,
  Role,
} from "@/lib/case-types";
import { extractiveAnswer, GENERIC_QUESTIONS } from "@/lib/assistant";
import { loadCase } from "@/lib/load-case";
import { recordFacts, saidBloodLoss } from "@/lib/note-agent/extras";
import { SourceMark } from "@/components/note-source-mark";
import { scrubWatch } from "@/lib/watch";
import { bandWords, medianWords, eblWords, headerAsa, recordDrain, recordEbl, riskFor, savedEbl, type RiskContext, type SavedNote } from "@/lib/risk";
import { resolveNoteSheet } from "@/lib/note-agent";
import { screeningWords, wandererFor } from "@/lib/wanderer";
import type { NoteSeedSource, VideoSpec } from "@/lib/case-types";
import { englishText, hasEnglish, hasKinds, isClinical, kindWord, nowLine, speakerLabel, topicLabel } from "@/lib/transcript";
import { WaveStrip } from "@/components/wave-strip";
import { latestArterial, latestVital, tracePath, VENT_KEYS } from "@/lib/physio";
import { clusterAlarms, differingPulse, hasVentilator, isAlarmEcho, lastRecorded, modeAt, modeRuns, topPriority, ventAtEnd, type AlarmCluster } from "@/lib/vent";

const KIND_TAG = { none: "No video", lap: "Lap", open: "Open field" } as const;
const ROLES: Role[] = ["Surgeon", "PACU", "Night"];

function timecode(ms: number, compact = false) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return compact
    ? `T+${h ? `${h}:` : ""}${String(m).padStart(h ? 2 : 1, "0")}:${String(s).padStart(2, "0")}`
    : `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** The clock of the case (manifest t0): every time on screen is read on the room clock, the elapsed time only beside it. */
const ClockContext = createContext<string | null>(null);

/** Room-clock time with seconds (HH:MM:SS); the elapsed time when the pack has no readable clock. */
function stampAt(t0: string | null | undefined, ms: number) {
  return (t0 ? roomClock({ manifest: { clock: { t0 } } } as Pick<CasePack, "manifest">, ms, true) : null) ?? timecode(ms, true);
}
function useStamp() {
  const t0 = useContext(ClockContext);
  return useCallback((ms: number) => stampAt(t0, ms), [t0]);
}

function TopBar({
  cases,
  caseId,
  role,
  onCase,
  onRole,
}: {
  cases: CaseListItem[];
  caseId: string;
  role: Role;
  onCase: (id: string) => void;
  onRole: (role: Role) => void;
}) {
  return (
    <header className="sticky top-0 z-50 border-b border-zinc-800 bg-[#101214] text-zinc-100">
      <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-2 px-3 py-2 sm:h-14 sm:flex-nowrap sm:gap-3 sm:py-0 md:px-6">
        <div className="mr-auto flex shrink-0 items-center gap-2">
          <div className="grid size-7 place-items-center rounded-sm border border-zinc-700 bg-zinc-900 font-mono text-[10px] font-bold text-emerald-300">OR</div>
          <span className="hidden text-xs font-semibold tracking-[0.16em] text-zinc-300 sm:block">EVEN / BOX</span>
        </div>
        <label className="sr-only" htmlFor="case-select">Case</label>
        <select id="case-select" title={cases.find((item) => item.id === caseId)?.label} value={caseId} onChange={(event) => onCase(event.target.value)} className="h-11 min-w-0 flex-1 rounded-sm border border-zinc-700 bg-zinc-900 px-2 text-sm font-medium text-zinc-100 outline-none focus:border-zinc-500 sm:h-8 sm:max-w-[44rem] sm:flex-none sm:text-xs">
          {cases.map((item) => <option key={item.id} value={item.id}>{item.label} · {KIND_TAG[item.kind]}</option>)}
        </select>
        <div className="flex w-full gap-0.5 rounded-sm border border-zinc-700 bg-zinc-900 p-0.5 sm:w-auto sm:gap-0" aria-label="Role switcher">
          {ROLES.map((item) => (
            <button key={item} onClick={() => onRole(item)} aria-pressed={role === item} className={`min-h-11 flex-1 rounded-[2px] px-2.5 text-xs font-semibold transition sm:min-h-0 sm:flex-none sm:py-1.5 sm:text-[11px] ${role === item ? "bg-zinc-100 text-zinc-950" : "text-zinc-400 hover:text-white active:text-white"}`}>
              {item}
            </button>
          ))}
        </div>
      </div>
    </header>
  );
}

function LoadingSurface() {
  return (
    <div className="grid min-h-[80vh] place-items-center bg-[#e8e9e7]">
      <div className="flex items-center gap-3 font-mono text-xs uppercase tracking-widest text-zinc-500">
        <Activity className="size-4 animate-pulse" /> Loading case package
      </div>
    </div>
  );
}

/** Last NIBP cuff reading at or before t within 20 minutes; shown with its age, never stored. */
function lastNibp(physio: PhysioSample[], t: number) {
  for (let i = physio.length - 1; i >= 0; i -= 1) {
    const sample = physio[i];
    if (sample.t > t) continue;
    if (t - sample.t > 20 * 60000) return null;
    if (sample.nibp_sys !== null && sample.nibp_dia !== null) return { sample, ageMs: t - sample.t };
  }
  return null;
}

function hasArterial(physio: PhysioSample[]) {
  return physio.some((sample) => sample.sys !== null || sample.dia !== null);
}

function windowSamples(physio: PhysioSample[], from: number, to: number) {
  const first = physio.findIndex((sample) => sample.t >= from);
  if (first < 0) return physio.slice(-1);
  let end = first;
  while (end < physio.length && physio[end].t <= to) end += 1;
  return physio.slice(Math.max(0, first - 1), Math.min(physio.length, end + 1));
}

/** Typical spacing of the first monitor rows, 0 when there are too few. */
function sampleSpacing(physio: PhysioSample[]) {
  const gaps: number[] = [];
  for (let i = 1; i < Math.min(physio.length, 201); i += 1) {
    const gap = physio[i].t - physio[i - 1].t;
    if (gap > 0) gaps.push(gap);
  }
  gaps.sort((a, b) => a - b);
  return gaps.length ? gaps[gaps.length >> 1] : 0;
}

function traceWindow(pack: CasePack, playhead: number) {
  const duration = pack.manifest.clock.duration_ms;
  const clip = pack.media.fieldClips.find((item) => item.available && playhead >= item.t_start && playhead < item.t_end);
  // A pack with no film and slow monitor rows (10 s) shows at least 60 samples, so cuff readings come into view.
  const slow = pack.video.kind === "none" ? 60 * sampleSpacing(pack.physio) : 0;
  const span = Math.min(duration, Math.max(180000, slow, clip ? clip.t_end - clip.t_start : 0));
  let from = playhead - span / 2;
  let to = playhead + span / 2;
  if (from < 0) { to -= from; from = 0; }
  if (to > duration) { from = Math.max(0, from - (to - duration)); to = duration; }
  return { from, to };
}

/** [min, max] of the values with 12% padding each side and at least `minSpan` wide. A pack with no values gets [0, minSpan]. */
function valueRange(values: (number | null)[], minSpan: number): [number, number] {
  const data = values.filter((value): value is number => value !== null && Number.isFinite(value));
  if (!data.length) return [0, minSpan];
  const lo = Math.min(...data);
  const hi = Math.max(...data);
  const pad = Math.max((hi - lo) * 0.12, 0);
  const centre = (lo + hi) / 2;
  const half = Math.max((hi - lo) / 2 + pad, minSpan / 2);
  return [centre - half, centre + half];
}

function Trace({
  pack,
  playhead,
  onSeek,
  tall = false,
}: {
  pack: CasePack;
  playhead: number;
  onSeek: (ms: number) => void;
  tall?: boolean;
}) {
  const stamp = useStamp();
  const width = 900;
  const height = 132;
  const { from, to } = traceWindow(pack, playhead);
  const span = Math.max(1, to - from);
  const samples = windowSamples(pack.physio, from, to);
  const arterial = hasArterial(pack.physio);
  const hasEtco2 = pack.physio.some((sample) => sample.etco2 !== null);
  const hasFico2 = pack.physio.some((sample) => sample.fico2 != null);
  const hasGas = hasEtco2 || hasFico2;
  const x = (t: number) => ((t - from) / span) * width;
  // Rows share the height: pressure, SpO2, HR and, when the pack has values, EtCO2.
  const hasRr = pack.physio.some((sample) => sample.rr !== null);
  const rowCount = 3 + (hasGas ? 1 : 0) + (hasRr ? 1 : 0);
  const etco2Row = hasGas ? 3 : -1;
  const rrRow = hasRr ? (hasGas ? 4 : 3) : -1;
  const rowHeight = (height - 18) / rowCount;
  const band = (row: number) => ({ y: 4 + row * rowHeight + 2, h: rowHeight - 4 });
  // Each trace is scaled to the range of its own data over the whole case, with padding. Never clamped.
  const ranges = useMemo(() => ({
    bp: valueRange(pack.physio.flatMap((sample) => [sample.sys, sample.dia, sample.nibp_sys, sample.nibp_dia]), 40),
    spo2: valueRange(pack.physio.map((sample) => sample.spo2), 6),
    hr: valueRange(pack.physio.map((sample) => sample.hr), 20),
    // FiCO2 shares the row, so its range is part of the row's scale.
    etco2: valueRange(pack.physio.flatMap((sample) => [sample.etco2, sample.fico2]), 10),
    rr: valueRange(pack.physio.map((sample) => sample.rr), 8),
  }), [pack.physio]);
  const yOf = (value: number, [min, max]: [number, number], row: number) => {
    const { y, h } = band(row);
    return y + h - ((value - min) / (max - min)) * h;
  };
  // The pen lifts across a local gap (see tracePath); isolated samples are dots.
  const points = (key: Exclude<NumericPhysioKey, "t">, range: [number, number], row: number) =>
    tracePath(samples, key, (t, value) => [x(t), yOf(value, range, row)]);
  // An alarm shades the trace it names, over the time it was active.
  const alarmRow = (label: string) => {
    if (/etco2|co2/i.test(label)) return etco2Row;
    if (/\b(rr|resp\w*|ventilat\w*|apnea|apnoea)\b/i.test(label)) return rrRow;
    if (/spo2|sp02|oxygen|desat/i.test(label)) return 1;
    if (/\b(hr|heart|pulse|rate)\b|brady|tachy/i.test(label)) return 2;
    if (/nibp|abp|\bbp\b|pressure|\bmap\b|hypoten|hyperten/i.test(label)) return 0;
    return -1;
  };
  const alarmBands = pack.alarms.flatMap((alarm) => {
    const row = alarmRow(alarm.label);
    if (row < 0 || alarm.t_end < from || alarm.t_start > to) return [];
    const x0 = Math.max(0, x(alarm.t_start));
    const x1 = Math.min(width, x(alarm.t_end));
    return [{ id: alarm.id, row, x0, w: Math.max(2, x1 - x0) }];
  });
  const nibp = samples.filter((sample) => sample.nibp_sys !== null && sample.nibp_dia !== null);
  const cursorX = x(playhead);
  return (
    <div className="relative overflow-hidden border-y border-zinc-800 bg-[#090b0c]">
      <svg viewBox={`0 0 ${width} ${height}`} className={`block w-full ${tall ? "h-48 sm:h-56" : "h-32"}`} preserveAspectRatio="none" onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        onSeek(from + ((event.clientX - rect.left) / rect.width) * span);
      }}>
        <defs><pattern id="grid" width="45" height="22" patternUnits="userSpaceOnUse"><path d="M45 0H0V22" fill="none" stroke="#22272a" strokeWidth="0.7" /></pattern></defs>
        <rect width={width} height={height} fill="url(#grid)" />
        {alarmBands.map((item) => <rect key={item.id} data-alarm-band={item.id} x={item.x0} y={band(item.row).y} width={item.w} height={band(item.row).h} fill={["#ef6262", "#66d9ef", "#68d391", "#fcd34d", "#c4b5fd"][item.row]} fillOpacity=".22" />)}
        {arterial && <path d={points("sys", ranges.bp, 0)} fill="none" strokeLinecap="round" stroke="#ef6262" strokeWidth="1.7" vectorEffect="non-scaling-stroke" />}
        {arterial && <path d={points("dia", ranges.bp, 0)} fill="none" strokeLinecap="round" stroke="#ef6262" strokeWidth="1" strokeOpacity=".55" vectorEffect="non-scaling-stroke" />}
        {nibp.map((sample) => (
          <g key={sample.t} stroke="#fca5a5" strokeLinecap="round" vectorEffect="non-scaling-stroke">
            <line x1={x(sample.t)} x2={x(sample.t)} y1={yOf(sample.nibp_sys!, ranges.bp, 0)} y2={yOf(sample.nibp_dia!, ranges.bp, 0)} strokeWidth="2" vectorEffect="non-scaling-stroke" />
            <line x1={x(sample.t)} x2={x(sample.t)} y1={yOf(sample.nibp_sys!, ranges.bp, 0)} y2={yOf(sample.nibp_sys!, ranges.bp, 0)} strokeWidth="6" vectorEffect="non-scaling-stroke" />
            <line x1={x(sample.t)} x2={x(sample.t)} y1={yOf(sample.nibp_dia!, ranges.bp, 0)} y2={yOf(sample.nibp_dia!, ranges.bp, 0)} strokeWidth="6" vectorEffect="non-scaling-stroke" />
          </g>
        ))}
        <path d={points("spo2", ranges.spo2, 1)} fill="none" strokeLinecap="round" stroke="#66d9ef" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
        <path d={points("hr", ranges.hr, 2)} fill="none" strokeLinecap="round" stroke="#68d391" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
        {hasEtco2 && <path d={points("etco2", ranges.etco2, etco2Row)} data-trace="etco2" fill="none" strokeLinecap="round" stroke="#fcd34d" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />}
        {hasFico2 && <path d={points("fico2", ranges.etco2, etco2Row)} data-trace="fico2" fill="none" strokeLinecap="round" stroke="#fb923c" strokeDasharray="3 2" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />}
        {hasRr && <path d={points("rr", ranges.rr, rrRow)} data-trace="rr" fill="none" strokeLinecap="round" stroke="#c4b5fd" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />}
        <line x1={cursorX} x2={cursorX} y1="0" y2={height} stroke="#f4f4f5" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      </svg>
      {[[arterial ? "ABP" : "NIBP", "text-red-400"], ["SpO₂", "text-cyan-300"], ["HR", "text-emerald-300"], ...(hasGas ? [[hasEtco2 && hasFico2 ? "EtCO₂ · FiCO₂" : hasEtco2 ? "EtCO₂" : "FiCO₂", "text-amber-300"]] : []), ...(hasRr ? [["RR", "text-violet-300"]] : [])].map(([label, colour], row) => (
        <span key={label} className={`pointer-events-none absolute left-2 font-mono text-[9px] font-bold tracking-wider ${colour}`} style={{ top: `${(band(row).y / height) * 100}%` }}>{label}</span>
      ))}
      <div className="pointer-events-none absolute inset-x-0 bottom-1 flex justify-between px-2 font-mono text-[8px] tracking-wider text-zinc-600">
        <span>{stamp(from)}</span>
        <span>{Math.round(span / 1000)}s window</span>
        <span>{stamp(to)}</span>
      </div>
    </div>
  );
}

/** The film that would play at the playhead, or null. Captions follow this, never the clip schedule alone. */
function filmAt(pack: CasePack, playhead: number) {
  if (pack.video.kind === "none") return null;
  if (pack.media.fieldProxy?.available) return pack.media.fieldProxy;
  const scheduled = pack.media.fieldClips.find((clip) => playhead >= clip.t_start && playhead < clip.t_end);
  return scheduled?.available ? scheduled : null;
}

/** filmAt, but a clip that failed to load counts as no film. */
function playableFilmAt(pack: CasePack, playhead: number, failedUrl: string) {
  const film = filmAt(pack, playhead);
  return film && film.url !== failedUrl ? film : null;
}

/** Shared by the lap and open-field panes: which clip/proxy is playing and how it drives the case clock. */
function useFilmVideo({
  pack,
  playhead,
  playing,
  seekToken,
  onClock,
  onDriving,
  onHold,
  snapshotRef,
  failedUrl,
}: {
  pack: CasePack;
  playhead: number;
  playing: boolean;
  seekToken: number;
  onClock: (ms: number) => void;
  onDriving: (driving: boolean) => void;
  /** True while the active video is seeking or has no frame yet: the case clock waits. */
  onHold: (hold: boolean) => void;
  /** A canvas under the video that keeps the last picture while the next clip loads. */
  snapshotRef: React.RefObject<HTMLCanvasElement | null>;
  failedUrl: string;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const playheadRef = useRef(playhead);
  useEffect(() => { playheadRef.current = playhead; }, [playhead]);
  const proxy = pack.media.fieldProxy?.available
    ? { url: pack.media.fieldProxy.url, t_start: 0, t_end: pack.manifest.clock.duration_ms }
    : null;
  const scheduled = pack.media.fieldClips.find((clip) => playhead >= clip.t_start && playhead < clip.t_end);
  const segment = scheduled?.available ? scheduled : null;
  const media = proxy ?? segment;
  const activeMedia = media && failedUrl !== media.url ? media : null;
  const activeUrl = activeMedia?.url ?? "";
  const activeStart = activeMedia?.t_start ?? 0;

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activeUrl) return;
    const target = Math.max(0, (playheadRef.current - activeStart) / 1000);
    if (Math.abs(video.currentTime - target) > 0.25) video.currentTime = target;
  }, [seekToken, activeUrl, activeStart]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activeUrl) return;
    if (playing && !video.ended) {
      void video.play().catch(() => undefined);
    } else {
      video.pause();
      return;
    }
    let frame = requestAnimationFrame(function tick() {
      if (!video.paused && !video.ended) onClock(activeStart + video.currentTime * 1000);
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing, activeUrl, activeStart, onClock]);

  useEffect(() => () => onDriving(false), [activeUrl, onDriving]);

  // Release the element of a clip that is replaced. An unreleased element keeps its open-ended preload request alive,
  // which on one shared HTTP/2 connection holds back the next clip's requests (the film stays black). The last picture is
  // kept on the canvas under the video until the next clip has a frame.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activeUrl) return;
    const snapshot = () => snapshotRef.current; // the canvas outlives the video element, so it is read when the clip is replaced
    return () => {
      const canvas = snapshot();
      if (canvas && video.readyState >= 2 && video.videoWidth > 0) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        canvas.getContext("2d")?.drawImage(video, 0, 0);
        canvas.style.visibility = "visible";
      }
      video.pause();
      video.removeAttribute("src");
      video.load();
    };
  }, [activeUrl, snapshotRef]);

  // The case clock waits while the video seeks or has no frame; the picture stays (no label, no spinner).
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activeUrl) {
      onHold(false);
      // No clip at this minute: the last picture of an earlier clip is not shown at a time it does not belong to.
      if (snapshotRef.current) snapshotRef.current.style.visibility = "hidden";
      return;
    }
    const update = () => {
      const hold = video.seeking || video.readyState < 2;
      onHold(hold);
      if (!hold && snapshotRef.current) snapshotRef.current.style.visibility = "hidden";
    };
    update();
    const events = ["loadstart", "loadedmetadata", "loadeddata", "canplay", "seeking", "seeked", "waiting", "playing", "emptied"];
    for (const name of events) video.addEventListener(name, update);
    return () => { for (const name of events) video.removeEventListener(name, update); onHold(false); };
  }, [activeUrl, onHold, snapshotRef]);

  return { videoRef, activeMedia, scheduled, onDriving, onClock };
}

/** One film pane for lap and open-field packs. The two kinds differ in label, overlay and obstruction tag only. */
function FilmPane({
  pack,
  playhead,
  playing,
  seekToken,
  caption,
  onClock,
  onDriving,
  onHold,
  failedUrl,
  markFailed,
}: {
  pack: CasePack;
  playhead: number;
  playing: boolean;
  seekToken: number;
  caption: string | null;
  onClock: (ms: number) => void;
  onDriving: (driving: boolean) => void;
  onHold: (hold: boolean) => void;
  failedUrl: string;
  markFailed: (url: string) => void;
}) {
  const stamp = useStamp();
  const snapshotRef = useRef<HTMLCanvasElement>(null);
  const { videoRef, activeMedia } = useFilmVideo({ pack, playhead, playing, seekToken, onClock, onDriving, onHold, snapshotRef, failedUrl });
  const open = pack.video.kind === "open";
  const showCvs = !open && Boolean(pack.manifest.overlays?.includes("cvs")) && Boolean(activeMedia);
  const obstructed = open && pack.events.some((item) => item.kind === "obstructed" && playhead >= item.t_start && playhead < item.t_end);
  const label = open ? `Open field · light camera${pack.video.camera ? ` · ${pack.video.camera}` : ""}` : "Lap · scope";
  return (
    <div className="relative aspect-video overflow-hidden border border-zinc-700 bg-black" data-film-pane={pack.video.kind}>
      <canvas ref={snapshotRef} aria-hidden="true" data-film-snapshot className="absolute inset-0 h-full w-full object-contain" style={{ visibility: "hidden" }} />
      {activeMedia ? (
        <video
          key={activeMedia.url}
          ref={videoRef}
          src={activeMedia.url}
          playsInline
          preload="auto"
          onTimeUpdate={(event) => onClock(activeMedia.t_start + event.currentTarget.currentTime * 1000)}
          onPlaying={() => onDriving(true)}
          onPause={() => onDriving(false)}
          onEnded={() => onDriving(false)}
          onError={(event) => { if (!event.currentTarget.getAttribute("src")) return; onDriving(false); markFailed(activeMedia.url); }}
          className="absolute inset-0 h-full w-full object-contain"
          aria-label={open ? "Open-field light camera film" : "Laparoscopic field film"}
        />
      ) : (
        <div className="hatched-dark absolute inset-0" aria-hidden="true" data-film-empty />
      )}
      {activeMedia && pack.video.masks?.length ? <FilmMasks masks={pack.video.masks} videoRef={videoRef} /> : null}
      {showCvs && (
        <div className="absolute right-2 top-10 min-w-28 border border-zinc-500/60 bg-black/72 px-2 py-1.5 text-zinc-300 shadow-lg backdrop-blur-[1px] sm:right-3 sm:top-12 sm:min-w-36 sm:px-3 sm:py-2">
          <p className="mb-1 text-right text-xs font-black tracking-[0.16em] sm:mb-1.5 sm:text-sm">CVS</p>
          <p className="text-right font-mono text-[9px] font-bold text-amber-300">NOT DOCUMENTED</p>
          <div className="mt-1 flex justify-end gap-1.5 font-mono text-[9px] font-bold text-zinc-600 sm:gap-2.5"><span>— C1</span><span>— C2</span><span>— C3</span></div>
        </div>
      )}
      <div className="absolute left-2 top-2 flex max-w-[58%] items-center gap-2 bg-black/75 px-2 py-1 font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-zinc-200 sm:left-3 sm:top-3">
        <ScanLine className="size-3 shrink-0 text-cyan-300" /> <span className="truncate">{label}</span>
      </div>
      {obstructed && (
        <div className="absolute left-2 top-10 bg-black/80 px-2 py-1 font-mono text-[9px] font-bold uppercase tracking-[0.14em] text-amber-300 sm:left-3 sm:top-12">view obstructed</div>
      )}
      {caption && activeMedia && (
        <div
          aria-live="off"
          className="pointer-events-none absolute bottom-12 left-1/2 z-10 w-[92%] max-w-[52ch] -translate-x-1/2 bg-black/88 px-3 py-2 text-center text-[13px] font-medium leading-5 text-white shadow-lg sm:bottom-4 sm:w-fit sm:max-w-[78%] sm:py-1.5 sm:text-sm"
        >
          {caption}
        </div>
      )}
      <div className="absolute bottom-2 left-2 bg-black/80 px-2 py-1 font-mono text-[11px] font-bold text-white sm:bottom-3 sm:left-3 sm:text-xs">{stamp(playhead)}</div>
    </div>
  );
}

/**
 * Opaque patches over regions of the film frame (a burned-in camera date), from video.masks (fractions of the frame). The patch sits in a box
 * with the frame's own proportions, centred in the pane, so it scales with the picture. Its colour is the mean of the picture just outside
 * the region, sampled once a second and after a seek; a dark patch until the first sample.
 */
function FilmMasks({ masks, videoRef }: { masks: NonNullable<VideoSpec["masks"]>; videoRef: RefObject<HTMLVideoElement | null> }) {
  const [aspect, setAspect] = useState(1.25);
  const [colours, setColours] = useState<string[]>([]);
  const key = JSON.stringify(masks);
  useEffect(() => {
    const list = JSON.parse(key) as NonNullable<VideoSpec["masks"]>;
    const canvas = document.createElement("canvas");
    const sample = () => {
      const video = videoRef.current;
      if (!video || video.readyState < 2 || !video.videoWidth) return;
      setAspect(video.videoWidth / video.videoHeight);
      const W = 180;
      const H = Math.max(8, Math.round(W / (video.videoWidth / video.videoHeight)));
      canvas.width = W; canvas.height = H;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return;
      try {
        ctx.drawImage(video, 0, 0, W, H);
        const next = list.map((m) => {
          // The ring: a band 3 px wide on every side of the rect, clipped to the frame.
          const x0 = Math.max(0, Math.floor(m.x * W) - 4), x1 = Math.min(W, Math.ceil((m.x + m.w) * W) + 4);
          const y0 = Math.max(0, Math.floor(m.y * H) - 4), y1 = Math.min(H, Math.ceil((m.y + m.h) * H) + 4);
          const data = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data;
          let r = 0, g = 0, b = 0, n = 0;
          for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) {
            const inside = x >= Math.floor(m.x * W) - 1 && x < Math.ceil((m.x + m.w) * W) + 1 && y >= Math.floor(m.y * H) - 1 && y < Math.ceil((m.y + m.h) * H) + 1;
            if (inside) continue;
            const i = ((y - y0) * (x1 - x0) + (x - x0)) * 4;
            r += data[i]; g += data[i + 1]; b += data[i + 2]; n += 1;
          }
          return n ? `rgb(${Math.round(r / n)},${Math.round(g / n)},${Math.round(b / n)})` : "rgb(8,12,16)";
        });
        setColours(next);
      } catch { /* a frame that cannot be read keeps the dark patch */ }
    };
    const timer = window.setInterval(sample, 1000);
    const video = videoRef.current;
    for (const name of ["seeked", "loadeddata"]) video?.addEventListener(name, sample);
    sample();
    return () => { window.clearInterval(timer); for (const name of ["seeked", "loadeddata"]) video?.removeEventListener(name, sample); };
  }, [key, videoRef]);
  return (
    <div className="pointer-events-none absolute inset-0 grid place-items-center [container-type:size]" aria-hidden="true" data-film-masks>
      <div className="relative" style={{ width: `min(100cqw, ${aspect} * 100cqh)`, height: `min(100cqh, 100cqw / ${aspect})` }}>
        {masks.map((m, i) => (
          <div key={i} data-film-mask className="absolute" style={{ left: `${m.x * 100}%`, top: `${m.y * 100}%`, width: `${m.w * 100}%`, height: `${m.h * 100}%`, background: colours[i] ?? "rgb(8,12,16)" }} />
        ))}
      </div>
    </div>
  );
}

type Lane = {
  label: string;
  color: string;
  hatched?: boolean;
  /** A quieter lane (technical notices and device states). */
  dim?: boolean;
  /** Set on the ALARMS lane when the pack has device-log alarms: marks are coloured by priority and merged into count chips. */
  alarms?: AlarmSpan[];
  items: { id: string; t_start: number; t_end: number; label: string; clinical?: boolean; title?: string }[];
};

const LANE_BY_KIND: Record<string, { label: string; color: string; hatched?: boolean }> = {
  field: { label: "FIELD", color: "bg-cyan-300" },
  documentation: { label: "OT NOTE", color: "bg-sky-300" },
  device: { label: "DEVICE", color: "bg-rose-300" },
  physio: { label: "VITALS EVENT", color: "bg-red-300" },
  process: { label: "PROCESS", color: "bg-emerald-300" },
  phase: { label: "PHASE", color: "bg-zinc-300" },
  obstructed: { label: "FIELD VIEW", color: "bg-amber-300", hatched: true },
  gap: { label: "CAPTURE GAPS", color: "bg-zinc-500", hatched: true },
  capture_gap: { label: "CAPTURE GAPS", color: "bg-zinc-500", hatched: true },
};
// Roof-camera signals are not shown in clinical views.
const HIDDEN_KINDS = new Set(["door", "swap"]);
const NONE_LANES: { label: string; kinds: string[]; color: string; hatched?: boolean }[] = [
  { label: "ALARMS", kinds: ["device"], color: "bg-rose-300" },
  { label: "SPEECH", kinds: [], color: "bg-emerald-300" },
  { label: "PROCESS", kinds: ["process"], color: "bg-sky-300" },
  { label: "CAPTURE GAPS", kinds: ["gap", "capture_gap"], color: "bg-zinc-500", hatched: true },
];

function speechItems(pack: CasePack) {
  return (pack.transcript ?? []).map((line) => ({
    id: line.id,
    t_start: line.t_rel_ms,
    t_end: Math.max(line.t_rel_ms, line.t_end_ms ?? line.t_rel_ms),
    label: speakerLabel(line.role),
    clinical: hasKinds(pack.transcript ?? []) ? isClinical(line) : undefined,
  }));
}

const milestoneItems = (pack: CasePack) => pack.milestones.map((item) => ({ id: item.id, t_start: item.t_rel_ms, t_end: item.t_rel_ms, label: item.label }));

/** Room-clock milestones ride on the PROCESS lane, which is created when only milestones fill it. */
function buildLanes(pack: CasePack): Lane[] {
  const lanes = buildEventLanes(pack);
  addDeviceLane(pack, lanes);
  const marks = milestoneItems(pack);
  if (!marks.length) return lanes;
  const process = lanes.find((lane) => lane.label === "PROCESS");
  if (process) {
    process.items = [...process.items, ...marks].sort((a, b) => a.t_start - b.t_start);
    return lanes;
  }
  return [...lanes, { label: "PROCESS", color: "bg-emerald-300", items: marks }];
}

/** Technical notices (lead off, sensor off) and device state changes on one dim DEVICE lane. */
function addDeviceLane(pack: CasePack, lanes: Lane[]) {
  const items = [
    ...(pack.inops ?? []).map((item) => ({ id: item.id, t_start: item.t_start, t_end: item.t_end, label: item.label, title: [stampAt(pack.manifest.clock.t0, item.t_start), item.label, item.code ? `code ${item.code}` : ""].filter(Boolean).join(" · ") })),
    ...(pack.deviceStates ?? []).map((item) => ({ id: item.id, t_start: item.t, t_end: item.t, label: item.label })),
  ].sort((a, b) => a.t_start - b.t_start);
  if (!items.length) return;
  const existing = lanes.find((lane) => lane.label === "DEVICE");
  if (existing) existing.items = [...existing.items, ...items].sort((a, b) => a.t_start - b.t_start);
  else lanes.push({ label: "DEVICE", color: "bg-zinc-400", dim: true, items });
}

function buildEventLanes(full: CasePack): Lane[] {
  // A process event that milestones.json already draws is not drawn twice; nor is an alarm episode the ALARMS lane holds.
  const pack: CasePack = { ...full, events: full.events.filter((item) => !isMilestoneEcho(full, item) && !isAlarmEcho(full.alarms ?? [], item)) };
  if (pack.video.kind === "none") {
    return NONE_LANES.map((lane) => ({
      label: lane.label,
      color: lane.color,
      hatched: lane.hatched,
      alarms: lane.label === "ALARMS" && pack.alarms?.length ? pack.alarms : undefined,
      items: lane.label === "SPEECH"
        ? speechItems(pack)
        : lane.label === "ALARMS" && pack.alarms?.length
          ? pack.alarms
          : pack.events.filter((item) => lane.kinds.includes(item.kind)),
    }));
  }
  const order: string[] = [];
  for (const item of pack.events) {
    if (HIDDEN_KINDS.has(item.kind)) continue;
    const spec = LANE_BY_KIND[item.kind] ?? { label: item.kind.toUpperCase(), color: "bg-zinc-300" };
    if (!order.includes(spec.label)) order.push(spec.label);
  }
  const lanes: Lane[] = order.map((label) => {
    const kinds = pack.events
      .filter((item) => !HIDDEN_KINDS.has(item.kind) && (LANE_BY_KIND[item.kind]?.label ?? item.kind.toUpperCase()) === label)
      .map((item) => item.kind);
    const spec = LANE_BY_KIND[kinds[0]] ?? { label, color: "bg-zinc-300" };
    return { label, color: spec.color, hatched: spec.hatched, items: pack.events.filter((item) => kinds.includes(item.kind)) };
  });
  if (pack.alarms?.length) lanes.push({ label: "ALARMS", color: "bg-rose-300", alarms: pack.alarms, items: pack.alarms });
  return lanes;
}

/** Speech lane marks: clinical lines bright, the rest dim, on packs whose lines are tagged. */
function laneMarkColour(lane: Lane, item: Lane["items"][number]) {
  if (item.id.startsWith("milestone-")) return "bg-amber-300";
  if (lane.hatched) return "hatched-dark border-zinc-500";
  if (lane.label === "SPEECH" && item.clinical === true) return "bg-emerald-200";
  if (lane.label === "SPEECH" && item.clinical === false) return "bg-emerald-900";
  return lane.color;
}

const PRIORITY_BG = { high: "bg-red-500", medium: "bg-amber-400", low: "bg-sky-400", none: "bg-zinc-400" } as const;
const PRIORITY_WORD = { high: "High priority", medium: "Medium priority", low: "Low priority", none: "No priority" } as const;
const priorityBg = (priority: AlarmSpan["priority"]) => (priority ? PRIORITY_BG[priority] : "bg-rose-300");

function spanText(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, "0")} s`;
}

const alarmTitle = (item: AlarmSpan, stamp: (ms: number) => string) => [stamp(item.t_start), item.label, item.priority ? PRIORITY_WORD[item.priority] : "", item.code ? `code ${item.code}` : ""].filter(Boolean).join(" · ");

/** Marks closer than this many pixels merge into one count chip. */
const CHIP_PX = 26;

/**
 * The ALARMS lane. Marks are coloured by priority. Marks that overlap, or would touch at the lane's width, merge into
 * a count chip that opens a list (time, label, duration, priority); each row seeks.
 */
function AlarmLane({ lane, duration, playhead, onSeek }: { lane: Lane; duration: number; playhead: number; onSeek: (ms: number) => void }) {
  const stamp = useStamp();
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  const [openId, setOpenId] = useState<string | null>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => setWidth(Math.max(120, node.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const clusters = useMemo(() => clusterAlarms(lane.alarms ?? [], (CHIP_PX / width) * duration), [lane.alarms, width, duration]);
  const open = clusters.find((cluster) => cluster.id === openId && cluster.items.length > 1) ?? null;
  const pct = (ms: number) => `${(ms / duration) * 100}%`;
  return (
    <>
      <div ref={ref} className="relative h-8 sm:h-6">
        {clusters.map((cluster: AlarmCluster) => {
          if (cluster.items.length === 1) {
            const item = cluster.items[0];
            const wide = item.t_end - item.t_start > 5000;
            return <button key={cluster.id} data-alarm-mark onClick={() => onSeek(item.t_start)} title={alarmTitle(item, stamp)} aria-label={`Seek to ${stamp(item.t_start)} · ${item.label}`} className={`absolute top-1 h-6 min-w-[3px] border border-black/40 sm:h-4 ${priorityBg(item.priority)} ${wide ? "rounded-sm opacity-80" : "opacity-90"}`} style={{ left: pct(item.t_start), width: wide ? `${Math.max(0.4, ((item.t_end - item.t_start) / duration) * 100)}%` : undefined }} />;
          }
          const word = topPriority(cluster.items);
          return (
            <button
              key={cluster.id}
              data-alarm-cluster={cluster.items.length}
              aria-expanded={open?.id === cluster.id}
              aria-label={`${cluster.items.length} alarms from ${stamp(cluster.t_start)}, open the list`}
              title={`${cluster.items.length} alarms from ${stamp(cluster.t_start)}${word ? ` · highest: ${PRIORITY_WORD[word].toLowerCase()}` : ""}`}
              onClick={() => setOpenId(open?.id === cluster.id ? null : cluster.id)}
              className={`absolute top-1 grid h-6 min-w-5 place-items-center rounded-sm border border-black/50 px-1 text-zinc-950 sm:h-4 ${priorityBg(word)} ${open?.id === cluster.id ? "ring-1 ring-white" : ""}`}
              style={{ left: `clamp(0px, calc(${pct(cluster.t_start)} - 2px), calc(100% - 22px))` }}
            >
              <span className="font-mono text-[9px] font-bold leading-none">{cluster.items.length}</span>
            </button>
          );
        })}
        <div className="pointer-events-none absolute inset-y-0 w-px bg-white/70" style={{ left: pct(playhead) }} />
      </div>
      {open && (
        <div className="col-span-2 border-t border-zinc-800 bg-[#0c0f10]" data-alarm-list>
          <div className="flex items-center justify-between px-3 py-1.5 font-mono text-[9px] uppercase tracking-wider text-zinc-500">
            <span>{open.items.length} alarms · {stamp(open.t_start)} to {stamp(open.t_end)}</span>
            <button onClick={() => setOpenId(null)} className="min-h-7 px-2 text-zinc-400 hover:text-white" aria-label="Close alarm list">Close</button>
          </div>
          <ul className="max-h-48 overflow-y-auto">
            {open.items.map((item) => (
              <li key={item.id}>
                <button onClick={() => onSeek(item.t_start)} title={alarmTitle(item, stamp)} data-alarm-row className="grid min-h-9 w-full grid-cols-[52px_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0 px-3 py-1 text-left text-[11px] text-zinc-300 hover:bg-zinc-800/70 sm:grid-cols-[52px_minmax(0,1fr)_64px_84px]">
                  <span className="font-mono text-[9px] font-bold text-sky-300">{stamp(item.t_start)}</span>
                  <span className="min-w-0 truncate">{item.label}</span>
                  <span className="text-right font-mono text-[10px] text-zinc-500">{item.still_active ? "to the end" : spanText(item.t_end - item.t_start)}</span>
                  <span className="hidden items-center justify-end gap-1.5 font-mono text-[9px] uppercase text-zinc-400 sm:flex"><span className={`size-2 rounded-full ${priorityBg(item.priority)}`} />{item.priority ?? ""}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

const MODE_BG: Record<string, string> = { Manual: "bg-amber-700/80", VCV: "bg-emerald-700/80", "SIMV+PS": "bg-sky-700/80", Standby: "hatched-dark border-zinc-600" };
const modeBg = (mode: string) => MODE_BG[mode] ?? "bg-violet-700/80";

const VENT_TILES: { label: string; key: NumericPhysioKey; unit: string }[] = [
  { label: "Ppeak", key: "ppeak", unit: "cmH₂O" },
  { label: "Pplat", key: "pplat", unit: "cmH₂O" },
  { label: "PEEP", key: "peep", unit: "cmH₂O" },
  { label: "Vt exp", key: "vt_exp", unit: "mL" },
  { label: "MV", key: "mv", unit: "L/min" },
  { label: "FiO₂", key: "fio2", unit: "%" },
  { label: "Rate", key: "vent_rate", unit: "/min" },
  { label: "Compl", key: "compl", unit: "mL/cmH₂O" },
];

/**
 * Ventilator panel under the vitals: tiles at the cursor, airway pressure and tidal volume traces over the same window
 * as the vitals trace, and a mode band over the whole case. Same scaling and null rules as the vitals.
 */
function VentPanel({ pack, playhead, onSeek }: { pack: CasePack; playhead: number; onSeek: (ms: number) => void }) {
  const stamp = useStamp();
  const duration = pack.manifest.clock.duration_ms;
  const width = 900;
  const height = 84;
  const { from, to } = traceWindow(pack, playhead);
  const span = Math.max(1, to - from);
  const samples = windowSamples(pack.physio, from, to);
  const runs = useMemo(() => modeRuns(pack.physio), [pack.physio]);
  const has = (key: NumericPhysioKey) => pack.physio.some((sample) => sample[key] != null);
  const volumeKey: "vt_exp" | "vt_insp" = has("vt_exp") || !has("vt_insp") ? "vt_exp" : "vt_insp";
  const ranges = useMemo(() => ({
    paw: valueRange(pack.physio.flatMap((sample) => [sample.ppeak, sample.pplat]), 10),
    vt: valueRange(pack.physio.map((sample) => sample[volumeKey]), 100),
  }), [pack.physio, volumeKey]);
  const x = (t: number) => ((t - from) / span) * width;
  const rowH = (height - 14) / 2;
  const yOf = (value: number, [min, max]: [number, number], row: number) => 4 + row * rowH + 2 + (rowH - 4) - ((value - min) / (max - min)) * (rowH - 4);
  const path = (key: Exclude<NumericPhysioKey, "t">, range: [number, number], row: number) => tracePath(samples, key, (t, value) => [x(t), yOf(value, range, row)], VENT_KEYS);
  const mode = modeAt(pack.physio, playhead);
  const show = (key: NumericPhysioKey) => { const value = latestVital(pack.physio, playhead, key); return value === null ? "—" : String(value); };
  const pct = (ms: number) => `${(ms / duration) * 100}%`;
  return (
    <div className="border-t border-zinc-800" data-vent-panel>
      <div data-vent-tiles className="flex flex-wrap border-b border-zinc-800 bg-[#111416]">
        <div data-tile="Mode" className="min-w-0 flex-1 basis-[30%] border-r border-b border-zinc-800 px-2 py-2 sm:basis-[16%] sm:px-3"><p className="font-mono text-[9px] text-zinc-600">Vent mode</p><p className="truncate font-mono text-sm font-semibold text-fuchsia-300">{mode ?? "—"}</p></div>
        {VENT_TILES.filter((tile) => has(tile.key)).map((tile) => (
          <div key={tile.label} data-tile={tile.label} className="min-w-0 flex-1 basis-[30%] border-r border-b border-zinc-800 px-2 py-2 sm:basis-[16%] sm:px-3"><p className="truncate font-mono text-[9px] text-zinc-600">{tile.label} <span className="text-zinc-700">{tile.unit}</span></p><p className="font-mono text-sm font-semibold text-fuchsia-200">{show(tile.key)}</p></div>
        ))}
      </div>
      <div className="relative overflow-hidden bg-[#090b0c]">
        <svg viewBox={`0 0 ${width} ${height}`} className="block h-24 w-full" preserveAspectRatio="none" onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          onSeek(from + ((event.clientX - rect.left) / rect.width) * span);
        }}>
          <rect width={width} height={height} fill="url(#grid)" />
          {has("pplat") && <path d={path("pplat", ranges.paw, 0)} data-trace="pplat" fill="none" strokeLinecap="round" stroke="#f9a8d4" strokeOpacity=".7" strokeDasharray="3 2" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />}
          {has("ppeak") && <path d={path("ppeak", ranges.paw, 0)} data-trace="ppeak" fill="none" strokeLinecap="round" stroke="#f472b6" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />}
          {has(volumeKey) && <path d={path(volumeKey, ranges.vt, 1)} data-trace="vt" fill="none" strokeLinecap="round" stroke="#5eead4" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />}
          <line x1={x(playhead)} x2={x(playhead)} y1="0" y2={height} stroke="#f4f4f5" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        </svg>
        <span className="pointer-events-none absolute left-2 top-1 font-mono text-[9px] font-bold tracking-wider text-pink-400">Paw · cmH₂O</span>
        <span className="pointer-events-none absolute left-2 font-mono text-[9px] font-bold tracking-wider text-teal-300" style={{ top: `${((4 + rowH + 2) / height) * 100}%` }}>{volumeKey === "vt_exp" ? "Vt exp" : "Vt insp"} · mL</span>
      </div>
      <div className="grid grid-cols-[64px_1fr] border-t border-zinc-800/80 sm:grid-cols-[96px_1fr]" data-lane="VENT MODE">
        <div className="px-2 py-2 font-mono text-[8px] font-bold tracking-wider text-zinc-600 sm:px-3 sm:py-1.5">VENT MODE</div>
        <div className="relative h-9 sm:h-7">
          {runs.map((run) => (
            <button key={`${run.mode}-${run.t_start}`} data-mode-segment={run.mode} onClick={() => onSeek(run.t_start)} title={`${run.mode} from ${stamp(run.t_start)}`} aria-label={`Seek to ${stamp(run.t_start)} · ${run.mode}`} className={`absolute top-1 h-7 overflow-hidden whitespace-nowrap border border-black/40 px-1 text-left text-zinc-100 sm:h-5 ${modeBg(run.mode)}`} style={{ left: pct(run.t_start), width: `${Math.max(0.3, ((Math.min(run.t_end, duration) - run.t_start) / duration) * 100)}%` }}><span className="font-mono text-[9px] font-bold leading-[26px] sm:leading-[18px]">{run.mode}</span></button>
          ))}
          <div className="pointer-events-none absolute inset-y-0 w-px bg-white/70" style={{ left: pct(playhead) }} />
        </div>
      </div>
    </div>
  );
}

function BlendedTimeline({ pack, playhead, onSeek, tall = false, speechView }: { pack: CasePack; playhead: number; onSeek: (ms: number) => void; tall?: boolean; speechView: SpeechView }) {
  const stamp = useStamp();
  const duration = pack.manifest.clock.duration_ms;
  const lines = pack.transcript ?? [];
  const clinicalOnly = hasKinds(lines) && speechView === "clinical";
  const activeTranscript = nowLine(clinicalOnly ? lines.filter(isClinical) : lines, playhead);
  const lanes = buildLanes(pack);
  return (
    <div className="min-w-0 overflow-hidden border-y border-zinc-800 bg-[#090b0c]">
      {pack.physio.length > 0 && <Trace pack={pack} playhead={playhead} onSeek={onSeek} tall={tall} />}
      {hasVentilator(pack.physio) && <VentPanel pack={pack} playhead={playhead} onSeek={onSeek} />}
      <div className="relative">
        {lanes.map((lane) => (
          <div key={lane.label} className={`grid grid-cols-[64px_1fr] border-t border-zinc-800/80 sm:grid-cols-[96px_1fr] ${lane.dim ? "opacity-70" : ""}`} data-lane={lane.label}>
            <div className="px-2 py-2 font-mono text-[8px] font-bold tracking-wider text-zinc-600 sm:px-3 sm:py-1.5">{lane.label}</div>
            {lane.alarms ? <AlarmLane lane={lane} duration={duration} playhead={playhead} onSeek={onSeek} /> : <div className="relative h-8 sm:h-6">
              {lane.items.map((item) => {
                const wide = item.t_end - item.t_start > 5000;
                return (
                  <button key={item.id} data-clinical={item.clinical === undefined ? undefined : String(item.clinical)} onClick={() => onSeek(item.t_start)} title={item.title ?? [stamp(item.t_start), item.label].filter(Boolean).join(" · ")} aria-label={["Seek to", stamp(item.t_start), ...(item.label ? ["·", item.label] : [])].join(" ")} className={`absolute top-1 h-6 min-w-px border border-black/40 sm:h-4 ${laneMarkColour(lane, item)} ${wide ? "rounded-sm opacity-75" : "w-px opacity-80 sm:w-px"}`} style={{ left: `${(item.t_start / duration) * 100}%`, width: wide ? `${Math.max(0.4, ((item.t_end - item.t_start) / duration) * 100)}%` : undefined }} />
                );
              })}
              <div className="pointer-events-none absolute inset-y-0 w-px bg-white/70" style={{ left: `${(playhead / duration) * 100}%` }} />
            </div>}
          </div>
        ))}
      </div>
      {(lines.length > 0 || pack.video.kind === "none") && <div className="flex min-h-9 min-w-0 items-center gap-2 overflow-hidden border-t border-zinc-800 px-3 py-2" data-now-strip>
        <Mic2 className={`size-3 ${activeTranscript ? "text-emerald-300" : "text-zinc-700"}`} />
        <span className="font-mono text-[8px] font-bold uppercase tracking-widest text-zinc-600">Even Scribe</span>
        {activeTranscript ? <p className="min-w-0 flex-1 truncate text-[10px] text-zinc-300"><span className="mr-2 font-mono font-bold text-emerald-300">{speakerLabel(activeTranscript.role) ? `${speakerLabel(activeTranscript.role)} NOW` : "NOW"}</span>{englishText(activeTranscript)}</p> : <p className="text-[10px] text-zinc-700">{clinicalOnly ? "No clinical speech at this minute" : "No speaker at this minute"}</p>}
      </div>}
    </div>
  );
}

/** Diarizer flags sit behind a small dot with a title. Never flag words or raw flag text. */
function Flags({ flags }: { flags?: string[] }) {
  if (!flags?.length) return null;
  return <span className="ml-2 inline-block size-1.5 rounded-full bg-zinc-600 align-middle" title="Capture note" data-flag="hidden" />;
}

type SpeechView = "clinical" | "all";

/** The view a pack opens on: Clinical, or All speech when no line is clinical. */
function defaultSpeechView(pack: CasePack): SpeechView {
  const lines = pack.transcript ?? [];
  return hasKinds(lines) && !lines.some(isClinical) ? "all" : "clinical";
}

/** Scrolling transcript synced to the playhead. Clicking a line seeks. Tagged packs open on clinical lines. */
function TranscriptPane({ pack, playhead, onSeek, view, onView }: { pack: CasePack; playhead: number; onSeek: (ms: number) => void; view: SpeechView; onView: (view: SpeechView) => void }) {
  const stamp = useStamp();
  const all = pack.transcript ?? [];
  const tagged = hasKinds(all);
  const clinicalCount = tagged ? all.filter(isClinical).length : 0;
  const clinicalOnly = tagged && view === "clinical";
  const lines = clinicalOnly ? all.filter(isClinical) : all;
  const labelled = lines.some((line) => speakerLabel(line.role));
  const containerRef = useRef<HTMLDivElement>(null);
  const activeIndex = lines.reduce((found, line, index) => (line.t_rel_ms <= playhead ? index : found), -1);
  const activeId = activeIndex >= 0 ? lines[activeIndex].id : "";
  useEffect(() => {
    const container = containerRef.current;
    const row = activeId ? container?.querySelector<HTMLElement>(`[data-line="${CSS.escape(activeId)}"]`) : null;
    if (!container || !row) return;
    const top = row.offsetTop; // the pane is the offset parent of its rows
    if (top < container.scrollTop || top + row.offsetHeight > container.scrollTop + container.clientHeight) {
      container.scrollTop = Math.max(0, top - container.clientHeight / 3);
    }
  }, [activeId, view]);
  if (!all.length) {
    return null;
  }
  return (
    <div className="border-t border-zinc-800 bg-[#0c0f10]">
      {tagged && (
        <div className="flex items-center gap-2 border-b border-zinc-800 px-3 py-2" role="group" aria-label="Speech view" data-speech-control>
          {([["clinical", "Clinical", clinicalCount], ["all", "All speech", all.length]] as const).map(([id, label, count]) => (
            <button
              key={id}
              data-view={id}
              aria-pressed={view === id}
              onClick={() => onView(id)}
              className={`min-h-9 rounded-sm border px-3 font-mono text-[10px] font-bold tracking-wider sm:min-h-7 ${view === id ? "border-zinc-100 bg-zinc-100 text-zinc-950" : "border-zinc-700 text-zinc-400 hover:text-white"}`}
            >
              {label} · {count}
            </button>
          ))}
        </div>
      )}
      <div ref={containerRef} className="relative max-h-72 overflow-y-auto" data-transcript-pane>
        {lines.map((line, index) => {
          const topic = clinicalOnly ? topicLabel(line.clinical_topic) : "";
          const heading = clinicalOnly && topic && (index === 0 || topic !== topicLabel(lines[index - 1].clinical_topic)) ? topic : null;
          const word = tagged && !clinicalOnly ? kindWord(line) : null;
          return (
            <div key={line.id}>
              {heading && <p className="px-3 pb-0.5 pt-2 font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-zinc-500" data-topic>{heading}</p>}
              <button
                data-line={line.id}
                data-kind={line.kind}
                onClick={() => onSeek(line.t_rel_ms)}
                className={`grid min-h-9 w-full ${labelled ? "grid-cols-[56px_76px_minmax(0,1fr)]" : "grid-cols-[56px_minmax(0,1fr)]"} items-start gap-2 px-3 py-1.5 text-left text-[11px] leading-4 hover:bg-zinc-800/70 ${line.id === activeId ? "bg-zinc-800 text-white" : tagged && !isClinical(line) ? "text-zinc-500" : "text-zinc-400"}`}
              >
                <span className="pt-px font-mono text-[9px] font-bold text-sky-300">{stamp(line.t_rel_ms)}</span>
                {labelled && <span className="pt-px font-mono text-[9px] font-bold uppercase tracking-wide text-emerald-300">{speakerLabel(line.role)}</span>}
                <span>
                  {englishText(line)}
                  {word && <span className="ml-2 font-mono text-[8px] uppercase tracking-wider text-zinc-600" data-kind-word>{word}</span>}
                  <Flags flags={line.flags} />
                  {hasEnglish(line) && line.text_en !== line.text && <span className="mt-0.5 block text-[10px] leading-4 text-zinc-500" lang={line.lang} data-original>{line.text}</span>}
                </span>
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function FilmPlayer({
  pack,
  playhead,
  setPlayhead,
  onSeek,
  seekToken,
  playing,
  setPlaying,
  spanEnd,
  onSpanComplete,
  close,
  speechChoice,
  onSpeechChoice,
  caseId,
}: {
  pack: CasePack;
  caseId: string;
  playhead: number;
  setPlayhead: (ms: number) => void;
  onSeek: (ms: number) => void;
  seekToken: number;
  playing: boolean;
  setPlaying: (playing: boolean) => void;
  spanEnd: number | null;
  onSpanComplete: () => void;
  close?: () => void;
  speechChoice: SpeechView | null;
  onSpeechChoice: (view: SpeechView) => void;
}) {
  const stamp = useStamp();
  const duration = pack.manifest.clock.duration_ms;
  const timelineOnly = pack.video.kind === "none";
  const playheadRef = useRef(playhead);
  playheadRef.current = playhead;
  const stopAtRef = useRef(spanEnd ?? duration);
  stopAtRef.current = spanEnd ?? duration;
  const videoClock = useRef(false);
  const [captionsOn, setCaptionsOn] = useState(false);
  const speechView = speechChoice ?? defaultSpeechView(pack);
  const setSpeechView = onSpeechChoice;
  const [failedUrl, setFailedUrl] = useState("");
  const onDriving = useCallback((driving: boolean) => { videoClock.current = driving; }, []);
  const videoHold = useRef(false);
  const onHold = useCallback((hold: boolean) => { videoHold.current = hold; }, []);
  const captionsAvailable = !timelineOnly && Boolean(pack.captions?.cues.length) && playableFilmAt(pack, playhead, failedUrl) !== null;
  const currentCaption = captionsOn && captionsAvailable
    ? pack.captions?.cues.find((cue) => playhead >= cue.t_start && playhead < cue.t_end)?.text ?? null
    : null;

  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let frame = requestAnimationFrame(function tick(now: number) {
      const delta = now - last;
      last = now;
      if (!videoClock.current && !videoHold.current && playheadRef.current < stopAtRef.current) {
        const next = Math.min(stopAtRef.current, playheadRef.current + delta);
        playheadRef.current = next;
        setPlayhead(next);
      }
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing, setPlayhead]);

  useEffect(() => {
    if (!playing || playhead < (spanEnd ?? duration)) return;
    setPlaying(false);
    if (spanEnd !== null) onSpanComplete();
  }, [playhead, playing, spanEnd, duration, setPlaying, onSpanComplete]);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (["INPUT", "TEXTAREA"].includes((event.target as HTMLElement).tagName)) return;
      const step = (ms: number) => onSeek(Math.min(duration, Math.max(0, playheadRef.current + ms)));
      if (event.code === "Space") { event.preventDefault(); setPlaying(!playing); }
      if (event.key.toLowerCase() === "j") step(-10000);
      if (event.key.toLowerCase() === "l") step(10000);
      if (event.key === "ArrowLeft") step(-5000);
      if (event.key === "ArrowRight") step(5000);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [duration, playing, onSeek, setPlaying]);

  // Continuous tiles: latest sample at or before the playhead, no older than 30 s, never from the future.
  const arterial = hasArterial(pack.physio);
  const cuff = arterial ? null : lastNibp(pack.physio, playhead);
  const show = (value: number | null | undefined, suffix = "") => (value === null || value === undefined ? "—" : `${value}${suffix}`);
  const abp = arterial ? latestArterial(pack.physio, playhead) : null;
  const spo2 = latestVital(pack.physio, playhead, "spo2");
  const hasEtco2Tile = pack.physio.some((sample) => sample.etco2 !== null);
  const hasRrTile = pack.physio.some((sample) => sample.rr !== null);
  const hasPiTile = pack.physio.some((sample) => sample.pi != null);
  const hasN2oTile = pack.physio.some((sample) => sample.n2o_et != null);
  // Pulse stands beside HR only while the two differ by more than 5 in the current row.
  const pulse = differingPulse(pack.physio, playhead);
  const pressure = arterial
    ? abp ? `${abp.sys}/${abp.dia}` : "—"
    : cuff ? `${cuff.sample.nibp_sys}/${cuff.sample.nibp_dia}` : "—";
  // The play control and the scrub bar sit directly under the film (under the tiles when there is no film), above the strip.
  const transport = (
    <div data-transport className="flex flex-col gap-1 border-b border-zinc-800 px-3 py-2 sm:flex-row sm:items-center sm:gap-2">
      <div className="flex items-center gap-2">
        <Button size="icon" variant="ghost" className="size-11 rounded-sm text-zinc-200 hover:bg-zinc-800 hover:text-white sm:size-8" onClick={() => setPlaying(!playing)} aria-label={playing ? "Pause" : "Play"}>
          {playing ? <Pause className="size-5 sm:size-4" /> : <Play className="size-5 sm:size-4" />}
        </Button>
        {!timelineOnly && (
          <Button
            size="sm"
            variant="ghost"
            disabled={!captionsAvailable}
            aria-label={captionsAvailable ? `${captionsOn ? "Turn off" : "Turn on"} closed captions` : "Closed captions"}
            aria-pressed={captionsOn}
            title="Closed captions"
            className={`min-h-11 min-w-11 rounded-sm px-3 font-mono text-xs font-bold tracking-wider hover:bg-zinc-800 hover:text-white sm:h-7 sm:min-h-0 sm:min-w-0 sm:px-2 sm:text-[10px] ${captionsOn ? "bg-zinc-100 text-zinc-950 hover:bg-white hover:text-zinc-950" : "text-zinc-400"}`}
            onClick={() => setCaptionsOn((current) => !current)}
          >
            CC
          </Button>
        )}
        <span className="ml-auto font-mono text-[11px] font-semibold text-zinc-500 sm:hidden">{stamp(playhead)}</span>
      </div>
      <input aria-label="Case time" type="range" min="0" max={duration} step="1000" value={Math.round(playhead)} onChange={(event) => onSeek(Number(event.target.value))} className="timeline-range w-full sm:flex-1" />
    </div>
  );
  return (
    <section className="overflow-hidden bg-[#0c0f10] text-zinc-100 shadow-2xl" data-player={timelineOnly ? "timeline" : pack.video.kind}>
      <div className="flex h-12 items-center border-b border-zinc-800 px-3 sm:h-11">
        <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.18em] text-zinc-400">
          <span className="size-1.5 rounded-full bg-emerald-400" /> {timelineOnly ? "Case timeline" : "case film"}
        </div>
        <div className="ml-auto font-mono text-xs font-semibold text-zinc-200" data-player-clock>{stamp(playhead)} <span className="text-zinc-500" data-player-elapsed>{timecode(playhead)} / {timecode(patientWindowMs(pack) ?? duration)}</span></div>
        {close && <button onClick={close} className="-mr-2 ml-1 grid size-11 shrink-0 place-items-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-white sm:-mr-1 sm:ml-3 sm:size-8" aria-label="Close player"><X className="size-5 sm:size-4" /></button>}
      </div>
      {!timelineOnly && (
        <div className="p-1">
          <FilmPane pack={pack} playhead={playhead} playing={playing} seekToken={seekToken} caption={currentCaption} onClock={setPlayhead} onDriving={onDriving} onHold={onHold} failedUrl={failedUrl} markFailed={setFailedUrl} />
        </div>
      )}
      {!timelineOnly && transport}
      {pack.physio.length > 0 && <div data-vitals-tiles className="flex flex-wrap border-y border-zinc-800 bg-[#111416]">
        {[
          ["HR", show(latestVital(pack.physio, playhead, "hr")), "text-emerald-300"],
          ...(pulse ? [["Pulse", String(pulse.pulse), "text-emerald-200"]] : []),
          [arterial ? "ABP" : "NIBP", pressure, "text-red-300"],
          ["SpO₂", show(spo2, "%"), "text-cyan-300"],
          ...(hasPiTile ? [["PI", show(latestVital(pack.physio, playhead, "pi")), "text-cyan-200"]] : []),
          ...(hasEtco2Tile ? [["EtCO₂", show(latestVital(pack.physio, playhead, "etco2")), "text-amber-300"]] : []),
          ...(hasRrTile ? [["RR", show(latestVital(pack.physio, playhead, "rr")), "text-violet-300"]] : []),
          ...(hasN2oTile ? [["N₂O", show(latestVital(pack.physio, playhead, "n2o_et")), "text-sky-300"]] : []),
        ].map(([label, value, color]) => (
          <div key={label} data-tile={label} className="min-w-0 flex-1 basis-[30%] border-r border-b border-zinc-800 sm:basis-[16%] sm:border-b-0 px-2 py-2 sm:px-3"><p className="font-mono text-[9px] text-zinc-600">{label}{label === "NIBP" && cuff ? ` · ${Math.max(1, Math.round(cuff.ageMs / 60000))}m ago` : ""}</p><p className={`font-mono text-sm font-semibold ${color}`}>{value}{label === "ABP" && abp?.map != null ? <span data-abp-mean className="ml-1 text-xs font-normal opacity-80">({abp.map})</span> : null}</p></div>
        ))}
      </div>}
      {timelineOnly && transport}
      <WaveStrip caseId={caseId} playhead={playhead} playing={playing} />
      <BlendedTimeline pack={pack} playhead={playhead} onSeek={onSeek} tall={timelineOnly} speechView={speechView} />
      {timelineOnly || pack.transcript?.length ? <TranscriptPane pack={pack} playhead={playhead} onSeek={onSeek} view={speechView} onView={setSpeechView} /> : null}
      <div className="hidden items-center gap-3 border-t border-zinc-800 px-4 py-2 font-mono text-[9px] uppercase tracking-widest text-zinc-600 sm:flex">
        <Keyboard className="size-3" /> Space play/pause <span>J/L ±10s</span> <span>←/→ ±5s</span>
      </div>
    </section>
  );
}

/** A fact the pack holds. What it does not hold is not drawn: no tile, no row, no phrase. */
const held = (value: string | null | undefined): value is string => Boolean(value?.trim()) && !/^(?:not in this (?:pack|record)|none in pack)\.?$/i.test(value!.trim());

function procedureTime(pack: CasePack) {
  const on = pack.milestones.find((item) => item.kind === "patient_on_table");
  const off = [...pack.milestones].reverse().find((item) => item.kind === "table_empty");
  if (on && off && off.t_rel_ms > on.t_rel_ms) {
    const from = roomClock(pack, on.t_rel_ms);
    const to = roomClock(pack, off.t_rel_ms);
    if (from && to) return `${from}–${to}`;
  }
  return held(pack.meta.start) && held(pack.meta.end) ? `${pack.meta.start}–${pack.meta.end}` : "";
}

function sourceFact(pack: CasePack) {
  if (pack.role?.safety_record) return { label: "Safety record", value: pack.role.safety_record };
  if (pack.video.camera) return { label: "Source", value: pack.video.camera };
  if (pack.manifest.flag === "pseudonymized") return { label: "Source", value: "Mindray export" };
  return null;
}

function captureSummary(pack: CasePack) {
  const parts = [
    pack.availability.transcript ? "Speech" : "",
    pack.physio.length ? "Vitals" : "",
    pack.video.kind !== "none" ? "Film" : "",
  ].filter(Boolean);
  if (!parts.length) return "";
  return parts.length > 1 ? "Multi-source" : `${parts[0]} only`;
}

function EncounterHeader({ pack, role }: { pack: CasePack; role: Role }) {
  // The EBL as the risk block reads it: a saved note line filed as the Blood loss element with a quantity; else the record; else the pack; else the one said in the room.
  const saved = useContext(SavedNoteContext);
  // A saved line that only repeats a sentence heard in the room keeps the tile's said-in-the-room reading (N24).
  const savedLine = savedEbl(saved);
  const fromSaved = savedLine && savedLine.lineSource !== "heard" ? savedLine : null;
  const fromRecord = recordEbl(pack);
  const recordedEbl = fromSaved ? { value: eblWords(fromSaved.ml), source: "ot_note" as const } : fromRecord ? { value: `${fromRecord.ml} mL`, source: fromRecord.source } : held(pack.meta.ebl) ? { value: pack.meta.ebl, source: "none" as const } : null;
  const ebl = recordedEbl ?? saidBloodLoss(pack.manifest, pack.noteSeed, pack.transcript, pack.events, recordFacts(pack.manifest, pack.meta));
  const source = sourceFact(pack);
  const drainRecord = recordDrain(pack);
  const asaTile = headerAsa(pack);
  const metrics: { label: string; value: string; mark?: NoteSeedSource | "pac" }[] = [
    ...(ebl ? [{ label: "EBL", value: ebl.value, mark: ebl.source }] : []),
    ...(drainRecord ? [{ label: "Drain", value: drainRecord, mark: "ot_note" as const }] : held(pack.meta.drain) ? [{ label: "Drain", value: pack.meta.drain }] : []),
    ...(asaTile ? [{ label: "ASA", value: asaTile.text, ...(asaTile.source ? { mark: asaTile.source } : {}) }] : []),
  ];
  const medication = (pack.meta.medications ?? []).filter(held).join(", ");
  const facts = [
    ...(source ? [source] : []),
    ...(held(procedureTime(pack)) ? [{ label: "Procedure time", value: procedureTime(pack) }] : []),
    ...(medication ? [{ label: "Medication", value: medication }] : []),
    ...(captureSummary(pack) ? [{ label: "Capture", value: captureSummary(pack) }] : []),
  ];
  const roleLabel = role === "Surgeon" ? "Surgeon · room close" : role === "PACU" ? "PACU · receive" : "Night";
  return (
    <section className="border border-zinc-300 bg-white">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-200 px-4 py-4 sm:gap-4 sm:px-5">
        <div>
          <div className="mb-1 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.18em] text-zinc-500"><span className="size-1.5 rounded-full bg-emerald-600" /> {roleLabel}</div>
          <h1 className="text-base font-semibold tracking-tight text-zinc-950 sm:text-lg">{pack.meta.procedure}</h1>
          {[pack.meta.patient, pack.meta.date, procedureTime(pack)].some(held) && <p className="mt-1 font-mono text-[11px] text-zinc-500 sm:text-xs">{[pack.meta.patient, pack.meta.date, procedureTime(pack)].filter(held).join(" · ")}</p>}
        </div>
        {metrics.length > 0 && (
          <div className="grid w-full divide-x divide-zinc-200 border border-zinc-200 text-center sm:w-auto" style={{ gridTemplateColumns: `repeat(${metrics.length}, minmax(0, 1fr))` }}>
            {metrics.map((metric) => <Metric key={metric.label} {...metric} />)}
          </div>
        )}
      </div>
      {facts.length > 0 && (
        <div className="grid grid-cols-2 divide-x divide-y divide-zinc-200 sm:divide-y-0 md:[grid-template-columns:repeat(var(--facts),minmax(0,1fr))]" style={{ "--facts": facts.length } as CSSProperties}>
          {facts.map((fact) => <Fact key={fact.label} {...fact} />)}
        </div>
      )}
      {role === "PACU" && pack.manifest.flag === "real" && <LastRecorded pack={pack} />}
      {role === "PACU" && <RiskBlock pack={pack} />}
    </section>
  );
}


/** The saved note of the open case (its Blood loss sentences), read from the note store; null until read or when the case has no note. */
const SavedNoteContext = createContext<SavedNote>(null);

function useSavedNote(pack: CasePack | null, role: Role): SavedNote {
  const [saved, setSaved] = useState<{ forCase: string; note: SavedNote } | null>(null);
  const open = pack?.manifest.case_id ?? null;
  const hasNote = Boolean(pack && pack.manifest.flag === "real" && resolveNoteSheet(pack.manifest));
  useEffect(() => {
    if (!open || !hasNote) return;
    let active = true;
    fetch(`/api/note-agent?sessionId=risk-block&caseId=${encodeURIComponent(open)}`)
      .then(async (response) => { const text = await response.text(); /* the body is always read: an unread 404 body keeps the page from going idle */ if (!response.ok) return null; try { return JSON.parse(text); } catch { return null; } })
      .then((body: { saved?: boolean; state?: { lines?: { slot: string; text: string; value?: string; source?: string }[]; picks?: Record<string, number> } } | null) => {
        if (!active) return;
        setSaved({ forCase: open, note: body?.saved && body.state?.lines ? { lines: body.state.lines, picks: body.state.picks } : null });
      })
      .catch(() => { if (active) setSaved({ forCase: open, note: null }); });
    return () => { active = false; };
  }, [open, hasNote, role]); // read again when the role changes: the note may have been written meanwhile
  return saved && saved.forCase === open ? saved.note : null;
}

/** True when the open case has a CVP wave channel (a central line), read from the wave index. */
const CvpContext = createContext<boolean>(false);

function useCvp(pack: CasePack | null): boolean {
  const [seen, setSeen] = useState<{ forCase: string; cvp: boolean } | null>(null);
  const open = pack?.manifest.flag === "real" ? pack.manifest.case_id : null; // the risk block is drawn for recorded cases only
  useEffect(() => {
    if (!open) return;
    let active = true;
    fetch(`/api/cases/${encodeURIComponent(open)}/waves/index`)
      .then(async (response) => { const text = await response.text(); /* the body is always read: an unread 404 body keeps the page from going idle */ if (!response.ok) return null; try { return JSON.parse(text); } catch { return null; } })
      .then((body: { channels?: { id: string }[] } | null) => { if (active) setSeen({ forCase: open, cvp: Boolean(body?.channels?.some((channel) => channel.id === "cvp")) }); })
      .catch(() => { if (active) setSeen({ forCase: open, cvp: false }); });
    return () => { active = false; };
  }, [open]);
  return seen !== null && seen.forCase === open && seen.cvp;
}

/** The blood loss said in the room, as the header words it ("1.2 litres"), for the score. */
const spokenBloodLoss = (pack: CasePack) => saidBloodLoss(pack.manifest, pack.noteSeed, pack.transcript, pack.events, recordFacts(pack.manifest, pack.meta))?.value ?? null;

/** Saved note and spoken blood loss, the two inputs the pack file does not hold. */
function useRiskContext(pack: CasePack): RiskContext {
  const saved = useContext(SavedNoteContext);
  const cvp = useContext(CvpContext);
  return useMemo(() => ({ saved, spoken: spokenBloodLoss(pack), cvp }), [saved, pack, cvp]);
}

/** Risk after surgery: the Surgical Apgar Score with its three parts, SASA, the time-adjusted score and the band. Computed in code from the pack. */
function RiskBlock({ pack, compact = false }: { pack: CasePack; compact?: boolean }) {
  const context = useRiskContext(pack);
  const risk = useMemo(() => riskFor(pack, context), [pack, context]);
  const icu = useMemo(() => wandererFor(pack, context), [pack, context]);
  if (!pack.physio.length || pack.manifest.flag !== "real") return null;
  const { inputs } = risk;
  const time = (t: number) => roomClock(pack, t, true) ?? timecode(t, true);
  const none = "Not in this record";
  const parts = risk.sas;
  const pad = compact ? "px-3 py-2" : "px-4 py-2 sm:px-5";
  const cell = (key: string, label: string, body: React.ReactNode, points?: number) => (
    <div key={key} data-risk-part={key} className={compact ? "px-3 py-2" : "px-4 py-2 sm:px-5"}>
      <p className="font-mono text-[9px] uppercase tracking-wider text-zinc-400">{label}</p>
      <p className="mt-0.5 text-xs font-semibold text-zinc-800">{body}{points !== undefined ? <> <span className="ml-1.5 font-mono text-[10px] font-normal text-zinc-500">{points} {points === 1 ? "point" : "points"}</span></> : null}</p>
    </div>
  );
  return (
    <div className={`border-t border-zinc-200 ${compact ? "mb-3 border border-zinc-300 bg-white" : ""}`} data-risk-block data-compact={compact ? "true" : undefined}>
      <p className={`font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-zinc-500 ${compact ? "px-3 pt-2" : "px-4 pt-3 sm:px-5"}`}>Risk after surgery</p>
      <div className={`grid grid-cols-2 divide-x divide-y divide-zinc-200 ${compact ? "md:grid-cols-6" : "sm:grid-cols-3 sm:divide-y-0 md:grid-cols-6"}`}>
        {risk.childAge === null && (
          <>
        <div data-risk="sas" className={compact ? "px-3 py-2" : "px-4 py-2 sm:px-5"}>
          <p className="font-mono text-[9px] uppercase tracking-wider text-zinc-400">Surgical Apgar Score</p>
          <p className="mt-0.5 text-sm font-semibold text-zinc-900">{parts ? `${parts.total} / 10` : none}</p>
        </div>
          </>
        )}
        {(risk.childAge === null || inputs.ebl) && cell("ebl", "Blood loss", inputs.ebl ? <>{eblWords(inputs.ebl.ml)}{inputs.ebl.source !== "fill" ? <SourceMark source={inputs.ebl.source} /> : null}</> : none, parts?.ebl)}
        {cell("map", inputs.map?.kind === "cuff" ? "Lowest cuff mean pressure" : "Lowest mean pressure", inputs.map ? <>{medianWords(inputs.map.value)} mmHg <span className="font-mono text-[10px] font-normal text-zinc-500">at {time(inputs.map.t)}</span></> : none, parts?.map)}
        {cell("hr", "Lowest heart rate", inputs.hr ? <>{medianWords(inputs.hr.value)} per minute <span className="font-mono text-[10px] font-normal text-zinc-500">at {time(inputs.hr.t)}</span></> : none, parts?.hr)}
        {risk.childAge !== null && inputs.minutes !== null && cell("minutes", "Minutes on the table", <>{inputs.minutes} min</>)}
        {risk.childAge === null && (
          <>
        <div data-risk="sasa" className={compact ? "px-3 py-2" : "px-4 py-2 sm:px-5"}>
          <p className="font-mono text-[9px] uppercase tracking-wider text-zinc-400">SASA</p>
          <p className="mt-0.5 text-sm font-semibold text-zinc-900">{risk.sasa !== null ? `${risk.sasa} / 20` : none}</p>
        </div>
        <div data-risk="msas" className={compact ? "px-3 py-2" : "px-4 py-2 sm:px-5"}>
          <p className="font-mono text-[9px] uppercase tracking-wider text-zinc-400">Time-adjusted SAS</p>
          <p className="mt-0.5 text-sm font-semibold text-zinc-900">{risk.msas !== null ? `${risk.msas} / 10` : none}{inputs.minutes !== null ? <> <span className="ml-1.5 font-mono text-[10px] font-normal text-zinc-500">{inputs.minutes} min on the table</span></> : null}</p>
        </div>
          </>
        )}
      </div>
      {risk.childAge !== null && <p data-risk="aged" className={`border-t border-zinc-200 text-xs text-zinc-700 ${pad}`}>Patient aged {risk.childAge}. Adult scores not applied.</p>}
      {risk.band && <p data-risk="band" className={`border-t border-zinc-200 text-xs text-zinc-700 ${pad}`}>{bandWords(risk.band)}</p>}
      {risk.icuPlanned && risk.childAge === null && <p data-risk="icu-planned" className={`border-t border-zinc-200 text-xs font-semibold text-zinc-900 ${pad}`}>ICU admission planned before surgery</p>}
      {risk.after && <p data-risk="after" className={`border-t border-zinc-200 text-xs text-zinc-700 ${pad}`}>{risk.after}</p>}
      {icu && (
        <div data-wanderer className={`border-t border-zinc-200 ${pad}`}>
          <p className="text-xs text-zinc-700"><span className="font-semibold text-zinc-900">Unplanned ICU admission (Wanderer 2013): <span data-wanderer-p>{icu.percent}</span></span>{" "}{!icu.ageMissing && <span data-wanderer-threshold className="ml-3 font-mono text-[10px] text-zinc-500">{screeningWords}</span>}</p>
          <ul data-wanderer-inputs className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-zinc-600">
            {icu.inputs.filter((item) => item.held).map((item) => <li key={item.key} data-wanderer-input={item.key}>{item.label} {item.text}{item.source ? <SourceMark source={item.source === "fill" ? "none" : item.source} /> : null}{item.t !== undefined ? <> <span className="ml-1 font-mono text-[10px] text-zinc-500">at {time(item.t)}</span></> : null}</li>)}
          </ul>
          {icu.notHeld.length > 0 && <p data-wanderer-missing className="mt-1 text-[11px] text-zinc-500">Not in this record: {icu.notHeld.join(", ")}</p>}
        </div>
      )}
    </div>
  );
}

/** PACU strip: the last recorded value of each monitor number with its time, and the ventilator at the end. */
function LastRecorded({ pack }: { pack: CasePack }) {
  const values = lastRecorded(pack.physio, lastValueWindow(pack));
  const vent = hasVentilator(pack.physio) ? ventAtEnd(pack.physio) : null;
  if (!values.length && !vent) return null;
  const time = (t: number) => roomClock(pack, t, true) ?? timecode(t, true);
  return (
    <div className="border-t border-zinc-200" data-last-recorded>
      <p className="px-4 pt-3 font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-zinc-500 sm:px-5">Last recorded</p>
      <div className="grid grid-cols-2 divide-x divide-y divide-zinc-200 sm:grid-cols-3 sm:divide-y-0 md:grid-cols-6">
        {values.map((item) => (
          <div key={item.label} data-last={item.label} className="px-4 py-2 sm:px-5"><p className="font-mono text-[9px] uppercase tracking-wider text-zinc-400">{item.label}</p><p className="mt-0.5 text-xs font-semibold text-zinc-800">{item.text} <span className="font-mono text-[10px] font-normal text-zinc-500">at {time(item.t)}</span></p></div>
        ))}
        {vent && (
          <div data-last="Ventilator" className="px-4 py-2 sm:px-5"><p className="font-mono text-[9px] uppercase tracking-wider text-zinc-400">Ventilator at the end</p><p className="mt-0.5 text-xs font-semibold text-zinc-800">{vent.mode} <span className="font-mono text-[10px] font-normal text-zinc-500">from {time(vent.since)}{vent.standbySince !== null ? `, then Standby from ${time(vent.standbySince)}` : ""}</span></p></div>
        )}
      </div>
    </div>
  );
}

function Metric({ label, value, mark }: { label: string; value: string; mark?: NoteSeedSource | "pac" }) {
  return <div className="min-w-20 px-3 py-2"><p className="font-mono text-[9px] uppercase tracking-wider text-zinc-400">{label}</p><p className="mt-1 text-xs font-semibold text-zinc-800">{value}{mark ? <SourceMark source={mark} /> : null}</p></div>;
}
function Fact({ label, value, alert }: { label: string; value: string; alert?: boolean }) {
  return <div className="px-4 py-3 sm:px-5"><p className="font-mono text-[9px] uppercase tracking-wider text-zinc-400">{label}</p><p className={`mt-1 text-xs font-semibold ${alert ? "text-amber-700" : "text-zinc-800"}`}>{value}</p></div>;
}

function Clips({
  pack,
  role,
  pins,
  onPin,
  onOpen,
}: {
  pack: CasePack;
  role: Role;
  pins: string[];
  onPin: (id: string) => void;
  onOpen: (clip: Clip) => void;
}) {
  const stamp = useStamp();
  if (!pack.clips.length) return null;
  return (
    <section className="@container border border-zinc-300 bg-white">
      <div className="border-b border-zinc-200 px-4 py-3"><p className="text-sm font-semibold text-zinc-900">{pack.video.kind === "none" ? "Spoken spans" : pack.video.kind === "open" ? "Open-field film" : "Field film"}</p>{pack.video.kind === "none" && <p className="mt-0.5 text-[11px] text-zinc-500">Open a span on the case timeline</p>}</div>
      <div className="grid gap-2 p-3 @xl:grid-cols-2">
        {pack.clips.map((clip) => {
          const localMedia = pack.media.fieldClips.find((item) => item.filename === clip.media_filename);
          const mediaReady = Boolean(pack.media.fieldProxy?.available || localMedia?.available);
          // A clip whose file is absent is shown as a plain card: no status word and nothing to play.
          const absent = Boolean(clip.media_filename) && !mediaReady;
          const head = <div className="mb-2 flex items-center justify-between font-mono text-[9px] uppercase tracking-wider text-zinc-400">
            <span />
            <span>{!clip.media_filename && pack.video.kind === "none" ? "speech" : ""}</span>
            <span>{stamp(clip.t_start)}</span>
          </div>;
          const body = <><p className="text-xs font-semibold text-zinc-900">{clip.title}</p><p className="mt-1 line-clamp-2 text-[11px] leading-4 text-zinc-500">{clip.note}</p></>;
          return <div key={clip.id} className={`border border-zinc-200 p-3 ${absent ? "" : "hover:border-zinc-400"}`} data-film-card={absent ? "absent" : "playable"}>
            {absent
              ? <div className="w-full py-1 text-left">{head}{body}</div>
              : <button onClick={() => onOpen(clip)} className="w-full py-1 text-left">{head}{body}</button>}
            {role === "Surgeon" && <Button variant="outline" size="sm" className="mt-2 min-h-11 w-full rounded-sm border-zinc-300 px-3 text-xs sm:min-h-0 sm:h-7 sm:w-auto sm:px-2 sm:text-[10px]" onClick={() => onPin(clip.id)}><Pin className={pins.includes(clip.id) ? "fill-current" : ""} />{pins.includes(clip.id) ? "Pinned" : "Pin clip"}</Button>}
          </div>
        })}
      </div>
    </section>
  );
}

function Assistant({
  pack,
  attested,
  onSeek,
}: {
  pack: CasePack;
  attested: boolean;
  onSeek: (citation: Citation) => void;
}) {
  const stamp = useStamp();
  const [question, setQuestion] = useState("");
  const riskContext = useRiskContext(pack);
  const [answer, setAnswer] = useState<AssistantAnswer | null>(null);

  const ask = (value: string) => {
    if (!value.trim()) return;
    setQuestion(value);
    if (/family|plain language/i.test(value) && !attested) {
      setAnswer({ answer: "Family summary is held until a surgeon attests the case reduction.", citations: [], mode: "extractive" });
      return;
    }
    setAnswer(extractiveAnswer(value, pack, riskContext));
  };

  return (
    <section className="flex min-h-[420px] flex-col border border-zinc-700 bg-[#111416] text-zinc-100 lg:min-h-[560px]">
      <div className="flex items-center gap-2 border-b border-zinc-700 px-4 py-3">
        <MessageSquareText className="size-4 text-emerald-300" />
        <p className="text-sm font-semibold">Case Record Chat</p>
      </div>
      <form onSubmit={(event) => { event.preventDefault(); ask(question); }} className="border-b border-zinc-700 p-3">
        <div className="flex gap-2">
          <Input value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="Ask the case record…" className="h-11 rounded-sm border-zinc-700 bg-zinc-900 text-sm text-white placeholder:text-zinc-600 sm:h-9 sm:text-xs" />
          <Button type="submit" size="icon" aria-label="Ask case record" className="size-11 shrink-0 rounded-sm bg-zinc-100 text-zinc-950 hover:bg-white sm:size-9"><Search /></Button>
        </div>
      </form>
      <div className="flex-1 overflow-y-auto p-4">
        <p className="mb-2 font-mono text-[9px] uppercase tracking-widest text-zinc-600">Night queries</p>
        <div className="space-y-1.5">
          {(pack.role?.quick_questions?.length ? pack.role.quick_questions : GENERIC_QUESTIONS).map((item) => <button key={item} onClick={() => ask(item)} className="flex min-h-11 w-full items-center justify-between gap-3 border border-zinc-800 px-3 py-2 text-left text-xs text-zinc-400 transition hover:border-zinc-600 hover:text-white active:border-zinc-500 active:text-white sm:text-[11px]"><span>{item}</span><ArrowRight className="size-3 shrink-0" /></button>)}
        </div>
        {answer && (
          <div className="mt-5 border-t border-zinc-800 pt-4">
            <p className="mb-1 font-mono text-[9px] uppercase tracking-widest text-zinc-600">Question</p>
            <p className="mb-3 text-xs text-zinc-500">{question}</p>
            <p className="mb-2 font-mono text-[9px] uppercase tracking-widest text-zinc-600">Answer</p>
            <p className="text-sm leading-6 text-zinc-200">{answer.answer}</p>
            {!!answer.citations.length && (
              <div className="mt-5 space-y-2">
                <p className="font-mono text-[9px] uppercase tracking-widest text-zinc-600">Source spans</p>
                {answer.citations.map((citation, index) => (
                  <button key={`${citation.artefact_id}-${index}`} onClick={() => onSeek(citation)} className="flex min-h-11 w-full items-start gap-3 border border-zinc-700 bg-zinc-900 px-3 py-2.5 text-left hover:border-sky-600 active:border-sky-500">
                    <span className="font-mono text-[10px] font-bold text-sky-300">{stamp(citation.t_start)}</span>
                    <span className="line-clamp-2 text-[11px] leading-4 text-zinc-400">{citation.label ?? citation.artefact_id}</span>
                    <Play className="ml-auto mt-0.5 size-3 text-zinc-500" />
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

type ReductionRow = {
  id: string;
  text: string;
  t_start: number;
  t_end: number;
  alert?: boolean;
};

function eventRow(pack: CasePack, id: string, text: string, alert = false): ReductionRow | null {
  const item = pack.events.find((event) => event.id === id);
  return item ? { id, text, t_start: item.t_start, t_end: item.t_end, alert } : null;
}

function SeekRows({ rows, onOpen }: { rows: ReductionRow[]; onOpen: (clip: Clip) => void }) {
  const stamp = useStamp();
  if (!rows.length) return null;
  return (
    <div className="divide-y divide-zinc-200">
      {rows.map((row) => (
        <button
          key={row.id}
          onClick={() => onOpen({ id: row.id, title: row.text, t_start: row.t_start, t_end: row.t_end, source: "reduction", note: row.text })}
          className="group grid min-h-12 w-full grid-cols-[64px_1fr_auto] items-start gap-3 px-4 py-3 text-left hover:bg-zinc-50 active:bg-zinc-100 sm:grid-cols-[72px_1fr_auto]"
        >
          <span className="pt-0.5 font-mono text-[10px] font-bold text-sky-700">{stamp(row.t_start)}</span>
          <span className={`text-xs leading-5 ${row.alert ? "font-semibold text-amber-800" : "text-zinc-700"}`}>{row.text}</span>
          <Play className="mt-1 size-3 text-zinc-400 group-hover:text-sky-700" />
        </button>
      ))}
    </div>
  );
}


function RoomRecord({ pack, onOpen }: { pack: CasePack; onOpen: (clip: Clip) => void }) {
  const rows = pack.role?.room_record
    ? pack.role.room_record
        .filter((row) => { const event = pack.events.find((item) => item.id === row.event_id); return !(event && isMilestoneEcho(pack, event)); })
        .map((row) => eventRow(pack, row.event_id, row.text, Boolean(row.alert))).filter((row): row is ReductionRow => Boolean(row))
    : pack.timeline.map((item) => ({ ...item, id: `record-${item.id}` }));
  const marks: ReductionRow[] = pack.milestones.map((item) => ({ id: item.id, text: item.label, t_start: item.t_rel_ms, t_end: item.t_rel_ms }));
  if (marks.length) rows.push(...marks);
  if (marks.length) rows.sort((a, b) => a.t_start - b.t_start);
  return (
    <section className="border border-zinc-300 bg-white">
      <div className="border-b border-zinc-200 px-4 py-3">
        <p className="font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-emerald-700">Even Scribe · room record</p>
        <h2 className="mt-1 text-sm font-semibold text-zinc-900">What was said and recorded</h2>
        <p className="mt-0.5 text-[11px] text-zinc-500">Select a sentence to seek.</p>
      </div>
      <SeekRows rows={rows} onOpen={onOpen} />
    </section>
  );
}

function OrdersCard({ pack, receive = false }: { pack: CasePack; receive?: boolean }) {
  const fromRole = receive ? pack.role?.orders_now : pack.role?.orders_placed;
  const orders = (fromRole ?? [
    ...(held(pack.meta.drain) ? [pack.meta.drain] : []),
    ...(pack.meta.medications ?? []).filter(held).map((medication) => `${medication} was given.`),
  ]).filter(held);
  if (!orders.length) return null;
  return (
    <section className="border border-zinc-300 bg-white">
      <div className="border-b border-zinc-200 px-4 py-3">
        <p className="text-sm font-semibold text-zinc-900">{receive ? "Orders now" : "Orders I placed"}</p>
        <p className="mt-0.5 text-[11px] text-zinc-500">{receive ? "Receive and continue from this pack" : "Recorded for handover"}</p>
      </div>
      <ul className="space-y-2 p-4">
        {orders.map((order) => <li key={order} className="flex gap-2 text-xs leading-5 text-zinc-700"><Check className="mt-1 size-3 shrink-0 text-emerald-700" />{order}</li>)}
      </ul>
    </section>
  );
}

function PacCard({ pack, compact = false }: { pack: CasePack; compact?: boolean }) {
  const pac = pack.role?.pac;
  const facts = [
    { label: "ASA", value: pac?.asa ?? pack.meta.asa },
    { label: "Airway", value: pac?.airway },
    { label: "Allergies", value: pac?.allergies },
    { label: "Comorbidities", value: pac?.comorbidities },
  ].filter((fact): fact is { label: string; value: string } => held(fact.value));
  if (!facts.length) return null;
  return (
    <section className="border border-zinc-300 bg-white">
      <div className="border-b border-zinc-200 px-4 py-3">
        <p className="text-sm font-semibold text-zinc-900">PAC</p>
        <p className="mt-0.5 text-[11px] text-zinc-500">Pre-anaesthesia slot</p>
      </div>
      <div className={`grid ${compact ? "grid-cols-2" : "sm:grid-cols-2"}`}>
        {facts.map((fact) => <Fact key={fact.label} {...fact} />)}
      </div>
    </section>
  );
}

function WhatChanged({ pack, onOpen }: { pack: CasePack; onOpen: (clip: Clip) => void }) {
  const rows = (pack.role?.what_changed ?? []).map((row) => eventRow(pack, row.event_id, row.text)).filter((row): row is ReductionRow => Boolean(row));
  if (!rows.length) return null;
  return (
    <section className="border border-zinc-300 bg-white">
      <div className="border-b border-zinc-200 px-4 py-3"><p className="text-sm font-semibold text-zinc-900">What changed in the room</p><p className="mt-0.5 text-[11px] text-zinc-500">{pack.role?.what_changed_subtitle ?? "Source-linked changes for receive"}</p></div>
      <SeekRows rows={rows} onOpen={onOpen} />
    </section>
  );
}

function PacuWatch({ pack, onOpen }: { pack: CasePack; onOpen: (clip: Clip) => void }) {
  const items = (pack.role?.pacu_watch ?? pack.watchlist.map((item) => item.detail)).map((item) => scrubWatch(pack, item));
  // role.json may carry one event id per watch item; when it does, the item seeks to that event.
  const ids = pack.role?.pacu_watch_event_ids;
  const linked = Array.isArray(ids) && ids.length === items.length ? ids : [];
  if (!items.length) return null;
  return (
    <section className="border border-zinc-300 bg-white">
      <div className="border-b border-zinc-200 px-4 py-3"><p className="text-sm font-semibold text-zinc-900">Watch</p></div>
      {items.length > 0 && (
        <ul className="space-y-2 p-4">
          {items.map((item, index) => {
            const event = linked[index] ? pack.events.find((entry) => entry.id === linked[index]) : undefined;
            const body = <><CircleAlert className="mt-1 size-3 shrink-0 text-amber-700" />{item}</>;
            return <li key={item} className="text-xs leading-5 text-zinc-700">
              {event
                ? <button onClick={() => onOpen({ id: event.id, title: item, t_start: event.t_start, t_end: event.t_end, source: "reduction", note: item })} className="flex w-full gap-2 text-left hover:text-zinc-950" data-watch-seek>{body}</button>
                : <div className="flex gap-2">{body}</div>}
            </li>;
          })}
        </ul>
      )}
    </section>
  );
}

function NightRail({ pack }: { pack: CasePack }) {
  const pac = pack.role?.pac;
  const pacLine = pack.role?.night_rail?.pac ?? (pac && [pac.asa, pac.airway, pac.allergies, pac.comorbidities].every(held) ? `${pac.asa} · airway ${pac.airway}, allergies ${pac.allergies}, comorbidities ${pac.comorbidities}` : null);
  const cells = [
    { label: "Active orders", text: pack.role?.night_rail?.orders },
    { label: "PAC", text: pacLine },
    { label: "Intraoperative story", text: pack.role?.night_rail?.story },
  ].filter((cell): cell is { label: string; text: string } => held(cell.text));
  if (!cells.length) return null;
  return (
    <section className="mb-3 grid border border-zinc-700 bg-[#111416] text-zinc-200 md:divide-x md:divide-zinc-700" style={{ gridTemplateColumns: `repeat(${cells.length}, minmax(0, 1fr))` }}>
      {cells.map((cell) => <div key={cell.label} className="px-4 py-3"><p className="font-mono text-[9px] uppercase tracking-widest text-zinc-500">{cell.label}</p><p className="mt-1 text-xs leading-5">{cell.text}</p></div>)}
    </section>
  );
}

function Reduction({
  pack,
  role,
  pins,
  onPin,
  onOpen,
  onSeek,
  setStatus,
}: {
  pack: CasePack;
  role: Role;
  pins: string[];
  onPin: (id: string) => void;
  onOpen: (clip: Clip) => void;
  onSeek: (ms: number) => void;
  setStatus: (value: "draft" | "attested" | "amended") => void;
}) {
  if (role === "Surgeon") {
    return (
      <div className="@container space-y-3">
        <EncounterHeader pack={pack} role={role} />
        <div className="grid items-start gap-3 @4xl:grid-cols-[1.45fr_1fr]">
          <div className="space-y-3">
            <NoteAgent pack={pack} onSigned={() => setStatus("attested")} onSeek={onSeek} />
            <RoomRecord pack={pack} onOpen={onOpen} />
            <Clips pack={pack} role={role} pins={pins} onPin={onPin} onOpen={onOpen} />
          </div>
          <div className="space-y-3">
            <OrdersCard pack={pack} />
            <PacCard pack={pack} />
          </div>
        </div>
      </div>
    );
  }

  if (role === "PACU") {
    return (
      <div className="@container space-y-3">
        <EncounterHeader pack={pack} role={role} />
        <div className="grid items-start gap-3 @4xl:grid-cols-[1.45fr_1fr]">
          <div className="space-y-3">
            <OrdersCard pack={pack} receive />
            <WhatChanged pack={pack} onOpen={onOpen} />
            <PacuWatch pack={pack} onOpen={onOpen} />
          </div>
          <div className="space-y-3">
            <PacCard pack={pack} />
            <Clips pack={pack} role={role} pins={pins} onPin={onPin} onOpen={onOpen} />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <Clips pack={pack} role={role} pins={pins} onPin={onPin} onOpen={onOpen} />
    </div>
  );
}

export default function OrBox({ initialPack, cases }: { initialPack: CasePack; cases: CaseListItem[] }) {
  const [caseId, setCaseId] = useState(initialPack.manifest.case_id);
  const [role, setRole] = useState<Role>("PACU");
  const [pack, setPack] = useState<CasePack | null>(initialPack);
  const savedNote = useSavedNote(pack, role);
  const cvp = useCvp(pack);
  const [loadError, setLoadError] = useState("");
  const [playhead, setPlayhead] = useState(initialPack.clips[0]?.t_start ?? 0);
  const [playing, setPlaying] = useState(false);
  const [spanEnd, setSpanEnd] = useState<number | null>(null);
  // null = default: the player sits beside the reduction on desktop and is closed on phones.
  const [openFilm, setOpenFilm] = useState<boolean | null>(null);
  const [speechChoice, setSpeechChoice] = useState<SpeechView | null>(null);
  const [pins, setPins] = useState<string[]>([]);
  const [status, setStatus] = useState<"draft" | "attested" | "amended">("draft");
  const [spanDescription, setSpanDescription] = useState("");
  const [seekToken, setSeekToken] = useState(0);
  const [revealToken, setRevealToken] = useState(0);
  const filmRef = useRef<HTMLDivElement>(null);

  const seek = useCallback((ms: number) => {
    setPlayhead(ms);
    setSpanEnd(null);
    setSeekToken((token) => token + 1);
  }, []);
  const clearSpan = useCallback(() => setSpanEnd(null), []);

  // Below the desktop breakpoint the film sits above the reduction, so opening a
  // clip from a card further down the page has to bring the player into view.
  useEffect(() => {
    if (!revealToken) return;
    if (window.matchMedia("(min-width: 1024px)").matches) return;
    filmRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [revealToken]);

  // The first pack is the one the page already holds: loading it again must not move the clock (a slow link would land the
  // seek seconds after the user's first one and throw the clock back to the first clip).
  const heldCase = useRef<string | null>(initialPack.manifest.case_id);
  useEffect(() => {
    let active = true;
    const held = heldCase.current;
    heldCase.current = null;
    const isInitial = held !== null && held === caseId;
    loadCase(caseId).then((next) => {
      if (!active) return;
      setPack(next);
      setLoadError("");
      if (!isInitial) seek(next.clips[0]?.t_start ?? 0);
      try {
        const state = JSON.parse(localStorage.getItem(`orbox:${caseId}`) ?? "{}");
        setPins(Array.isArray(state.pins) ? state.pins : []);
        setStatus(["draft", "attested", "amended"].includes(state.status) ? state.status : "draft");
      } catch { setPins([]); setStatus("draft"); }
    }).catch((error: unknown) => {
      if (!active) return;
      setPack(null);
      setLoadError(error instanceof Error ? error.message : "This case package could not be loaded.");
    });
    return () => { active = false; };
  }, [caseId, seek, initialPack.manifest.case_id]);

  useEffect(() => {
    if (!pack) return;
    try { localStorage.setItem(`orbox:${caseId}`, JSON.stringify({ pins, status })); } catch {}
  }, [caseId, pack, pins, status]);

  const open = useCallback((clip: Clip) => {
    seek(clip.t_start);
    setSpanEnd(clip.t_end);
    setPlaying(true);
    setOpenFilm(true);
    setRevealToken((token) => token + 1);
  }, [seek]);
  const cite = useCallback((citation: Citation) => {
    seek(Math.min(citation.t_end, Math.max(citation.t_start, citation.t_start)));
    setSpanEnd(citation.t_end);
    setPlaying(true);
    setOpenFilm(true);
    setRevealToken((token) => token + 1);
  }, [seek]);
  const pin = (id: string) => setPins((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  const changeCase = (id: string) => {
    if (id === caseId) return;
    setPack(null);
    setLoadError("");
    setCaseId(id);
    setSpeechChoice(null);
    setOpenFilm(role === "Night" ? true : null);
    setPlaying(false);
    setSpanEnd(null);
    setSpanDescription("");
  };
  const changeRole = (nextRole: Role) => {
    setRole(nextRole);
    if (nextRole === "Night" || nextRole === "Surgeon") setOpenFilm(true);
  };

  return (
    <ClockContext.Provider value={pack?.manifest.clock.t0 ?? null}>
    <SavedNoteContext.Provider value={savedNote}>
    <CvpContext.Provider value={cvp}>
    <main className="min-h-screen bg-[#e8e9e7] text-zinc-900">
      <TopBar cases={cases} caseId={caseId} role={role} onCase={changeCase} onRole={changeRole} />
      {!pack && !loadError && <LoadingSurface />}
      {loadError && <div className="grid min-h-[80vh] place-items-center px-4"><div className="max-w-md border border-red-200 bg-white p-6"><p className="font-mono text-[10px] font-bold uppercase tracking-widest text-red-700">Case package unavailable</p><p className="mt-2 text-sm text-red-900">{loadError}</p></div></div>}
      {pack && (
        <div className="mx-auto max-w-[1600px] p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:p-5 md:pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
          {role === "Night" ? (
            <>
              <div className="mb-3 hidden items-end justify-between lg:flex"><div><p className="font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-zinc-500">Night review</p><h1 className="mt-1 text-xl font-semibold tracking-tight">{pack.video.kind === "none" || !pack.availability.mediaField ? "Case timeline and case record chat" : "Operation film and grounded assistant"}</h1></div><p className="max-w-sm text-right text-xs leading-5 text-zinc-500">The reduction stays available below. Citations seek the same case clock.</p></div>
              <RiskBlock pack={pack} compact />
              <NightRail pack={pack} />
              <div className="grid gap-3 lg:grid-cols-[minmax(0,1.5fr)_minmax(340px,0.75fr)]">
                <div ref={filmRef} className="min-w-0 scroll-mt-24">
                  <FilmPlayer pack={pack} caseId={caseId} playhead={playhead} setPlayhead={setPlayhead} onSeek={seek} seekToken={seekToken} playing={playing} setPlaying={setPlaying} spanEnd={spanEnd} onSpanComplete={clearSpan} speechChoice={speechChoice} onSpeechChoice={setSpeechChoice} />
                </div>
                <Assistant pack={pack} attested={status !== "draft"} onSeek={cite} />
              </div>
              <div className="mt-3"><Reduction pack={pack} role={role} pins={pins} onPin={pin} onOpen={open} onSeek={seek} setStatus={setStatus} /></div>
            </>
          ) : (
            <div className={`grid items-start gap-3 ${openFilm !== false ? "xl:grid-cols-[minmax(520px,0.9fr)_minmax(620px,1.1fr)]" : ""}`}>
              {openFilm !== true && (
                <button
                  onClick={() => { setOpenFilm(true); setRevealToken((token) => token + 1); }}
                  className="order-1 flex min-h-12 w-full items-center justify-center gap-2 border border-zinc-400 bg-white font-mono text-[11px] font-bold uppercase tracking-[0.16em] text-zinc-700 active:bg-zinc-100 lg:hidden"
                >
                  <Play className="size-4" /> Open case film
                </button>
              )}
              <div className="order-2 xl:order-1">
                <Reduction pack={pack} role={role} pins={pins} onPin={pin} onOpen={open} onSeek={seek} setStatus={setStatus} />
              </div>
              {openFilm !== false && <div ref={filmRef} className={`${openFilm === null ? "hidden lg:block " : ""}order-1 min-w-0 scroll-mt-24 lg:sticky lg:top-[88px] xl:order-2`}>
                <FilmPlayer pack={pack} caseId={caseId} playhead={playhead} setPlayhead={setPlayhead} onSeek={seek} seekToken={seekToken} playing={playing} setPlaying={setPlaying} spanEnd={spanEnd} onSpanComplete={clearSpan} speechChoice={speechChoice} onSpeechChoice={setSpeechChoice} close={() => { setOpenFilm(false); setPlaying(false); }} />
                {role === "Surgeon" && pins.length > 0 && (
                  <div className="border-x border-b border-zinc-700 bg-[#111416] p-3 text-xs text-zinc-400">
                    <div className="flex flex-wrap items-center gap-2">
                      <Pin className="size-3" />
                      <span>{pins.length} pinned clip{pins.length === 1 ? "" : "s"}</span>
                      <Button variant="outline" size="sm" className="ml-auto min-h-11 rounded-sm border-zinc-700 bg-transparent px-3 text-xs text-zinc-300 hover:bg-zinc-800 hover:text-white sm:h-7 sm:min-h-0 sm:text-[10px]" onClick={() => {
                        const selected = pack.clips.find((clip) => pins.includes(clip.id) && playhead >= clip.t_start - 1000 && playhead <= clip.t_end + 1000) ?? pack.clips.find((clip) => pins.includes(clip.id));
                        setSpanDescription(selected ? `${selected.note} Description is composed from events and transcript in this span; no visual model was used.` : "");
                      }}>Describe this span</Button>
                    </div>
                    {spanDescription && <p className="mt-3 border-l border-zinc-700 pl-3 text-[11px] leading-5 text-zinc-400">{spanDescription}</p>}
                  </div>
                )}
              </div>}
            </div>
          )}
        </div>
      )}
    </main>
    </CvpContext.Provider>
    </SavedNoteContext.Provider>
    </ClockContext.Provider>
  );
}
