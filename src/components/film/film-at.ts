import type { CasePack } from "@/lib/case-types";

/** The film that would play at the playhead, or null. Captions follow this, never the clip schedule alone. */
export function filmAt(pack: CasePack, playhead: number) {
  if (pack.video.kind === "none") return null;
  if (pack.media.fieldProxy?.available) return pack.media.fieldProxy;
  const scheduled = pack.media.fieldClips.find((clip) => playhead >= clip.t_start && playhead < clip.t_end);
  return scheduled?.available ? scheduled : null;
}

/** filmAt, but a clip that failed to load counts as no film. */
export function playableFilmAt(pack: CasePack, playhead: number, failedUrl: string) {
  const film = filmAt(pack, playhead);
  return film && film.url !== failedUrl ? film : null;
}

/** The pack holds film a viewer can play: a whole-case proxy or at least one clip that is on disk. */
export function hasFilm(pack: CasePack) {
  return pack.video.kind !== "none" && Boolean(pack.media.fieldProxy?.available || pack.media.fieldClips.some((clip) => clip.available));
}

/** The stretches of film in time order, in case milliseconds. A whole-case proxy is one stretch. */
export function filmSegments(pack: CasePack): { start: number; end: number }[] {
  if (pack.video.kind === "none") return [];
  if (pack.media.fieldProxy?.available) return [{ start: 0, end: pack.manifest.clock.duration_ms }];
  return pack.media.fieldClips.filter((clip) => clip.available && clip.t_end > clip.t_start).map((clip) => ({ start: clip.t_start, end: clip.t_end })).sort((a, b) => a.start - b.start);
}
