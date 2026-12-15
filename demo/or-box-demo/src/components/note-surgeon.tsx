"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Keyboard, Mic } from "lucide-react";
import type { CasePack } from "@/lib/case-types";
import { resolveSurgeonSheet } from "@/lib/note-agent/surgeon";
import { inputsAt, momentOf } from "@/lib/handover/asof";
import { eblRangeStatement, eblRangeWords } from "@/lib/risk";
import NoteAgent, { type FormSwitch, type SurgeonMode } from "@/components/note-agent";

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
 * The surgeon's note (Surgeon note v2, P2): the tab opens on the note, the 18 sections of the Case history, and the surgeon corrects lines in place and signs.
 * The agent sits in a bar under the header and asks only for what the record, the room speech and the film leave empty, one question at a time.
 * Voice and typing are one session: the switch changes how the surgeon talks, not what is asked or what the note holds.
 * When the model is down, or gives no answer to a reply, the agent bar says so and the note is typed section by section.
 */
export function SurgeonNote({ pack, mode = "voice", onModeChange, overlay, onSigned, onSeek }: SurgeonNoteProps) {
  const [current, setCurrent] = useState<SurgeonMode["mode"]>(mode);
  const hasSheet = useMemo(() => Boolean(resolveSurgeonSheet(pack.manifest)), [pack.manifest]);
  // "form" for good once the server says the model does not answer.
  const [form, setForm] = useState(false);
  const [carried, setCarried] = useState<FormSwitch | null>(null);
  const caseId = pack.manifest.case_id;
  // A reference line, never part of the note: blood loss as the four sources give it, when they hold two different figures.
  const reference = useMemo(() => {
    const { inputs } = inputsAt(pack, momentOf(pack, 0).left, { saved: null });
    return eblRangeStatement(inputs) ? eblRangeWords(inputs) : null;
  }, [pack]);
  useEffect(() => {
    let live = true;
    // A case with no note sheet shows nothing, so there is nothing to ask the server.
    if (!hasSheet) return;
    const probe = `probe-${Math.random().toString(36).slice(2, 10)}`;
    fetch(`/api/note-agent?sessionId=${probe}&caseId=${encodeURIComponent(caseId)}&surgeon=1${overlay ? "&overlay=1" : ""}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { form?: boolean } | null) => { if (live && data?.form) setForm(true); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [caseId, overlay, hasSheet]);
  const choose = (next: SurgeonMode["mode"]) => {
    setCurrent(next);
    onModeChange?.(next);
  };
  const toForm = useCallback((found: FormSwitch) => { setCarried(found); setForm(true); }, []);
  const modeSwitch = form ? null : (
    <div role="group" aria-label="How you talk to the note" className="flex gap-1.5">
      {([["voice", "Talk", Mic], ["type", "Type", Keyboard]] as const).map(([id, label, Icon]) => (
        <button
          key={id}
          type="button"
          data-mode-switch={id}
          aria-pressed={current === id}
          onClick={() => choose(id)}
          className={`inline-flex min-h-9 items-center gap-1.5 rounded-sm border px-3 text-xs font-semibold ${current === id ? "border-zinc-900 bg-zinc-900 text-white" : "border-zinc-300 bg-white text-zinc-700 hover:bg-zinc-50"}`}
        >
          <Icon className="size-3.5" aria-hidden />
          {label}
        </button>
      ))}
    </div>
  );
  return (
    <div data-surgeon-note data-mode={form ? "form" : current}>
      <NoteAgent pack={pack} onSigned={onSigned} onSeek={onSeek} onForm={toForm} form={form} carried={carried} modeSwitch={modeSwitch} surgeon={{ mode: current, ...(overlay ? { overlay: true } : {}) }} />
      {reference && <p data-blood-reference className="mt-2 px-1 text-[11px] text-zinc-600">Reference, not in the note: blood loss across the four sources {reference}.</p>}
    </div>
  );
}

export default SurgeonNote;
