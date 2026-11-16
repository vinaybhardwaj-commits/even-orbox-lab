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
