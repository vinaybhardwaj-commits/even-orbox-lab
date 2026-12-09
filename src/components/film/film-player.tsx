"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Keyboard, Pause, Play, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { timecode, useStamp } from "@/components/timeline/clock";
import { BlendedTimeline, type SpeechView } from "@/components/timeline/blended-timeline";
import { hasArterial } from "@/components/timeline/trace-window";
import { WaveStrip } from "@/components/wave-strip";
import { patientWindowMs } from "@/lib/milestones";
import { latestArterial, latestVital } from "@/lib/physio";
import { differingPulse } from "@/lib/vent";
import type { CasePack, PhysioSample } from "@/lib/case-types";
import { FilmPane } from "./film-pane";
import { TranscriptPane, defaultSpeechView } from "./transcript-pane";
import { filmMarks, filmSegments, playableFilmAt } from "./film-at";
import { captionAt, fullFilms, hasCaptions } from "@/lib/film-full";
import { FilmScrubBar } from "./film-scrub-bar";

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

export function FilmPlayer({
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
  // A pack with a full film scrubs over the film (its span, its highlights), as the Case history does.
  const tape = !timelineOnly && fullFilms(pack).length > 0;
  const playheadRef = useRef(playhead);
  playheadRef.current = playhead;
  const stopAtRef = useRef(spanEnd ?? duration);
  stopAtRef.current = spanEnd ?? duration;
  const videoClock = useRef(false);
  const [captionsOn, setCaptionsOn] = useState(true);
  const speechView = speechChoice ?? defaultSpeechView(pack);
  const setSpeechView = onSpeechChoice;
  const [failedUrl, setFailedUrl] = useState("");
  const onDriving = useCallback((driving: boolean) => { videoClock.current = driving; }, []);
  const videoHold = useRef(false);
  const onHold = useCallback((hold: boolean) => { videoHold.current = hold; }, []);
  const captionsAvailable = !timelineOnly && hasCaptions(pack) && playableFilmAt(pack, playhead, failedUrl) !== null;
  const currentCaption = captionsOn && captionsAvailable
    ? captionAt(pack, playhead)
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
      {tape ? <div className="min-w-0 sm:flex-1"><FilmScrubBar segments={filmSegments(pack)} playhead={playhead} onSeek={onSeek} marks={filmMarks(pack)} /></div> : <input aria-label="Case time" type="range" min="0" max={duration} step="1000" value={Math.round(playhead)} onChange={(event) => onSeek(Number(event.target.value))} className="timeline-range w-full sm:flex-1" />}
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
      {pack.hasWaves && <WaveStrip caseId={caseId} playhead={playhead} playing={playing} />}
      <BlendedTimeline pack={pack} playhead={playhead} onSeek={onSeek} tall={timelineOnly} speechView={speechView} />
      {timelineOnly || pack.transcript?.length ? <TranscriptPane pack={pack} playhead={playhead} onSeek={onSeek} view={speechView} onView={setSpeechView} /> : null}
      <div className="hidden items-center gap-3 border-t border-zinc-800 px-4 py-2 font-mono text-[9px] uppercase tracking-widest text-zinc-600 sm:flex">
        <Keyboard className="size-3" /> Space play/pause <span>J/L ±10s</span> <span>←/→ ±5s</span>
      </div>
    </section>
  );
}
