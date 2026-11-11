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

/** Smallest gap that can lift the trace pen. */
export const MIN_TRACE_GAP_MS = 30000;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * SVG path of one trace. Only samples that carry a value for the key are joined: a row empty for this
 * vital (for example a cuff-only row) does not lift the pen. The pen lifts between two consecutive valid
 * samples when their gap exceeds max(30 s, 3x the median of the 5 spacings before it). A sample with no
 * neighbour within that limit on either side is drawn as a dot (zero-length segment, round cap).
 */
export function tracePath(
  samples: PhysioSample[],
  key: "hr" | "sys" | "dia" | "spo2",
  point: (t: number, value: number) => [number, number],
): string {
  const valid = samples.filter((sample) => sample[key] !== null);
  const lifted: boolean[] = []; // lifted[i]: pen lifts between valid[i-1] and valid[i]
  for (let i = 1; i < valid.length; i += 1) {
    const before: number[] = [];
    for (let j = i - 1; j >= 1 && before.length < 5; j -= 1) {
      const d = valid[j].t - valid[j - 1].t;
      if (d > 0) before.push(d);
    }
    const limit = Math.max(MIN_TRACE_GAP_MS, before.length ? 3 * median(before) : 0);
    lifted[i] = valid[i].t - valid[i - 1].t > limit;
  }
  const parts: string[] = [];
  valid.forEach((sample, i) => {
    const startsRun = i === 0 || lifted[i];
    const endsRun = i === valid.length - 1 || lifted[i + 1];
    const [x, y] = point(sample.t, sample[key] as number);
    if (startsRun && endsRun) parts.push(`M${x.toFixed(1)},${y.toFixed(1)}h0.01`);
    else parts.push(`${startsRun ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`);
  });
  return parts.join(" ");
}
