"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { AlarmSpan } from "@/lib/case-types";
import { clusterAlarms, topPriority, type AlarmCluster } from "@/lib/vent";
import { useStamp } from "./clock";
import type { Lane } from "./lanes";

export const PRIORITY_BG = { high: "bg-red-500", medium: "bg-amber-400", low: "bg-sky-400", none: "bg-zinc-400" } as const;
export const PRIORITY_WORD = { high: "High priority", medium: "Medium priority", low: "Low priority", none: "No priority" } as const;
export const priorityBg = (priority: AlarmSpan["priority"]) => (priority ? PRIORITY_BG[priority] : "bg-rose-300");

export function spanText(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds < 60 ? "under 1 min" : `${Math.round(seconds / 60)} min`;
}

export const alarmTitle = (item: AlarmSpan, stamp: (ms: number) => string) => [stamp(item.t_start), item.label, item.priority ? PRIORITY_WORD[item.priority] : "", item.code ? `code ${item.code}` : ""].filter(Boolean).join(" · ");

/** Marks closer than this many pixels merge into one count chip. */
export const CHIP_PX = 26;

/**
 * The ALARMS lane. Marks are coloured by priority. Marks that overlap, or would touch at the lane's width, merge into
 * a count chip that opens a list (time, label, duration, priority); each row seeks.
 */
export function AlarmLane({ lane, duration, playhead, onSeek, from = 0, heightClass = "h-8 sm:h-6", float = false, cursor = true, compact = false }: { lane: Lane; duration: number; playhead: number; onSeek: (ms: number) => void; /** The time at the left edge of the lane (ms). Default 0: the lane starts with the case. */ from?: number; heightClass?: string; /** The list of a chip opens above the lane, over what lies there, instead of in the flow. */ float?: boolean; /** Draw the lane's own cursor line. */ cursor?: boolean; /** Marks of 14 px for a lane of 18 px. */ compact?: boolean }) {
  const stamp = useStamp();
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  const [openId, setOpenId] = useState<string | null>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => setWidth(Math.max(120, node.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const clusters = useMemo(() => clusterAlarms(lane.alarms ?? [], (CHIP_PX / width) * duration), [lane.alarms, width, duration]);
  const open = clusters.find((cluster) => cluster.id === openId && cluster.items.length > 1) ?? null;
  const pct = (ms: number) => `${((ms - from) / duration) * 100}%`;
  return (
    <>
      <div ref={ref} className={`relative ${heightClass}`}>
        {clusters.map((cluster: AlarmCluster) => {
          if (cluster.items.length === 1) {
            const item = cluster.items[0];
            const wide = item.t_end - item.t_start > 5000;
            return <button key={cluster.id} data-alarm-mark onClick={() => onSeek(item.t_start)} title={alarmTitle(item, stamp)} aria-label={`Seek to ${stamp(item.t_start)} · ${item.label}`} className={`absolute ${compact ? "top-0.5 h-[14px] sm:h-[14px]" : "top-1 h-6 sm:h-4"} min-w-[3px] border border-black/40 ${priorityBg(item.priority)} ${wide ? "rounded-sm opacity-80" : "opacity-90"}`} style={{ left: pct(item.t_start), width: wide ? `${Math.max(0.4, ((item.t_end - item.t_start) / duration) * 100)}%` : undefined }} />;
          }
          const word = topPriority(cluster.items);
          return (
            <button
              key={cluster.id}
              data-alarm-cluster={cluster.items.length}
              aria-expanded={open?.id === cluster.id}
              aria-label={`${cluster.items.length} alarms from ${stamp(cluster.t_start)}, open the list`}
              title={`${cluster.items.length} alarms from ${stamp(cluster.t_start)}${word ? ` · highest: ${PRIORITY_WORD[word].toLowerCase()}` : ""}`}
              onClick={() => setOpenId(open?.id === cluster.id ? null : cluster.id)}
              className={`absolute ${compact ? "top-0.5 h-[14px] sm:h-[14px]" : "top-1 h-6 sm:h-4"} grid min-w-5 place-items-center rounded-sm border border-black/50 px-1 text-zinc-950 ${priorityBg(word)} ${open?.id === cluster.id ? "ring-1 ring-white" : ""}`}
              style={{ left: `clamp(0px, calc(${pct(cluster.t_start)} - 2px), calc(100% - 22px))` }}
            >
              <span className="font-mono text-[9px] font-bold leading-none">{cluster.items.length}</span>
            </button>
          );
        })}
        {cursor && <div className="pointer-events-none absolute inset-y-0 w-px bg-white/70" style={{ left: pct(playhead) }} />}
        {open && float && <AlarmList open={open} stamp={stamp} onSeek={onSeek} onClose={() => setOpenId(null)} float />}
      </div>
      {open && !float && <AlarmList open={open} stamp={stamp} onSeek={onSeek} onClose={() => setOpenId(null)} />}
    </>
  );
}

function AlarmList({ open, stamp, onSeek, onClose, float = false }: { open: AlarmCluster; stamp: (ms: number) => string; onSeek: (ms: number) => void; onClose: () => void; float?: boolean }) {
  return (
    <>
      {(
        <div className={float ? "absolute bottom-full left-0 z-40 w-[min(560px,100%)] border border-zinc-700 bg-[#0c0f10] shadow-xl" : "col-span-2 border-t border-zinc-800 bg-[#0c0f10]"} data-alarm-list>
          <div className="flex items-center justify-between px-3 py-1.5 font-mono text-[9px] uppercase tracking-wider text-zinc-500">
            <span>{open.items.length} alarms · {stamp(open.t_start)} to {stamp(open.t_end)}</span>
            <button onClick={onClose} className="min-h-7 px-2 text-zinc-400 hover:text-white" aria-label="Close alarm list">Close</button>
          </div>
          <ul className="max-h-48 overflow-y-auto">
            {open.items.map((item) => (
              <li key={item.id}>
                <button onClick={() => onSeek(item.t_start)} title={alarmTitle(item, stamp)} data-alarm-row className="grid min-h-9 w-full grid-cols-[52px_minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0 px-3 py-1 text-left text-[11px] text-zinc-300 hover:bg-zinc-800/70 sm:grid-cols-[52px_minmax(0,1fr)_64px_84px]">
                  <span className="font-mono text-[9px] font-bold text-sky-300">{stamp(item.t_start)}</span>
                  <span className="min-w-0 truncate">{item.label}</span>
                  <span className="text-right font-mono text-[10px] text-zinc-500">{item.still_active ? "to the end" : spanText(item.t_end - item.t_start)}</span>
                  <span className="hidden items-center justify-end gap-1.5 font-mono text-[9px] uppercase text-zinc-400 sm:flex"><span className={`size-2 rounded-full ${priorityBg(item.priority)}`} />{item.priority ?? ""}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}
