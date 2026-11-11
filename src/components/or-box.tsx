"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { isMilestoneEcho } from "@/lib/milestones";
import type {
  AssistantAnswer,
  CaseListItem,
  CasePack,
  Citation,
  Clip,
  PhysioSample,
  Role,
} from "@/lib/case-types";
import { extractiveAnswer, GENERIC_QUESTIONS } from "@/lib/assistant";
import { loadCase } from "@/lib/load-case";
import { captionModelLine } from "@/lib/captions";
import { englishText, hasEnglish, hasKinds, isClinical, kindWord, nowLine, speakerLabel, topicLabel } from "@/lib/transcript";
import { latestArterial, latestVital, tracePath } from "@/lib/physio";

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
  const width = 900;
  const height = 132;
  const { from, to } = traceWindow(pack, playhead);
  const span = Math.max(1, to - from);
  const samples = windowSamples(pack.physio, from, to);
  const arterial = hasArterial(pack.physio);
  const hasEtco2 = pack.physio.some((sample) => sample.etco2 !== null);
  const x = (t: number) => ((t - from) / span) * width;
  // Rows share the height: pressure, SpO2, HR and, when the pack has values, EtCO2.
  const hasRr = pack.physio.some((sample) => sample.rr !== null);
  const rowCount = 3 + (hasEtco2 ? 1 : 0) + (hasRr ? 1 : 0);
  const etco2Row = hasEtco2 ? 3 : -1;
  const rrRow = hasRr ? (hasEtco2 ? 4 : 3) : -1;
  const rowHeight = (height - 18) / rowCount;
  const band = (row: number) => ({ y: 4 + row * rowHeight + 2, h: rowHeight - 4 });
  // Each trace is scaled to the range of its own data over the whole case, with padding. Never clamped.
  const ranges = useMemo(() => ({
    bp: valueRange(pack.physio.flatMap((sample) => [sample.sys, sample.dia, sample.nibp_sys, sample.nibp_dia]), 40),
    spo2: valueRange(pack.physio.map((sample) => sample.spo2), 6),
    hr: valueRange(pack.physio.map((sample) => sample.hr), 20),
    etco2: valueRange(pack.physio.map((sample) => sample.etco2), 10),
    rr: valueRange(pack.physio.map((sample) => sample.rr), 8),
  }), [pack.physio]);
  const yOf = (value: number, [min, max]: [number, number], row: number) => {
    const { y, h } = band(row);
    return y + h - ((value - min) / (max - min)) * h;
  };
  // The pen lifts across a local gap (see tracePath); isolated samples are dots.
  const points = (key: "hr" | "sys" | "dia" | "spo2" | "etco2" | "rr", range: [number, number], row: number) =>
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
  const noVitals = pack.physio.length === 0;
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
        {hasRr && <path d={points("rr", ranges.rr, rrRow)} data-trace="rr" fill="none" strokeLinecap="round" stroke="#c4b5fd" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />}
        <line x1={cursorX} x2={cursorX} y1="0" y2={height} stroke="#f4f4f5" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      </svg>
      {[[arterial ? "ABP" : "NIBP", "text-red-400"], ["SpO₂", "text-cyan-300"], ["HR", "text-emerald-300"], ...(hasEtco2 ? [["EtCO₂", "text-amber-300"]] : []), ...(hasRr ? [["RR", "text-violet-300"]] : [])].map(([label, colour], row) => (
        <span key={label} className={`pointer-events-none absolute left-2 font-mono text-[9px] font-bold tracking-wider ${colour}`} style={{ top: `${(band(row).y / height) * 100}%` }}>{label}</span>
      ))}
      {noVitals && (
        <div className="hatched-dark pointer-events-none absolute inset-x-10 top-3 bottom-8 grid place-items-center">
          <p className="bg-black/70 px-2 py-1 font-mono text-[10px] uppercase tracking-[0.16em] text-zinc-400">Vitals · not in this pack</p>
        </div>
      )}
      <div className="pointer-events-none absolute inset-x-0 bottom-1 flex justify-between px-2 font-mono text-[8px] tracking-wider text-zinc-600">
        <span>{timecode(from, true)}</span>
        {!noVitals && <span>{Math.round(span / 1000)}s window</span>}
        <span>{timecode(to, true)}</span>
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
  failedUrl,
}: {
  pack: CasePack;
  playhead: number;
  playing: boolean;
  seekToken: number;
  onClock: (ms: number) => void;
  onDriving: (driving: boolean) => void;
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
  failedUrl: string;
  markFailed: (url: string) => void;
}) {
  const { videoRef, activeMedia, scheduled } = useFilmVideo({ pack, playhead, playing, seekToken, onClock, onDriving, failedUrl });
  const open = pack.video.kind === "open";
  const showCvs = !open && Boolean(pack.manifest.overlays?.includes("cvs")) && Boolean(activeMedia);
  const obstructed = open && pack.events.some((item) => item.kind === "obstructed" && playhead >= item.t_start && playhead < item.t_end);
  const label = open ? `Open field · light camera${pack.video.camera ? ` · ${pack.video.camera}` : ""}` : "Lap · scope";
  return (
    <div className="relative aspect-video overflow-hidden border border-zinc-700 bg-black" data-film-pane={pack.video.kind}>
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
          onError={() => { onDriving(false); markFailed(activeMedia.url); }}
          className="absolute inset-0 h-full w-full object-contain"
          aria-label={open ? "Open-field light camera film" : "Laparoscopic field film"}
        />
      ) : (
        <div className="hatched-dark absolute inset-0 grid place-items-center px-6 text-center">
          <div>
            <CircleAlert className="mx-auto mb-2 size-5 text-zinc-600" />
            <p className="font-mono text-[10px] font-bold uppercase tracking-[0.16em] text-zinc-400">Film not in this drop</p>
            <p className="mt-1 font-mono text-[9px] text-zinc-600">{scheduled?.filename ?? "No field clip scheduled at this minute"}</p>
          </div>
        </div>
      )}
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
      <div className="absolute bottom-2 left-2 bg-black/80 px-2 py-1 font-mono text-[11px] font-bold text-white sm:bottom-3 sm:left-3 sm:text-xs">{timecode(playhead)}</div>
    </div>
  );
}

type Lane = {
  label: string;
  color: string;
  hatched?: boolean;
  items: { id: string; t_start: number; t_end: number; label: string; clinical?: boolean }[];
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
  const marks = milestoneItems(pack);
  if (!marks.length) return lanes;
  const process = lanes.find((lane) => lane.label === "PROCESS");
  if (process) {
    process.items = [...process.items, ...marks].sort((a, b) => a.t_start - b.t_start);
    return lanes;
  }
  return [...lanes, { label: "PROCESS", color: "bg-emerald-300", items: marks }];
}

function buildEventLanes(full: CasePack): Lane[] {
  // A process event that milestones.json already draws is not drawn twice.
  const pack: CasePack = { ...full, events: full.events.filter((item) => !isMilestoneEcho(full, item)) };
  if (pack.video.kind === "none") {
    return NONE_LANES.map((lane) => ({
      label: lane.label,
      color: lane.color,
      hatched: lane.hatched,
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
  return order.map((label) => {
    const kinds = pack.events
      .filter((item) => !HIDDEN_KINDS.has(item.kind) && (LANE_BY_KIND[item.kind]?.label ?? item.kind.toUpperCase()) === label)
      .map((item) => item.kind);
    const spec = LANE_BY_KIND[kinds[0]] ?? { label, color: "bg-zinc-300" };
    return { label, color: spec.color, hatched: spec.hatched, items: pack.events.filter((item) => kinds.includes(item.kind)) };
  });
}

/** Speech lane marks: clinical lines bright, the rest dim, on packs whose lines are tagged. */
function laneMarkColour(lane: Lane, item: Lane["items"][number]) {
  if (item.id.startsWith("milestone-")) return "bg-amber-300";
  if (lane.hatched) return "hatched-dark border-zinc-500";
  if (lane.label === "SPEECH" && item.clinical === true) return "bg-emerald-200";
  if (lane.label === "SPEECH" && item.clinical === false) return "bg-emerald-900";
  return lane.color;
}

function BlendedTimeline({ pack, playhead, onSeek, tall = false, speechView }: { pack: CasePack; playhead: number; onSeek: (ms: number) => void; tall?: boolean; speechView: SpeechView }) {
  const duration = pack.manifest.clock.duration_ms;
  const lines = pack.transcript ?? [];
  const clinicalOnly = hasKinds(lines) && speechView === "clinical";
  const activeTranscript = nowLine(clinicalOnly ? lines.filter(isClinical) : lines, playhead);
  const lanes = buildLanes(pack);
  return (
    <div className="min-w-0 overflow-hidden border-y border-zinc-800 bg-[#090b0c]">
      <Trace pack={pack} playhead={playhead} onSeek={onSeek} tall={tall} />
      <div className="relative">
        {lanes.map((lane) => (
          <div key={lane.label} className="grid grid-cols-[64px_1fr] border-t border-zinc-800/80 sm:grid-cols-[96px_1fr]" data-lane={lane.label}>
            <div className="px-2 py-2 font-mono text-[8px] font-bold tracking-wider text-zinc-600 sm:px-3 sm:py-1.5">{lane.label}</div>
            <div className="relative h-8 sm:h-6">
              {lane.items.map((item) => {
                const wide = item.t_end - item.t_start > 5000;
                return (
                  <button key={item.id} data-clinical={item.clinical === undefined ? undefined : String(item.clinical)} onClick={() => onSeek(item.t_start)} title={[timecode(item.t_start, true), item.label].filter(Boolean).join(" · ")} aria-label={["Seek to", timecode(item.t_start, true), ...(item.label ? ["·", item.label] : [])].join(" ")} className={`absolute top-1 h-6 min-w-px border border-black/40 sm:h-4 ${laneMarkColour(lane, item)} ${wide ? "rounded-sm opacity-75" : "w-px opacity-80 sm:w-px"}`} style={{ left: `${(item.t_start / duration) * 100}%`, width: wide ? `${Math.max(0.4, ((item.t_end - item.t_start) / duration) * 100)}%` : undefined }} />
                );
              })}
              {lane.items.length === 0 && <span className="absolute inset-y-0 left-2 flex items-center font-mono text-[8px] uppercase tracking-wider text-zinc-700">none in this pack</span>}
              <div className="pointer-events-none absolute inset-y-0 w-px bg-white/70" style={{ left: `${(playhead / duration) * 100}%` }} />
            </div>
          </div>
        ))}
      </div>
      <div className="flex min-h-9 min-w-0 items-center gap-2 overflow-hidden border-t border-zinc-800 px-3 py-2">
        <Mic2 className={`size-3 ${activeTranscript ? "text-emerald-300" : "text-zinc-700"}`} />
        <span className="font-mono text-[8px] font-bold uppercase tracking-widest text-zinc-600">Even Scribe</span>
        {activeTranscript ? <p className="min-w-0 flex-1 truncate text-[10px] text-zinc-300"><span className="mr-2 font-mono font-bold text-emerald-300">{speakerLabel(activeTranscript.role) ? `${speakerLabel(activeTranscript.role)} NOW` : "NOW"}</span>{englishText(activeTranscript)}</p> : <p className="text-[10px] text-zinc-700">{clinicalOnly ? "No clinical speech at this minute" : "No speaker at this minute"}</p>}
      </div>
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
    return <div className="hatched-dark mx-3 my-2 py-3 text-center font-mono text-[10px] uppercase tracking-widest text-zinc-600">transcript · not in this pack</div>;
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
        {lines.length === 0 && <p className="px-3 py-3 text-[11px] text-zinc-600">No clinical lines in this pack.</p>}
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
                <span className="pt-px font-mono text-[9px] font-bold text-sky-300">{timecode(line.t_rel_ms, true)}</span>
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
}: {
  pack: CasePack;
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
      if (!videoClock.current && playheadRef.current < stopAtRef.current) {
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
  const pressure = arterial
    ? abp ? `${abp.sys}/${abp.dia}` : "—"
    : cuff ? `${cuff.sample.nibp_sys}/${cuff.sample.nibp_dia}` : "—";
  return (
    <section className="overflow-hidden bg-[#0c0f10] text-zinc-100 shadow-2xl" data-player={timelineOnly ? "timeline" : pack.video.kind}>
      <div className="flex h-12 items-center border-b border-zinc-800 px-3 sm:h-11">
        <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.18em] text-zinc-400">
          <span className="size-1.5 rounded-full bg-emerald-400" /> {timelineOnly ? "Case timeline" : "case film"}
        </div>
        <div className="ml-auto font-mono text-xs font-semibold text-zinc-200">{timecode(playhead)} <span className="text-zinc-600">/ {timecode(duration)}</span></div>
        {close && <button onClick={close} className="-mr-2 ml-1 grid size-11 shrink-0 place-items-center rounded text-zinc-400 hover:bg-zinc-800 hover:text-white sm:-mr-1 sm:ml-3 sm:size-8" aria-label="Close player"><X className="size-5 sm:size-4" /></button>}
      </div>
      {!timelineOnly && (
        <div className="p-1">
          <FilmPane pack={pack} playhead={playhead} playing={playing} seekToken={seekToken} caption={currentCaption} onClock={setPlayhead} onDriving={onDriving} failedUrl={failedUrl} markFailed={setFailedUrl} />
        </div>
      )}
      <div data-vitals-tiles className="flex flex-wrap border-y border-zinc-800 bg-[#111416]">
        {[
          ["HR", show(latestVital(pack.physio, playhead, "hr")), "text-emerald-300"],
          [arterial ? "ABP" : "NIBP", pressure, "text-red-300"],
          ["SpO₂", show(spo2, "%"), "text-cyan-300"],
          ...(hasEtco2Tile ? [["EtCO₂", show(latestVital(pack.physio, playhead, "etco2")), "text-amber-300"]] : []),
          ...(hasRrTile ? [["RR", show(latestVital(pack.physio, playhead, "rr")), "text-violet-300"]] : []),
        ].map(([label, value, color]) => (
          <div key={label} className="min-w-0 flex-1 basis-[30%] border-r border-b border-zinc-800 sm:basis-0 sm:border-b-0 px-2 py-2 sm:px-3"><p className="font-mono text-[9px] text-zinc-600">{label}{label === "NIBP" && cuff ? ` · ${Math.max(1, Math.round(cuff.ageMs / 60000))}m ago` : ""}</p><p className={`font-mono text-sm font-semibold ${color}`}>{value}</p></div>
        ))}
      </div>
      <BlendedTimeline pack={pack} playhead={playhead} onSeek={onSeek} tall={timelineOnly} speechView={speechView} />
      <div className="flex flex-col gap-1 border-b border-zinc-800 px-3 py-2 sm:flex-row sm:items-center sm:gap-2">
        <div className="flex items-center gap-2">
          <Button size="icon" variant="ghost" className="size-11 rounded-sm text-zinc-200 hover:bg-zinc-800 hover:text-white sm:size-8" onClick={() => setPlaying(!playing)} aria-label={playing ? "Pause" : "Play"}>
            {playing ? <Pause className="size-5 sm:size-4" /> : <Play className="size-5 sm:size-4" />}
          </Button>
          {!timelineOnly && (
            <Button
              size="sm"
              variant="ghost"
              disabled={!captionsAvailable}
              aria-label={captionsAvailable ? `${captionsOn ? "Turn off" : "Turn on"} closed captions` : "Closed captions not in this pack"}
              aria-pressed={captionsOn}
              title={captionsAvailable ? "Closed captions" : "Captions not in this pack"}
              className={`min-h-11 min-w-11 rounded-sm px-3 font-mono text-xs font-bold tracking-wider hover:bg-zinc-800 hover:text-white sm:h-7 sm:min-h-0 sm:min-w-0 sm:px-2 sm:text-[10px] ${captionsOn ? "bg-zinc-100 text-zinc-950 hover:bg-white hover:text-zinc-950" : "text-zinc-400"}`}
              onClick={() => setCaptionsOn((current) => !current)}
            >
              CC
            </Button>
          )}
          {captionsAvailable && captionModelLine(pack.captions?.model) && (
            <span className="text-[10px] leading-4 text-zinc-500" data-caption-model>{captionModelLine(pack.captions?.model)}</span>
          )}
          <span className="ml-auto font-mono text-[11px] font-semibold text-zinc-500 sm:hidden">{timecode(playhead)}</span>
        </div>
        <input aria-label="Case time" type="range" min="0" max={duration} step="1000" value={Math.round(playhead)} onChange={(event) => onSeek(Number(event.target.value))} className="timeline-range w-full sm:flex-1" />
      </div>
      {timelineOnly || pack.transcript?.length ? <TranscriptPane pack={pack} playhead={playhead} onSeek={onSeek} view={speechView} onView={setSpeechView} /> : <div className="hatched-dark mx-3 my-2 py-3 text-center font-mono text-[10px] uppercase tracking-widest text-zinc-600">transcript · not in this pack</div>}
      <div className="hidden items-center gap-3 border-t border-zinc-800 px-4 py-2 font-mono text-[9px] uppercase tracking-widest text-zinc-600 sm:flex">
        <Keyboard className="size-3" /> Space play/pause <span>J/L ±10s</span> <span>←/→ ±5s</span>
      </div>
    </section>
  );
}

const NOT_IN_PACK = "Not in this pack";

/** Wall-clock HH:MM of case time `ms`, in the offset t0 is written with. Null when t0 cannot be read. */
function roomClock(pack: CasePack, ms: number): string | null {
  const t0 = pack.manifest.clock.t0;
  const start = Date.parse(t0);
  if (!Number.isFinite(start)) return null;
  const zone = /([+-])(\d\d):?(\d\d)$/.exec(t0);
  const offset = zone ? (zone[1] === "-" ? -1 : 1) * (Number(zone[2]) * 60 + Number(zone[3])) * 60000 : 0;
  const at = new Date(start + ms + offset);
  return `${String(at.getUTCHours()).padStart(2, "0")}:${String(at.getUTCMinutes()).padStart(2, "0")}`;
}

function procedureTime(pack: CasePack) {
  const on = pack.milestones.find((item) => item.kind === "patient_on_table");
  const off = [...pack.milestones].reverse().find((item) => item.kind === "table_empty");
  if (on && off && off.t_rel_ms > on.t_rel_ms) {
    const from = roomClock(pack, on.t_rel_ms);
    const to = roomClock(pack, off.t_rel_ms);
    if (from && to) return `${from}–${to}`;
  }
  return pack.meta.start === NOT_IN_PACK || pack.meta.end === NOT_IN_PACK ? NOT_IN_PACK : `${pack.meta.start}–${pack.meta.end}`;
}

function sourceFact(pack: CasePack) {
  if (pack.role?.safety_record) return { label: "Safety record", value: pack.role.safety_record };
  if (pack.video.camera) return { label: "Source", value: pack.video.camera };
  if (pack.manifest.flag === "pseudonymized") return { label: "Source", value: "Mindray export" };
  return { label: "Safety record", value: "Not in this pack" };
}

function captureSummary(pack: CasePack) {
  const parts = [
    pack.availability.transcript ? "Speech" : "",
    pack.physio.length ? "Vitals" : "",
    pack.video.kind !== "none" ? "Film" : "",
  ].filter(Boolean);
  if (!parts.length) return "Not in this pack";
  return parts.length > 1 ? "Multi-source" : `${parts[0]} only`;
}

function EncounterHeader({ pack, role }: { pack: CasePack; role: Role }) {
  const roleLabel = role === "Surgeon" ? "Surgeon · room close" : role === "PACU" ? "PACU · T+20 receive" : "Night · 02:00";
  return (
    <section className="border border-zinc-300 bg-white">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-zinc-200 px-4 py-4 sm:gap-4 sm:px-5">
        <div>
          <div className="mb-1 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.18em] text-zinc-500"><span className="size-1.5 rounded-full bg-emerald-600" /> {roleLabel}</div>
          <h1 className="text-base font-semibold tracking-tight text-zinc-950 sm:text-lg">{pack.meta.procedure}</h1>
          <p className="mt-1 font-mono text-[11px] text-zinc-500 sm:text-xs">{[pack.meta.patient, pack.meta.date, procedureTime(pack)].filter((part) => part !== NOT_IN_PACK).join(" · ") || NOT_IN_PACK}</p>
        </div>
        <div className="grid w-full grid-cols-3 divide-x divide-zinc-200 border border-zinc-200 text-center sm:w-auto">
          <Metric label="EBL" value={pack.meta.ebl} />
          <Metric label="Drain" value={pack.meta.drain} />
          <Metric label="ASA" value={pack.meta.asa} />
        </div>
      </div>
      <div className="grid grid-cols-2 divide-x divide-y divide-zinc-200 sm:divide-y-0 md:grid-cols-4">
        <Fact {...sourceFact(pack)} />
        <Fact label="Procedure time" value={procedureTime(pack)} />
        <Fact label="Medication" value={pack.meta.medications.join(", ") || "None in pack"} />
        <Fact label="Capture" value={captureSummary(pack)} />
      </div>
    </section>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div className="min-w-20 px-3 py-2"><p className="font-mono text-[9px] uppercase tracking-wider text-zinc-400">{label}</p><p className="mt-1 text-xs font-semibold text-zinc-800">{value}</p></div>;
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
  return (
    <section className="@container border border-zinc-300 bg-white">
      <div className="border-b border-zinc-200 px-4 py-3"><p className="text-sm font-semibold text-zinc-900">{pack.video.kind === "none" ? "Spoken spans" : pack.video.kind === "open" ? "Open-field film" : "Field film"}</p>{pack.video.kind === "none" && <p className="mt-0.5 text-[11px] text-zinc-500">Open a span on the case timeline</p>}</div>
      {pack.clips.length === 0 && <p className="p-4 text-xs text-zinc-500">Not in this pack</p>}
      <div className="grid gap-2 p-3 @xl:grid-cols-2">
        {pack.clips.map((clip) => {
          const localMedia = pack.media.fieldClips.find((item) => item.filename === clip.media_filename);
          const mediaReady = Boolean(pack.media.fieldProxy?.available || localMedia?.available);
          return <div key={clip.id} className="border border-zinc-200 p-3 hover:border-zinc-400">
            <button onClick={() => onOpen(clip)} className="w-full py-1 text-left">
              <div className="mb-2 flex items-center justify-between font-mono text-[9px] uppercase tracking-wider text-zinc-400">
                <span>{clip.source}</span>
                <span className={clip.media_filename ? mediaReady ? "text-emerald-700" : "text-amber-700" : ""}>{clip.media_filename ? mediaReady ? "film ready" : "film not in drop" : pack.video.kind === "none" ? "speech" : ""}</span>
                <span>{timecode(clip.t_start, true)}</span>
              </div>
              <p className="text-xs font-semibold text-zinc-900">{clip.title}</p>
              <p className="mt-1 line-clamp-2 text-[11px] leading-4 text-zinc-500">{clip.note}</p>
            </button>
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
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<AssistantAnswer | null>(null);

  const ask = (value: string) => {
    if (!value.trim()) return;
    setQuestion(value);
    if (/family|plain language/i.test(value) && !attested) {
      setAnswer({ answer: "Family summary is held until a surgeon attests the case reduction.", citations: [], mode: "extractive" });
      return;
    }
    setAnswer(extractiveAnswer(value, pack));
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
                    <span className="font-mono text-[10px] font-bold text-sky-300">{timecode(citation.t_start, true)}</span>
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
  if (!rows.length) return <p className="p-4 text-xs text-zinc-500">No source spans in this pack.</p>;
  return (
    <div className="divide-y divide-zinc-200">
      {rows.map((row) => (
        <button
          key={row.id}
          onClick={() => onOpen({ id: row.id, title: row.text, t_start: row.t_start, t_end: row.t_end, source: "reduction", note: row.text })}
          className="group grid min-h-12 w-full grid-cols-[64px_1fr_auto] items-start gap-3 px-4 py-3 text-left hover:bg-zinc-50 active:bg-zinc-100 sm:grid-cols-[72px_1fr_auto]"
        >
          <span className="pt-0.5 font-mono text-[10px] font-bold text-sky-700">{timecode(row.t_start, true)}</span>
          <span className={`text-xs leading-5 ${row.alert ? "font-semibold text-amber-800" : "text-zinc-700"}`}>{row.text}</span>
          <Play className="mt-1 size-3 text-zinc-400 group-hover:text-sky-700" />
        </button>
      ))}
    </div>
  );
}

function NotInPack() {
  return <p className="p-4 text-xs text-zinc-500">Not in this pack</p>;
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
      {rows.length ? <SeekRows rows={rows} onOpen={onOpen} /> : <NotInPack />}
    </section>
  );
}

function OrdersCard({ pack, receive = false }: { pack: CasePack; receive?: boolean }) {
  const fromRole = receive ? pack.role?.orders_now : pack.role?.orders_placed;
  const orders = fromRole ?? [
    ...(pack.meta.drain !== "Not in this pack" ? [pack.meta.drain] : []),
    ...pack.meta.medications.filter((medication) => medication !== "Not in this pack").map((medication) => `${medication} was given.`),
  ];
  return (
    <section className="border border-zinc-300 bg-white">
      <div className="border-b border-zinc-200 px-4 py-3">
        <p className="text-sm font-semibold text-zinc-900">{receive ? "Orders now" : "Orders I placed"}</p>
        <p className="mt-0.5 text-[11px] text-zinc-500">{receive ? "Receive and continue from this pack" : "Recorded for handover"}</p>
      </div>
      {orders.length ? (
        <ul className="space-y-2 p-4">
          {orders.map((order) => <li key={order} className="flex gap-2 text-xs leading-5 text-zinc-700"><Check className="mt-1 size-3 shrink-0 text-emerald-700" />{order}</li>)}
        </ul>
      ) : <NotInPack />}
    </section>
  );
}

function PacCard({ pack, compact = false }: { pack: CasePack; compact?: boolean }) {
  const none = "Not in this pack";
  const pac = pack.role?.pac;
  return (
    <section className="border border-zinc-300 bg-white">
      <div className="border-b border-zinc-200 px-4 py-3">
        <p className="text-sm font-semibold text-zinc-900">PAC</p>
        <p className="mt-0.5 text-[11px] text-zinc-500">Pre-anaesthesia slot</p>
      </div>
      <div className={`grid ${compact ? "grid-cols-2" : "sm:grid-cols-2"}`}>
        <Fact label="ASA" value={pac?.asa ?? pack.meta.asa ?? none} />
        <Fact label="Airway" value={pac?.airway ?? none} />
        <Fact label="Allergies" value={pac?.allergies ?? none} />
        <Fact label="Comorbidities" value={pac?.comorbidities ?? none} />
      </div>
    </section>
  );
}

function WhatChanged({ pack, onOpen }: { pack: CasePack; onOpen: (clip: Clip) => void }) {
  const rows = (pack.role?.what_changed ?? []).map((row) => eventRow(pack, row.event_id, row.text)).filter((row): row is ReductionRow => Boolean(row));
  return (
    <section className="border border-zinc-300 bg-white">
      <div className="border-b border-zinc-200 px-4 py-3"><p className="text-sm font-semibold text-zinc-900">What changed in the room</p><p className="mt-0.5 text-[11px] text-zinc-500">{pack.role?.what_changed_subtitle ?? "Source-linked changes for receive"}</p></div>
      {rows.length ? <SeekRows rows={rows} onOpen={onOpen} /> : <NotInPack />}
    </section>
  );
}

function PacuWatch({ pack, onOpen }: { pack: CasePack; onOpen: (clip: Clip) => void }) {
  const items = pack.role?.pacu_watch ?? pack.watchlist.map((item) => item.detail);
  // role.json may carry one event id per watch item; when it does, the item seeks to that event.
  const ids = pack.role?.pacu_watch_event_ids;
  const linked = Array.isArray(ids) && ids.length === items.length ? ids : [];
  return (
    <section className="border border-zinc-300 bg-white">
      <div className="border-b border-zinc-200 px-4 py-3"><p className="text-sm font-semibold text-zinc-900">Watch</p></div>
      {items.length ? (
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
      ) : <NotInPack />}
    </section>
  );
}

function NightRail({ pack }: { pack: CasePack }) {
  const none = "Not in this pack";
  const pac = pack.role?.pac;
  const pacLine = pack.role?.night_rail?.pac ?? (pac ? `${pac.asa} · airway ${pac.airway}, allergies ${pac.allergies}, comorbidities ${pac.comorbidities}` : none);
  return (
    <section className="mb-3 grid border border-zinc-700 bg-[#111416] text-zinc-200 md:grid-cols-3 md:divide-x md:divide-zinc-700">
      <div className="px-4 py-3"><p className="font-mono text-[9px] uppercase tracking-widest text-zinc-500">Active orders</p><p className="mt-1 text-xs leading-5">{pack.role?.night_rail?.orders ?? none}</p></div>
      <div className="border-t border-zinc-700 px-4 py-3 md:border-t-0"><p className="font-mono text-[9px] uppercase tracking-widest text-zinc-500">PAC</p><p className="mt-1 text-xs leading-5">{pacLine}</p></div>
      <div className="border-t border-zinc-700 px-4 py-3 md:border-t-0"><p className="font-mono text-[9px] uppercase tracking-widest text-zinc-500">Intraoperative story</p><p className="mt-1 text-xs leading-5">{pack.role?.night_rail?.story ?? none}</p></div>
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
            {pack.manifest.note_agent ? <NoteAgent pack={pack} onSigned={() => setStatus("attested")} onSeek={onSeek} /> : null}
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
  const [caseId, setCaseId] = useState("sim-lap-chole");
  const [role, setRole] = useState<Role>("PACU");
  const [pack, setPack] = useState<CasePack | null>(initialPack);
  const [loadError, setLoadError] = useState("");
  const [playhead, setPlayhead] = useState(1860000);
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

  useEffect(() => {
    let active = true;
    loadCase(caseId).then((next) => {
      if (!active) return;
      setPack(next);
      setLoadError("");
      seek(next.clips[0]?.t_start ?? 0);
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
  }, [caseId, seek]);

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
    <main className="min-h-screen bg-[#e8e9e7] text-zinc-900">
      <TopBar cases={cases} caseId={caseId} role={role} onCase={changeCase} onRole={changeRole} />
      {!pack && !loadError && <LoadingSurface />}
      {loadError && <div className="grid min-h-[80vh] place-items-center px-4"><div className="max-w-md border border-red-200 bg-white p-6"><p className="font-mono text-[10px] font-bold uppercase tracking-widest text-red-700">Case package unavailable</p><p className="mt-2 text-sm text-red-900">{loadError}</p></div></div>}
      {pack && (
        <div className="mx-auto max-w-[1600px] p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:p-5 md:pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
          {role === "Night" ? (
            <>
              <div className="mb-3 hidden items-end justify-between lg:flex"><div><p className="font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-zinc-500">Night review · 02:00</p><h1 className="mt-1 text-xl font-semibold tracking-tight">{pack.video.kind === "none" || !pack.availability.mediaField ? "Case timeline and case record chat" : "Operation film and grounded assistant"}</h1></div><p className="max-w-sm text-right text-xs leading-5 text-zinc-500">The reduction stays available below. Citations seek the same case clock.</p></div>
              <NightRail pack={pack} />
              <div className="grid gap-3 lg:grid-cols-[minmax(0,1.5fr)_minmax(340px,0.75fr)]">
                <div ref={filmRef} className="min-w-0 scroll-mt-24">
                  <FilmPlayer pack={pack} playhead={playhead} setPlayhead={setPlayhead} onSeek={seek} seekToken={seekToken} playing={playing} setPlaying={setPlaying} spanEnd={spanEnd} onSpanComplete={clearSpan} speechChoice={speechChoice} onSpeechChoice={setSpeechChoice} />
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
                <FilmPlayer pack={pack} playhead={playhead} setPlayhead={setPlayhead} onSeek={seek} seekToken={seekToken} playing={playing} setPlaying={setPlaying} spanEnd={spanEnd} onSpanComplete={clearSpan} speechChoice={speechChoice} onSpeechChoice={setSpeechChoice} close={() => { setOpenFilm(false); setPlaying(false); }} />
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
  );
}
