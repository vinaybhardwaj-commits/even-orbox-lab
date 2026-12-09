"use client";

import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import type { CasePack, PhysioSample } from "@/lib/case-types";
import { roomClock } from "@/lib/milestones";
import { latestVital, tracePath } from "@/lib/physio";
import { hasVentilator, modeAt, modeRuns } from "@/lib/vent";
import { mapSeries } from "@/lib/handover/asof";
import { stampOf, ventMarks } from "@/lib/handover/facts";
import { courseOf } from "@/lib/handover/record";
import { recordV2 } from "@/lib/record-v2";
import { pacOf } from "@/lib/pac";
import { entryKey, headOf, lineOf, sourceWord, type Intervention, type InterventionGroup } from "@/lib/handover/interventions";
import { isLogged } from "@/lib/anaes-record/model";
import { axisOf, channelsOf, clockTicks, monitorAt, type Axis, type Monitor, filmBars, filmHighlights, lastAtOrBefore, spokenLines, type Domain, type GivenMark, type Jump } from "@/lib/handover/timeline";
import { AlarmLane } from "@/components/timeline/alarm-lane";
import { useStamp } from "@/components/timeline/clock";
import { valueRange, windowSamples } from "@/components/timeline/trace-window";

/** The width of the column of lane names. A name never leaves it, and nothing is drawn in it. */
export const GUTTER = 112;
const PHASE_H = 16;
/** The thin row under the Phase row that holds the words of the anaesthesia record's lines (only when the record has any). */
const LABEL_ROW_H = 13;
const AXIS_H = 14;

export type Scale = "theatre" | "stay";

const COLOUR = { hr: "#68d391", spo2: "#66d9ef", abp: "#ef6262", etco2: "#fcd34d", fio2: "#22d3ee", peep: "#f472b6" };
const MODE_FILL: Record<string, string> = { Manual: "#b45309", VCV: "#047857", "SIMV+PS": "#0369a1", Standby: "#3f3f46" };
const GROUP_COLOUR: Record<InterventionGroup, string> = { technique: "#a78bfa", airway: "#38bdf8", drug: "#fbbf24", fluid: "#60a5fa", blood: "#ef4444", loss: "#fb7185", position: "#2dd4bf", line: "#a3e635", surgical: "#fb923c", note: "#a1a1aa", event: "#38bdf8" };

function useBox<T extends HTMLElement>(): [RefObject<T | null>, { w: number; h: number }] {
  const ref = useRef<T>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => setBox((held) => (held.w === element.clientWidth && held.h === element.clientHeight ? held : { w: element.clientWidth, h: element.clientHeight }));
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(element);
    return () => watch.disconnect();
  }, []);
  return [ref, box];
}

type View = { from: number; to: number };
const AxisContext = createContext<Axis | null>(null);
/** What the lanes read out: the values at the cursor and, while the pointer is over the timeline, at the hovered time. */
export type Read = { x: number; t: number; kind: "cursor" | "hover"; m: Monitor; mode: string | null; fio2: number | null };
const ReadContext = createContext<Read[]>([]);
const useReads = () => useContext(ReadContext);

/** Scale numbers stand in the right edge of the gutter, outside the plot: no trace crosses them. A mark is dropped when it would lie closer than 12 px to one kept. */
export type ScaleMark = { v: number; label: string; colour: string };
function GutterScale({ lo, hi, marks }: { lo: number; hi: number; marks: ScaleMark[] }) {
  const [ref, box] = useBox<HTMLDivElement>();
  const y = (v: number) => 3 + (box.h - 6) * (1 - (v - lo) / Math.max(1e-6, hi - lo));
  const kept: { y: number; mark: ScaleMark }[] = [];
  for (const mark of marks) {
    if (mark.v < lo || mark.v > hi) continue;
    const at = y(mark.v);
    if (kept.every((item) => Math.abs(item.y - at) >= 12) && at >= 5 && at <= box.h - 5) kept.push({ y: at, mark });
  }
  return (
    <div ref={ref} className="pointer-events-none absolute inset-y-0 right-0 w-8">
      {box.h > 0 && kept.map((item) => <span key={item.mark.label} data-scale-tick={item.mark.label} className="absolute right-1 font-mono text-[9px] leading-none" style={{ top: item.y - 4.5, color: item.mark.colour }}>{item.mark.label}</span>)}
    </div>
  );
}

/** The usual marks of a lane that fall inside its range; a lane whose range holds none gets two of its own. */
function marksOf(lo: number, hi: number, usual: number[], colour: string): ScaleMark[] {
  const span = hi - lo;
  const fitting = usual.filter((v) => v > lo + span * 0.06 && v < hi - span * 0.04 || v === hi);
  const values = fitting.length ? fitting : [Math.round(lo + span * 0.25), Math.round(hi - span * 0.25)];
  return values.map((v) => ({ v, label: String(v), colour }));
}

/**
 * The values of a lane at its reads (the cursor first, then the hovered time): a small dark pill for each, at an edge of the lane, never on a trace of the lane,
 * never cut at the edge, and the hover pill never on the cursor pill. For each pill: first choice is the side of the cursor with more room, and the top edge when
 * the trace at the cursor lies in the lower half of the lane, the bottom edge when it lies in the upper half. The first of the places (two sides and then further
 * off, two edges, and the top of a mode band when `bandTop` is given) that holds no point of a trace is taken; when every place holds some, the one with the fewest.
 * `points` are the vertices of the traces in lane pixels, in order of x; `focus` the height of the trace at the read.
 */
type PillItem = { read: Read; text: string; focus: number | null };
function ReadPills({ items, width, height, colour, top = 1, bandTop, points }: { items: PillItem[]; width: number; height: number; colour: string; top?: number; bandTop?: number; points: [number, number][] }) {
  const h = 13;
  const taken: { x: number; y: number; w: number }[] = [];
  const hits = (x0: number, y0: number, w: number) => {
    let lo = 0;
    let hi = points.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (points[mid][0] < x0 - 1) lo = mid + 1; else hi = mid; }
    let n = 0;
    for (let i = lo; i < points.length && points[i][0] <= x0 + w + 1; i += 1) if (points[i][1] >= y0 - 1 && points[i][1] <= y0 + h + 1) n += 1;
    for (const other of taken) if (x0 < other.x + other.w + 2 && x0 + w + 2 > other.x && y0 < other.y + h + 2 && y0 + h + 2 > other.y) n += 1000;
    return n;
  };
  return (
    <>
      {items.map(({ read, text, focus }) => {
        const w = text.length * 6.5 + 10;
        // Places beside the read, nearest first; the side with more room first. A trace that crosses the near places lets the pill stand further off, never on it.
        const offsets = [5, 29, 53, 77, 101];
        const rights = offsets.map((d) => Math.min(width - w - 2, read.x + d));
        const lefts = offsets.map((d) => Math.max(2, read.x - d - w));
        const sides = [...new Set(read.x < width / 2 ? [rights[0], lefts[0], ...rights.slice(1), ...lefts.slice(1)] : [lefts[0], rights[0], ...lefts.slice(1), ...rights.slice(1)])];
        const yBottom = Math.max(top, height - h - 1);
        const edges = focus !== null && focus < height / 2 ? [yBottom, top] : [top, yBottom];
        if (bandTop !== undefined) edges.push(bandTop);
        const tries = sides.flatMap((x0) => edges.map((y0) => ({ x: x0, y: y0, n: hits(x0, y0, w) })));
        const best = tries.find((item) => item.n === 0) ?? tries.reduce((low, item) => (item.n < low.n ? item : low));
        taken.push({ x: best.x, y: best.y, w });
        return (
          <g key={read.kind} data-readout={read.kind} data-place={best.y === top ? "top" : best.y === yBottom ? "bottom" : "band"}>
            <rect x={best.x} y={best.y} width={w} height={h} rx="2" fill="#0a0c0d" fillOpacity=".94" stroke={colour} strokeOpacity=".7" />
            <text x={best.x + 5} y={best.y + 10} fontSize="11" fontWeight="700" fontFamily="ui-monospace, monospace" fill={colour} fillOpacity={read.kind === "hover" ? 0.85 : 1}>{text}</text>
          </g>
        );
      })}
    </>
  );
}

/** The range of a line lane, from the data of the whole case. */
function lineRange(rows: PhysioSample[], field: "hr" | "spo2" | "etco2", minSpan: number, top?: number, floor?: number): [number, number] {
  const [lo0, hi0] = valueRange(rows.map((row) => row[field]), minSpan);
  return [floor !== undefined ? Math.min(lo0, floor) : lo0, top !== undefined ? Math.max(hi0, top) : hi0];
}
function pressureRange(rows: PhysioSample[]): [number, number] {
  const [lo0, hi0] = valueRange(rows.flatMap((row) => [row.sys, row.dia, row.nibp_sys, row.nibp_dia]), 60);
  return [Math.min(lo0, 50), Math.max(hi0, 90)];
}
const useAxis = () => useContext(AxisContext) as Axis;
type Box = { w: number; h: number };

/** One glyph of the Given and lost lane, at (cx, cy), 4.5 px from its centre to its edge. */
function Glyph({ group, cx, cy }: { group: InterventionGroup; cx: number; cy: number }) {
  const s = 4.5;
  const fill = GROUP_COLOUR[group];
  switch (group) {
    case "technique": return <path d={`M${cx} ${cy - s - 1}L${cx + s + 1} ${cy}L${cx} ${cy + s + 1}L${cx - s - 1} ${cy}Z`} fill={fill} />;
    case "airway": return <path d={`M${cx} ${cy - s}L${cx + s} ${cy + s}L${cx - s} ${cy + s}Z`} fill={fill} />;
    case "loss": return <path d={`M${cx - s} ${cy - s}L${cx + s} ${cy - s}L${cx} ${cy + s}Z`} fill={fill} />;
    case "blood": return <rect x={cx - s} y={cy - s} width={s * 2} height={s * 2} fill={fill} />;
    case "fluid": return <circle cx={cx} cy={cy} r={s} fill="none" stroke={fill} strokeWidth="2" />;
    case "position": return <rect x={cx - s} y={cy - s} width={s * 2} height={s * 2} fill="none" stroke={fill} strokeWidth="1.6" transform={`rotate(45 ${cx} ${cy})`} />;
    case "line": return <rect x={cx - 1.5} y={cy - s - 1} width="3" height={s * 2 + 2} fill={fill} />;
    case "surgical": return <path d={`M${cx - s} ${cy - s}L${cx + s} ${cy + s}M${cx + s} ${cy - s}L${cx - s} ${cy + s}`} stroke={fill} strokeWidth="2.2" />;
    case "note": return <circle cx={cx} cy={cy} r="2.6" fill="none" stroke={fill} strokeWidth="1.4" />;
    default: return <circle cx={cx} cy={cy} r={s} fill={fill} />;
  }
}

const gapLimit = (rows: PhysioSample[]) => {
  const gaps = rows.slice(1, 201).map((row, i) => row.t - rows[i].t).filter((gap) => gap > 0).sort((a, b) => a - b);
  const typical = gaps.length ? gaps[gaps.length >> 1] : 10000;
  return Math.min(120000, Math.max(30000, typical * 3));
};

// ---- the lanes -------------------------------------------------------------------------------------------------------

function LineLane({ box, view, rows, field, colour, minSpan, top, floor }: { box: Box; view: View; rows: PhysioSample[]; field: "hr" | "spo2" | "etco2"; colour: string; minSpan: number; top?: number; floor?: number }) {
  const ax = useAxis();
  const reads = useReads();
  const drawn = useMemo(() => {
    const seen = windowSamples(rows, view.from, view.to);
    const [lo, hi] = lineRange(rows, field, minSpan, top, floor);
    const y = (value: number) => 3 + (box.h - 6) * (1 - (value - lo) / Math.max(1e-6, hi - lo));
    const points = seen.flatMap((row) => (row[field] === null ? [] : [[ax.x(row.t), y(row[field] as number)] as [number, number]]));
    return { path: tracePath(seen, field, (t, value) => [ax.x(t), y(value)]), points, y };
  }, [rows, view.from, view.to, ax, box.h, field, minSpan, top, floor]);
  return (
    <svg width={box.w} height={box.h} className="block">
      <path d={drawn.path} fill="none" stroke={colour} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" data-trace={field} />
      <ReadPills items={reads.filter((read) => read.m[field] !== null).map((read) => ({ read, text: String(read.m[field]), focus: drawn.y(read.m[field] as number) }))} width={box.w} height={box.h} points={drawn.points} colour={colour} />
    </svg>
  );
}

function PressureLane({ box, view, pack, rows, adult }: { box: Box; view: View; pack: CasePack; rows: PhysioSample[]; adult: boolean }) {
  const ax = useAxis();
  const reads = useReads();
  const { from, to } = view;
  const physio = pack.physio;
  const drawn = useMemo(() => {
    const seen = windowSamples(rows, from, to);
    const [lo, hi] = pressureRange(rows);
    const x = (t: number) => ax.x(t);
    const y = (value: number) => 3 + (box.h - 6) * (1 - (value - lo) / Math.max(1e-6, hi - lo));
    const limit = gapLimit(rows);
    // The band between systolic and diastolic: one piece for each run of readings.
    let band = "";
    let run: PhysioSample[] = [];
    const flush = () => {
      if (run.length > 1) band += `M${run.map((row) => `${x(row.t).toFixed(1)} ${y(row.sys as number).toFixed(1)}`).join("L")}L${[...run].reverse().map((row) => `${x(row.t).toFixed(1)} ${y(row.dia as number).toFixed(1)}`).join("L")}Z`;
      run = [];
    };
    for (const row of seen) {
      if (row.sys === null || row.dia === null) continue;
      if (run.length && row.t - run[run.length - 1].t > limit) flush();
      run.push(row);
    }
    flush();
    const point = (key: "sys" | "dia" | "abp_map") => tracePath(seen, key, (t, value) => [x(t), y(value)]);
    // Time under 65: from a reading under 65 to the next reading, at most 5 minutes (the rule of the minutes under 65).
    const series = adult ? mapSeries(physio) : [];
    const under: { x0: number; x1: number }[] = [];
    series.forEach((reading, i) => {
      if (reading.v >= 65 || reading.t > to) return;
      const next = series[i + 1];
      const end = next ? Math.min(next.t, reading.t + 5 * 60000) : reading.t;
      if (end <= reading.t || end < from) return;
      under.push({ x0: x(Math.max(reading.t, from)), x1: x(Math.min(end, to)) });
    });
    const cuffs = seen.filter((row) => row.nibp_sys !== null && row.nibp_dia !== null && row.t >= from && row.t <= to).map((row) => ({ t: row.t, x: x(row.t), sys: y(row.nibp_sys as number), dia: y(row.nibp_dia as number) }));
    const points = seen.flatMap((row) => [row.sys, row.dia, row.abp_map].flatMap((value) => (value === null ? [] : [[x(row.t), y(value)] as [number, number]])));
    return { band, sys: point("sys"), dia: point("dia"), map: point("abp_map"), under, cuffs, y65: y(65), y, lo, hi, points };
  }, [rows, physio, from, to, ax, box.h, adult]);
  return (
    <svg width={box.w} height={box.h} className="block" data-pressure>
      {drawn.under.map((item, i) => <rect key={i} x={item.x0} y="0" width={Math.max(1, item.x1 - item.x0)} height={box.h} fill="#ef4444" fillOpacity=".2" data-under-65 />)}
      {adult && <line x1="0" x2={box.w} y1={drawn.y65} y2={drawn.y65} stroke="#ef4444" strokeOpacity=".7" strokeDasharray="4 3" strokeWidth="1" data-limit-65 />}
      <path d={drawn.band} fill={COLOUR.abp} fillOpacity=".22" />
      <path d={drawn.sys} fill="none" stroke={COLOUR.abp} strokeWidth="1" strokeOpacity=".8" />
      <path d={drawn.dia} fill="none" stroke={COLOUR.abp} strokeWidth="1" strokeOpacity=".8" />
      <path d={drawn.map} fill="none" stroke="#fecaca" strokeWidth="1.6" strokeLinecap="round" data-trace="map" />
      <ReadPills width={box.w} height={box.h} points={drawn.points} colour="#fecaca" items={reads.flatMap((read) => {
        const sys = read.m.sys ?? read.m.cuff?.sys ?? null;
        const dia = read.m.dia ?? read.m.cuff?.dia ?? null;
        const map = read.m.map ?? read.m.cuff?.map ?? null;
        return sys !== null && dia !== null ? [{ read, text: `${sys}/${dia}${map !== null ? ` (${map})` : ""}`, focus: drawn.y(map ?? (sys + 2 * dia) / 3) }] : [];
      })} />
      {drawn.cuffs.map((item) => (
        <g key={item.t} stroke="#fca5a5" fill="#fca5a5" data-cuff={item.t}>
          <line x1={item.x} x2={item.x} y1={item.sys} y2={item.dia} strokeWidth="1" strokeOpacity=".6" />
          <circle cx={item.x} cy={item.sys} r="2.4" stroke="none" />
          <circle cx={item.x} cy={item.dia} r="2.4" stroke="none" />
        </g>
      ))}
    </svg>
  );
}

function VentLane({ box, view, pack }: { box: Box; view: View; pack: CasePack }) {
  const reads = useReads();
  const ax = useAxis();
  const drawn = useMemo(() => {
    const x = (t: number) => ax.x(t);
    const bandH = Math.min(14, Math.max(10, box.h * 0.4));
    const runs = modeRuns(pack.physio).filter((run) => run.t_end > view.from && run.t_start < view.to).map((run) => ({ ...run, x0: x(Math.max(run.t_start, view.from)), x1: x(Math.min(run.t_end, view.to)) }));
    const frames = pack.physio.filter((row) => row.vent_mode !== "Standby" && row.vent_state?.toLowerCase() !== "standby" && row.t >= view.from && row.t <= view.to);
    const area = { top: bandH + 3, bottom: box.h - 2 };
    const scale = (lo: number, hi: number) => (value: number) => area.bottom - ((value - lo) / Math.max(1e-6, hi - lo)) * (area.bottom - area.top);
    const fio2 = frames.filter((row) => row.fio2 != null);
    const peep = frames.filter((row) => row.peep != null);
    const yFio2 = scale(20, 100);
    const peepMax = Math.max(10, ...peep.map((row) => row.peep as number)) + 2;
    const yPeep = scale(0, peepMax);
    const step = (rows: PhysioSample[], key: "fio2" | "peep", y: (v: number) => number) => {
      let d = "";
      let held: number | null = null;
      for (const row of rows) {
        const value = row[key] as number;
        if (held === null) d += `M${x(row.t).toFixed(1)} ${y(value).toFixed(1)}`;
        else if (value !== held) d += `H${x(row.t).toFixed(1)}V${y(value).toFixed(1)}`;
        held = value;
      }
      if (held !== null && rows.length) d += `H${x(rows[rows.length - 1].t).toFixed(1)}`;
      return d;
    };
    const marks = ventMarks(pack.physio).filter((mark) => mark.t >= view.from && mark.t <= view.to).map((mark) => ({ ...mark, x: x(mark.t) }));
    const points = [...fio2.map((row) => [x(row.t), yFio2(row.fio2 as number)] as [number, number]), ...peep.map((row) => [x(row.t), yPeep(row.peep as number)] as [number, number])].sort((a, b) => a[0] - b[0]);
    return { runs, bandH, marks, fio2: step(fio2, "fio2", yFio2), peep: step(peep, "peep", yPeep), points, yFio2 };
  }, [pack.physio, view.from, view.to, ax, box.h]);
  return (
    <svg width={box.w} height={box.h} className="block" data-vent>
      {drawn.runs.map((run) => {
        const width = Math.max(1, run.x1 - run.x0);
        const named = width >= run.mode.length * 6 + 8;
        return (
          <g key={`${run.mode}-${run.t_start}`} data-mode-segment={run.mode}>
            <title>{`${run.mode} from ${roomClock(pack, run.t_start) ?? ""}`}</title>
            <rect x={run.x0} y="0" width={width} height={drawn.bandH} fill={MODE_FILL[run.mode] ?? "#6d28d9"} fillOpacity=".85" stroke="#000" strokeOpacity=".4" />
            {named && <text x={run.x0 + 4} y={drawn.bandH - 3} fontSize="9" fill="#f4f4f5" fontFamily="ui-monospace, monospace" fontWeight="700">{run.mode}</text>}
          </g>
        );
      })}
      {drawn.marks.map((mark) => (
        <g key={mark.t} data-vent-mark={mark.t}>
          <title>{`${roomClock(pack, mark.t) ?? ""} ${mark.label}`}</title>
          <line x1={mark.x} x2={mark.x} y1={drawn.bandH} y2={box.h} stroke="#f4f4f5" strokeOpacity=".55" strokeWidth="1" />
        </g>
      ))}
      <path d={drawn.peep} fill="none" stroke={COLOUR.peep} strokeWidth="1.3" data-trace="peep" />
      <path d={drawn.fio2} fill="none" stroke={COLOUR.fio2} strokeWidth="1.5" data-trace="fio2" />
      <ReadPills width={box.w} height={box.h} points={drawn.points} colour={COLOUR.fio2} top={drawn.bandH + 1} bandTop={0} items={reads.filter((read) => read.mode || read.fio2 !== null).map((read) => ({ read, text: [read.mode, read.fio2 !== null ? `FiO₂ ${read.fio2} %` : ""].filter(Boolean).join(" "), focus: read.fio2 !== null ? drawn.yFio2(read.fio2) : null }))} />
    </svg>
  );
}

/** Marks spread over two rows so that two marks less than 11 px apart do not sit on each other. */
function rowsFor(xs: number[], rowCount: number) {
  return fan(xs, rowCount).map((place) => place.row);
}

/** Rows and a sideways shift for marks that share a minute: each keeps its own 11 px so it can be hovered. */
function fan(xs: number[], rowCount: number): { row: number; dx: number }[] {
  const last = new Array(rowCount).fill(-99);
  return xs.map((x) => {
    for (let dx = 0; dx < 400; dx += 12) {
      const row = last.findIndex((edge) => x + dx - edge >= 12);
      if (row >= 0) { last[row] = x + dx; return { row, dx }; }
    }
    return { row: 0, dx: 0 };
  });
}

function GivenLane({ box, view, marks, onSeek }: { box: Box; view: View; marks: GivenMark[]; onSeek: (t: number) => void }) {
  const ax = useAxis();
  const stamp = useStamp();
  const shown = marks.filter((mark) => mark.t >= view.from && mark.t <= view.to);
  // The first and the last glyph are inset by half a glyph: none is cut at an edge of the lane.
  const xs = shown.map((mark) => Math.min(box.w - 7, Math.max(7, ax.x(mark.t))));
  const rowCount = box.h >= 34 ? 3 : box.h >= 24 ? 2 : 1;
  const places = fan(xs, rowCount);
  const rowH = (box.h - 4) / rowCount;
  return (
    <svg width={box.w} height={box.h} className="block" data-given-lane>
      {shown.map((mark, i) => (
        <g key={mark.id} data-given={mark.id} data-group={mark.group} data-t={Math.round(mark.t)} className="cursor-pointer" onPointerDown={(event) => event.stopPropagation()} onClick={() => onSeek(mark.t)}>
          <title>{`${stamp(mark.t)} ${mark.line}. ${mark.source}`}</title>
          <rect x={xs[i] + places[i].dx - 6} y={2 + places[i].row * rowH} width="12" height={rowH} fill="transparent" />
          <Glyph group={mark.group} cx={xs[i] + places[i].dx} cy={2 + places[i].row * rowH + rowH / 2} />
        </g>
      ))}
    </svg>
  );
}

function HeardLane({ box, view, times }: { box: Box; view: View; times: number[] }) {
  const ax = useAxis();
  const d = useMemo(() => times.filter((t) => t >= view.from && t <= view.to).map((t) => `M${ax.x(t).toFixed(1)} 2V${Math.max(4, box.h - 2)}`).join(""), [times, view.from, view.to, ax, box.h]);
  return <svg width={box.w} height={box.h} className="block" data-heard-lane><path d={d} stroke="#6ee7b7" strokeOpacity=".75" strokeWidth="1" fill="none" /></svg>;
}

function FilmLane({ box, view, bars, marks, onOpen }: { box: Box; view: View; bars: ReturnType<typeof filmBars>; marks: ReturnType<typeof filmHighlights>; onOpen: (t: number) => void }) {
  const ax = useAxis();
  const stamp = useStamp();
  const x = (t: number) => ax.x(t);
  return (
    <svg width={box.w} height={box.h} className="block" data-film-lane>
      {bars.filter((bar) => bar.t_end > view.from && bar.t_start < view.to).map((bar) => {
        const x0 = x(Math.max(bar.t_start, view.from));
        const x1 = x(Math.min(bar.t_end, view.to));
        return (
          <rect key={`${bar.url}-${bar.t_start}`} x={x0} y="3" width={Math.max(2, x1 - x0)} height={Math.max(4, box.h - 6)} fill="#22d3ee" fillOpacity=".55" stroke="#67e8f9" strokeOpacity=".6" className="cursor-pointer" data-film-bar onPointerDown={(event) => event.stopPropagation()} onClick={(event) => {
            const svg = event.currentTarget.ownerSVGElement?.getBoundingClientRect();
            onOpen(svg && svg.width > 0 ? ax.t(event.clientX - svg.left) : bar.t_start);
          }}>
            <title>{`Film ${stamp(bar.t_start)} to ${stamp(bar.t_end)}`}</title>
          </rect>
        );
      })}
      {marks.filter((mark) => mark.t_end > view.from && mark.t_start < view.to).map((mark) => {
        const x0 = x(Math.max(mark.t_start, view.from));
        const x1 = x(Math.min(mark.t_end, view.to));
        return (
          <rect key={mark.id} x={x0} y="3" width={Math.max(3, x1 - x0)} height={Math.max(4, box.h - 6)} fill="#fde047" fillOpacity=".9" stroke="#fef08a" className="cursor-pointer" data-film-highlight={mark.id} onPointerDown={(event) => event.stopPropagation()} onClick={() => onOpen(mark.t_start)}>
            <title>{`${mark.title} · ${stamp(mark.t_start)}`}</title>
          </rect>
        );
      })}
    </svg>
  );
}

type RecordMark = { id: string; t: number; edge: boolean; kind: string; line: string; colour: string };
const RECORD_COLOUR: Record<string, string> = { pac: "#fbbf24", ot_note: "#fb923c", transfer: "#38bdf8", progress_note: "#a1a1aa", lab: "#a78bfa", imaging: "#2dd4bf", order: "#f472b6", vitals: "#a3e635", discharge: "#ef4444" };
const RECORD_WORD: Record<string, string> = { pac: "Before surgery", ot_note: "Hospital OT note", transfer: "Move", progress_note: "Progress note", lab: "Result", imaging: "Imaging", order: "Order", vitals: "Vitals", discharge: "Discharge" };

/** The record lane: the PAC before, the hospital OT note, and what the record holds after theatre. A mark before the left edge sits on the edge. */
export function recordMarks(pack: CasePack, view: View): RecordMark[] {
  const record = recordV2(pack);
  const start = Date.parse(pack.manifest.clock.t0);
  const out: RecordMark[] = [];
  const first = (text: string) => text.split(/\n+/).map((line) => line.trim()).find(Boolean) ?? "";
  const pac = pacOf(pack)?.facts ?? null;
  if (pac) {
    const at = Date.parse(pac.date ?? "");
    out.push({ id: "pac", t: Number.isFinite(at) ? at - start : view.from, edge: !Number.isFinite(at) || at - start < view.from, kind: "pac", line: `Before surgery${pac.asa ? `, ASA ${pac.asa}` : ""}`, colour: RECORD_COLOUR.pac });
  }
  if (record.otNote) {
    const stamped = Date.parse(/\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:?\d\d)?/.exec(record.otNote.source ?? "")?.[0] ?? record.otNote.to ?? "");
    out.push({ id: "ot", t: Number.isFinite(stamped) ? stamped - start : view.to, edge: false, kind: "ot_note", line: "Hospital OT note", colour: RECORD_COLOUR.ot_note });
  }
  courseOf(pack).forEach((entry, i) => out.push({ id: `course-${i}`, t: entry.t, edge: entry.t < view.from, kind: entry.kind, line: `${RECORD_WORD[entry.kind]}. ${first(entry.text)}`, colour: RECORD_COLOUR[entry.kind] ?? "#a1a1aa" }));
  return out.filter((mark) => mark.t <= view.to && (mark.t >= view.from || mark.edge));
}

function RecordLane({ box, view, marks, onSeek }: { box: Box; view: View; marks: RecordMark[]; onSeek: (t: number) => void }) {
  const ax = useAxis();
  const xs = marks.map((mark) => (mark.edge ? 7 : Math.min(box.w - 7, Math.max(7, ax.x(mark.t)))));
  const rows = rowsFor(xs, box.h >= 30 ? 2 : 1);
  const rowCount = box.h >= 30 ? 2 : 1;
  const rowH = (box.h - 4) / rowCount;
  return (
    <svg width={box.w} height={box.h} className="block" data-record-lane>
      {marks.map((mark, i) => (
        <g key={mark.id} data-record={mark.kind} className="cursor-pointer" onPointerDown={(event) => event.stopPropagation()} onClick={() => onSeek(Math.max(view.from, mark.t))}>
          <title>{mark.line}</title>
          <rect x={xs[i] - 6} y={2 + rows[i] * rowH} width="12" height={rowH} fill="transparent" />
          <path d={`M${xs[i]} ${2 + rows[i] * rowH + 1}l5 ${(rowH - 2) / 2}l-5 ${(rowH - 2) / 2}l-5 -${(rowH - 2) / 2}z`} fill={mark.colour} />
        </g>
      ))}
    </svg>
  );
}

// ---- the timeline ----------------------------------------------------------------------------------------------------

/** The groups an entry of the anaesthesia record is drawn as a line for. */
const LINE_GROUPS: InterventionGroup[] = ["event", "airway", "surgical", "position"];
/** The short label of a line: "Induction", "Tourniquet up", "Position prone", "Problem: bronchospasm". */
const markLabel = (item: Intervention) => (item.group === "event" && entryKey(item.entry) === "problem" ? lineOf(item).split(". ")[0] : headOf(item));

export type TimelineProps = {
  pack: CasePack;
  /** Patient aged 16 or more: only then the 65 mmHg line, shading and mark are drawn. */
  adult?: boolean;
  /** The ventilator lane is not drawn: a case that is not general, with the machine in Standby the whole case. */
  noVentLane?: boolean;
  /** The patient is off the ventilator at the cursor: the EtCO₂ read-out of the lane shows no number (the trace stays as recorded). */
  etco2Off?: boolean;
  /** Blood loss and red cells as the facts state them, one mark at each change. */
  bloodMarks: GivenMark[];
  /** The monitor rows with the bounds applied (cleanSamples). */
  samples: PhysioSample[];
  domain: Domain;
  jumps: Jump[];
  cursor: number;
  scale: Scale;
  onScale: (scale: Scale) => void;
  onCursor: (t: number) => void;
  onJump: (jump: Jump) => void;
  playing: boolean;
  onPlay: () => void;
  /** A press on a bar of the film lane: the cursor goes to that time. */
  onFilmBar: (t: number) => void;
  /** The Record switch at the right of the header row. Absent: no switch. */
  recordSwitch?: { on: boolean; onToggle: () => void };
  /** The timeline takes the height it is given (the sideways flow of the page with Record on); it keeps no minimum height of its own. */
  fill?: boolean;
};

/** A lane: its name in the fixed column on the left, its drawing to the right. Both columns take the same height. */
type LaneSpec = { id: string; label: string; unit?: string; weight: number; min: number; draw: (box: Box) => ReactNode; scale?: { lo: number; hi: number; marks: ScaleMark[] } };

function PlotLane({ spec }: { spec: LaneSpec }) {
  const [ref, box] = useBox<HTMLDivElement>();
  return <div ref={ref} data-lane={spec.id} className="relative min-h-0 border-t border-zinc-800/80" style={{ flex: `${spec.weight} 1 0`, minHeight: spec.min }}>{box.w > 0 && spec.draw(box)}</div>;
}

export function TimelineView({ pack, adult = true, etco2Off = false, noVentLane = false, bloodMarks, samples, domain, jumps, cursor, scale, onScale, onCursor, onJump, playing, onPlay, onFilmBar, recordSwitch, fill = false }: TimelineProps) {
  const stamp = useStamp();
  const view: View = scale === "stay" && domain.stay ? domain.stay : { from: domain.from, to: domain.to };
  const [plotRef, plot] = useBox<HTMLDivElement>();
  const [hoverAt, setHoverAt] = useState<number | null>(null);
  const dragging = useRef(false);
  const channels = useMemo(() => channelsOf(samples), [samples]);
  const rows = useMemo(() => samples.map((row) => (row.hr === null && row.pulse !== null ? { ...row, hr: row.pulse } : row)), [samples]);
  // The lane: the items of the interventions file, but blood loss and red cells from the facts (a mark at each time the fact changes), so the lane, the column and the summary say one thing.
  // An item of the anaesthesia record keeps its own mark (its figure is not one of the facts); its events, airway and surgical entries are drawn as lines across the lanes instead.
  const given = useMemo<GivenMark[]>(() => [
    ...(pack.interventions ?? []).filter((item) => (isLogged(item) ? !LINE_GROUPS.includes(item.group) || item.group === "position" : !((item.group === "loss" && /blood loss/i.test(item.entry.replace(/_/g, " "))) || (item.group === "blood" && /red cells/i.test(item.entry.replace(/_/g, " ")))))).map((item) => ({ id: item.id, t: item.t_rel_ms, group: item.group, line: lineOf(item), source: sourceWord(item.source) })),
    ...bloodMarks,
  ].sort((a, b) => a.t - b.t), [pack, bloodMarks]);
  const marks = useMemo(() => (pack.interventions ?? []).filter((item) => isLogged(item) && LINE_GROUPS.includes(item.group)).map((item) => ({ id: item.id, t: item.t_rel_ms, label: markLabel(item), full: lineOf(item) })), [pack.interventions]);
  const LABEL_H = marks.length > 0 ? LABEL_ROW_H : 0;
  const TOP = PHASE_H + LABEL_H;
  const heard = useMemo(() => spokenLines(pack).map((line) => line.t_rel_ms), [pack]);
  const films = useMemo(() => filmBars(pack), [pack]);
  const filmMarks = useMemo(() => filmHighlights(pack), [pack]);
  const record = useMemo(() => recordMarks(pack, view), [pack, view.from, view.to]); // eslint-disable-line react-hooks/exhaustive-deps
  const inView = (t: number) => t >= view.from && t <= view.to;
  const phases = useMemo(() => pack.phases.filter((phase) => phase.t_end > view.from && phase.t_start < view.to && phase.t_end - phase.t_start > 0), [pack.phases, view.from, view.to]);
  const ax = useMemo(() => axisOf(domain, scale, plot.w), [domain, scale, plot.w]);
  const ticks = useMemo(() => ax.parts.flatMap((part) => clockTicks(pack, part.t0, part.t1, part.x1 - part.x0)), [pack, ax]);
  const x = (t: number) => ax.x(t);

  // Labels of the record's lines in the Phase row. A label that would lie over the one before keeps only its tick; its words are in the hover text.
  const labelled = marks.filter((mark) => inView(mark.t)).sort((a, b) => a.t - b.t).reduce<{ mark: (typeof marks)[number]; left: number; width: number; showLabel: boolean; covered: boolean }[]>((out, mark) => {
    const left = x(mark.t);
    const width = mark.label.length * 6.4 + 10;
    const edge = out.reduce((far, item) => (item.showLabel ? Math.max(far, item.left + item.width) : far), -99);
    const showLabel = left >= edge + 3 && left + width <= plot.w;
    // A mark with no label of its own that lies under the label before it draws nothing in the label row, so the label is never cut by its edge.
    out.push({ mark, left, width, showLabel, covered: !showLabel && left < edge + 3 });
    return out;
  }, []);

  const lanes: LaneSpec[] = [];
  if (channels.pressure || channels.cuff) {
    const [lo, hi] = pressureRange(rows);
    lanes.push({ id: "pressure", label: "Pressure", unit: "mmHg", weight: 3, min: 72, draw: (box) => <PressureLane box={box} view={view} pack={pack} rows={rows} adult={adult} />, scale: { lo, hi, marks: [...(adult ? [{ v: 65, label: "65", colour: "#ef4444" }] : []), ...marksOf(lo, hi, [100, 150, 50], "#fca5a5").filter((mark) => adult || mark.label !== "65")] } });
  }
  if (channels.hr) { const [lo, hi] = lineRange(rows, "hr", 30); lanes.push({ id: "hr", label: "Heart rate", unit: "/min", weight: 1.4, min: 36, draw: (box) => <LineLane box={box} view={view} rows={rows} field="hr" colour={COLOUR.hr} minSpan={30} />, scale: { lo, hi, marks: marksOf(lo, hi, [100, 50], COLOUR.hr) } }); }
  if (channels.spo2) { const [lo, hi] = lineRange(rows, "spo2", 8, 100); lanes.push({ id: "spo2", label: "SpO₂", unit: "%", weight: 1.2, min: 36, draw: (box) => <LineLane box={box} view={view} rows={rows} field="spo2" colour={COLOUR.spo2} minSpan={8} top={100} />, scale: { lo, hi, marks: marksOf(lo, hi, [100, 90], COLOUR.spo2) } }); }
  if (channels.etco2) { const [lo, hi] = lineRange(rows, "etco2", 20); lanes.push({ id: "etco2", label: "EtCO₂", unit: "mmHg", weight: 1.2, min: 36, draw: (box) => <LineLane box={box} view={view} rows={rows} field="etco2" colour={COLOUR.etco2} minSpan={20} />, scale: { lo, hi, marks: marksOf(lo, hi, [40, 20], COLOUR.etco2) } }); }
  if (hasVentilator(pack.physio) && !noVentLane) lanes.push({ id: "vent", label: "Ventilator", weight: 1.9, min: 28, draw: (box) => <VentLane box={box} view={view} pack={pack} /> });
  if (given.some((mark) => inView(mark.t))) lanes.push({ id: "given", label: "Given and lost", weight: 1.3, min: 22, draw: (box) => <GivenLane box={box} view={view} marks={given} onSeek={onCursor} /> });
  const alarms = pack.alarms.filter((alarm) => alarm.t_start >= domain.from && alarm.t_start <= domain.to);
  if (alarms.length) {
    // The lane shows what the cursor has reached: alarms that began are clipped at the cursor (no end, no length before its time) and counted up to the cursor;
    // those still to come are plain dim ticks with no number.
    const began = alarms.filter((alarm) => alarm.t_start <= cursor).map((alarm) => (alarm.t_end > cursor || alarm.still_active ? { ...alarm, t_end: cursor, still_active: false } : alarm));
    const ahead = alarms.filter((alarm) => alarm.t_start > cursor);
    lanes.push({ id: "alarms", label: "Alarms", weight: 0.9, min: 16, draw: () => (
      <div className="absolute inset-y-0" style={{ left: ax.x(domain.from), width: Math.max(1, ax.x(domain.to) - ax.x(domain.from)) }}>
        <AlarmLane lane={{ label: "ALARMS", color: "bg-rose-300", alarms: began, items: began }} duration={Math.max(1, domain.to - domain.from)} from={domain.from} playhead={cursor} onSeek={onCursor} heightClass="h-full" float cursor={false} compact />
        {ahead.map((alarm) => <span key={alarm.id} data-alarm-ahead className="pointer-events-none absolute top-1 h-[10px] w-[3px] bg-zinc-600" style={{ left: `${((alarm.t_start - domain.from) / Math.max(1, domain.to - domain.from)) * 100}%` }} />)}
      </div>
    ) });
  }
  if (heard.some(inView)) lanes.push({ id: "heard", label: "Heard in the room", weight: 0.8, min: 10, draw: (box) => <HeardLane box={box} view={view} times={heard} /> });
  if (films.some((bar) => bar.t_end > view.from && bar.t_start < view.to)) lanes.push({ id: "film", label: "Film", weight: 0.8, min: 14, draw: (box) => <FilmLane box={box} view={view} bars={films} marks={filmMarks} onOpen={onFilmBar} /> });
  // A record that holds nothing but the PAC draws no lane: the mark would thin the time line (its phase labels and ticks) for one point that the PAC block already shows.
  if (record.some((mark) => mark.id !== "pac")) lanes.push({ id: "record", label: "Record", weight: 1, min: 16, draw: (box) => <RecordLane box={box} view={view} marks={record} onSeek={onCursor} /> });

  const timeAt = (clientX: number) => {
    const rect = plotRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return cursor;
    return ax.t(clientX - rect.left);
  };
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    dragging.current = true;
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* a pointer that is not held (a test, a pen lifted) */ }
    event.currentTarget.focus({ preventScroll: true });
    onCursor(timeAt(event.clientX));
  };
  const move = (event: PointerEvent<HTMLDivElement>) => { if (dragging.current) onCursor(timeAt(event.clientX)); else { const at = timeAt(event.clientX); setHoverAt(at_in(at) ? at : null); } };
  const up = (event: PointerEvent<HTMLDivElement>) => { dragging.current = false; try { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* not held */ } };

  const cursorX = Math.min(plot.w, Math.max(0, x(cursor)));
  const readAt = (at: number, kind: Read["kind"]): Read => ({ x: Math.min(plot.w, Math.max(0, x(at))), t: at, kind, m: monitorAt(samples, at), mode: modeAt(pack.physio, at), fio2: latestVital(pack.physio, at, "fio2") });
  const cursorRead = readAt(cursor, "cursor");
  const reads: Read[] = at_in(cursor) ? [etco2Off ? { ...cursorRead, m: { ...cursorRead.m, etco2: null } } : cursorRead, ...(hoverAt !== null && Math.abs(hoverAt - cursor) > 1000 ? [readAt(hoverAt, "hover")] : [])] : [];
  function at_in(t: number) { return t >= domain.from - 1 && t <= domain.to + 60000; }
  const flag = scale === "stay" ? stampOf(pack, cursor) : roomClock(pack, cursor);
  const flagLeft = Math.min(Math.max(cursorX, 44), Math.max(44, plot.w - 44));
  const stays = domain.stay !== null;
  // A tick label under the flag of the cursor is left out: the flag stands on the axis row and the two never touch (H23).
  const flagHalf = ((flag ?? "").length * 6 + 12) / 2;

  return (
    <AxisContext.Provider value={ax}>
    <ReadContext.Provider value={reads}>
    <section data-zone="timeline" data-scale={scale} className="flex flex-1 basis-0 flex-col overflow-hidden border border-zinc-700 bg-[#0a0c0d] text-zinc-200" style={{ minHeight: fill ? 0 : `max(45dvh, ${25 + PHASE_H + LABEL_H + AXIS_H + lanes.reduce((sum, lane) => sum + lane.min + 1, 0) + 4}px)` }}>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-zinc-800 px-2 py-px" data-timeline-bar>
        <span className="mr-1 font-mono text-[9px] font-bold uppercase tracking-[0.14em] text-zinc-500">Timeline</span>
        {jumps.map((jump) => (
          <button key={jump.id} type="button" data-jump={jump.id} data-jump-at={Math.round(jump.t)} aria-label={jump.id === "handover" ? "Jump to the handover time" : undefined} onClick={() => onJump(jump)} className="rounded-sm border border-zinc-600 bg-zinc-900 px-2 py-0.5 text-zinc-100 hover:bg-zinc-700" title={`${jump.label}, ${stamp(jump.t)}${jump.logged ? " (logged)" : ""}`}><span className="text-[11px] font-semibold">{jump.label}</span></button>
        ))}
        <span className="mx-1 h-4 w-px bg-zinc-700" />
        <button type="button" data-play onClick={onPlay} aria-pressed={playing} title="Play at 60 times the speed (space)" className={`rounded-sm border px-2 py-0.5 ${playing ? "border-emerald-400 bg-emerald-400 text-zinc-950" : "border-zinc-600 bg-zinc-900 text-zinc-100 hover:bg-zinc-700"}`}><span className="text-[11px] font-semibold">{playing ? "Pause" : "Play 60×"}</span></button>
        {recordSwitch && (
          <button type="button" data-record-switch role="switch" aria-checked={recordSwitch.on} onClick={recordSwitch.onToggle} title="Record the case on this page" className={`ml-auto flex items-center gap-1.5 rounded-sm border px-2 py-0.5 ${recordSwitch.on ? "border-sky-400 bg-sky-400 text-zinc-950" : "border-zinc-600 bg-zinc-900 text-zinc-100 hover:bg-zinc-700"}`}><span className={`size-2 rounded-full ${recordSwitch.on ? "bg-zinc-950" : "bg-zinc-500"}`} /><span className="text-[11px] font-semibold">Record</span></button>
        )}
        {stays && (
          <div role="group" aria-label="Scale" className={`${recordSwitch ? "" : "ml-auto "}flex gap-0.5 rounded-sm border border-zinc-600 bg-zinc-900 p-0.5`}>
            {(["theatre", "stay"] as const).map((item) => (
              <button key={item} type="button" data-scale-option={item} aria-pressed={scale === item} onClick={() => onScale(item)} className={`rounded-[2px] px-2 py-0.5 ${scale === item ? "bg-zinc-100 text-zinc-950" : "text-zinc-300 hover:bg-zinc-700"}`}><span className="text-[11px] font-semibold">{item === "theatre" ? "Theatre" : "Whole stay"}</span></button>
            ))}
          </div>
        )}
      </div>
      <div className="flex min-h-0 flex-1 overflow-y-auto overflow-x-hidden" data-lanes>
        <div data-gutter className="flex min-h-full shrink-0 flex-col border-r border-zinc-800 bg-[#0c0f10]" style={{ width: GUTTER }}>
          <div style={{ height: PHASE_H }} className="flex shrink-0 items-center px-2 font-mono text-[9px] font-bold uppercase tracking-wider text-zinc-500">Phase</div>
          {LABEL_H > 0 && <div style={{ height: LABEL_H }} className="shrink-0" aria-hidden />}
          <div style={{ height: AXIS_H }} className="flex shrink-0 items-center px-2 font-mono text-[9px] font-bold uppercase tracking-wider text-zinc-500">Clock</div>
          {lanes.map((lane) => (
            <div key={lane.id} data-lane-label={lane.id} className="relative flex min-h-0 items-center gap-1 overflow-hidden whitespace-nowrap border-t border-zinc-800/80 px-2 text-[10px] font-semibold leading-none text-zinc-300" style={{ flex: `${lane.weight} 1 0`, minHeight: lane.min }}>
              <span>{lane.label}</span>{lane.unit && <span className="font-normal text-zinc-500">{lane.unit}</span>}
              {lane.scale && <GutterScale lo={lane.scale.lo} hi={lane.scale.hi} marks={lane.scale.marks} />}
            </div>
          ))}
        </div>
        <div
          ref={plotRef}
          tabIndex={0}
          role="slider"
          aria-label="Time cursor"
          aria-valuemin={Math.round(view.from)}
          aria-valuemax={Math.round(view.to)}
          aria-valuenow={Math.round(cursor)}
          aria-valuetext={flag ?? undefined}
          data-plot
          data-cursor={Math.round(cursor)}
          data-view-from={Math.round(view.from)}
          data-view-to={Math.round(view.to)}
          onPointerDown={down}
          onPointerMove={move}
          onPointerUp={up}
          onPointerCancel={up}
          onPointerLeave={() => setHoverAt(null)}
          className="relative flex min-h-full min-w-0 flex-1 cursor-col-resize touch-none select-none flex-col outline-none focus-visible:ring-1 focus-visible:ring-sky-400"
        >
          <div style={{ height: PHASE_H }} className="relative shrink-0 overflow-hidden" data-phase-band>
            {phases.map((phase, i) => {
              const x0 = x(Math.max(phase.t_start, view.from));
              const x1 = x(Math.min(phase.t_end, view.to));
              const width = Math.max(1, x1 - x0);
              return (
                <button key={phase.id} type="button" data-phase={phase.id} title={`${phase.label}, ${stamp(phase.t_start)}`} onPointerDown={(event) => event.stopPropagation()} onClick={() => onCursor(Math.max(view.from, phase.t_start))} className={`absolute inset-y-0 overflow-hidden whitespace-nowrap border-r border-black/50 px-1 text-left text-zinc-100 ${i % 2 ? "bg-zinc-700/80" : "bg-zinc-600/80"}`} style={{ left: x0, width, fontSize: 9, lineHeight: "16px" }}>
                  <span className="text-[9px] font-semibold leading-[16px]">{width >= phase.label.length * 5.2 + 8 ? phase.label : ""}</span>
                </button>
              );
            })}
          </div>
          {LABEL_H > 0 && (
            <div style={{ height: LABEL_H }} className="relative shrink-0 overflow-hidden" data-record-label-row>
            {labelled.map(({ mark, left, width, showLabel, covered }) => (
              <button key={mark.id} type="button" data-record-mark={mark.id} data-record-label={showLabel ? mark.label : undefined} title={`${stamp(mark.t)} ${mark.full}. ${sourceWord("log")}`} onPointerDown={(event) => event.stopPropagation()} onClick={() => onCursor(mark.t)} className={`absolute inset-y-0 z-[5] overflow-hidden whitespace-nowrap text-left text-[9px] font-bold leading-[13px] text-zinc-950 ${covered ? "pointer-events-none border-l-0" : "border-l-2 border-sky-300"} ${showLabel ? "bg-sky-400 px-1" : "bg-transparent"}`} style={{ left, width: showLabel ? width : 6, fontSize: 9, lineHeight: "13px" }}>{showLabel ? mark.label : ""}</button>
            ))}
            </div>
          )}
          <div style={{ height: AXIS_H }} className="relative shrink-0 overflow-hidden border-b border-zinc-800" data-axis>
            {ticks.filter((tick) => { const half = ((tick.day ? tick.day.length + 1 : 0) + tick.label.length) * 2.8 + 4; const px = x(tick.t); return px - half >= 2 && px + half <= plot.w - 2 && ax.breaks.every((b) => px + half < b - 4 || px - half > b + 4) && Math.abs(px - flagLeft) >= half + flagHalf + 3; }).map((tick) => (
              <span key={tick.t} data-tick={tick.t} className="absolute top-0 -translate-x-1/2 whitespace-nowrap font-mono text-[9px] leading-[13px] text-zinc-400" style={{ left: x(tick.t) }}>{tick.day ? `${tick.day} ${tick.label}` : tick.label}</span>
            ))}
          </div>
          {lanes.map((lane) => <PlotLane key={lane.id} spec={lane} />)}
          {/* The cursor: one line through every lane, what lies after it dimmed, a flag with the clock on top. */}
          <div className="pointer-events-none absolute inset-0 z-10" data-cursor-layer>
            <svg width={plot.w} height={plot.h} className="absolute inset-0">
              {ticks.map((tick) => <line key={tick.t} x1={x(tick.t)} x2={x(tick.t)} y1={TOP + AXIS_H} y2={plot.h} stroke="#fff" strokeOpacity=".07" />)}
              <rect x={cursorX} y={TOP} width={Math.max(0, plot.w - cursorX)} height={Math.max(0, plot.h - TOP)} fill="#05080a" fillOpacity=".55" data-after-cursor />
              {ax.breaks.map((b) => <g key={b} data-axis-break><rect x={b - 3} y={TOP} width="6" height={Math.max(0, plot.h - TOP)} fill="#0a0c0d" /><path d={`M${b - 5} ${TOP + AXIS_H} l10 -6 M${b - 5} ${TOP + AXIS_H - 5} l10 -6`} stroke="#a1a1aa" strokeWidth="1.5" /></g>)}
              {hoverAt !== null && Math.abs(hoverAt - cursor) > 1000 && <line x1={x(hoverAt)} x2={x(hoverAt)} y1={TOP + AXIS_H} y2={plot.h} stroke="#f8fafc" strokeOpacity=".4" strokeDasharray="3 3" data-hover-line />}
              {marks.filter((mark) => inView(mark.t)).map((mark) => <line key={mark.id} x1={x(mark.t)} x2={x(mark.t)} y1={TOP} y2={plot.h} stroke="#38bdf8" strokeOpacity=".75" strokeWidth="1" strokeDasharray="5 2" data-record-line={mark.id} />)}
              <line x1={cursorX} x2={cursorX} y1="0" y2={plot.h} stroke="#f8fafc" strokeWidth="1.5" data-cursor-line />
            </svg>
            <span data-cursor-flag className="absolute top-0 -translate-x-1/2 whitespace-nowrap rounded-sm bg-sky-400 px-1.5 font-mono text-[10px] font-bold leading-[16px] text-zinc-950" style={{ left: flagLeft, marginTop: TOP }}>{flag}</span>
          </div>
        </div>
      </div>
    </section>
    </ReadContext.Provider>
    </AxisContext.Provider>
  );
}

/** The keys of the cursor: one minute with an arrow, ten with Shift, Home and End to the ends of the view, space to play. Returns the new time, or null when the key is none of these. */
export function cursorKey(event: Pick<KeyboardEvent, "key" | "shiftKey">, cursor: number, view: View): number | "play" | null {
  const step = event.shiftKey ? 600000 : 60000;
  if (event.key === "ArrowLeft") return Math.max(view.from, cursor - step);
  if (event.key === "ArrowRight") return Math.min(view.to, cursor + step);
  if (event.key === "Home") return view.from;
  if (event.key === "End") return view.to;
  if (event.key === " ") return "play";
  return null;
}

export { lastAtOrBefore };
