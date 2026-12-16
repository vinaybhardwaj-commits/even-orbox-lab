"use client";

import type { BeatSheet, NoteAgentState } from "@/lib/note-agent";
import { nabhMissing } from "@/lib/note-agent/extras";

/** The required operative-note elements nothing in the note covers yet, each a tap that jumps to the section. Sign is never held back by it. */
export function NoteNabh({ sheet, state, onJump }: { sheet: BeatSheet; state: NoteAgentState; onJump: (slot: string) => void }) {
  if (state.signed) return null;
  const missing = nabhMissing(sheet, state);
  if (!missing.length) return null;
  return (
    <div data-nabh className="mt-3 border border-zinc-200 bg-white p-3">
      <p className="text-xs font-semibold text-zinc-900">Still to cover</p>
      <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Required elements still empty">
        {missing.map((item) => (
          <li key={item.id}>
            <button type="button" data-nabh-missing={item.id} data-nabh-slot={item.slot} onClick={() => onJump(item.slot)} className="min-h-11 rounded-full border border-zinc-300 bg-zinc-50 px-3 text-[11px] font-semibold text-zinc-800 hover:bg-zinc-100 @lg:min-h-8">
              {item.element}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
