"use client";

import { Mic2 } from "lucide-react";
import type { CasePack } from "@/lib/case-types";
import { englishText, hasKinds, isClinical, nowLine, speakerLabel } from "@/lib/transcript";
import { hasVentilator } from "@/lib/vent";
import { AlarmLane } from "./alarm-lane";
import { useStamp } from "./clock";
import { buildLanes, laneMarkColour } from "./lanes";
import { Trace } from "./trace";
import { VentPanel } from "./vent-panel";

export type SpeechView = "clinical" | "all";

export function BlendedTimeline({ pack, playhead, onSeek, tall = false, speechView }: { pack: CasePack; playhead: number; onSeek: (ms: number) => void; tall?: boolean; speechView: SpeechView }) {
  const stamp = useStamp();
  const duration = pack.manifest.clock.duration_ms;
  const lines = pack.transcript ?? [];
  const clinicalOnly = hasKinds(lines) && speechView === "clinical";
  const activeTranscript = nowLine(clinicalOnly ? lines.filter(isClinical) : lines, playhead);
  const lanes = buildLanes(pack);
  return (
    <div className="min-w-0 overflow-hidden border-y border-zinc-800 bg-[#090b0c]">
      {pack.physio.length > 0 && <Trace pack={pack} playhead={playhead} onSeek={onSeek} tall={tall} />}
      {hasVentilator(pack.physio) && <VentPanel pack={pack} playhead={playhead} onSeek={onSeek} />}
      <div className="relative">
        {lanes.map((lane) => (
          <div key={lane.label} className={`grid grid-cols-[64px_1fr] border-t border-zinc-800/80 sm:grid-cols-[96px_1fr] ${lane.dim ? "opacity-70" : ""}`} data-lane={lane.label}>
            <div className="px-2 py-2 font-mono text-[8px] font-bold tracking-wider text-zinc-600 sm:px-3 sm:py-1.5">{lane.label === "SPEECH" ? "In the room" : lane.label}</div>
            {lane.alarms ? <AlarmLane lane={lane} duration={duration} playhead={playhead} onSeek={onSeek} /> : <div className="relative h-8 sm:h-6">
              {lane.items.map((item) => {
                const wide = item.t_end - item.t_start > 5000;
                return (
                  <button key={item.id} data-clinical={item.clinical === undefined ? undefined : String(item.clinical)} onClick={() => onSeek(item.t_start)} title={item.title ?? [stamp(item.t_start), item.label].filter(Boolean).join(" · ")} aria-label={["Seek to", stamp(item.t_start), ...(item.label ? ["·", item.label] : [])].join(" ")} className={`absolute top-1 h-6 min-w-px border border-black/40 sm:h-4 ${laneMarkColour(lane, item)} ${wide ? "rounded-sm opacity-75" : "w-px opacity-80 sm:w-px"}`} style={{ left: `${(item.t_start / duration) * 100}%`, width: wide ? `${Math.max(0.4, ((item.t_end - item.t_start) / duration) * 100)}%` : undefined }} />
                );
              })}
              <div className="pointer-events-none absolute inset-y-0 w-px bg-white/70" style={{ left: `${(playhead / duration) * 100}%` }} />
            </div>}
          </div>
        ))}
      </div>
      {(lines.length > 0 || pack.video.kind === "none") && <div className="flex min-h-9 min-w-0 items-center gap-2 overflow-hidden border-t border-zinc-800 px-3 py-2" data-now-strip>
        <Mic2 className={`size-3 ${activeTranscript ? "text-emerald-300" : "text-zinc-700"}`} />
        <span className="font-mono text-[8px] font-bold uppercase tracking-widest text-zinc-600">In the room</span>
        {activeTranscript ? <p className="min-w-0 flex-1 truncate text-[10px] text-zinc-300"><span className="mr-2 font-mono font-bold text-emerald-300">{speakerLabel(activeTranscript.role) ? `${speakerLabel(activeTranscript.role)} NOW` : "NOW"}</span>{englishText(activeTranscript)}</p> : <p className="text-[10px] text-zinc-700">{clinicalOnly ? "No clinical speech at this minute" : "No speaker at this minute"}</p>}
      </div>}
    </div>
  );
}
