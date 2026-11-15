"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import {
  Activity,
  Pause,
  Keyboard,
  Play,
  ScanLine,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { SurgeonNote } from "@/components/note-surgeon";
import { ClockContext, timecode, useStamp } from "@/components/timeline/clock";
import { BlendedTimeline, type SpeechView } from "@/components/timeline/blended-timeline";
import { hasArterial } from "@/components/timeline/trace-window";
import { HandoverSurface } from "@/components/handover/handover-surface";
import { CaseHistorySurface } from "@/components/case-history/case-history-surface";
import { momentOf } from "@/lib/handover/asof";
import { firedTriggers } from "@/lib/handover/triggers";
import { afterTheatreMs, caseStartMs } from "@/lib/record-v2";
import { patientWindowMs } from "@/lib/milestones";
import type {
  CaseListItem,
  CasePack,
  Citation,
  PhysioSample,
  Role,
} from "@/lib/case-types";
import { loadCase } from "@/lib/load-case";
import { recordFacts, saidBloodLoss } from "@/lib/note-agent/extras";
import type { RiskContext, SavedNote } from "@/lib/risk";
import { resolveNoteSheet } from "@/lib/note-agent";
import type { VideoSpec } from "@/lib/case-types";
import { englishText, hasEnglish, hasKinds, isClinical, kindWord, speakerLabel, topicLabel } from "@/lib/transcript";
import { WaveStrip } from "@/components/wave-strip";
import { latestArterial, latestVital } from "@/lib/physio";
import { differingPulse } from "@/lib/vent";

const KIND_TAG = { none: "No video", lap: "Lap", open: "Open field" } as const;
const ROLES: Role[] = ["Surgeon note", "Handover", "Case history"];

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
  const stamp = useStamp(true);
  const snapshotRef = useRef<HTMLCanvasElement>(null);
  const { videoRef, activeMedia } = useFilmVideo({ pack, playhead, playing, seekToken, onClock, onDriving, onHold, snapshotRef, failedUrl });
  const open = pack.video.kind === "open";
  const showCvs = !open && Boolean(pack.manifest.overlays?.includes("cvs")) && Boolean(activeMedia);
  const obstructed = open && pack.events.some((item) => item.kind === "obstructed" && playhead >= item.t_start && playhead < item.t_end);
  const label = open ? "Operation light camera" : "Lap · scope";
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

/** Diarizer flags sit behind a small dot with a title. Never flag words or raw flag text. */
function Flags({ flags }: { flags?: string[] }) {
  if (!flags?.length) return null;
  return <span className="ml-2 inline-block size-1.5 rounded-full bg-zinc-600 align-middle" title="Note" data-flag="hidden" />;
}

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
  const stamp = useStamp(true);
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


/** The saved note of the open case (its Blood loss sentences), read from the note store; null until read or when the case has no note. */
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
function useCvp(pack: CasePack | null): boolean {
  const [seen, setSeen] = useState<{ forCase: string; cvp: boolean } | null>(null);
  const open = pack?.manifest.flag === "real" ? pack.manifest.case_id : null; // the risk figures are drawn for recorded cases only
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

/** The three stops of "now" on the Handover. */
type Stop = "theatre" | "end" | "after";
const STOPS: { id: Stop; label: string }[] = [
  { id: "theatre", label: "In theatre" },
  { id: "end", label: "Case end" },
  { id: "after", label: "After theatre" },
];

/** "Now" of the Handover: the play head, the end of the case, or the last entry after theatre. Case ms. */
function nowAt(pack: CasePack, stop: Stop, playhead: number) {
  if (stop === "theatre") return Math.max(0, Math.min(playhead, pack.manifest.clock.duration_ms));
  return stop === "end" ? momentOf(pack, 0).left : afterTheatreMs(pack);
}

/** The three stops and, in theatre, a slider on the play head. Sits in the first zone of the Handover. */
function HandoverStops({ pack, stop, onStop, playhead, onSeek }: { pack: CasePack; stop: Stop; onStop: (stop: Stop) => void; playhead: number; onSeek: (ms: number) => void }) {
  return (
    <div className="flex items-center gap-2" data-handover-stops>
      <div role="group" aria-label="Now" className="flex gap-0.5 rounded-sm border border-zinc-300 bg-zinc-100 p-0.5">
        {STOPS.map((item) => (
          <button key={item.id} type="button" aria-pressed={stop === item.id} onClick={() => onStop(item.id)} className={`whitespace-nowrap rounded-[2px] px-2 py-0.5 text-[11px] font-semibold ${stop === item.id ? "bg-zinc-900 text-white" : "text-zinc-700 hover:bg-white"}`}>{item.label}</button>
        ))}
      </div>
      {stop === "theatre" && (
        <input type="range" aria-label="Time in theatre" data-handover-playhead min={0} max={Math.max(1000, pack.manifest.clock.duration_ms)} step={1000} value={Math.max(0, Math.min(playhead, pack.manifest.clock.duration_ms))} onChange={(event) => onSeek(Number(event.target.value))} className="w-40" />
      )}
    </div>
  );
}

/** The page address ?film=open keeps the film panel open on the Case history (the film checks use it). Otherwise it opens when a row or a citation is opened. */
const filmByDefault = () => typeof window !== "undefined" && ((window as unknown as { __orboxFilmOpen?: boolean }).__orboxFilmOpen === true || /[?&]film=open\b/.test(window.location.search));

/** Words of the capture process are not shown on any surface: a phase or an event about the capture itself is left out. */
const forScreen = (pack: CasePack): CasePack => ({ ...pack, phases: pack.phases.filter((phase) => !/capture/i.test(phase.label)), events: pack.events.filter((event) => event.kind !== "capture_gap" && !/capture/i.test(event.label)) });

export default function OrBox({ initialPack: held, cases }: { initialPack: CasePack; cases: CaseListItem[] }) {
  const initialPack = useMemo(() => forScreen(held), [held]);
  const [caseId, setCaseId] = useState(initialPack.manifest.case_id);
  const [role, setRole] = useState<Role>("Handover");
  const [stop, setStop] = useState<Stop>("end");
  const [pack, setPack] = useState<CasePack | null>(initialPack);
  const savedNote = useSavedNote(pack, role);
  const cvp = useCvp(pack);
  const [loadError, setLoadError] = useState("");
  const [playhead, setPlayhead] = useState(initialPack.clips[0]?.t_start ?? 0);
  const [playing, setPlaying] = useState(false);
  const [spanEnd, setSpanEnd] = useState<number | null>(null);
  // null = default: the player sits beside the surface on desktop and is closed on phones.
  const [openFilm, setOpenFilm] = useState<boolean | null>(null);
  const [speechChoice, setSpeechChoice] = useState<SpeechView | null>(null);
  const [seekToken, setSeekToken] = useState(0);
  const [revealToken, setRevealToken] = useState(0);
  const filmRef = useRef<HTMLDivElement>(null);

  const seek = useCallback((ms: number) => {
    setPlayhead(ms);
    setSpanEnd(null);
    setSeekToken((token) => token + 1);
  }, []);
  const clearSpan = useCallback(() => setSpanEnd(null), []);

  // Below the desktop breakpoint the film sits above the surface, so opening a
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
      setPack(forScreen(next));
      setLoadError("");
      if (!isInitial) seek(next.clips[0]?.t_start ?? 0);
    }).catch((error: unknown) => {
      if (!active) return;
      setPack(null);
      setLoadError(error instanceof Error ? error.message : "This case package could not be loaded.");
    });
    return () => { active = false; };
  }, [caseId, seek, initialPack.manifest.case_id]);

  const cite = useCallback((citation: Citation) => {
    seek(Math.min(citation.t_end, Math.max(citation.t_start, citation.t_start)));
    setSpanEnd(citation.t_end);
    setPlaying(true);
    setOpenFilm(true);
    setRevealToken((token) => token + 1);
  }, [seek]);
  const changeCase = (id: string) => {
    if (id === caseId) return;
    setPack(null);
    setLoadError("");
    setCaseId(id);
    setSpeechChoice(null);
    setOpenFilm(role === "Handover" ? null : role === "Case history" ? filmByDefault() : true);
    setPlaying(false);
    setSpanEnd(null);
  };
  const changeRole = (nextRole: Role) => {
    setRole(nextRole);
    // The film opens with the Surgeon note. On the Case history it opens only when a row or a citation is opened.
    if (nextRole === "Surgeon note") setOpenFilm(true);
    if (nextRole === "Case history") { setOpenFilm(filmByDefault()); setPlaying(false); }
  };

  // What the Case history and the Handover share: the saved note, the blood loss said in the room, the central line.
  const riskContext = useMemo<RiskContext>(() => ({ saved: savedNote, spoken: pack ? spokenBloodLoss(pack) : null, cvp }), [savedNote, pack, cvp]);
  // Case history reads the case after theatre. Only ratified triggers give recommendation lines.
  const recommendations = useMemo(
    () => (pack && role === "Case history" ? firedTriggers(pack, afterTheatreMs(pack), riskContext).map((item) => item.line) : []),
    [pack, role, riskContext],
  );

  return (
    <ClockContext.Provider value={pack?.manifest.clock.t0 ?? null}>
    <main className="min-h-screen bg-[#e8e9e7] text-zinc-900">
      <TopBar cases={cases} caseId={caseId} role={role} onCase={changeCase} onRole={changeRole} />
      {!pack && !loadError && <LoadingSurface />}
      {loadError && <div className="grid min-h-[80vh] place-items-center px-4"><div className="max-w-md border border-red-200 bg-white p-6"><p className="font-mono text-[10px] font-bold uppercase tracking-widest text-red-700">Case package unavailable</p><p className="mt-2 text-sm text-red-900">{loadError}</p></div></div>}
      {pack && role === "Handover" && (
        <div className="h-[calc(100dvh-57px)] min-h-[600px]">
          <HandoverSurface pack={pack} now={nowAt(pack, stop, playhead)} onSeek={seek} controls={<HandoverStops pack={pack} stop={stop} onStop={setStop} playhead={playhead} onSeek={seek} />} />
        </div>
      )}
      {pack && role === "Case history" && (
        <div className="mx-auto max-w-[1600px] p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:p-5 md:pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
          <div className="@container min-w-0">
            <CaseHistorySurface pack={pack} now={caseStartMs(pack) + afterTheatreMs(pack)} onOpenClip={cite} recommendations={recommendations} riskContext={riskContext} />
          </div>
          {openFilm === true && (
            <aside ref={filmRef} data-film-panel className="fixed bottom-0 right-0 top-[57px] z-30 w-[min(660px,100vw)] overflow-y-auto border-l border-zinc-700 bg-[#0e1012] shadow-2xl">
              <FilmPlayer pack={pack} caseId={caseId} playhead={playhead} setPlayhead={setPlayhead} onSeek={seek} seekToken={seekToken} playing={playing} setPlaying={setPlaying} spanEnd={spanEnd} onSpanComplete={clearSpan} speechChoice={speechChoice} onSpeechChoice={setSpeechChoice} close={() => { setOpenFilm(false); setPlaying(false); }} />
            </aside>
          )}
        </div>
      )}
      {pack && role === "Surgeon note" && (
        <div className="mx-auto max-w-[1600px] p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:p-5 md:pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
          <div className={`grid items-start gap-3 ${openFilm !== false ? "lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] xl:grid-cols-[minmax(520px,0.9fr)_minmax(620px,1.1fr)]" : ""}`}>
            {openFilm !== true && (
              <button
                onClick={() => { setOpenFilm(true); setRevealToken((token) => token + 1); }}
                className="order-1 flex min-h-12 w-full items-center justify-center gap-2 border border-zinc-400 bg-white font-mono text-[11px] font-bold uppercase tracking-[0.16em] text-zinc-700 active:bg-zinc-100 lg:hidden"
              >
                <Play className="size-4" /> Open case film
              </button>
            )}
            <div className="@container order-2 min-w-0 lg:order-1">
              <SurgeonNote pack={pack} onSeek={seek} />
            </div>
            {openFilm !== false && <div ref={filmRef} className={`${openFilm === null ? "hidden lg:block " : ""}order-1 min-w-0 scroll-mt-24 lg:sticky lg:top-[88px] lg:order-2`}>
              <FilmPlayer pack={pack} caseId={caseId} playhead={playhead} setPlayhead={setPlayhead} onSeek={seek} seekToken={seekToken} playing={playing} setPlaying={setPlaying} spanEnd={spanEnd} onSpanComplete={clearSpan} speechChoice={speechChoice} onSpeechChoice={setSpeechChoice} close={() => { setOpenFilm(false); setPlaying(false); }} />
            </div>}
          </div>
        </div>
      )}
    </main>
    </ClockContext.Provider>
  );
}
