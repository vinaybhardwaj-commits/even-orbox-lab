"use client";

import { useState } from "react";
import { Keyboard, Mic } from "lucide-react";
import type { CasePack } from "@/lib/case-types";
import NoteAgent, { type SurgeonMode } from "@/components/note-agent";

export type SurgeonNoteProps = {
  pack: CasePack;
  /** Start in voice or typing. The surgeon can switch at any point. */
  mode?: SurgeonMode["mode"];
  onModeChange?: (mode: SurgeonMode["mode"]) => void;
  /** The /dev route only: the page has laid the made-up record over the pack and the server is told to do the same. */
  overlay?: boolean;
  onSigned?: () => void;
  onSeek?: (ms: number) => void;
};

/**
 * The surgeon's note. The agent starts loaded from the record: its first line states the patient and the operation, and it asks only for
 * what the record, the room speech and the film leave empty, one question at a time. Voice and typing are one session: the switch
 * changes how the surgeon talks, not what is asked or what the note holds.
 */
export function SurgeonNote({ pack, mode = "voice", onModeChange, overlay, onSigned, onSeek }: SurgeonNoteProps) {
  const [current, setCurrent] = useState<SurgeonMode["mode"]>(mode);
  const choose = (next: SurgeonMode["mode"]) => {
    setCurrent(next);
    onModeChange?.(next);
  };
  return (
    <div data-surgeon-note data-mode={current}>
      <div role="group" aria-label="How you talk to the note" className="mb-2 flex gap-1.5">
        {([["voice", "Voice", Mic], ["type", "Type", Keyboard]] as const).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            data-mode-switch={id}
            aria-pressed={current === id}
            onClick={() => choose(id)}
            className={`inline-flex min-h-11 items-center gap-1.5 rounded-sm border px-3 text-xs font-semibold @lg:min-h-8 ${current === id ? "border-zinc-900 bg-zinc-900 text-white" : "border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50"}`}
          >
            <Icon className="size-3.5" aria-hidden />
            {label}
          </button>
        ))}
      </div>
      <NoteAgent pack={pack} onSigned={onSigned} onSeek={onSeek} surgeon={{ mode: current, ...(overlay ? { overlay: true } : {}) }} />
    </div>
  );
}

export default SurgeonNote;
