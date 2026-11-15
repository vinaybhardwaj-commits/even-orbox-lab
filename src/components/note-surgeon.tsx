"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Keyboard, Mic, X } from "lucide-react";
import type { CasePack } from "@/lib/case-types";
import type { NoteAgentState } from "@/lib/note-agent";
import { buildCandidates, openProposals, recordFacts, startState, withUnplaced } from "@/lib/note-agent/extras";
import { filmCandidates, preload, recordCandidates, resolveSurgeonSheet, surgeonFacts } from "@/lib/note-agent/surgeon";
import NoteAgent, { type FormSwitch, type SurgeonMode } from "@/components/note-agent";
import { SourceMark } from "@/components/note-source-mark";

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

const VOICE_LINE = "Voice needs the model. Type the note.";

/**
 * The surgeon's note. The agent starts loaded from the record: its first line states the patient and the operation, and it asks only for
 * what the record, the room speech and the film leave empty, one question at a time. Voice and typing are one session: the switch
 * changes how the surgeon talks, not what is asked or what the note holds.
 * When the model is down, or gives no answer to a reply, the note is a form: every field shows its proposals and an input box.
 */
export function SurgeonNote({ pack, mode = "voice", onModeChange, overlay, onSigned, onSeek }: SurgeonNoteProps) {
  const [current, setCurrent] = useState<SurgeonMode["mode"]>(mode);
  // "loading" until the server says whether the model answers; "form" for good once it does not.
  const hasSheet = useMemo(() => Boolean(resolveSurgeonSheet(pack.manifest)), [pack.manifest]);
  const [phase, setPhase] = useState<"loading" | "agent" | "form">(hasSheet ? "loading" : "agent");
  const [carried, setCarried] = useState<FormSwitch | null>(null);
  const caseId = pack.manifest.case_id;
  useEffect(() => {
    let live = true;
    // A case with no note sheet shows nothing, so there is nothing to ask the server.
    if (!hasSheet) return;
    const probe = `probe-${Math.random().toString(36).slice(2, 10)}`;
    fetch(`/api/note-agent?sessionId=${probe}&caseId=${encodeURIComponent(caseId)}&surgeon=1${overlay ? "&overlay=1" : ""}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { form?: boolean } | null) => { if (live) setPhase(data?.form ? "form" : "agent"); })
      .catch(() => { if (live) setPhase("agent"); });
    return () => { live = false; };
  }, [caseId, overlay, hasSheet]);
  const choose = (next: SurgeonMode["mode"]) => {
    setCurrent(next);
    onModeChange?.(next);
  };
  const toForm = useCallback((found: FormSwitch) => { setCarried(found); setPhase("form"); }, []);
  return (
    <div data-surgeon-note data-mode={phase === "form" ? "form" : current}>
      {phase === "form" ? (
        <p data-voice-line className="mb-2 text-xs text-zinc-700">{VOICE_LINE}</p>
      ) : (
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
      )}
      {phase === "agent" ? <NoteAgent pack={pack} onSigned={onSigned} onSeek={onSeek} onForm={toForm} surgeon={{ mode: current, ...(overlay ? { overlay: true } : {}) }} /> : null}
      {phase === "form" ? <FieldForm pack={pack} overlay={overlay} carried={carried} onSigned={onSigned} onSeek={onSeek} /> : null}
    </div>
  );
}

type FieldRow = { id: string; label: string; status: "note" | "proposal" | "open"; slot: string | null };

/** The note as a form: for each field its text, its proposals with their source (one press takes one) and an input box. Typed text saved in a box is that field's text, as typed. */
function FieldForm({ pack, overlay, carried, onSigned, onSeek }: { pack: CasePack; overlay?: boolean; carried: FormSwitch | null; onSigned?: () => void; onSeek?: (ms: number) => void }) {
  const caseId = pack.manifest.case_id;
  const resolved = useMemo(() => resolveSurgeonSheet(pack.manifest), [pack.manifest]);
  const sheet = resolved?.sheet ?? null;
  const facts = useMemo(() => surgeonFacts(pack.manifest, pack.meta), [pack.manifest, pack.meta]);
  const candidates = useMemo(() => {
    if (!sheet) return [];
    const base = buildCandidates(sheet, pack.noteSeed, pack.transcript, pack.events, recordFacts(pack.manifest, pack.meta));
    return [...base.filter((item) => item.id !== "mprocedure" && item.id !== "mteam"), ...recordCandidates(sheet, facts), ...filmCandidates(sheet, pack.captions?.cues)];
  }, [sheet, pack.noteSeed, pack.transcript, pack.events, pack.manifest, pack.meta, pack.captions, facts]);
  const [state, setState] = useState<NoteAgentState | null>(() => (sheet && resolved ? preload(sheet, startState(resolved.noteCase, sheet, pack.noteSeed, candidates), recordCandidates(sheet, facts)) : null));
  const [fields, setFields] = useState<FieldRow[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>(() => (carried?.slot ? { [carried.slot]: carried.words } : {}));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState(carried?.say ?? "");
  const sessionIdRef = useRef("");
  const stateRef = useRef(state);
  const body = useCallback((extra: Record<string, unknown>) => JSON.stringify({ surgeon: true, mode: "type", ...(overlay ? { overlay: true } : {}), sessionId: sessionIdRef.current, caseId, currentState: stateRef.current, ...extra }), [caseId, overlay]);

  const send = useCallback(async (extra: Record<string, unknown>) => {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/note-agent", { method: "POST", headers: { "content-type": "application/json" }, body: body(extra) });
      const data = await response.json() as { state?: NoteAgentState; fields?: FieldRow[]; error?: string; emptyLine?: string };
      if (!response.ok || !data.state) throw new Error(data.error ?? "That change could not be made.");
      stateRef.current = data.state;
      setState(data.state);
      if (data.fields) setFields(data.fields);
      if (data.emptyLine) setLine(data.emptyLine);
      return data.state;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That change could not be made.");
      return null;
    } finally {
      setBusy(false);
    }
  }, [body]);

  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    sessionIdRef.current = `form-${Math.random().toString(36).slice(2, 12)}`;
    void send({ action: "open" });
  }, [send]);

  if (!sheet || !state) return null;
  const waiting = openProposals(withUnplaced(candidates, state), state).bySlot;
  const linesOf = (slot: string | null) => (slot ? state.lines.filter((item) => item.slot === slot) : []);

  return (
    <section data-note-agent data-note-form className="min-w-0 border border-zinc-200 bg-white p-3">
      <p data-form-opening className="text-sm font-semibold text-zinc-900">Type the note, one field at a time.</p>
      {line ? <p data-form-line className="mt-1 text-xs text-zinc-700">{line}</p> : null}
      {error ? <p role="alert" className="mt-1 text-xs text-red-700">{error}</p> : null}
      <ul className="mt-3 space-y-3">
        {fields.map((field) => {
          const slot = field.slot;
          const mine = linesOf(slot);
          const proposals = slot ? (waiting[slot] ?? []) : [];
          const draftKey = slot ?? field.id;
          const value = drafts[draftKey] ?? "";
          return (
            <li key={field.id} data-form-field={field.id} className="border-t border-zinc-100 pt-2">
              <p className="font-mono text-[10px] font-bold uppercase tracking-wider text-zinc-500">{field.label}</p>
              {mine.map((item) => (
                <p key={item.id ?? item.text} data-form-text={field.id} className="mt-1 flex items-start gap-2 text-xs leading-5 text-zinc-900">
                  <span className="min-w-0 flex-1">{item.text}<SourceMark source={item.source} /></span>
                  {item.id ? (
                    <button type="button" aria-label="Remove sentence" disabled={busy || state.signed} onClick={() => void send({ action: "remove", lineId: item.id })} className="inline-flex size-8 items-center justify-center text-zinc-500 hover:text-zinc-900 disabled:opacity-50"><X className="size-3.5" aria-hidden /></button>
                  ) : null}
                </p>
              ))}
              {proposals.map((candidate) => (
                <p key={candidate.id} data-form-proposal={candidate.id} className="mt-1 flex flex-wrap items-center gap-2 text-xs leading-5 text-zinc-700">
                  <span className="min-w-0 flex-1">{candidate.text}<SourceMark source={candidate.source} /></span>
                  {candidate.t_rel_ms !== null && onSeek ? <button type="button" onClick={() => onSeek(candidate.t_rel_ms as number)} className="font-mono text-[11px] text-zinc-600 hover:underline">Go to the film</button> : null}
                  <button type="button" data-form-accept={candidate.id} disabled={busy || state.signed} onClick={() => void send({ action: "insert", candidateId: candidate.id, ...(slot ? { slot } : {}) })} className="inline-flex min-h-8 items-center rounded-sm border border-zinc-300 bg-white px-3 text-xs font-semibold text-zinc-900 hover:bg-zinc-50 disabled:opacity-50">Accept</button>
                </p>
              ))}
              {slot ? (
                <form
                  className="mt-1 flex gap-1.5"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!value.trim()) return;
                    void send({ action: "set", slot, text: value }).then((next) => { if (next) setDrafts((all) => ({ ...all, [draftKey]: "" })); });
                  }}
                >
                  <input
                    data-form-input={field.id}
                    aria-label={field.label}
                    value={value}
                    disabled={state.signed}
                    onChange={(event) => setDrafts((all) => ({ ...all, [draftKey]: event.target.value }))}
                    className="min-h-8 min-w-0 flex-1 rounded-sm border border-zinc-300 bg-white px-2 text-xs"
                  />
                  <button type="submit" data-form-save={field.id} disabled={busy || state.signed || !value.trim()} className="inline-flex min-h-8 items-center rounded-sm border border-zinc-900 bg-zinc-900 px-3 text-xs font-semibold text-white disabled:opacity-50">Save</button>
                </form>
              ) : null}
            </li>
          );
        })}
      </ul>
      <div className="mt-3 flex items-center gap-3">
        <button
          type="button"
          data-form-finish
          disabled={busy || state.signed}
          onClick={() => void send({ action: "finish" }).then((next) => { if (next?.signed) onSigned?.(); })}
          className="inline-flex min-h-8 items-center rounded-sm border border-zinc-900 bg-zinc-900 px-4 text-xs font-semibold text-white disabled:opacity-50"
        >
          {state.signed ? "Saved" : "Save note"}
        </button>
      </div>
    </section>
  );
}

export default SurgeonNote;
