import type { PhysioSample } from "./case-types";

/** Plausibility bounds the pack builder uses (inclusive). A reading outside them is an artefact, not a vital. */
export const BOUNDS = {
  spo2: [50, 100],
  hr: [30, 250],
  pulse: [30, 250],
  etco2: [10, 100],
  rr: [4, 60],
  temp: [30, 45],
  nibpSys: [50, 260],
  nibpDia: [20, 160],
  sys: [40, 260],
  dia: [15, 140],
  map: [25, 170],
} as const satisfies Record<string, readonly [number, number]>;

const within = (value: number | null | undefined, [lo, hi]: readonly [number, number]): value is number => value != null && value >= lo && value <= hi;

export type Pressure = { sys: number; dia: number; map: number | null };

/** One monitor row after the bounds: only the values that stand. */
export type CleanRow = {
  t: number;
  hr: number | null;
  pulse: number | null;
  spo2: number | null;
  etco2: number | null;
  rr: number | null;
  temp: number | null;
  art: Pressure | null;
  cuff: Pressure | null;
};

/**
 * A row with the pack's bounds applied: SpO2 50-100 (dropped when the same bucket's pulse is outside 30-250, a probe off the finger),
 * heart rate and pulse 30-250, EtCO2 10-100, respiratory rate 4-60, arterial systolic 40-260 / diastolic 15-140 / mean 25-170 with diastolic below systolic,
 * cuff systolic 50-260 / diastolic 20-160 with diastolic below systolic.
 */
export function cleanRow(s: PhysioSample): CleanRow {
  const pulseBad = s.pulse != null && !within(s.pulse, BOUNDS.pulse);
  const art = s.sys != null && s.dia != null && within(s.sys, BOUNDS.sys) && within(s.dia, BOUNDS.dia) && s.dia < s.sys && (s.abp_map == null || within(s.abp_map, BOUNDS.map))
    ? { sys: s.sys, dia: s.dia, map: s.abp_map ?? null }
    : null;
  const cuff = s.nibp_sys != null && s.nibp_dia != null && within(s.nibp_sys, BOUNDS.nibpSys) && within(s.nibp_dia, BOUNDS.nibpDia) && s.nibp_dia < s.nibp_sys
    ? { sys: s.nibp_sys, dia: s.nibp_dia, map: s.nibp_map ?? null }
    : null;
  return {
    t: s.t,
    hr: within(s.hr, BOUNDS.hr) ? s.hr : null,
    pulse: within(s.pulse, BOUNDS.pulse) ? s.pulse : null,
    spo2: !pulseBad && within(s.spo2, BOUNDS.spo2) ? s.spo2 : null,
    etco2: within(s.etco2, BOUNDS.etco2) ? s.etco2 : null,
    rr: within(s.rr, BOUNDS.rr) ? s.rr : null,
    temp: within(s.temp, BOUNDS.temp) ? s.temp : null,
    art,
    cuff,
  };
}

export const MAX_LAST_WINDOW_MS = 5 * 60000;
