"use client";

import { useState, type ReactNode } from "react";
import { Pencil, Play, X } from "lucide-react";
import type { CasePack } from "@/lib/case-types";
import { roomClock } from "@/lib/milestones";
import type { NoteMark, OpLine } from "@/lib/op-note/types";
import type { PickRow, WorkingNote, WorkingSection } from "@/lib/op-note/working";
import { ProposalRow, NotPlacedList } from "@/components/note-proposals";
import { SourceMark } from "@/components/note-source-mark";

// The one section and line component of the operative note: the Case history card draws it read-only, the Surgeon note tab draws it with edit, remove, Add and None.

export const MARK_TITLE: Record<NoteMark, string> = { PAC: "The pre-anaesthesia check", BOOKING: "The booking", "ROOM CLOCK": "The room clock", RECORD: "The record", MONITOR: "The monitor", HEARD: "Heard in the room", FILM: "Seen on the film", "OT NOTE": "The hospital OT note", SURGEON: "Words the surgeon wrote or edited", "": "" };

export type ShownLine = { key: string; line: OpLine; pointer?: boolean };

/** What the Surgeon note adds to a line. Absent in the Case history: the card is read-only. */
export type LineEditing = {
  busy: boolean;
  /** Save new words for a line: a line of the store is edited, a line the case holds is saved as a copy in the store. */
  onEdit: (line: OpLine, text: string) => Promise<boolean>;
  onRemove: (line: OpLine) => void;
};

function LineRow({ pack, shown, onSeek, editing, flash }: { pack: CasePack; shown: ShownLine; onSeek?: (ms: number) => void; editing?: LineEditing; flash?: ReadonlySet<string> }) {
  const { key, line, pointer } = shown;
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const stamp = roomClock(pack, line.t_ms ?? 0, line.source === "FILM") ?? "";
  if (line.notRecorded) return null;
  const controls = editing && !pointer && !open;
  // A line the agent has just placed flashes for a moment.
  const flashing = Boolean(flash?.size) && [line.id, ...(line.dups ?? [])].some((id) => id && flash!.has(id));
  return (
    <li {...(flashing ? { "data-flash": "" } : {})} data-note-line={line.source || "own"} {...(line.origin ? { "data-note-origin": line.origin } : {})} {...(pointer ? { "data-note-pointer": "" } : {})} className={`grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 py-0.5 text-sm leading-5 text-zinc-900 transition-colors duration-700 ${flashing ? "bg-emerald-100" : ""}`}>
      {open && editing ? (
        <form
          className="col-span-2 flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void editing.onEdit(line, text).then((ok) => { if (ok) setOpen(false); });
          }}
        >
          <textarea aria-label="Edit sentence" data-note-edit value={text} onChange={(event) => setText(event.target.value)} className="min-h-16 min-w-0 flex-1 basis-56 rounded-sm border border-zinc-300 px-2 py-1 text-sm" />
          <button type="submit" disabled={editing.busy || !text.trim()} className="inline-flex min-h-8 items-center rounded-sm border border-zinc-900 bg-zinc-900 px-3 text-xs font-semibold text-white disabled:opacity-50">Save</button>
          <button type="button" onClick={() => setOpen(false)} className="inline-flex min-h-8 items-center rounded-sm border border-zinc-300 bg-white px-3 text-xs font-semibold text-zinc-800">Cancel</button>
        </form>
      ) : (
        <>
          <span className="min-w-0 break-words">
            {line.t_ms !== null && !pointer && (onSeek
              ? <button type="button" data-note-time={line.t_ms} onClick={() => onSeek(line.t_ms as number)} className="mr-2 inline-flex items-center gap-1 rounded-sm border border-sky-700 px-1.5 align-baseline font-mono text-[11px] font-semibold text-sky-800 hover:border-sky-500"><Play className="size-2.5" />{stamp}</button>
              : <span data-note-time={line.t_ms} className="mr-2 font-mono text-[11px] text-zinc-500">{stamp}</span>)}
            {line.text}
          </span>
          <span className="flex items-center gap-1 pt-0.5">
            <span title={MARK_TITLE[line.source]} className="font-mono text-[9px] font-bold uppercase tracking-wider text-zinc-500">{line.source}</span>
            {controls ? (
              <>
                <button type="button" data-note-edit-open={key} aria-label="Edit sentence" disabled={editing.busy} onClick={() => { setText(line.text); setOpen(true); }} className="inline-flex size-7 items-center justify-center text-zinc-500 hover:text-zinc-900 disabled:opacity-50"><Pencil className="size-3.5" aria-hidden /></button>
                {line.origin !== "case" ? <button type="button" data-note-remove={key} aria-label="Remove sentence" disabled={editing.busy} onClick={() => editing.onRemove(line)} className="inline-flex size-7 items-center justify-center text-zinc-500 hover:text-zinc-900 disabled:opacity-50"><X className="size-3.5" aria-hidden /></button> : null}
              </>
            ) : null}
          </span>
        </>
      )}
    </li>
  );
}

/** One section: its heading and its lines. `required` shows the mark of a section that must be filled to sign. `notRecorded` is drawn after the "Not recorded" line (the Add and None buttons). */
export function NoteSection({ pack, sectionKey, title, required, lines, onSeek, editing, notRecorded, children, className, flash }: {
  pack: CasePack;
  sectionKey: string;
  title: string;
  required?: boolean;
  lines: ShownLine[];
  onSeek?: (ms: number) => void;
  editing?: LineEditing;
  notRecorded?: ReactNode;
  children?: ReactNode;
  className?: string;
  /** Ids of the lines the agent just placed. */
  flash?: ReadonlySet<string>;
}) {
  return (
    <div className={className ?? "mt-2.5 first:mt-0"} data-note-section={sectionKey} {...(required ? { "data-required": "" } : {})}>
      <h3 className="mb-0.5 font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-zinc-500">
        {title}
        {required ? <span data-required-mark title="Required to sign" className="ml-1.5 text-red-700">required</span> : null}
      </h3>
      <ul>
        {lines.map((shown) => shown.line.notRecorded ? (
          <li key={shown.key} data-note-line="not-recorded" className="flex flex-wrap items-center gap-x-3 gap-y-1 py-0.5 text-sm leading-5 text-zinc-400">
            <span className="italic">{shown.line.text}</span>
            {notRecorded}
          </li>
        ) : (
          <LineRow key={shown.key} pack={pack} shown={shown} onSeek={onSeek} editing={editing} flash={flash} />
        ))}
      </ul>
      {children}
    </div>
  );
}

// ---- The working note (Surgeon note tab) -------------------------------------------------------------------------

export type WorkingActions = {
  busy: boolean;
  onEdit: (section: WorkingSection, line: OpLine, text: string) => Promise<boolean>;
  onRemove: (line: OpLine) => void;
  onAdd: (section: WorkingSection, text: string) => Promise<boolean>;
  onInsert: (candidateId: string, slot: string | null) => void;
  onPick: (slot: string, lineId: string) => void;
};

const buttonClass = "inline-flex min-h-8 items-center rounded-sm border border-zinc-300 bg-white px-2.5 text-xs font-semibold text-zinc-900 hover:bg-zinc-50 disabled:opacity-50";

/** Add, None and (for the post-operative diagnosis) Same as pre-operative, beside a "Not recorded" line. `more`: the quiet "Add a line" under a section that already has lines. */
function AddActions({ section, samePreop, actions, kind }: { section: WorkingSection; samePreop: string | null; actions: WorkingActions; kind: "empty" | "gap" | "more" }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  if (section.key === "signature" || !section.slot) return null;
  return (
    <span className={`flex flex-wrap items-center gap-1.5 text-zinc-900 ${kind === "more" ? "mt-0.5" : ""}`}>
      {open ? (
        <form
          className="flex items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            void actions.onAdd(section, text).then((ok) => { if (ok) { setOpen(false); setText(""); } });
          }}
        >
          <input data-add-input={section.key} aria-label={`Add to ${section.title}`} autoFocus value={text} onChange={(event) => setText(event.target.value)} className="min-h-8 w-64 max-w-full rounded-sm border border-zinc-300 bg-white px-2 text-sm text-zinc-900" />
          <button type="submit" data-add-save={section.key} disabled={actions.busy || !text.trim()} className="inline-flex min-h-8 items-center rounded-sm border border-zinc-900 bg-zinc-900 px-3 text-xs font-semibold text-white disabled:opacity-50">Save</button>
          <button type="button" onClick={() => setOpen(false)} className={buttonClass}>Cancel</button>
        </form>
      ) : kind === "more" ? (
        <button type="button" data-add-more={section.key} disabled={actions.busy} onClick={() => setOpen(true)} className="text-xs font-semibold text-sky-800 hover:underline disabled:opacity-50">+ Add a line</button>
      ) : (
        <>
          <button type="button" data-add={section.key} disabled={actions.busy} onClick={() => setOpen(true)} className={buttonClass}>Add</button>
          {kind === "empty" && section.noneText ? <button type="button" data-none={section.key} disabled={actions.busy} onClick={() => void actions.onAdd(section, section.noneText as string)} className={buttonClass}>None</button> : null}
          {kind === "empty" && section.key === "postop_dx" && samePreop ? <button type="button" data-same-preop disabled={actions.busy} onClick={() => void actions.onAdd(section, samePreop)} className={buttonClass}>Same as pre-operative</button> : null}
        </>
      )}
    </span>
  );
}

function PickBlock({ pick, actions }: { pick: PickRow; actions: WorkingActions }) {
  return (
    <div data-reconcile={pick.slot} className="mt-1 grid gap-1.5 @lg:grid-cols-2">
      {pick.options.map((option) => (
        <button key={option.lineId} type="button" data-pick={option.lineId} disabled={actions.busy} onClick={() => actions.onPick(pick.slot, option.lineId)} className="min-h-11 border border-amber-300 bg-amber-50 px-3 py-2 text-left text-xs leading-5 text-amber-950 hover:bg-amber-100 disabled:opacity-60">
          <span>{option.text}<SourceMark source={option.source} /></span>
        </button>
      ))}
    </div>
  );
}

/** The working note: the 18 sections, each with its lines, its Add and None, its picks and its room proposals; Not placed at the end. Read-only once signed. */
export function WorkingNoteView({ pack, working, actions, onSeek, flash }: { pack: CasePack; working: WorkingNote; actions: WorkingActions; onSeek?: (ms: number) => void; flash?: string[] }) {
  const flashing = flash?.length ? new Set(flash) : undefined;
  const locked = working.state === "signed";
  const editing: LineEditing | undefined = locked ? undefined : { busy: actions.busy, onEdit: () => Promise.resolve(false), onRemove: actions.onRemove };
  return (
    <div data-working-note data-note-state={working.state} className="mt-2 border border-zinc-300 bg-white px-5 py-3">
      {working.sections.map((section) => {
        const lines: ShownLine[] = section.lines.map((line, index) => ({ key: `${section.key}-${index}`, line }));
        const own: LineEditing | undefined = editing && section.key !== "signature" ? { ...editing, onEdit: (line, text) => actions.onEdit(section, line, text) } : undefined;
        return (
          <NoteSection
            key={section.key}
            pack={pack}
            sectionKey={section.key}
            title={section.title}
            required={section.required}
            lines={lines}
            onSeek={onSeek}
            editing={own}
            flash={flashing}
            notRecorded={!locked && !section.pick ? <AddActions kind="empty" section={section} samePreop={working.samePreop} actions={actions} /> : undefined}
            className="mt-3 border-t border-zinc-100 pt-2 first:mt-0 first:border-t-0 first:pt-0"
          >
            {section.pick ? <PickBlock pick={section.pick} actions={actions} /> : null}
            {!locked && section.gap ? (
              <p data-note-line="not-recorded" data-gap className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm italic leading-5 text-zinc-400">{section.gap}<AddActions kind="gap" section={section} samePreop={working.samePreop} actions={actions} /></p>
            ) : null}
            {!locked && !section.empty && !section.gap && !section.pick ? <AddActions kind="more" section={section} samePreop={working.samePreop} actions={actions} /> : null}
            {!locked && section.room.length ? (
              <details data-room-fold={section.key} className="mt-1">
                <summary className="min-h-6 cursor-pointer text-xs font-semibold text-sky-800">{section.room.length} more from the room</summary>
                <ul className="mt-1 space-y-1">
                  {section.room.map((row) => <ProposalRow key={row.id} pack={pack} row={row} disabled={actions.busy} onInsert={(id) => actions.onInsert(id, row.slot)} onSeek={onSeek} />)}
                </ul>
              </details>
            ) : null}
          </NoteSection>
        );
      })}
      {!locked && working.notPlaced.length ? (
        <NotPlacedList pack={pack} rows={working.notPlaced} sendTo={working.sendTo} disabled={actions.busy} onSend={(id, slot) => actions.onInsert(id, slot)} onSeek={onSeek} />
      ) : null}
    </div>
  );
}
