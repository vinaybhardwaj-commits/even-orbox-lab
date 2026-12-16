"use client";

import { useRef } from "react";
import { ScanLine } from "lucide-react";
import { useStamp } from "@/components/timeline/clock";
import { fullFilms } from "@/lib/film-full";
import type { CasePack } from "@/lib/case-types";
import { FilmMasks } from "./film-masks";
import { useFilmVideo } from "./use-film-video";

/** One film pane for lap and open-field packs. The two kinds differ in label, overlay and obstruction tag only. */
export function FilmPane({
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
          preload={activeMedia.t_end - activeMedia.t_start > 300000 ? "metadata" : "auto"}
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
      {!activeMedia && fullFilms(pack).length > 0 && (
        <div data-film-starts className="absolute inset-0 grid place-items-center px-4 text-center font-mono text-xs font-bold text-zinc-300">
          {playhead < Math.min(...fullFilms(pack).map((film) => film.t_start)) ? `${open ? "Light camera" : "Camera"} recording starts ${stamp(Math.min(...fullFilms(pack).map((film) => film.t_start)))}` : "Film ended"}
        </div>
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
