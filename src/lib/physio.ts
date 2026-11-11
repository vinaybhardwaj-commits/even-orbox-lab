import type { NumericPhysioKey, PhysioSample } from "./case-types";

/** A continuous-vitals tile may show a value no older than this. */
export const MAX_VITAL_AGE_MS = 30000;

type ContinuousKey = Exclude<NumericPhysioKey, "t">;

/**
 * Latest value of one continuous vital at or BEFORE t, no older than MAX_VITAL_AGE_MS.
 * Never a value from after t. Null when there is none.
 */
export function latestVital(physio: PhysioSample[], t: number, key: ContinuousKey): number | null {
  for (let i = physio.length - 1; i >= 0; i -= 1) {
    const sample = physio[i];
    if (sample.t > t) continue;
    if (t - sample.t > MAX_VITAL_AGE_MS) return null;
    if (sample[key] != null) return sample[key];
  }
  return null;
}

/** Arterial pressure from one sample: both sys and dia, same age rules as latestVital. */
export function latestArterial(physio: PhysioSample[], t: number): { sys: number; dia: number; map?: number } | null {
  for (let i = physio.length - 1; i >= 0; i -= 1) {
    const sample = physio[i];
    if (sample.t > t) continue;
    if (t - sample.t > MAX_VITAL_AGE_MS) return null;
    if (sample.sys !== null && sample.dia !== null) return { sys: sample.sys, dia: sample.dia, ...(sample.abp_map != null ? { map: sample.abp_map } : {}) };
  }
  return null;
}

/** Smallest gap that can lift the trace pen. */
export const MIN_TRACE_GAP_MS = 30000;
/** Largest gap the pen ever bridges. */
export const MAX_TRACE_GAP_MS = 120000;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Monitor numerics. FiCO2 and N2O are not among them: a row that holds only a gas reading is still a row with no vital. */
export const VITAL_KEYS: NumericPhysioKey[] = ["hr", "sys", "dia", "abp_map", "spo2", "etco2", "temp", "rr", "pulse", "pi", "nibp_sys", "nibp_dia", "nibp_map"];
/** Ventilator numerics: a Standby frame carries none. */
export const VENT_KEYS: NumericPhysioKey[] = ["ppeak", "pplat", "pmean", "peep", "vt_insp", "vt_exp", "mv", "compl", "resist", "fio2", "vent_rate"];

/** A row with no value for any key of the group (lead off written as rows; a ventilator on Standby). */
function emptyRow(sample: PhysioSample, group: NumericPhysioKey[]): boolean {
  return group.every((key) => (sample[key] ?? null) === null);
}

/**
 * SVG path of one trace. Only samples that carry a value for the key are joined: a row empty for this
 * vital (for example a cuff-only row) does not lift the pen, but a row empty for every vital does.
 * The pen lifts between two consecutive valid samples when their gap exceeds
 * min(120 s, max(30 s, 3x the median of the last 5 spacings that did not lift)); until one has not lifted,
 * the last 5 spacings of any kind stand in. Two consecutive spacings of similar size (within 2x) are a lasting
 * cadence and replace that basis, so a slower or faster rhythm that stays is learned. A sample with no
 * neighbour within that limit on either side is drawn as a dot (zero-length segment, round cap).
 */
export function tracePath(
  samples: PhysioSample[],
  key: Exclude<NumericPhysioKey, "t">,
  point: (t: number, value: number) => [number, number],
  /** The keys whose joint absence lifts the pen. Vitals by default; VENT_KEYS for the ventilator traces. */
  group: NumericPhysioKey[] = VITAL_KEYS,
): string {
  const valid: PhysioSample[] = [];
  const lifted: boolean[] = []; // lifted[i]: pen lifts between valid[i-1] and valid[i]
  const kept: number[] = []; // recent spacings that did not lift
  const recent: number[] = []; // recent spacings of any kind: the fallback until one has not lifted
  let broken = false;
  for (const sample of samples) {
    if (emptyRow(sample, group)) { broken = true; continue; }
    if (sample[key] == null) continue;
    if (valid.length) {
      const gap = sample.t - valid[valid.length - 1].t;
      const tail = recent.slice(-2);
      const lasting = tail.length === 2 && Math.max(...tail) <= 2 * Math.min(...tail);
      const basis = lasting ? tail : kept.length ? kept : recent;
      const limit = Math.min(MAX_TRACE_GAP_MS, Math.max(MIN_TRACE_GAP_MS, basis.length ? 3 * median(basis) : 0));
      const lift = broken || gap > limit;
      lifted[valid.length] = lift;
      if (gap > 0) { recent.push(gap); if (recent.length > 5) recent.shift(); }
      if (!lift && gap > 0) { kept.push(gap); if (kept.length > 5) kept.shift(); }
    }
    broken = false;
    valid.push(sample);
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
