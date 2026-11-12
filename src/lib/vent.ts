import type { AlarmSpan, PhysioSample } from "./case-types";
import { MAX_VITAL_AGE_MS, VENT_KEYS } from "./physio";
import { cleanRow, MAX_LAST_WINDOW_MS, type CleanRow, type Pressure } from "./vitals";

/** A ventilator mode run shorter than this does not count as a change (the contract's rule for phases). */
export const MIN_MODE_RUN_MS = 60000;

/** True when the rows hold any ventilator value (a mode, a state or a number). */
export function hasVentilator(physio: PhysioSample[]): boolean {
  return physio.some((sample) => sample.vent_mode != null || sample.vent_state != null || VENT_KEYS.some((key) => sample[key] != null));
}

/** Frame label: the mode of a Running frame, "Standby" for a Standby frame, null when the row carries no ventilator frame. */
function frameLabel(sample: PhysioSample): string | null {
  const state = sample.vent_state?.toLowerCase();
  if (state === "standby") return "Standby";
  if (sample.vent_mode) return sample.vent_mode;
  return state === "running" ? "Running" : null;
}

export type ModeRun = { mode: string; t_start: number; t_end: number };

/**
 * Ventilator runs from the rows: consecutive frames of one label (a mode, or Standby); rows without a ventilator frame do
 * not break a run. A run shorter than
 * MIN_MODE_RUN_MS (the time its own frames cover) is not a change unless it is the last run; it joins the run before it.
 * A run ends at the next run's first frame, or one frame spacing after its last frame.
 */
export function modeRuns(physio: PhysioSample[]): ModeRun[] {
  const frames = physio.flatMap((sample) => { const label = frameLabel(sample); return label ? [{ t: sample.t, label }] : []; });
  if (!frames.length) return [];
  const spacing = (() => {
    const gaps = frames.slice(1).map((frame, i) => frame.t - frames[i].t).filter((gap) => gap > 0).sort((a, b) => a - b);
    return gaps.length ? gaps[gaps.length >> 1] : 10000;
  })();
  type Raw = { mode: string; t_start: number; last: number };
  const raw: Raw[] = [];
  for (const frame of frames) {
    const run = raw[raw.length - 1];
    if (run && run.mode === frame.label) run.last = frame.t;
    else raw.push({ mode: frame.label, t_start: frame.t, last: frame.t });
  }
  // The length of a run is the time its own frames cover, not the time to the next frame.
  const lengthOf = (run: Raw) => run.last - run.t_start + spacing;
  // Drop short runs (not the last); the run before takes their time. The first run is kept so the record starts somewhere.
  const kept: Raw[] = [];
  raw.forEach((run, i) => {
    const short = lengthOf(run) < MIN_MODE_RUN_MS && i !== raw.length - 1 && kept.length > 0;
    if (short) { kept[kept.length - 1].last = run.last; return; }
    const before = kept[kept.length - 1];
    if (before && before.mode === run.mode) before.last = run.last;
    else kept.push({ ...run });
  });
  return kept.map((run, i) => ({ mode: run.mode, t_start: run.t_start, t_end: kept[i + 1] ? kept[i + 1].t_start : run.last + spacing }));
}

/** Mode shown at t: the latest frame at or before t, no older than the tile age limit. "Standby" or a mode name, or null. */
export function modeAt(physio: PhysioSample[], t: number): string | null {
  for (let i = physio.length - 1; i >= 0; i -= 1) {
    const sample = physio[i];
    if (sample.t > t) continue;
    if (t - sample.t > MAX_VITAL_AGE_MS) return null;
    const label = frameLabel(sample);
    if (label) return label;
  }
  return null;
}

/** Latest I:E text at or before t (same age limit). */
export function ieAt(physio: PhysioSample[], t: number): string | null {
  for (let i = physio.length - 1; i >= 0; i -= 1) {
    const sample = physio[i];
    if (sample.t > t) continue;
    if (t - sample.t > MAX_VITAL_AGE_MS) return null;
    if (sample.ie != null) return sample.ie;
  }
  return null;
}

/**
 * Pulse worth a tile beside HR: the latest row at or before t, within the age limit, that has both, when they differ
 * by more than 5. Null otherwise (including when either is missing).
 */
export function differingPulse(physio: PhysioSample[], t: number): { hr: number; pulse: number } | null {
  for (let i = physio.length - 1; i >= 0; i -= 1) {
    const sample = physio[i];
    if (sample.t > t) continue;
    if (t - sample.t > MAX_VITAL_AGE_MS) return null;
    if (sample.hr != null && sample.pulse != null) return Math.abs(sample.hr - sample.pulse) > 5 ? { hr: sample.hr, pulse: sample.pulse } : null;
  }
  return null;
}

export type LastValue = { label: string; text: string; t: number };

/**
 * The last recorded value of each monitor number, with its time (case clock). The pack rule: only rows from the last 5 minutes
 * inside the patient window (`window`; default the last 5 minutes of the rows), values inside the plausibility bounds, an SpO2 from a bucket
 * whose pulse is out of bounds dropped, arterial pressure first. A value older than the window is not shown.
 */
export function lastRecorded(physio: PhysioSample[], window?: { start: number; end: number } | null): LastValue[] {
  const endT = window?.end ?? (physio.length ? physio[physio.length - 1].t : 0);
  const startT = window?.start ?? endT - MAX_LAST_WINDOW_MS;
  const rows = physio.filter((sample) => sample.t >= startT && sample.t <= endT).map(cleanRow);
  const out: LastValue[] = [];
  const last = (pick: (row: CleanRow) => string | null) => {
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const text = pick(rows[i]);
      if (text !== null) return { text, t: rows[i].t };
    }
    return null;
  };
  const pressure = (p: Pressure | null) => (p ? `${p.sys}/${p.dia}${p.map != null ? ` (${p.map})` : ""}` : null);
  const picks: [string, (row: CleanRow) => string | null][] = [
    ["ABP", (r) => pressure(r.art)],
    ["HR", (r) => (r.hr != null ? String(r.hr) : null)],
    ["SpO₂", (r) => (r.spo2 != null ? `${r.spo2}%` : null)],
    ["NIBP", (r) => (r.cuff ? `${r.cuff.sys}/${r.cuff.dia}` : null)],
    ["EtCO₂", (r) => (r.etco2 != null ? String(r.etco2) : null)],
    ["RR", (r) => (r.rr != null ? String(r.rr) : null)],
  ];
  for (const [label, pick] of picks) {
    const found = last(pick);
    if (found) out.push({ label, ...found });
  }
  return out;
}

/** The ventilator at the end of the record: the last running mode, and whether the final frame is Standby. */
export function ventAtEnd(physio: PhysioSample[]): { mode: string; since: number; standbySince: number | null } | null {
  const runs = modeRuns(physio);
  const running = [...runs].reverse().find((run) => run.mode !== "Standby");
  if (!running) return null;
  const final = runs[runs.length - 1];
  return { mode: running.mode, since: running.t_start, standbySince: final.mode === "Standby" ? final.t_start : null };
}

/** The question, in words: peak airway pressure maximum with its time, from ppeak rows. */
export function maxOf(physio: PhysioSample[], key: "ppeak" | "pplat"): { value: number; t: number } | null {
  let best: { value: number; t: number } | null = null;
  for (const sample of physio) {
    const value = sample[key];
    if (value != null && (best === null || value > best.value)) best = { value, t: sample.t };
  }
  return best;
}

export function minOf(physio: PhysioSample[], key: "spo2"): { value: number; t: number } | null {
  let best: { value: number; t: number } | null = null;
  for (const sample of physio) {
    const value = sample[key];
    if (value != null && (best === null || value < best.value)) best = { value, t: sample.t };
  }
  return best;
}

/** Count of alarms by display label, most frequent first, then by label. */
export function alarmCounts(alarms: AlarmSpan[]): { label: string; count: number; ids: string[] }[] {
  const map = new Map<string, { label: string; count: number; ids: string[] }>();
  for (const alarm of alarms) {
    const item = map.get(alarm.label) ?? { label: alarm.label, count: 0, ids: [] };
    item.count += 1;
    item.ids.push(alarm.id);
    map.set(alarm.label, item);
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

export type AlarmCluster = { id: string; items: AlarmSpan[]; t_start: number; t_end: number; priority: NonNullable<AlarmSpan["priority"]> | undefined };

const PRIORITY_RANK = { none: 0, low: 1, medium: 2, high: 3 } as const;

/** Highest priority of a set; undefined when no span carries one. */
export function topPriority(items: AlarmSpan[]): AlarmSpan["priority"] {
  let best: AlarmSpan["priority"];
  for (const item of items) if (item.priority && (!best || PRIORITY_RANK[item.priority] > PRIORITY_RANK[best])) best = item.priority;
  return best;
}

/**
 * Marks that overlap, or lie closer than `gapMs`, merge into one cluster; a cluster of one is a plain mark.
 * The gap is a fraction of the case, so the lane reads the same at any width.
 */
export function clusterAlarms(spans: AlarmSpan[], gapMs: number): AlarmCluster[] {
  const sorted = [...spans].sort((a, b) => a.t_start - b.t_start || a.t_end - b.t_end);
  const clusters: AlarmCluster[] = [];
  for (const span of sorted) {
    const last = clusters[clusters.length - 1];
    if (last && span.t_start <= last.t_end + gapMs) {
      last.items.push(span);
      last.t_end = Math.max(last.t_end, span.t_end);
    } else clusters.push({ id: "", items: [span], t_start: span.t_start, t_end: span.t_end, priority: undefined });
  }
  clusters.forEach((cluster, i) => { cluster.id = `cluster-${i + 1}`; cluster.priority = topPriority(cluster.items); });
  return clusters;
}

/**
 * A physio event that is one of the alarm spans: it starts with the span (within 1.5 s) and ends with it, or the span
 * is still active at the end of the record. The ALARMS lane holds it; the event lane does not draw it twice.
 */
export function isAlarmEcho(alarms: AlarmSpan[], event: { kind: string; t_start: number; t_end: number }): boolean {
  return event.kind === "physio" && alarms.some((alarm) => Math.abs(alarm.t_start - event.t_start) <= 1500 && (alarm.still_active || Math.abs(alarm.t_end - event.t_end) <= 1500));
}
