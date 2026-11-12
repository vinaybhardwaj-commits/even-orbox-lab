/** A rectangle in fractions of the film frame (0 to 1, from the top left). */
export type FilmMask = { x: number; y: number; w: number; h: number };

/**
 * Viewer-side table for films whose pack does not yet carry `video.masks` in its manifest (packs are not edited here; the pack builder
 * moves these into the manifest later, and a manifest list wins). Keyed by case id.
 * Open facial repair: the camera's burned-in "2022-08-15 hh:mm:ss" sits at x 708-876, y 48-63 of the 900x720 frame; the rect adds a margin.
 */
export const FILM_MASKS_BY_CASE: Record<string, FilmMask[]> = {
  "open-maxfac-hyled": [{ x: 0.765, y: 0.052, w: 0.225, h: 0.05 }],
};

const unit = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;

/** The masks a manifest declares (valid rects only), else the viewer table's for this case id, else none. */
export function filmMasks(declared: unknown, caseId: string | undefined): FilmMask[] {
  if (Array.isArray(declared)) {
    return declared.filter((m): m is FilmMask => Boolean(m) && unit(m.x) && unit(m.y) && unit(m.w) && unit(m.h) && m.w > 0 && m.h > 0 && m.x + m.w <= 1.0001 && m.y + m.h <= 1.0001);
  }
  return (caseId && FILM_MASKS_BY_CASE[caseId]) || [];
}
