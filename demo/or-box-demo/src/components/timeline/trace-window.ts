import type { CasePack, PhysioSample } from "@/lib/case-types";

export function hasArterial(physio: PhysioSample[]) {
  return physio.some((sample) => sample.sys !== null || sample.dia !== null);
}

export function windowSamples(physio: PhysioSample[], from: number, to: number) {
  const first = physio.findIndex((sample) => sample.t >= from);
  if (first < 0) return physio.slice(-1);
  let end = first;
  while (end < physio.length && physio[end].t <= to) end += 1;
  return physio.slice(Math.max(0, first - 1), Math.min(physio.length, end + 1));
}

/** Typical spacing of the first monitor rows, 0 when there are too few. */
export function sampleSpacing(physio: PhysioSample[]) {
  const gaps: number[] = [];
  for (let i = 1; i < Math.min(physio.length, 201); i += 1) {
    const gap = physio[i].t - physio[i - 1].t;
    if (gap > 0) gaps.push(gap);
  }
  gaps.sort((a, b) => a - b);
  return gaps.length ? gaps[gaps.length >> 1] : 0;
}

export function traceWindow(pack: CasePack, playhead: number) {
  const duration = pack.manifest.clock.duration_ms;
  const clip = pack.media.fieldClips.find((item) => item.available && playhead >= item.t_start && playhead < item.t_end);
  // A pack with no film and slow monitor rows (10 s) shows at least 60 samples, so cuff readings come into view.
  const slow = pack.video.kind === "none" ? 60 * sampleSpacing(pack.physio) : 0;
  const span = Math.min(duration, Math.max(180000, slow, clip ? clip.t_end - clip.t_start : 0));
  let from = playhead - span / 2;
  let to = playhead + span / 2;
  if (from < 0) { to -= from; from = 0; }
  if (to > duration) { from = Math.max(0, from - (to - duration)); to = duration; }
  return { from, to };
}

/** [min, max] of the values with 12% padding each side and at least `minSpan` wide. A pack with no values gets [0, minSpan]. */
export function valueRange(values: (number | null)[], minSpan: number): [number, number] {
  const data = values.filter((value): value is number => value !== null && Number.isFinite(value));
  if (!data.length) return [0, minSpan];
  const lo = Math.min(...data);
  const hi = Math.max(...data);
  const pad = Math.max((hi - lo) * 0.12, 0);
  const centre = (lo + hi) / 2;
  const half = Math.max((hi - lo) / 2 + pad, minSpan / 2);
  return [centre - half, centre + half];
}
