import type { CasePack, CaptionCue } from "@/lib/case-types";

/** One full film as the manifest declares it: `film.full` is one of these or a list of them. Times are case milliseconds (t_start_ms = where the tape starts in the case). */
export type FullFilmDecl = { media: string; t_start_ms: number; duration_ms: number; camera?: string };

/** A full film as the pack exposes it (pack.media.fieldFull): the whole tape, placed at its true span of the case. `media` is the path inside the pack. */
export type FullFilm = { media: string; camera?: string; available: boolean; url: string; t_start: number; t_end: number };

/** The declarations of a manifest `film` block: valid entries only (a media path inside the pack's media folder, a start at or after 0, a duration above 0). Accepts one object or a list. */
export function parseFullDecls(film: unknown): FullFilmDecl[] {
  const full = film && typeof film === "object" ? (film as { full?: unknown }).full : undefined;
  const list = Array.isArray(full) ? full : full ? [full] : [];
  const out: FullFilmDecl[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const { media, t_start_ms: start, duration_ms: duration, camera } = item as Record<string, unknown>;
    if (typeof media !== "string" || !/^media\/[^\\]+$/.test(media) || media.split("/").some((part) => part === ".." || part === "." || part === "")) continue;
    if (typeof start !== "number" || !Number.isFinite(start) || start < 0) continue;
    if (typeof duration !== "number" || !Number.isFinite(duration) || duration <= 0) continue;
    out.push({ media, t_start_ms: start, duration_ms: duration, ...(typeof camera === "string" && camera ? { camera } : {}) });
  }
  return out;
}

/** The full films of a pack that can play (on disk), in list order. Empty when the pack declares none or the video kind is none. */
export function fullFilms(pack: CasePack): FullFilm[] {
  if (pack.video.kind === "none") return [];
  return (pack.media.fieldFull ?? []).filter((film) => film.available && film.t_end > film.t_start);
}

/** The full film that covers a case time (the first in the list when two cameras overlap), else null. */
export function fullFilmAt(pack: CasePack, t: number): FullFilm | null {
  return fullFilms(pack).find((film) => t >= film.t_start && t < film.t_end) ?? null;
}

/** The clips on disk that no full film covers entirely: they stay bars of their own (a second camera, a cut outside the tape) and stay playable. */
export function uncoveredClips(pack: CasePack) {
  return pack.media.fieldClips.filter((clip) => clip.available && clip.t_end > clip.t_start && !coveredByFull(pack, clip.t_start, clip.t_end));
}

/** One word for the camera on every surface: the manifest's `camera` of the first full film when given, else "Laparoscope" (lap) or "Light camera" (open). */
export function cameraLabel(pack: CasePack): string {
  return fullFilms(pack).find((film) => film.camera)?.camera ?? (pack.video.kind === "lap" ? "Laparoscope" : "Light camera");
}

/** True when a full film covers the whole stretch [a, b] of a clip: that clip is then a highlight, not a film of its own. */
export function coveredByFull(pack: CasePack, a: number, b: number): boolean {
  return fullFilms(pack).some((film) => a >= film.t_start && b <= film.t_end);
}

/**
 * The full-film caption tracks of a captions file: `full: [{ media, captions: [{ t_start_s, t_end_s, text }] }]`, seconds of that film, matched to a full film by its media path.
 * Returns case-time cues (film start + s * 1000), valid ones only, in time order, clipped to the film's span. A track for a film the pack does not declare is ignored.
 */
export function parseFullCaptions(value: unknown, films: Pick<FullFilm, "media" | "t_start" | "t_end">[]): CaptionCue[] {
  const list = value && typeof value === "object" ? (value as { full?: unknown }).full : undefined;
  if (!Array.isArray(list)) return [];
  const cues: CaptionCue[] = [];
  for (const track of list) {
    if (!track || typeof track !== "object") continue;
    const { media, captions } = track as { media?: unknown; captions?: unknown };
    const film = films.find((item) => item.media === media);
    if (!film || !Array.isArray(captions)) continue;
    for (const raw of captions) {
      if (!raw || typeof raw !== "object") continue;
      const { t_start_s: a, t_end_s: b, text } = raw as Record<string, unknown>;
      if (typeof a !== "number" || typeof b !== "number" || typeof text !== "string" || !Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b <= a || !text.trim()) continue;
      const t_start = film.t_start + a * 1000;
      const t_end = Math.min(film.t_end, film.t_start + b * 1000);
      if (t_end > t_start) cues.push({ clip_id: `full:${film.media}`, t_start, t_end, text: text.trim() });
    }
  }
  return cues.sort((x, y) => x.t_start - y.t_start);
}

/** The caption at a case time: a clip cue wins over a full-film cue that covers the same instant. */
export function captionAt(pack: Pick<CasePack, "captions">, t: number): string | null {
  const track = pack.captions;
  if (!track) return null;
  const cover = (cue: CaptionCue) => t >= cue.t_start && t < cue.t_end;
  return track.cues.find(cover)?.text ?? track.full?.find(cover)?.text ?? null;
}

/** The pack holds captions of any kind (clip cues or full-film cues). */
export const hasCaptions = (pack: Pick<CasePack, "captions">) => Boolean(pack.captions && (pack.captions.cues.length || pack.captions.full?.length));
