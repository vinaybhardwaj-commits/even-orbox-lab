"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { CasePack } from "@/lib/case-types";
import { FilmPane } from "./film-pane";
import { FilmScrubBar, stepFilm } from "./film-scrub-bar";
import { captionAt, hasCaptions } from "@/lib/film-full";
import { filmMarks, filmSegments, playableFilmAt } from "./film-at";

/**
 * The film on the Case history: the picture, play and pause, the caption line and one scrub bar for the whole film. It is always
 * on screen for a pack that holds film. The case clock is the one the page holds (playhead); this part only moves it.
 */
export function CaseFilm({
  pack,
  playhead,
  setPlayhead,
  onSeek,
  seekToken,
  playing,
  setPlaying,
  spanEnd,
  onSpanComplete,
  onMore,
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
  /** Opens the full player: vitals, wave strip, time line and speech. */
  onMore?: () => void;
}) {
  const segments = filmSegments(pack);
  const filmEnd = segments.length ? segments[segments.length - 1].end : pack.manifest.clock.duration_ms;
  const playheadRef = useRef(playhead);
  playheadRef.current = playhead;
  const stopAtRef = useRef(spanEnd ?? filmEnd);
  stopAtRef.current = spanEnd ?? filmEnd;
  const videoClock = useRef(false);
  const videoHold = useRef(false);
  const [captionsOn, setCaptionsOn] = useState(true);
  const [failedUrl, setFailedUrl] = useState("");
  const onDriving = useCallback((driving: boolean) => { videoClock.current = driving; }, []);
  const onHold = useCallback((hold: boolean) => { videoHold.current = hold; }, []);
  const captionsAvailable = hasCaptions(pack) && playableFilmAt(pack, playhead, failedUrl) !== null;
  const caption = captionsOn && captionsAvailable ? captionAt(pack, playhead) : null;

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
    if (!playing || playhead < (spanEnd ?? filmEnd)) return;
    setPlaying(false);
    if (spanEnd !== null) onSpanComplete();
  }, [playhead, playing, spanEnd, filmEnd, setPlaying, onSpanComplete]);

  // Space plays and pauses; the arrow keys step 5 s whatever has the focus, unless a text box does.
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable) return;
      if (event.code === "Space" && target.tagName !== "BUTTON") { event.preventDefault(); setPlaying(!playing); }
      if (event.key === "ArrowLeft" && !target.hasAttribute("data-film-bar")) onSeek(stepFilm(segments, playheadRef.current, -5000));
      if (event.key === "ArrowRight" && !target.hasAttribute("data-film-bar")) onSeek(stepFilm(segments, playheadRef.current, 5000));
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [segments, playing, onSeek, setPlaying]);

  return (
    <section className="overflow-hidden bg-[#0c0f10] text-zinc-100" data-case-film data-player={pack.video.kind}>
      <div className="p-1">
        <FilmPane pack={pack} playhead={playhead} playing={playing} seekToken={seekToken} caption={caption} onClock={setPlayhead} onDriving={onDriving} onHold={onHold} failedUrl={failedUrl} markFailed={setFailedUrl} />
      </div>
      <div data-transport className="flex items-start gap-2 border-t border-zinc-800 px-3 py-1.5">
        <div className="flex shrink-0 items-center gap-1 pt-0.5">
          <Button size="icon" variant="ghost" className="size-9 rounded-sm text-zinc-200 hover:bg-zinc-800 hover:text-white" onClick={() => setPlaying(!playing)} aria-label={playing ? "Pause" : "Play"}>
            {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!captionsAvailable}
            aria-label={captionsAvailable ? `${captionsOn ? "Turn off" : "Turn on"} closed captions` : "Closed captions"}
            aria-pressed={captionsOn}
            title="Closed captions"
            className={`h-9 min-w-9 rounded-sm px-2 font-mono text-[10px] font-bold tracking-wider hover:bg-zinc-800 hover:text-white ${captionsOn ? "bg-zinc-100 text-zinc-950 hover:bg-white hover:text-zinc-950" : "text-zinc-400"}`}
            onClick={() => setCaptionsOn((current) => !current)}
          >
            CC
          </Button>
          {onMore && (
            <Button size="sm" variant="ghost" aria-label="Open the time line and vitals" title="Time line and vitals" data-film-more className="h-9 rounded-sm px-2 font-mono text-[10px] font-bold tracking-wider text-zinc-400 hover:bg-zinc-800 hover:text-white" onClick={onMore}>
              Time line
            </Button>
          )}
        </div>
        <div className="min-w-0 flex-1"><FilmScrubBar segments={segments} playhead={playhead} onSeek={onSeek} marks={filmMarks(pack)} /></div>
      </div>
    </section>
  );
}
