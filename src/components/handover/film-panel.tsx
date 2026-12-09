"use client";

import { useEffect, useRef, useState } from "react";
import { Pause, Play } from "lucide-react";
import type { CasePack } from "@/lib/case-types";
import { FilmMasks } from "@/components/film/film-masks";
import { hasCaptions } from "@/lib/film-full";
import { roomClock } from "@/lib/milestones";
import { filmAge, filmClips, filmStamp, type FilmPicture } from "@/lib/handover/film";

/**
 * The surgical picture of the Handover: the camera, the picture at the cursor, its clock time, the phase and the caption line of that moment.
 * It shows what `picture` says and nothing else; the picture comes from ONE function (filmPictureAt), so a live feed replaces that function and not this panel.
 * `playing`: the film runs at normal speed with the sound off and `onTick(ms)` moves the cursor with it, one second per second; it stops at the end of the clip (`onEnd`).
 * The shell takes the height of the timeline row and adds none: the panel lies inside it.
 */
export function FilmPanel({ pack, picture, playing, onPlay, onTick, onEnd, onOpen, onJump, playable }: {
  pack: CasePack;
  picture: FilmPicture;
  playing: boolean;
  onPlay: () => void;
  onTick: (ms: number) => void;
  onEnd: () => void;
  onOpen?: (ms: number) => void;
  /** The cursor goes to this time (the start of the film, from the line shown before the camera was recording). */
  onJump?: (ms: number) => void;
  /** A clip is under the cursor or one still to come: the play button has a film to start. */
  playable: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [cc, setCc] = useState(true);
  const live = picture.state === "fresh" || picture.state === "old";
  const url = live ? picture.url : null;
  const seconds = live ? picture.seconds : 0;
  const clip = live ? picture.clip : null;
  const shown = url !== null && failed !== url;
  const old = picture.state === "old";

  // The picture follows the cursor: a seek to the second of the file (a frame of delay at most), never while the film itself drives the cursor.
  useEffect(() => {
    const video = ref.current;
    if (!video || !url || playing) return;
    const apply = () => { if (Math.abs(video.currentTime - seconds) > 0.12) video.currentTime = seconds; };
    if (video.readyState >= 1) {
      const timer = window.setTimeout(apply, 50);
      return () => window.clearTimeout(timer);
    }
    video.addEventListener("loadedmetadata", apply, { once: true });
    return () => video.removeEventListener("loadedmetadata", apply);
  }, [url, seconds, playing, shown]);

  // The film plays at normal speed, muted; the cursor is read from the film every 200 ms. The clip ends the play (the cursor stays inside the clip, on its last frame).
  const tick = useRef({ onTick, onEnd });
  useEffect(() => { tick.current = { onTick, onEnd }; });
  useEffect(() => {
    const video = ref.current;
    if (!playing || !video || !clip || !shown) return;
    video.muted = true;
    void video.play().catch(() => tick.current.onEnd());
    const timer = window.setInterval(() => {
      const at = clip.t_start + video.currentTime * 1000;
      if (video.ended || at >= clip.t_end - 1) { video.pause(); tick.current.onTick(Math.round(clip.t_end - 1)); tick.current.onEnd(); return; }
      if (!video.seeking) tick.current.onTick(Math.round(at));
    }, 200);
    return () => { window.clearInterval(timer); video.pause(); };
  }, [playing, clip, shown]);

  const first = filmClips(pack)[0];
  const firstAt = first ? roomClock(pack, first.t_start) : null;
  const stamp = filmStamp(pack, picture);
  const phase = live ? picture.phase : null;
  const holdsCaptions = hasCaptions(pack);
  const caption = picture.state === "fresh" && cc ? picture.caption : null;
  return (
    <div className="relative w-[30%] shrink-0" data-film-shell>
      <section data-zone="film" data-film-card data-film-state={picture.state} className="absolute inset-0 flex min-h-0 flex-col gap-1 overflow-hidden border border-zinc-700 bg-[#0a0c0d] p-1.5 text-zinc-200">
        <div className="flex shrink-0 items-center gap-2">
          <span data-film-camera className="min-w-0 flex-1 truncate font-mono text-[10px] font-bold tracking-[0.06em] text-zinc-300">{pack.video.label}</span>
          {holdsCaptions && <button type="button" data-film-cc aria-pressed={cc} aria-label={`${cc ? "Turn off" : "Turn on"} closed captions`} title="Closed captions" onClick={() => setCc((value) => !value)} className={`shrink-0 rounded-sm border px-1.5 py-0.5 font-mono text-[10px] font-bold tracking-wider ${cc ? "border-zinc-100 bg-zinc-100 text-zinc-950" : "border-zinc-600 bg-zinc-900 text-zinc-400 hover:bg-zinc-700"}`}>CC</button>}
          <button type="button" data-film-play onClick={onPlay} disabled={!playable} aria-pressed={playing} title="Play the film at normal speed" className={`flex shrink-0 items-center gap-1 rounded-sm border px-2 py-0.5 text-[11px] font-semibold disabled:opacity-40 ${playing ? "border-emerald-400 bg-emerald-400 text-zinc-950" : "border-zinc-600 bg-zinc-900 text-zinc-100 hover:bg-zinc-700"}`}>
            {playing ? <Pause className="size-3" aria-hidden="true" /> : <Play className="size-3" aria-hidden="true" />}{playing ? "Pause" : "Play film"}
          </button>
        </div>
        {shown && url && (
          <button type="button" data-film-picture data-film-dim={old ? "" : undefined} disabled={!onOpen} onClick={() => onOpen?.(Math.round(live ? picture.at : 0))} title="Open the film here" className="relative block min-h-[72px] flex-1 overflow-hidden bg-black disabled:cursor-default">
            <span className="absolute inset-0 block" data-film-image style={old ? { filter: "grayscale(1) brightness(.4)" } : undefined}>
              <video key={url} ref={ref} src={url} muted playsInline preload={clip && clip.t_end - clip.t_start > 300000 ? "metadata" : "auto"} onError={(event) => { if (event.currentTarget.getAttribute("src")) setFailed(url); }} className="pointer-events-none absolute inset-0 h-full w-full object-contain" aria-label="Film at the cursor" />
              {pack.video.masks?.length ? <FilmMasks key={`masks-${url}`} masks={pack.video.masks} videoRef={ref} /> : null}
            </span>
            {picture.state === "old" && <span data-film-age className="pointer-events-none absolute left-1.5 top-1.5 bg-black/80 px-1.5 py-0.5 font-mono text-[11px] font-bold text-zinc-300">{filmAge(picture.ageMs)}</span>}
          </button>
        )}
        {picture.state === "none" && firstAt !== null && (
          <div data-film-empty className="flex min-h-0 flex-1 flex-col items-center justify-center gap-0.5 text-center text-zinc-500">
            <p className="text-[13px] font-semibold">No picture yet</p>
            <p className="text-[12px]">First picture at {firstAt}</p>
          </div>
        )}
        {picture.state === "before" && (
          <div data-film-before className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1.5 text-center text-zinc-400">
            <p data-film-starts className="text-[13px] font-semibold">{`${pack.video.kind === "lap" ? "Laparoscope" : "Light camera"} recording starts ${roomClock(pack, picture.startsAt, true) ?? `${Math.floor(picture.startsAt / 60000)} min`}`}</p>
            {onJump && <button type="button" data-film-jump onClick={() => onJump(picture.startsAt)} className="rounded-sm border border-zinc-600 bg-zinc-900 px-2 py-0.5 text-[11px] font-semibold text-zinc-100 hover:bg-zinc-700">Jump to the film</button>}
          </div>
        )}
        {shown && stamp && <p data-film-time className={`shrink-0 font-mono text-[11px] font-bold ${old ? "text-zinc-400" : "text-zinc-100"}`}>{stamp}</p>}
        {shown && phase && <p data-film-title className={`shrink-0 text-[12px] font-semibold leading-snug ${old ? "text-zinc-400" : "text-zinc-100"}`}>{phase}</p>}
        {shown && caption && <p data-film-caption className="shrink-0 text-[11px] leading-snug text-zinc-300">{caption}</p>}
      </section>
    </div>
  );
}
