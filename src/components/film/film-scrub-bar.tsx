"use client";

import { Fragment, useRef } from "react";
import { useStamp } from "@/components/timeline/clock";

/** Width of the break drawn where the film has a gap. */
const BREAK_PX = 14;

type Segment = { start: number; end: number };

/** Case time to a position on the bar: 0 to 1 over the film's own length, with the number of breaks before it. */
function place(segments: Segment[], total: number, ms: number) {
  let before = 0;
  for (let i = 0; i < segments.length; i += 1) {
    const { start, end } = segments[i];
    if (ms < start) return { frac: before / total, breaks: i };
    if (ms < end) return { frac: (before + ms - start) / total, breaks: i };
    before += end - start;
  }
  return { frac: 1, breaks: Math.max(0, segments.length - 1) };
}

/** A pointer position on the bar to case time. A position over a break lands on the start of the next stretch. */
function timeAt(segments: Segment[], total: number, x: number, width: number) {
  const usable = Math.max(1, width - BREAK_PX * Math.max(0, segments.length - 1));
  let cursor = 0;
  for (let i = 0; i < segments.length; i += 1) {
    const { start, end } = segments[i];
    const w = ((end - start) / total) * usable;
    if (x < cursor + w) return start + Math.max(0, (x - cursor) / w) * (end - start);
    cursor += w;
    if (x < cursor + BREAK_PX && i < segments.length - 1) return segments[i + 1].start;
    cursor += BREAK_PX;
  }
  return segments[segments.length - 1].end - 1;
}

/** The next time 5 s away inside the film: a step that lands in a gap goes to the edge of the next stretch in that direction. */
export function stepFilm(segments: Segment[], ms: number, delta: number) {
  if (!segments.length) return ms;
  const target = ms + delta;
  if (segments.some((s) => target >= s.start && target < s.end)) return target;
  if (delta > 0) return segments.find((s) => s.start > target)?.start ?? segments[segments.length - 1].end - 1;
  const earlier = [...segments].reverse().find((s) => s.end <= target);
  return earlier ? earlier.end - 1 : segments[0].start;
}

/**
 * One scrub bar for the whole film: every stretch of film in order, a break where the film has a gap, the clock time of each
 * stretch under it. Drag to scrub; the arrow keys step 5 s; the clock time of the frame is always written beside the bar.
 */
export function FilmScrubBar({ segments, playhead, onSeek, marks = [] }: { segments: Segment[]; playhead: number; onSeek: (ms: number) => void; marks?: { id: string; title: string; t_start: number; t_end: number }[] }) {
  const stamp = useStamp(true);
  const stampShort = useStamp(false);
  const ref = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const total = segments.reduce((sum, s) => sum + (s.end - s.start), 0);
  if (!segments.length || total <= 0) return null;
  const breaks = segments.length - 1;
  const calc = (frac: number, count: number) => `calc((100% - ${breaks * BREAK_PX}px) * ${frac} + ${count * BREAK_PX}px)`;
  const at = place(segments, total, playhead);
  const seekTo = (event: React.PointerEvent) => {
    const box = ref.current?.getBoundingClientRect();
    if (box) onSeek(Math.round(timeAt(segments, total, event.clientX - box.left, box.width)));
  };
  return (
    <div className="flex items-start gap-3" data-film-scrub>
      <div className="min-w-0 flex-1">
        <div
          ref={ref}
          role="slider"
          tabIndex={0}
          aria-label="Film time"
          aria-valuemin={segments[0].start}
          aria-valuemax={segments[segments.length - 1].end}
          aria-valuenow={Math.round(playhead)}
          aria-valuetext={stamp(playhead)}
          data-film-bar
          className="relative flex h-9 cursor-pointer touch-none select-none items-stretch outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
          onPointerDown={(event) => { dragging.current = true; event.currentTarget.setPointerCapture(event.pointerId); seekTo(event); }}
          onPointerMove={(event) => { if (dragging.current) seekTo(event); }}
          onPointerUp={() => { dragging.current = false; }}
          onPointerCancel={() => { dragging.current = false; }}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft") { event.preventDefault(); event.stopPropagation(); onSeek(stepFilm(segments, playhead, -5000)); }
            if (event.key === "ArrowRight") { event.preventDefault(); event.stopPropagation(); onSeek(stepFilm(segments, playhead, 5000)); }
          }}
        >
          {segments.map((segment, index) => (
            <Fragment key={segment.start}>
              {index > 0 && <div data-film-break className="shrink-0 border-x border-zinc-700 bg-[repeating-linear-gradient(135deg,#27272a_0_3px,#0c0f10_3px_6px)]" style={{ width: BREAK_PX }} title={`No film from ${stampShort(segments[index - 1].end)} to ${stampShort(segment.start)}`} />}
              <div data-film-segment={segment.start} className="my-2 min-w-0 bg-zinc-600" style={{ flex: `${segment.end - segment.start} 1 0` }} />
            </Fragment>
          ))}
          {marks.map((mark) => {
            const a = place(segments, total, mark.t_start);
            const widthFrac = Math.max(0, mark.t_end - mark.t_start) / total;
            return (
              <div key={mark.id} data-film-highlight={mark.id} title={`${mark.title} · ${stampShort(mark.t_start)}`} className="absolute bottom-0 top-0 my-1 min-w-[4px] cursor-pointer bg-amber-300/90" style={{ left: calc(a.frac, a.breaks), width: calc(widthFrac, 0) }} onPointerDown={(event) => { event.stopPropagation(); onSeek(mark.t_start); }} />
            );
          })}
          <div data-film-cursor className="pointer-events-none absolute bottom-0 top-0 w-0.5 -translate-x-1/2 bg-sky-400" style={{ left: calc(at.frac, at.breaks) }} />
        </div>
        <div className="relative h-4" aria-hidden="true">
          {segments.map((segment) => {
            const p = place(segments, total, segment.start);
            const widthFrac = (segment.end - segment.start) / total;
            // A stretch under 4 % of the film is too narrow to carry its time.
            return widthFrac < 0.04 ? null : (
              <span key={segment.start} data-film-segment-time className="absolute top-0.5 block overflow-hidden whitespace-nowrap font-mono text-[9px] text-zinc-500" style={{ left: calc(p.frac, p.breaks), width: calc(widthFrac, 0) }}>{stampShort(segment.start)}</span>
            );
          })}
        </div>
      </div>
      <span className="shrink-0 pt-2 font-mono text-xs font-semibold text-zinc-200" data-film-clock>{stamp(playhead)}</span>
    </div>
  );
}
