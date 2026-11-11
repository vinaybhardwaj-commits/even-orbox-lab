import type { PhysioSample } from "./case-types";

/** A continuous-vitals tile may show a value no older than this. */
export const MAX_VITAL_AGE_MS = 30000;

type ContinuousKey = "hr" | "sys" | "dia" | "spo2" | "etco2" | "temp" | "rr";

/**
 * Latest value of one continuous vital at or BEFORE t, no older than MAX_VITAL_AGE_MS.
 * Never a value from after t. Null when there is none.
 */
export function latestVital(physio: PhysioSample[], t: number, key: ContinuousKey): number | null {
  for (let i = physio.length - 1; i >= 0; i -= 1) {
    const sample = physio[i];
    if (sample.t > t) continue;
    if (t - sample.t > MAX_VITAL_AGE_MS) return null;
    if (sample[key] !== null) return sample[key];
  }
  return null;
}

/** Arterial pressure from one sample: both sys and dia, same age rules as latestVital. */
export function latestArterial(physio: PhysioSample[], t: number): { sys: number; dia: number } | null {
  for (let i = physio.length - 1; i >= 0; i -= 1) {
    const sample = physio[i];
    if (sample.t > t) continue;
    if (t - sample.t > MAX_VITAL_AGE_MS) return null;
    if (sample.sys !== null && sample.dia !== null) return { sys: sample.sys, dia: sample.dia };
  }
  return null;
}

/** 3x the median spacing between consecutive samples of the pack. Infinity when there are fewer than 2 samples. */
export function gapLimitMs(physio: PhysioSample[]): number {
  const diffs: number[] = [];
  for (let i = 1; i < physio.length; i += 1) {
    const d = physio[i].t - physio[i - 1].t;
    if (d > 0) diffs.push(d);
  }
  if (!diffs.length) return Infinity;
  diffs.sort((a, b) => a - b);
  const mid = diffs.length >> 1;
  const median = diffs.length % 2 ? diffs[mid] : (diffs[mid - 1] + diffs[mid]) / 2;
  return 3 * median;
}

/** SVG path of one trace. The pen lifts at nulls and across any time gap longer than gapMs. */
export function tracePath(
  samples: PhysioSample[],
  key: "hr" | "sys" | "dia" | "spo2",
  gapMs: number,
  point: (t: number, value: number) => [number, number],
): string {
  let pen = false;
  let lastT = -Infinity;
  const parts: string[] = [];
  for (const sample of samples) {
    const value = sample[key];
    if (sample.t - lastT > gapMs) pen = false;
    lastT = sample.t;
    if (value === null) { pen = false; continue; }
    const [x, y] = point(sample.t, value);
    parts.push(`${pen ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`);
    pen = true;
  }
  return parts.join(" ");
}
