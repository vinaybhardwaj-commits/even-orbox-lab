"use client";

import { Clock, Plus } from "lucide-react";
import type { CasePack } from "@/lib/case-types";
import { roomClock } from "@/lib/milestones";
import type { RoomRow } from "@/lib/op-note/working";
import { SourceMark } from "@/components/note-source-mark";

/** A proposal longer than this many characters is shown folded. */
const FOLD_AT = 200;

/** One sentence the record, the film or the room holds for a section, ready to insert: text, source, who said it, time, Insert. */
export function ProposalRow({ pack, row, disabled, onInsert, onSeek }: {
  pack: CasePack;
  row: Pick<RoomRow, "id" | "text" | "source" | "who" | "t_ms">;
  disabled: boolean;
  onInsert: (candidateId: string) => void;
  onSeek?: (ms: number) => void;
}) {
  const at = row.t_ms !== null ? roomClock(pack, row.t_ms) : null;
  return (
    <li data-proposal={row.id} data-source={row.source} className="flex min-w-0 max-w-full flex-wrap items-start gap-2 border border-zinc-200 bg-white px-2.5 py-2">
      <div className="min-w-0 flex-1 basis-56 text-xs leading-5 text-zinc-800">
        {row.text.length > FOLD_AT ? (
          // A long row (a hospital sentence is never trimmed) is shown folded: its start, and the whole of it on request.
          <details data-folded className="inline">
            <summary className="inline cursor-pointer">{row.text.slice(0, FOLD_AT - 40).trimEnd()}… <span className="font-semibold text-zinc-600">more</span></summary>
            <span>{row.text}</span>
          </details>
        ) : <span>{row.text}</span>}
        <SourceMark source={row.source} who={row.who} />
        {row.who ? <span className="ml-1.5 text-[11px] text-zinc-500">{row.who}</span> : null}
      </div>
      <div className="flex min-w-0 max-w-full shrink-0 flex-wrap items-center gap-1.5">
        {at && row.t_ms !== null ? (
          <button type="button" data-proposal-time={row.t_ms} onClick={() => onSeek?.(row.t_ms as number)} className="inline-flex min-h-8 items-center gap-1 px-2 font-mono text-[11px] text-zinc-600 hover:text-zinc-950 hover:underline" aria-label={`Go to ${at} in the case`}>
            <Clock className="size-3" aria-hidden />{at}
          </button>
        ) : null}
        <button type="button" data-proposal-insert={row.id} disabled={disabled} onClick={() => onInsert(row.id)} className="inline-flex min-h-8 items-center gap-1 rounded-sm border border-zinc-300 bg-white px-3 text-xs font-semibold text-zinc-900 hover:bg-zinc-50 disabled:opacity-50">
          <Plus className="size-3" aria-hidden />Insert
        </button>
      </div>
    </li>
  );
}

/** What was said and fits no section, kept whole: each can be sent to a section. */
export function NotPlacedList({ pack, rows, sendTo, disabled, onSend, onSeek }: {
  pack: CasePack;
  rows: { id: string; text: string; source: RoomRow["source"]; t_ms: number | null }[];
  sendTo: { key: string; title: string; slot: string }[];
  disabled: boolean;
  onSend: (candidateId: string, slot: string) => void;
  onSeek?: (ms: number) => void;
}) {
  return (
    <details data-not-placed className="mt-3 min-w-0 border-t border-zinc-200 pt-3">
      <summary className="min-h-6 cursor-pointer text-xs font-semibold text-zinc-700">Not placed · {rows.length}</summary>
      <ul className="mt-2 space-y-1">
        {rows.map((row) => {
          const at = row.t_ms !== null ? roomClock(pack, row.t_ms) : null;
          return (
            <li key={row.id} data-proposal={row.id} data-source={row.source} className="flex min-w-0 max-w-full flex-wrap items-start gap-2 border border-zinc-200 bg-white px-2.5 py-2">
              <div className="min-w-0 flex-1 basis-56 text-xs leading-5 text-zinc-800"><span>{row.text}</span><SourceMark source={row.source} /></div>
              {at && row.t_ms !== null ? (
                <button type="button" data-proposal-time={row.t_ms} onClick={() => onSeek?.(row.t_ms as number)} className="inline-flex min-h-8 items-center gap-1 px-2 font-mono text-[11px] text-zinc-600 hover:underline" aria-label={`Go to ${at} in the case`}><Clock className="size-3" aria-hidden />{at}</button>
              ) : null}
              <select aria-label="Send to a section" data-proposal-menu={row.id} disabled={disabled} value="" onChange={(event) => event.target.value && onSend(row.id, event.target.value)} className="min-h-8 min-w-0 max-w-full rounded-sm border border-zinc-300 bg-white px-2 text-xs">
                <option value="">Send to…</option>
                {sendTo.map((item) => <option key={item.key} value={item.slot}>{item.title}</option>)}
              </select>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
