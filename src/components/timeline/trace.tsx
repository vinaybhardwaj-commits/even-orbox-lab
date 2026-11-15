"use client";

import { useMemo } from "react";
import type { CasePack, NumericPhysioKey } from "@/lib/case-types";
import { tracePath } from "@/lib/physio";
import { useStamp } from "./clock";
import { hasArterial, traceWindow, valueRange, windowSamples } from "./trace-window";

export function Trace({
  pack,
  playhead,
  onSeek,
  tall = false,
}: {
  pack: CasePack;
  playhead: number;
  onSeek: (ms: number) => void;
  tall?: boolean;
}) {
  const stamp = useStamp();
  const width = 900;
  const height = 132;
  const { from, to } = traceWindow(pack, playhead);
  const span = Math.max(1, to - from);
  const samples = windowSamples(pack.physio, from, to);
  const arterial = hasArterial(pack.physio);
  const hasEtco2 = pack.physio.some((sample) => sample.etco2 !== null);
  const hasFico2 = pack.physio.some((sample) => sample.fico2 != null);
  const hasGas = hasEtco2 || hasFico2;
  const x = (t: number) => ((t - from) / span) * width;
  // Rows share the height: pressure, SpO2, HR and, when the pack has values, EtCO2.
  const hasRr = pack.physio.some((sample) => sample.rr !== null);
  const rowCount = 3 + (hasGas ? 1 : 0) + (hasRr ? 1 : 0);
  const etco2Row = hasGas ? 3 : -1;
  const rrRow = hasRr ? (hasGas ? 4 : 3) : -1;
  const rowHeight = (height - 18) / rowCount;
  const band = (row: number) => ({ y: 4 + row * rowHeight + 2, h: rowHeight - 4 });
  // Each trace is scaled to the range of its own data over the whole case, with padding. Never clamped.
  const ranges = useMemo(() => ({
    bp: valueRange(pack.physio.flatMap((sample) => [sample.sys, sample.dia, sample.nibp_sys, sample.nibp_dia]), 40),
    spo2: valueRange(pack.physio.map((sample) => sample.spo2), 6),
    hr: valueRange(pack.physio.map((sample) => sample.hr), 20),
    // FiCO2 shares the row, so its range is part of the row's scale.
    etco2: valueRange(pack.physio.flatMap((sample) => [sample.etco2, sample.fico2]), 10),
    rr: valueRange(pack.physio.map((sample) => sample.rr), 8),
  }), [pack.physio]);
  const yOf = (value: number, [min, max]: [number, number], row: number) => {
    const { y, h } = band(row);
    return y + h - ((value - min) / (max - min)) * h;
  };
  // The pen lifts across a local gap (see tracePath); isolated samples are dots.
  const points = (key: Exclude<NumericPhysioKey, "t">, range: [number, number], row: number) =>
    tracePath(samples, key, (t, value) => [x(t), yOf(value, range, row)]);
  // An alarm shades the trace it names, over the time it was active.
  const alarmRow = (label: string) => {
    if (/etco2|co2/i.test(label)) return etco2Row;
    if (/\b(rr|resp\w*|ventilat\w*|apnea|apnoea)\b/i.test(label)) return rrRow;
    if (/spo2|sp02|oxygen|desat/i.test(label)) return 1;
    if (/\b(hr|heart|pulse|rate)\b|brady|tachy/i.test(label)) return 2;
    if (/nibp|abp|\bbp\b|pressure|\bmap\b|hypoten|hyperten/i.test(label)) return 0;
    return -1;
  };
  const alarmBands = pack.alarms.flatMap((alarm) => {
    const row = alarmRow(alarm.label);
    if (row < 0 || alarm.t_end < from || alarm.t_start > to) return [];
    const x0 = Math.max(0, x(alarm.t_start));
    const x1 = Math.min(width, x(alarm.t_end));
    return [{ id: alarm.id, row, x0, w: Math.max(2, x1 - x0) }];
  });
  const nibp = samples.filter((sample) => sample.nibp_sys !== null && sample.nibp_dia !== null);
  const cursorX = x(playhead);
  return (
    <div className="relative overflow-hidden border-y border-zinc-800 bg-[#090b0c]">
      <svg viewBox={`0 0 ${width} ${height}`} className={`block w-full ${tall ? "h-48 sm:h-56" : "h-32"}`} preserveAspectRatio="none" onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        onSeek(from + ((event.clientX - rect.left) / rect.width) * span);
      }}>
        <defs><pattern id="grid" width="45" height="22" patternUnits="userSpaceOnUse"><path d="M45 0H0V22" fill="none" stroke="#22272a" strokeWidth="0.7" /></pattern></defs>
        <rect width={width} height={height} fill="url(#grid)" />
        {alarmBands.map((item) => <rect key={item.id} data-alarm-band={item.id} x={item.x0} y={band(item.row).y} width={item.w} height={band(item.row).h} fill={["#ef6262", "#66d9ef", "#68d391", "#fcd34d", "#c4b5fd"][item.row]} fillOpacity=".22" />)}
        {arterial && <path d={points("sys", ranges.bp, 0)} fill="none" strokeLinecap="round" stroke="#ef6262" strokeWidth="1.7" vectorEffect="non-scaling-stroke" />}
        {arterial && <path d={points("dia", ranges.bp, 0)} fill="none" strokeLinecap="round" stroke="#ef6262" strokeWidth="1" strokeOpacity=".55" vectorEffect="non-scaling-stroke" />}
        {nibp.map((sample) => (
          <g key={sample.t} stroke="#fca5a5" strokeLinecap="round" vectorEffect="non-scaling-stroke">
            <line x1={x(sample.t)} x2={x(sample.t)} y1={yOf(sample.nibp_sys!, ranges.bp, 0)} y2={yOf(sample.nibp_dia!, ranges.bp, 0)} strokeWidth="2" vectorEffect="non-scaling-stroke" />
            <line x1={x(sample.t)} x2={x(sample.t)} y1={yOf(sample.nibp_sys!, ranges.bp, 0)} y2={yOf(sample.nibp_sys!, ranges.bp, 0)} strokeWidth="6" vectorEffect="non-scaling-stroke" />
            <line x1={x(sample.t)} x2={x(sample.t)} y1={yOf(sample.nibp_dia!, ranges.bp, 0)} y2={yOf(sample.nibp_dia!, ranges.bp, 0)} strokeWidth="6" vectorEffect="non-scaling-stroke" />
          </g>
        ))}
        <path d={points("spo2", ranges.spo2, 1)} fill="none" strokeLinecap="round" stroke="#66d9ef" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
        <path d={points("hr", ranges.hr, 2)} fill="none" strokeLinecap="round" stroke="#68d391" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
        {hasEtco2 && <path d={points("etco2", ranges.etco2, etco2Row)} data-trace="etco2" fill="none" strokeLinecap="round" stroke="#fcd34d" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />}
        {hasFico2 && <path d={points("fico2", ranges.etco2, etco2Row)} data-trace="fico2" fill="none" strokeLinecap="round" stroke="#fb923c" strokeDasharray="3 2" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />}
        {hasRr && <path d={points("rr", ranges.rr, rrRow)} data-trace="rr" fill="none" strokeLinecap="round" stroke="#c4b5fd" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />}
        <line x1={cursorX} x2={cursorX} y1="0" y2={height} stroke="#f4f4f5" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      </svg>
      {[[arterial ? "ABP" : "NIBP", "text-red-400"], ["SpO₂", "text-cyan-300"], ["HR", "text-emerald-300"], ...(hasGas ? [[hasEtco2 && hasFico2 ? "EtCO₂ · FiCO₂" : hasEtco2 ? "EtCO₂" : "FiCO₂", "text-amber-300"]] : []), ...(hasRr ? [["RR", "text-violet-300"]] : [])].map(([label, colour], row) => (
        <span key={label} className={`pointer-events-none absolute left-2 font-mono text-[9px] font-bold tracking-wider ${colour}`} style={{ top: `${(band(row).y / height) * 100}%` }}>{label}</span>
      ))}
      <div className="pointer-events-none absolute inset-x-0 bottom-1 flex justify-between px-2 font-mono text-[8px] tracking-wider text-zinc-600">
        <span>{stamp(from)}</span>
        <span>{Math.round(span / 1000)}s window</span>
        <span>{stamp(to)}</span>
      </div>
    </div>
  );
}
