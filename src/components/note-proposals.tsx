"use client";

import { useState } from "react";
import { Clock, GripVertical, Plus } from "lucide-react";
import type { CasePack } from "@/lib/case-types";
import { roomClock } from "@/lib/milestones";
import { slotLabel, type BeatSheet, type NoteAgentState } from "@/lib/note-agent";
import { openProposals, type Candidate } from "@/lib/note-agent/extras";
import { speakerLabel } from "@/lib/transcript";
import { SourceMark } from "@/components/note-source-mark";

type Props = {
  pack: CasePack;
  sheet: BeatSheet;
  state: NoteAgentState;
  candidates: Candidate[];
  disabled: boolean;
  onInsert: (candidateId: string, slot: string | null) => void;
  onSeek?: (ms: number) => void;
};

/** Sentences the record already holds for each section of the note, ready to insert; clinical lines that fit no section sit apart. */
export function NoteProposals({ pack, sheet, state, candidates, disabled, onInsert, onSeek }: Props) {
  const { bySlot, notPlaced } = openProposals(candidates, state);
  const [over, setOver] = useState<string | null>(null);
  const hasLines = (slotId: string) => state.lines.some((line) => line.slot === slotId);
  const empty = sheet.slots.filter((slot) => !hasLines(slot.id) && !bySlot[slot.id]?.length);

  const row = (candidate: Candidate, withMenu: boolean) => {
    const at = candidate.t_rel_ms !== null ? roomClock(pack, candidate.t_rel_ms) : null;
    const who = speakerLabel(candidate.role);
    return (
      <li
        key={candidate.id}
        data-proposal={candidate.id}
        data-source={candidate.source}
        draggable={!disabled}
        onDragStart={(event) => {
          event.dataTransfer.setData("text/plain", candidate.id);
          event.dataTransfer.effectAllowed = "move";
        }}
        className="flex min-w-0 max-w-full flex-wrap items-start gap-2 border border-zinc-200 bg-white px-2.5 py-2"
      >
        <GripVertical className="mt-0.5 hidden size-3.5 shrink-0 cursor-grab text-zinc-400 @lg:block" aria-hidden />
        <div className="min-w-0 flex-1 basis-56 text-xs leading-5 text-zinc-800">
          <span>{candidate.text}</span>
          <SourceMark source={candidate.source} who={who} />
          {who ? <span className="ml-1.5 text-[11px] text-zinc-500">{who}</span> : null}
        </div>
        <div className="flex min-w-0 max-w-full shrink-0 flex-wrap items-center gap-1.5">
          {at && candidate.t_rel_ms !== null ? (
            <button type="button" data-proposal-time={candidate.t_rel_ms} onClick={() => onSeek?.(candidate.t_rel_ms as number)} className="inline-flex min-h-11 items-center gap-1 px-2 font-mono text-[11px] text-zinc-600 hover:text-zinc-950 hover:underline @lg:min-h-8" aria-label={`Go to ${at} in the case`}>
              <Clock className="size-3" aria-hidden />{at}
            </button>
          ) : null}
          {withMenu ? (
            <select
              aria-label="Send to a section"
              data-proposal-menu={candidate.id}
              disabled={disabled}
              value=""
              onChange={(event) => event.target.value && onInsert(candidate.id, event.target.value)}
              className="min-h-11 min-w-0 max-w-full rounded-sm border border-zinc-300 bg-white px-2 text-xs @lg:min-h-8"
            >
              <option value="">Send to…</option>
              {sheet.slots.map((slot) => <option key={slot.id} value={slot.id}>{slotLabel(slot)}</option>)}
            </select>
          ) : (
            <button type="button" data-proposal-insert={candidate.id} disabled={disabled} onClick={() => onInsert(candidate.id, candidate.slot)} className="inline-flex min-h-11 items-center gap-1 rounded-sm border border-zinc-300 bg-white px-3 text-xs font-semibold text-zinc-900 hover:bg-zinc-50 disabled:opacity-50 @lg:min-h-8">
              <Plus className="size-3" aria-hidden />Insert
            </button>
          )}
        </div>
      </li>
    );
  };

  return (
    <div data-proposals className="mt-5 border border-zinc-200 bg-zinc-50 p-4">
      <p className="text-sm font-semibold text-zinc-900">From the room record</p>
      <p data-proposal-summary className="mt-0.5 text-[11px] text-zinc-500">
        {empty.length ? `${empty.length} of ${sheet.slots.length} sections have nothing in the record.` : "Every section has a sentence or one waiting."}
      </p>
      <div className="mt-3 space-y-3">
        {sheet.slots.map((slot) => {
          const waiting = bySlot[slot.id] ?? [];
          const nothing = !hasLines(slot.id) && !waiting.length;
          // A section that already holds a sentence and has none waiting is still a drop target (the Send to menu reaches it): a slim row.
          const dropOnly = !waiting.length && !nothing;
          return (
            <div
              key={slot.id}
              data-proposal-slot={slot.id}
              data-no-candidate={nothing ? "true" : undefined}
              data-drop-only={dropOnly ? "true" : undefined}
              onDragOver={(event) => { if (!disabled) { event.preventDefault(); setOver(slot.id); } }}
              onDragLeave={() => setOver((current) => (current === slot.id ? null : current))}
              onDrop={(event) => {
                event.preventDefault();
                setOver(null);
                const id = event.dataTransfer.getData("text/plain");
                if (id && !disabled) onInsert(id, slot.id);
              }}
              className={over === slot.id ? "outline outline-2 outline-emerald-400" : undefined}
            >
              <p className={`font-mono text-[9px] font-bold uppercase tracking-wider ${dropOnly ? "text-zinc-400" : "text-zinc-500"}`}>{slotLabel(slot)}</p>
              {dropOnly ? null : nothing ? <p className="mt-0.5 text-[11px] text-zinc-400">Nothing in the record</p> : <ul className="mt-1 space-y-1">{waiting.map((candidate) => row(candidate, false))}</ul>}
            </div>
          );
        })}
      </div>
      <details data-not-placed className="mt-4 min-w-0 border-t border-zinc-200 pt-3">
        <summary className="min-h-11 cursor-pointer text-xs font-semibold text-zinc-700 @lg:min-h-0">Not placed · {notPlaced.length}</summary>
        {notPlaced.length ? <ul className="mt-2 space-y-1">{notPlaced.map((candidate) => row(candidate, true))}</ul> : <p className="mt-2 text-[11px] text-zinc-400">Every clinical line is in a section.</p>}
      </details>
    </div>
  );
}
