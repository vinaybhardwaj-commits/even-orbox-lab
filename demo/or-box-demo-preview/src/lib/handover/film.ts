import type { CasePack } from "@/lib/case-types";
import { roomClock } from "@/lib/milestones";
import { filmBars } from "@/lib/handover/timeline";
import { captionAt, fullFilms } from "@/lib/film-full";

/** One clip of the film as the panel plays it: the file and the case time it starts and ends at. */
export type FilmClip = { url: string; t_start: number; t_end: number };

/**
 * The picture the film panel shows for a cursor time. ONE function: a live feed later replaces `filmPictureAt` and nothing else.
 * - `fresh`: the cursor stands inside a clip; `at` is the cursor and `seconds` the second of the file.
 * - `old`: the cursor stands where no film exists; the picture is the last frame of the last clip that ended before the cursor (`at` is its time).
 * - `before`: the pack has a full film and the cursor stands before the first one starts (the camera was not recording); `startsAt` is where it starts, `clip` is that film.
 * - `none`: no film at or before the cursor (before the first film of the case).
 * Nothing from after the cursor is ever returned.
 */
export type FilmPicture =
  | { state: "fresh"; url: string; seconds: number; at: number; clip: FilmClip; phase: string | null; caption: string | null }
  | { state: "old"; url: string; seconds: number; at: number; clip: FilmClip; phase: string | null; caption: null; ageMs: number }
  | { state: "before"; url: string; startsAt: number; clip: FilmClip }
  | { state: "none" };

/** The last frame of a clip lies this far before its end. */
const LAST_FRAME_MS = 500;

/** The clips of the pack that hold film, in time order. A pack with one film for the whole case gives one clip. */
export function filmClips(pack: CasePack): FilmClip[] {
  return filmBars(pack).slice().sort((a, b) => a.t_start - b.t_start);
}

/** The phase that holds time `t` (the shortest, when phases overlap), else null. */
function phaseAt(pack: CasePack, t: number): string | null {
  const held = pack.phases.filter((phase) => t >= phase.t_start && t < phase.t_end).sort((a, b) => (a.t_end - a.t_start) - (b.t_end - b.t_start));
  return held[0]?.label ?? null;
}

export function filmPictureAt(pack: CasePack, cursor: number): FilmPicture {
  const clips = filmClips(pack);
  const inside = filmBars(pack).find((clip) => cursor >= clip.t_start && cursor < clip.t_end); // list order: where two films overlap the first declared wins
  if (inside) {
    const caption = captionAt(pack, cursor);
    return { state: "fresh", url: inside.url, seconds: Math.max(0, (cursor - inside.t_start) / 1000), at: cursor, clip: inside, phase: phaseAt(pack, cursor), caption };
  }
  const before = clips.filter((clip) => clip.t_end <= cursor).at(-1);
  if (!before) {
    const first = fullFilms(pack).length ? clips[0] : null;
    return first ? { state: "before", url: first.url, startsAt: first.t_start, clip: first } : { state: "none" };
  }
  const at = before.t_end - LAST_FRAME_MS;
  return { state: "old", url: before.url, seconds: Math.max(0, (at - before.t_start) / 1000), at, clip: before, phase: phaseAt(pack, at), caption: null, ageMs: cursor - at };
}

/** The first clip that starts after `t`, or null. */
export const nextClipAfter = (pack: CasePack, t: number): FilmClip | null => filmClips(pack).find((clip) => clip.t_start > t) ?? null;

/** "6 s ago" under a minute (whole seconds, at least 1); from a minute whole minutes rounded down ("3 min ago"); an hour or more reads "1 h 5 min ago". */
export function filmAge(ageMs: number): string {
  if (ageMs < 60000) return `${Math.max(1, Math.floor(ageMs / 1000))} s ago`;
  const minutes = Math.floor(ageMs / 60000);
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""} ago` : `${minutes} min ago`;
}

/** The line under a picture: the clock time of the picture, with its age when it is old. */
export function filmStamp(pack: CasePack, picture: FilmPicture): string | null {
  if (picture.state === "none" || picture.state === "before") return null;
  const clock = roomClock(pack, picture.at, picture.state === "fresh") ?? `${Math.floor(picture.at / 60000)} min`;
  return picture.state === "fresh" ? clock : `Picture from ${clock} · ${filmAge(picture.ageMs)}`;
}
