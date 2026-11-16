"use client";

import { useEffect, useRef } from "react";
import { useStamp } from "@/components/timeline/clock";
import type { SpeechView } from "@/components/timeline/blended-timeline";
import type { CasePack } from "@/lib/case-types";
import { englishText, hasEnglish, hasKinds, isClinical, kindWord, speakerLabel, topicLabel } from "@/lib/transcript";

/** Diarizer flags sit behind a small dot with a title. Never flag words or raw flag text. */
function Flags({ flags }: { flags?: string[] }) {
  if (!flags?.length) return null;
  return <span className="ml-2 inline-block size-1.5 rounded-full bg-zinc-600 align-middle" title="Note" data-flag="hidden" />;
}

/** The view a pack opens on: Clinical, or All speech when no line is clinical. */
export function defaultSpeechView(pack: CasePack): SpeechView {
  const lines = pack.transcript ?? [];
  return hasKinds(lines) && !lines.some(isClinical) ? "all" : "clinical";
}

/** Scrolling transcript synced to the playhead. Clicking a line seeks. Tagged packs open on clinical lines. */
export function TranscriptPane({ pack, playhead, onSeek, view, onView }: { pack: CasePack; playhead: number; onSeek: (ms: number) => void; view: SpeechView; onView: (view: SpeechView) => void }) {
  const stamp = useStamp();
  const all = pack.transcript ?? [];
  const tagged = hasKinds(all);
  const clinicalCount = tagged ? all.filter(isClinical).length : 0;
  const clinicalOnly = tagged && view === "clinical";
  const lines = clinicalOnly ? all.filter(isClinical) : all;
  const labelled = lines.some((line) => speakerLabel(line.role));
  const containerRef = useRef<HTMLDivElement>(null);
  const activeIndex = lines.reduce((found, line, index) => (line.t_rel_ms <= playhead ? index : found), -1);
  const activeId = activeIndex >= 0 ? lines[activeIndex].id : "";
  useEffect(() => {
    const container = containerRef.current;
    const row = activeId ? container?.querySelector<HTMLElement>(`[data-line="${CSS.escape(activeId)}"]`) : null;
    if (!container || !row) return;
    const top = row.offsetTop; // the pane is the offset parent of its rows
    if (top < container.scrollTop || top + row.offsetHeight > container.scrollTop + container.clientHeight) {
      container.scrollTop = Math.max(0, top - container.clientHeight / 3);
    }
  }, [activeId, view]);
  if (!all.length) {
    return null;
  }
  return (
    <div className="border-t border-zinc-800 bg-[#0c0f10]">
      {tagged && (
        <div className="flex items-center gap-2 border-b border-zinc-800 px-3 py-2" role="group" aria-label="Speech view" data-speech-control>
          {([["clinical", "Clinical", clinicalCount], ["all", "All speech", all.length]] as const).map(([id, label, count]) => (
            <button
              key={id}
              data-view={id}
              aria-pressed={view === id}
              onClick={() => onView(id)}
              className={`min-h-9 rounded-sm border px-3 font-mono text-[10px] font-bold tracking-wider sm:min-h-7 ${view === id ? "border-zinc-100 bg-zinc-100 text-zinc-950" : "border-zinc-700 text-zinc-400 hover:text-white"}`}
            >
              {label} · {count}
            </button>
          ))}
        </div>
      )}
      <div ref={containerRef} className="relative max-h-72 overflow-y-auto" data-transcript-pane>
        {lines.map((line, index) => {
          const topic = clinicalOnly ? topicLabel(line.clinical_topic) : "";
          const heading = clinicalOnly && topic && (index === 0 || topic !== topicLabel(lines[index - 1].clinical_topic)) ? topic : null;
          const word = tagged && !clinicalOnly ? kindWord(line) : null;
          return (
            <div key={line.id}>
              {heading && <p className="px-3 pb-0.5 pt-2 font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-zinc-500" data-topic>{heading}</p>}
              <button
                data-line={line.id}
                data-kind={line.kind}
                onClick={() => onSeek(line.t_rel_ms)}
                className={`grid min-h-9 w-full ${labelled ? "grid-cols-[56px_76px_minmax(0,1fr)]" : "grid-cols-[56px_minmax(0,1fr)]"} items-start gap-2 px-3 py-1.5 text-left text-[11px] leading-4 hover:bg-zinc-800/70 ${line.id === activeId ? "bg-zinc-800 text-white" : tagged && !isClinical(line) ? "text-zinc-500" : "text-zinc-400"}`}
              >
                <span className="pt-px font-mono text-[9px] font-bold text-sky-300">{stamp(line.t_rel_ms)}</span>
                {labelled && <span className="pt-px font-mono text-[9px] font-bold uppercase tracking-wide text-emerald-300">{speakerLabel(line.role)}</span>}
                <span>
                  {englishText(line)}
                  {word && <span className="ml-2 font-mono text-[8px] uppercase tracking-wider text-zinc-600" data-kind-word>{word}</span>}
                  <Flags flags={line.flags} />
                  {hasEnglish(line) && line.text_en !== line.text && <span className="mt-0.5 block text-[10px] leading-4 text-zinc-500" lang={line.lang} data-original>{line.text}</span>}
                </span>
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
