"use client";

import { useMemo } from "react";
import type { CasePack, NumericPhysioKey } from "@/lib/case-types";
import { latestVital, tracePath, VENT_KEYS } from "@/lib/physio";
import { modeAt, modeRuns } from "@/lib/vent";
import { useStamp } from "./clock";
import { traceWindow, valueRange, windowSamples } from "./trace-window";

export const MODE_BG: Record<string, string> = { Manual: "bg-amber-700/80", VCV: "bg-emerald-700/80", "SIMV+PS": "bg-sky-700/80", Standby: "hatched-dark border-zinc-600" };
export const modeBg = (mode: string) => MODE_BG[mode] ?? "bg-violet-700/80";

export const VENT_TILES: { label: string; key: NumericPhysioKey; unit: string }[] = [
  { label: "Ppeak", key: "ppeak", unit: "cmH₂O" },
  { label: "Pplat", key: "pplat", unit: "cmH₂O" },
  { label: "PEEP", key: "peep", unit: "cmH₂O" },
  { label: "Vt exp", key: "vt_exp", unit: "mL" },
  { label: "MV", key: "mv", unit: "L/min" },
  { label: "FiO₂", key: "fio2", unit: "%" },
  { label: "Rate", key: "vent_rate", unit: "/min" },
  { label: "Compl", key: "compl", unit: "mL/cmH₂O" },
];

/**
 * Ventilator panel under the vitals: tiles at the cursor, airway pressure and tidal volume traces over the same window
 * as the vitals trace, and a mode band over the whole case. Same scaling and null rules as the vitals.
 */
export function VentPanel({ pack, playhead, onSeek }: { pack: CasePack; playhead: number; onSeek: (ms: number) => void }) {
  const stamp = useStamp();
  const duration = pack.manifest.clock.duration_ms;
  const width = 900;
  const height = 84;
  const { from, to } = traceWindow(pack, playhead);
  const span = Math.max(1, to - from);
  const samples = windowSamples(pack.physio, from, to);
  const runs = useMemo(() => modeRuns(pack.physio), [pack.physio]);
  const has = (key: NumericPhysioKey) => pack.physio.some((sample) => sample[key] != null);
  const volumeKey: "vt_exp" | "vt_insp" = has("vt_exp") || !has("vt_insp") ? "vt_exp" : "vt_insp";
  const ranges = useMemo(() => ({
    paw: valueRange(pack.physio.flatMap((sample) => [sample.ppeak, sample.pplat]), 10),
    vt: valueRange(pack.physio.map((sample) => sample[volumeKey]), 100),
  }), [pack.physio, volumeKey]);
  const x = (t: number) => ((t - from) / span) * width;
  const rowH = (height - 14) / 2;
  const yOf = (value: number, [min, max]: [number, number], row: number) => 4 + row * rowH + 2 + (rowH - 4) - ((value - min) / (max - min)) * (rowH - 4);
  const path = (key: Exclude<NumericPhysioKey, "t">, range: [number, number], row: number) => tracePath(samples, key, (t, value) => [x(t), yOf(value, range, row)], VENT_KEYS);
  const mode = modeAt(pack.physio, playhead);
  const show = (key: NumericPhysioKey) => { const value = latestVital(pack.physio, playhead, key); return value === null ? "—" : String(value); };
  const pct = (ms: number) => `${(ms / duration) * 100}%`;
  return (
    <div className="border-t border-zinc-800" data-vent-panel>
      <div data-vent-tiles className="flex flex-wrap border-b border-zinc-800 bg-[#111416]">
        <div data-tile="Mode" className="min-w-0 flex-1 basis-[30%] border-r border-b border-zinc-800 px-2 py-2 sm:basis-[16%] sm:px-3"><p className="font-mono text-[9px] text-zinc-600">Vent mode</p><p className="truncate font-mono text-sm font-semibold text-fuchsia-300">{mode ?? "—"}</p></div>
        {VENT_TILES.filter((tile) => has(tile.key)).map((tile) => (
          <div key={tile.label} data-tile={tile.label} className="min-w-0 flex-1 basis-[30%] border-r border-b border-zinc-800 px-2 py-2 sm:basis-[16%] sm:px-3"><p className="truncate font-mono text-[9px] text-zinc-600">{tile.label} <span className="text-zinc-700">{tile.unit}</span></p><p className="font-mono text-sm font-semibold text-fuchsia-200">{show(tile.key)}</p></div>
        ))}
      </div>
      <div className="relative overflow-hidden bg-[#090b0c]">
        <svg viewBox={`0 0 ${width} ${height}`} className="block h-24 w-full" preserveAspectRatio="none" onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          onSeek(from + ((event.clientX - rect.left) / rect.width) * span);
        }}>
          <rect width={width} height={height} fill="url(#grid)" />
          {has("pplat") && <path d={path("pplat", ranges.paw, 0)} data-trace="pplat" fill="none" strokeLinecap="round" stroke="#f9a8d4" strokeOpacity=".7" strokeDasharray="3 2" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />}
          {has("ppeak") && <path d={path("ppeak", ranges.paw, 0)} data-trace="ppeak" fill="none" strokeLinecap="round" stroke="#f472b6" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />}
          {has(volumeKey) && <path d={path(volumeKey, ranges.vt, 1)} data-trace="vt" fill="none" strokeLinecap="round" stroke="#5eead4" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />}
          <line x1={x(playhead)} x2={x(playhead)} y1="0" y2={height} stroke="#f4f4f5" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        </svg>
        <span className="pointer-events-none absolute left-2 top-1 font-mono text-[9px] font-bold tracking-wider text-pink-400">Paw · cmH₂O</span>
        <span className="pointer-events-none absolute left-2 font-mono text-[9px] font-bold tracking-wider text-teal-300" style={{ top: `${((4 + rowH + 2) / height) * 100}%` }}>{volumeKey === "vt_exp" ? "Vt exp" : "Vt insp"} · mL</span>
      </div>
      <div className="grid grid-cols-[64px_1fr] border-t border-zinc-800/80 sm:grid-cols-[96px_1fr]" data-lane="VENT MODE">
        <div className="px-2 py-2 font-mono text-[8px] font-bold tracking-wider text-zinc-600 sm:px-3 sm:py-1.5">VENT MODE</div>
        <div className="relative h-9 sm:h-7">
          {runs.map((run) => (
            <button key={`${run.mode}-${run.t_start}`} data-mode-segment={run.mode} onClick={() => onSeek(run.t_start)} title={`${run.mode} from ${stamp(run.t_start)}`} aria-label={`Seek to ${stamp(run.t_start)} · ${run.mode}`} className={`absolute top-1 h-7 overflow-hidden whitespace-nowrap border border-black/40 px-1 text-left text-zinc-100 sm:h-5 ${modeBg(run.mode)}`} style={{ left: pct(run.t_start), width: `${Math.max(0.3, ((Math.min(run.t_end, duration) - run.t_start) / duration) * 100)}%` }}><span className="font-mono text-[9px] font-bold leading-[26px] sm:leading-[18px]">{run.mode}</span></button>
          ))}
          <div className="pointer-events-none absolute inset-y-0 w-px bg-white/70" style={{ left: pct(playhead) }} />
        </div>
      </div>
    </div>
  );
}
