import type { AlarmSpan, CasePack, PhysioSample } from "@/lib/case-types";
import { afterTheatreMs, caseStartMs } from "@/lib/record-v2";
import { isMilestoneEcho, roomClock } from "@/lib/milestones";
import { hasKinds, isClinical } from "@/lib/transcript";
import { inputsAt, momentOf, packAsOf } from "./asof";
import { isAlarmEcho } from "@/lib/vent";
import { courseOf } from "./record";
import { entryKey, lineOf, type Intervention, type InterventionGroup } from "./interventions";
import { isLogged } from "@/lib/anaes-record/model";
import { coveredByFull, fullFilmAt, fullFilms, uncoveredClips } from "@/lib/film-full";

// The data of the Handover timeline and of the state at the cursor. Pure functions of the pack: the screen only draws them.

/** A cuff reading counts as the pressure at the cursor for this long; a monitor value counts for `FRESH_MS`. Older values show grey with their age. */
export const CUFF_AGE_MS = 15 * 60000;
export const FRESH_MS = 60000;
/** A row with no value at all in this long is not drawn. */
export const OLD_LOOKBACK_MS = 30 * 60000;
export const SPOKEN_WINDOW_MS = 3 * 60000;

const mapOf = (sys: number, dia: number) => Math.round((sys + 2 * dia) / 3);

/**
 * The monitor rows as the monitor recorded them: no plausibility bound hides a value. The mean pressure is made from systolic and diastolic when the row has none.
 * One state rule: the EtCO₂ of a row of a ventilator in Standby is not a reading and is left out.
 */
export function cleanSamples(physio: PhysioSample[]): PhysioSample[] {
  return physio.map((sample) => {
    const standby = sample.vent_state?.toLowerCase() === "standby" || sample.vent_mode === "Standby";
    return {
      ...sample,
      etco2: standby ? null : sample.etco2,
      abp_map: sample.sys !== null && sample.dia !== null ? sample.abp_map ?? mapOf(sample.sys, sample.dia) : sample.abp_map,
      nibp_map: sample.nibp_sys !== null && sample.nibp_dia !== null ? sample.nibp_map ?? mapOf(sample.nibp_sys, sample.nibp_dia) : sample.nibp_map,
    };
  });
}

export type Monitor = {
  /** The heart rate of the ECG; the pulse of the probe when the row has no ECG rate. */
  hr: number | null;
  /** Where the heart rate comes from: the ECG, or the pulse of the probe when that is fresher. */
  hrFrom: "ecg" | "pulse";
  sys: number | null;
  dia: number | null;
  map: number | null;
  /** The cuff reading and its age, when no arterial pressure is read. */
  cuff: { sys: number; dia: number; map: number; ageMs: number } | null;
  spo2: number | null;
  etco2: number | null;
  rr: number | null;
  pi: number | null;
};

/** Index of the last row at or before `t`, -1 when none. Rows are in time order. */
export function lastAtOrBefore(rows: { t: number }[], t: number): number {
  let lo = 0;
  let hi = rows.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid].t <= t) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}

/** Two sources of one number are equally fresh when their ages differ by no more than this; then the ECG and the arterial line win. */
export const SAME_FRESH_MS = 10000;

/**
 * The numbers of the monitor at `t`: the latest value of each, none older than 60 s (the cuff: 15 min). `rows` come from `cleanSamples`.
 * A number with two sources (heart rate: ECG or probe pulse; pressure: arterial line or cuff) is the freshest of the two; the ECG and the arterial line win only
 * when both are equally fresh (within 10 s of each other). `hrFrom` names the source the heart rate comes from.
 */
export function monitorAt(rows: PhysioSample[], t: number): Monitor {
  const out: Monitor = { hr: null, hrFrom: "ecg", sys: null, dia: null, map: null, cuff: null, spo2: null, etco2: null, rr: null, pi: null };
  const at = lastAtOrBefore(rows, t);
  if (at < 0) return out;
  let ecg: { v: number; age: number } | null = null;
  let pulse: { v: number; age: number } | null = null;
  let art: { sys: number; dia: number; map: number; age: number } | null = null;
  let cuff: { sys: number; dia: number; map: number; ageMs: number } | null = null;
  for (let i = at; i >= 0; i -= 1) {
    const row = rows[i];
    const age = t - row.t;
    if (!cuff && row.nibp_sys !== null && row.nibp_dia !== null && age <= CUFF_AGE_MS) cuff = { sys: row.nibp_sys, dia: row.nibp_dia, map: row.nibp_map ?? mapOf(row.nibp_sys, row.nibp_dia), ageMs: age };
    if (age > FRESH_MS) { if (cuff || age > CUFF_AGE_MS) break; continue; }
    if (!ecg && row.hr !== null) ecg = { v: row.hr, age };
    if (!pulse && row.pulse !== null) pulse = { v: row.pulse, age };
    if (!art && row.sys !== null && row.dia !== null) art = { sys: row.sys, dia: row.dia, map: row.abp_map ?? mapOf(row.sys, row.dia), age };
    if (out.spo2 === null && row.spo2 !== null) out.spo2 = row.spo2;
    if (out.etco2 === null && row.etco2 !== null) out.etco2 = row.etco2;
    if (out.rr === null && row.rr !== null) out.rr = row.rr;
    if (out.pi === null && row.pi !== null) out.pi = row.pi;
  }
  if (ecg && pulse && ecg.age - pulse.age > SAME_FRESH_MS) { out.hr = pulse.v; out.hrFrom = "pulse"; }
  else if (ecg) out.hr = ecg.v;
  else if (pulse) { out.hr = pulse.v; out.hrFrom = "pulse"; }
  if (art && !(cuff && art.age - cuff.ageMs > SAME_FRESH_MS)) { out.sys = art.sys; out.dia = art.dia; out.map = art.map; }
  else out.cuff = cuff;
  return out;
}

/** What a row of the monitor column shows when no fresh value stands at the cursor: the last value of the last 30 minutes, with its age. */
export type OldValue = { text: string; map: number | null; ageMs: number };
export type OldMonitor = { hr?: OldValue; pressure?: OldValue; cuff?: boolean; spo2?: OldValue; etco2?: OldValue; rr?: OldValue; pi?: OldValue };

/** The last value of every number that is not fresh at `t` (see `monitorAt`), looking back 30 minutes. A fresh number is not repeated here. `rows` come from `cleanSamples`. */
export function oldAt(rows: PhysioSample[], t: number, fresh: Monitor): OldMonitor {
  const out: OldMonitor = {};
  const at = lastAtOrBefore(rows, t);
  let pulse: OldValue | undefined;
  for (let i = at; i >= 0; i -= 1) {
    const row = rows[i];
    const age = t - row.t;
    if (age > OLD_LOOKBACK_MS) break;
    const put = (key: "hr" | "spo2" | "etco2" | "rr" | "pi", value: number | null) => { if (value !== null && !out[key]) out[key] = { text: String(value), map: null, ageMs: age }; };
    put("spo2", row.spo2); put("etco2", row.etco2); put("rr", row.rr); put("pi", row.pi); put("hr", row.hr);
    if (!pulse && row.pulse !== null) pulse = { text: String(row.pulse), map: null, ageMs: age };
    if (!out.pressure && row.sys !== null && row.dia !== null) { out.pressure = { text: `${row.sys}/${row.dia}`, map: row.abp_map ?? mapOf(row.sys, row.dia), ageMs: age }; out.cuff = false; }
    else if (!out.pressure && row.nibp_sys !== null && row.nibp_dia !== null) { out.pressure = { text: `${row.nibp_sys}/${row.nibp_dia}`, map: row.nibp_map ?? mapOf(row.nibp_sys, row.nibp_dia), ageMs: age }; out.cuff = true; }
  }
  if (!out.hr && pulse) out.hr = pulse;
  // A number that is fresh is not old.
  if (fresh.hr !== null) delete out.hr;
  if (fresh.sys !== null || fresh.cuff) delete out.pressure;
  for (const key of ["spo2", "etco2", "rr", "pi"] as const) if (fresh[key] !== null) delete out[key];
  return out;
}

/** The channels the pack holds (any value in any row): a number or a lane is drawn only for these. */
export function channelsOf(physio: PhysioSample[]) {
  const has = (key: keyof PhysioSample) => physio.some((row) => row[key] !== null && row[key] !== undefined);
  return {
    hr: has("hr") || has("pulse"), pressure: has("sys") && has("dia"), cuff: has("nibp_sys") && has("nibp_dia"),
    spo2: has("spo2"), etco2: has("etco2"), rr: has("rr"), pi: has("pi"),
  };
}

// ---- the domain of the time cursor -----------------------------------------------------------------------------------

export type Domain = {
  /** The theatre: from the first row of the monitor or the table-on time, to the table-empty time. */
  from: number;
  to: number;
  /** The whole stay: before the theatre to the latest entry of the record. Null when the record holds nothing after theatre. */
  stay: { from: number; to: number } | null;
  /** Patient on the table, case ms. */
  on: number;
  /** Table empty, case ms. */
  left: number;
  /** The latest time of the case: the last entry after theatre, else the table-empty time. */
  latest: number;
};

export function domainOf(pack: CasePack): Domain {
  const moment = momentOf(pack, 0);
  const first = pack.physio[0]?.t ?? 0;
  const on = moment.on ?? Math.min(0, first);
  const from = Math.min(on, first);
  const left = moment.left;
  const course = courseOf(pack);
  const latest = Math.max(left, course.length ? afterTheatreMs(pack) : left);
  const earliest = Math.min(from, ...course.map((entry) => entry.t).filter((t) => t < from));
  const hasStay = latest - left >= 60000 || earliest < from - 60000;
  return { from, to: left, stay: hasStay ? { from: Math.min(earliest, from - 30 * 60000), to: latest } : null, on, left, latest };
}

// ---- clock ticks -----------------------------------------------------------------------------------------------------

export type Tick = { t: number; label: string; day: string | null };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const STEPS = [5, 15, 30, 60, 180, 360, 720, 1440];

/** Clock labels on the room clock for the span [from, to] (case ms): about one label for every `minPx` pixels, at 15 or 30 minutes up to 1 440 on a long span. */
export function clockTicks(pack: Pick<CasePack, "manifest">, from: number, to: number, widthPx: number, minPx = 74): Tick[] {
  const t0 = pack.manifest.clock.t0;
  const start = Date.parse(t0);
  if (!Number.isFinite(start) || to <= from || widthPx <= 0) return [];
  const zone = /([+-])(\d\d):?(\d\d)$/.exec(t0);
  const offset = zone ? (zone[1] === "-" ? -1 : 1) * (Number(zone[2]) * 60 + Number(zone[3])) : 0;
  const spanMin = (to - from) / 60000;
  const wanted = Math.max(1, Math.floor(widthPx / minPx));
  const step = STEPS.find((candidate) => spanMin / candidate <= wanted) ?? 1440;
  const localOf = (t: number) => Math.floor((start + t) / 60000) + offset;
  const ticks: Tick[] = [];
  for (let local = Math.ceil(localOf(from) / step) * step; ; local += step) {
    const t = (local - offset) * 60000 - start;
    if (t > to) break;
    const minuteOfDay = ((local % 1440) + 1440) % 1440;
    const day = new Date(local * 60000);
    ticks.push({ t, label: `${String(Math.floor(minuteOfDay / 60)).padStart(2, "0")}:${String(minuteOfDay % 60).padStart(2, "0")}`, day: minuteOfDay === 0 || ticks.length === 0 ? `${day.getUTCDate()} ${MONTHS[day.getUTCMonth()]}` : null });
  }
  return ticks;
}

// ---- what the lanes draw ---------------------------------------------------------------------------------------------

/** A mark of the Given and lost lane: an item of derived/interventions.json, or (a pack with no such file) an event of the room record. */
export type GivenMark = { id: string; t: number; group: InterventionGroup; line: string; source: string };

/** The kinds of the room record that are things given or lost (the lane of a pack with no interventions file). */
const EVENT_GROUP: Record<string, InterventionGroup> = { "drugs/fluids": "drug", "haemostasis/blood loss": "loss" };

export function eventMarks(pack: CasePack): GivenMark[] {
  return pack.events
    .filter((event) => EVENT_GROUP[event.kind] && !isMilestoneEcho(pack, event))
    .map((event) => ({ id: event.id, t: event.t_start, group: EVENT_GROUP[event.kind], line: event.label, source: "Heard in the room" }));
}

/** The events the state column "Around this time" lists: not the kinds the Given and lost lane holds, not the monitor's own events. */
export const isAroundEvent = (pack: CasePack, event: CasePack["events"][number]) =>
  !EVENT_GROUP[event.kind] && event.kind !== "physio" && event.kind !== "field" && event.kind !== "device" && event.kind !== "process" && !isMilestoneEcho(pack, event) && !/^Ventilator (?:mode|in use)/i.test(event.label);

/** The clinical speech of the pack: the lines tagged clinical, or all lines when the pack holds no tag. */
export function spokenLines(pack: CasePack) {
  const lines = pack.transcript ?? [];
  return hasKinds(lines) ? lines.filter(isClinical) : lines;
}

export type Around = {
  /** The processed room sentences (derived timeline), never the raw transcript. `earlier` is set when the sentence is older than the window. */
  speech: { id: string; t: number; text: string; earlier: boolean }[];
  /** Events of the room record and items of the interventions file within the window. */
  events: { id: string; t: number; text: string }[];
  /** One line for each kind of alarm; a single alarm only when it lasted 60 s or more or is active at the cursor. */
  alarms: { id: string; text: string; priority: string | null }[];
};

const ALARM_LONG_MS = 60000;
/** "Arterial mean high" and "Arterial systolic high" are one kind: arterial pressure high. */
const alarmKind = (label: string) => label.replace(/\balarm\b/i, "").replace(/,.*$/, "").replace(/\b(?:arterial) (?:mean|systolic|diastolic)\b/i, "Arterial pressure").trim();
const seconds = (ms: number) => `${Math.max(1, Math.round(ms / 1000))} s`;

/**
 * What was said (the processed room sentences), what happened and which alarms ran, up to the cursor. Nothing later than the cursor.
 * 1 room sentences within 3 minutes, or the last one before the cursor with its time. 2 events and interventions within 3 minutes.
 * 3 alarms of the window, one line for each kind; no alarm once the table is empty.
 */
export function aroundAt(pack: CasePack, now: number): Around {
  const from = now - SPOKEN_WINDOW_MS;
  const left = momentOf(pack, now).left;
  const view = packAsOf(pack, now);
  const echo = (event: CasePack["events"][number]) => isAlarmEcho(pack.alarms ?? [], event) || /priority, from \d\d:\d\d/i.test(event.label);
  // A sentence that names a time later than the cursor is not shown yet (an alarm sentence states its own end).
  const nowClock = roomClock(pack, now, true) ?? "99:99:99";
  const noFuture = (text: string) => [...text.matchAll(/\b(\d\d):(\d\d)(?::(\d\d))?\b/g)].every((m) => `${m[1]}:${m[2]}:${m[3] ?? "00"}` <= nowClock || nowClock < "02:00:00");
  const events = [
    ...pack.phases.filter((phase) => phase.t_start <= now && phase.t_start >= from && phase.t_start > 0).map((phase) => ({ id: phase.id, t: phase.t_start, text: phase.label })),
    ...pack.events.filter((event) => event.t_start <= now && event.t_start >= from && isAroundEvent(pack, event) && !echo(event) && noFuture(event.label)).map((event) => ({ id: event.id, t: event.t_start, text: event.label })),
    ...(view.interventions ?? []).filter((item) => item.t_rel_ms <= now && item.t_rel_ms >= from && noFuture(lineOf(item))).map((item) => ({ id: item.id, t: item.t_rel_ms, text: lineOf(item) })),
  ].sort((a, b) => a.t - b.t);
  // A pack that holds film: a film phase shows once, at the minute it starts, as its title. The sentence the film reading wrote for a phase is not listed
  // (the film panel shows the caption at the cursor), an event of the film that repeats a phase title is left out, and one minute holds one film line (the latest).
  const holdsFilm = filmBars(pack).length > 0;
  const phaseIds = new Set(pack.phases.map((phase) => phase.id));
  const phaseTexts = new Set(pack.phases.map((phase) => phase.label.trim().toLowerCase()));
  const filmLine = (event: { id: string; text: string }) => phaseIds.has(event.id) || (pack.events.find((item) => item.id === event.id)?.kind === "field");
  const minuteOf = (t: number) => roomClock(pack, t) ?? String(Math.floor(t / 60000));
  const kept = holdsFilm
    ? events.filter((event, i) => {
        if (!filmLine(event)) return true;
        if (!phaseIds.has(event.id) && phaseTexts.has(event.text.trim().toLowerCase())) return false;
        return !events.slice(i + 1).some((later) => filmLine(later) && minuteOf(later.t) === minuteOf(event.t));
      })
    : events;
  const phaseStarts = holdsFilm ? pack.phases.map((phase) => phase.t_start) : [];
  const seen = new Set(events.map((event) => event.text.trim().toLowerCase()));
  const said = pack.timeline.filter((line) => line.t_start <= now && !phaseStarts.some((start) => Math.abs(start - line.t_start) <= 1000) && !seen.has(line.text.trim().toLowerCase()) && !/priority, from \d\d:\d\d/i.test(line.text) && noFuture(line.text));
  const inWindow = said.filter((line) => line.t_start >= from).slice(-5).map((line) => ({ id: line.id, t: line.t_start, text: line.text, earlier: false }));
  const last = said[said.length - 1];
  const speech = inWindow.length || !last || now > left ? inWindow : [{ id: last.id, t: last.t_start, text: last.text, earlier: true }];
  const alarms: Around["alarms"] = [];
  if (now <= left) {
    // An alarm counts, and has a length, only once it has ended; one that runs at the cursor says since when it runs. Nothing about its end before that time.
    const kinds = new Map<string, AlarmSpan[]>();
    for (const alarm of pack.alarms) if (alarm.t_start <= now && (alarm.t_end >= from || alarm.still_active)) kinds.set(alarmKind(alarm.label), [...(kinds.get(alarmKind(alarm.label)) ?? []), alarm]);
    for (const [kind, list] of kinds) {
      const running = list.filter((alarm) => alarm.t_end > now || alarm.still_active);
      const ended = list.filter((alarm) => alarm.t_end <= now && alarm.t_end >= from && !alarm.still_active);
      const priorityOf = (items: AlarmSpan[]) => { const p = items.find((alarm) => alarm.priority === "high")?.priority ?? items.find((alarm) => alarm.priority === "medium")?.priority ?? items[0]?.priority ?? null; return p && p !== "none" ? p : null; };
      if (ended.length > 1) alarms.push({ id: `${kind}-ended`, text: `${kind}: ${ended.length} alarms, longest ${seconds(Math.max(...ended.map((alarm) => alarm.t_end - alarm.t_start)))}`, priority: priorityOf(ended) });
      else if (ended.length === 1 && ended[0].t_end - ended[0].t_start >= ALARM_LONG_MS) alarms.push({ id: `${kind}-ended`, text: `${kind}, ${seconds(ended[0].t_end - ended[0].t_start)}`, priority: priorityOf(ended) });
      for (const alarm of running) alarms.push({ id: `${kind}-${alarm.id}`, text: `${kind}: active since ${roomClock(pack, alarm.t_start, true) ?? ""}`, priority: priorityOf([alarm]) });
    }
  }
  return { speech, events: kept, alarms };
}

/** The film at a time: the file and the second in it. Null when the pack holds no film there. */
export function filmFrameAt(pack: CasePack, now: number): { url: string; seconds: number } | null {
  if (pack.video.kind === "none") return null;
  const full = fullFilmAt(pack, now);
  if (full) return { url: full.url, seconds: Math.max(0, (now - full.t_start) / 1000) };
  if (fullFilms(pack).length) {
    const own = uncoveredClips(pack).find((item) => now >= item.t_start && now < item.t_end);
    return own ? { url: own.url, seconds: Math.max(0, (now - own.t_start) / 1000) } : null;
  }
  const proxy = pack.media.fieldProxy;
  if (proxy?.available) return { url: proxy.url, seconds: Math.max(0, now / 1000) };
  const clip = pack.media.fieldClips.find((item) => item.available && now >= item.t_start && now < item.t_end);
  return clip ? { url: clip.url, seconds: Math.max(0, (now - clip.t_start) / 1000) } : null;
}

/**
 * The film of the pack as bars of the film lane: none when the pack holds no film. A pack with full films gives one bar per full film
 * (its true span) plus one per clip no tape covers; else one bar per clip; else a whole-case proxy as one bar.
 */
export function filmBars(pack: CasePack): { t_start: number; t_end: number; url: string; camera?: string }[] {
  if (pack.video.kind === "none") return [];
  const full = fullFilms(pack);
  if (full.length) {
    // Clips a tape does not fully cover stay bars of their own, after the tapes (list order decides where films overlap).
    const own = uncoveredClips(pack).map((clip) => ({ t_start: clip.t_start, t_end: clip.t_end, url: clip.url }));
    return [...full.map((film) => ({ t_start: film.t_start, t_end: film.t_end, url: film.url, ...(film.camera ? { camera: film.camera } : {}) })), ...own];
  }
  const clips = pack.media.fieldClips.filter((clip) => clip.available);
  if (clips.length) return clips.map((clip) => ({ t_start: clip.t_start, t_end: clip.t_end, url: clip.url }));
  return pack.media.fieldProxy?.available ? [{ t_start: 0, t_end: pack.manifest.clock.duration_ms, url: pack.media.fieldProxy.url }] : [];
}

/** The clips a full film covers, as marks on it (title, time). Empty when the pack has no full film: its clips are then the bars. */
export function filmHighlights(pack: CasePack): { id: string; title: string; t_start: number; t_end: number }[] {
  if (!fullFilms(pack).length) return [];
  return pack.clips
    .filter((clip) => clip.media_filename && clip.t_end > clip.t_start && coveredByFull(pack, clip.t_start, clip.t_end))
    .map((clip) => ({ id: clip.id, title: clip.title, t_start: clip.t_start, t_end: clip.t_end }))
    .sort((a, b) => a.t_start - b.t_start);
}

// ---- jump points -----------------------------------------------------------------------------------------------------

export type Jump = { id: "start" | "induction" | "airway-in" | "incision" | "lowest-map" | "extubation" | "case-end" | "handover"; label: string; t: number; /** The time comes from the anaesthesia record. */ logged?: boolean };

/** The first logged item of the anaesthesia record that `match` takes. */
const loggedFirst = (pack: CasePack, match: (item: Intervention) => boolean) => pack.interventions?.find((item) => isLogged(item) && match(item));

/** The first time of an entry of the interventions file, else of an event of the room record whose kind says it. */
function incisionAt(pack: CasePack): number | null {
  const logged = loggedFirst(pack, (item) => item.group === "surgical" && entryKey(item.entry) === "incision");
  if (logged) return logged.t_rel_ms;
  const entered = pack.interventions?.find((item) => item.group === "surgical" && entryKey(item.entry) === "incision");
  if (entered) return entered.t_rel_ms;
  return pack.events.find((event) => event.kind === "incision/exposure")?.t_start ?? null;
}

/** True when the Induction chip's time comes from the anaesthesia record: a logged Induction, else the first intubation or induction-agent drug being a logged one. */
function inductionLogged(pack: CasePack): boolean {
  if (loggedFirst(pack, (item) => item.group === "event" && entryKey(item.entry) === "induction")) return true;
  const given = pack.interventions?.find((item) => item.group === "airway" && entryKey(item.entry) === "intubation") ?? pack.interventions?.find((item) => item.group === "drug" && entryKey(item.entry) === "induction agent");
  return Boolean(given && isLogged(given));
}

/** The end of the phase "Before induction", else the start of the phase that names induction. */
function inductionAt(pack: CasePack): number | null {
  const logged = loggedFirst(pack, (item) => item.group === "event" && entryKey(item.entry) === "induction");
  if (logged) return logged.t_rel_ms;
  const given = pack.interventions?.find((item) => item.group === "airway" && entryKey(item.entry) === "intubation") ?? pack.interventions?.find((item) => item.group === "drug" && entryKey(item.entry) === "induction agent");
  if (given) return given.t_rel_ms;
  const before = pack.phases.find((phase) => /^before induction/i.test(phase.label));
  if (before) return before.t_end;
  return pack.phases.find((phase) => /\binduction\b/i.test(phase.label))?.t_start ?? null;
}

/**
 * The minute at which the readout first shows the lowest closed 5-minute median of the case: the end of the block that closes with it.
 * The reading itself sits earlier, in the block; the readout cannot show it before the block is closed.
 */
function lowestMapJump(pack: CasePack, domain: Domain): number | null {
  const target = inputsAt(pack, domain.left).inputs.map?.value;
  if (target === undefined) return null;
  for (let end = domain.on + 5 * 60000; end <= domain.left; end += 5 * 60000) {
    const shown = inputsAt(pack, end).inputs.map?.value;
    if (shown !== undefined && shown <= target) return end;
  }
  return domain.left;
}

/** The jump chips, in the order Start, Induction, Incision, Lowest MAP, Case end, Handover. A chip with no time is not there; two chips less than a minute apart keep the first. */
export function jumpsOf(pack: CasePack, domain: Domain): Jump[] {
  const lowest = lowestMapJump(pack, domain);
  const all: (Jump | null)[] = [
    { id: "start", label: "Start", t: domain.on },
    ((t) => (t === null ? null : { id: "induction" as const, label: "Induction", t }))(inductionAt(pack)),
    ((t) => (t === null ? null : { id: "incision" as const, label: "Incision", t }))(incisionAt(pack)),
    lowest === null ? null : { id: "lowest-map", label: "Lowest MAP", t: lowest },
    { id: "case-end", label: "Case end", t: domain.left },
    domain.latest - domain.left >= 60000 ? { id: "handover", label: "Handover", t: domain.latest } : null,
  ];
  // A logged Induction or Incision sets the time of its chip (the title says so). A logged Airway in and a logged Extubation add chips, and the chips then keep the order of their times.
  const airwayIn = loggedFirst(pack, (item) => item.group === "airway" && ["intubation", "lma in", "oxygen by mask"].includes(entryKey(item.entry)));
  const extubation = loggedFirst(pack, (item) => item.group === "airway" && ["extubation", "lma out"].includes(entryKey(item.entry)));
  const marked = all.map((jump) => (jump && ((jump.id === "induction" && inductionLogged(pack)) || (jump.id === "incision" && loggedFirst(pack, (item) => item.group === "surgical" && entryKey(item.entry) === "incision"))) ? { ...jump, logged: true } : jump));
  const added: (Jump | null)[] = [airwayIn ? { id: "airway-in", label: "Airway in", t: airwayIn.t_rel_ms, logged: true } : null, extubation ? { id: "extubation", label: "Extubation", t: extubation.t_rel_ms, logged: true } : null];
  const ordered = added.some(Boolean) ? [...marked, ...added].filter((jump): jump is Jump => Boolean(jump)).sort((a, b) => a.t - b.t) : marked;
  const kept: Jump[] = [];
  for (const jump of ordered) {
    if (!jump || jump.t < domain.from - 1 || jump.t > domain.latest + 1) continue;
    if (kept.some((other) => other.id !== "lowest-map" && jump.id !== "lowest-map" && Math.abs(other.t - jump.t) < 60000)) continue;
    kept.push(jump);
  }
  return kept;
}

export { caseStartMs };
export type { Intervention };

// ---- the axis: one scale, or the whole stay with a broken axis -------------------------------------------------------

export type Axis = {
  /** Pixels from the left edge of the plot for a time. */
  x: (t: number) => number;
  /** The time at a pixel. */
  t: (x: number) => number;
  /** Where the axis is broken (pixel positions of the breaks). */
  breaks: number[];
  /** The pieces: time range and pixel range. */
  parts: { t0: number; t1: number; x0: number; x1: number }[];
};

/** The theatre alone: one linear scale. The whole stay: before theatre 6 %, the theatre 50 %, the ward the rest, with a break between the parts. */
export function axisOf(domain: Domain, scale: "theatre" | "stay", width: number): Axis {
  const stay = scale === "stay" ? domain.stay : null;
  const bits: { t0: number; t1: number; share: number }[] = [];
  if (!stay) bits.push({ t0: domain.from, t1: domain.to, share: 1 });
  else {
    const before = stay.from < domain.from - 60000;
    const after = stay.to > domain.to + 60000;
    if (before) bits.push({ t0: stay.from, t1: domain.from, share: 0.06 });
    bits.push({ t0: domain.from, t1: domain.to, share: after ? 0.5 : 1 - (before ? 0.06 : 0) });
    if (after) bits.push({ t0: domain.to, t1: stay.to, share: 1 - 0.5 - (before ? 0.06 : 0) });
  }
  const gap = bits.length > 1 ? 6 : 0;
  const usable = Math.max(1, width - gap * (bits.length - 1));
  let cursor = 0;
  const parts = bits.map((bit) => {
    const x0 = cursor;
    cursor += bit.share * usable + gap;
    return { t0: bit.t0, t1: bit.t1, x0, x1: x0 + bit.share * usable };
  });
  const partOf = (t: number) => parts.find((part) => t <= part.t1) ?? parts[parts.length - 1];
  return {
    parts,
    breaks: parts.slice(1).map((part) => part.x0 - gap / 2),
    x: (t) => { const part = partOf(t); return part.x0 + ((t - part.t0) / Math.max(1, part.t1 - part.t0)) * (part.x1 - part.x0); },
    t: (px) => { const part = parts.find((item) => px <= item.x1 + gap / 2) ?? parts[parts.length - 1]; const ratio = Math.min(1, Math.max(0, (px - part.x0) / Math.max(1, part.x1 - part.x0))); return part.t0 + ratio * (part.t1 - part.t0); },
  };
}
