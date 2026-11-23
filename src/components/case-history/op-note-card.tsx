"use client";

import { useEffect, useState } from "react";
import { Play } from "lucide-react";
import type { CasePack } from "@/lib/case-types";
import { roomClock } from "@/lib/milestones";
import type { NoteMark, OpLine, OpNote, OpSection } from "@/lib/op-note/types";

/** Lines the card shows before "Show whole note". */
export const FOLD_LINES = 12;
export const AI_STATE_LINE = "AI draft · not written or signed by the surgeon";
const POINTER = "Written under Do at this check-in";

/** The session the Surgeon note view uses in this browser for the case (a public case keeps its note per session; a private case ignores it). "opnote" when this browser has none. */
function noteSessionId(caseId: string): string {
  try { return sessionStorage.getItem(`ot-note-agent:session:${caseId}`) || "opnote"; } catch { return "opnote"; }
}

/** The two versions of the note of the open case, read from the server: the doctor's note (the signed note, the hospital note or our unsigned draft, else the AI draft) and the AI draft. `ai` is the same note when the case has only an AI draft. Null until read. */
export function useOperativeNotes(pack: CasePack): { doctor: OpNote; ai: OpNote } | null {
  const [seen, setSeen] = useState<{ forCase: string; doctor: OpNote; ai: OpNote } | null>(null);
  const caseId = pack.manifest.case_id;
  useEffect(() => {
    let active = true;
    const get = (ai: boolean) => fetch(`/api/note-agent?opnote=1&caseId=${encodeURIComponent(caseId)}&sessionId=${encodeURIComponent(noteSessionId(caseId))}${ai ? "&ai=1" : ""}`, { cache: "no-store" })
      .then(async (response) => { const text = await response.text(); if (!response.ok) return null; try { return (JSON.parse(text) as { note?: OpNote }).note ?? null; } catch { return null; } })
      .catch(() => null);
    void Promise.all([get(false), get(true)]).then(([doctor, ai]) => { if (active && doctor) setSeen({ forCase: caseId, doctor, ai: doctor.state === "ai" ? doctor : ai ?? doctor }); });
    return () => { active = false; };
  }, [caseId]);
  return seen && seen.forCase === caseId ? seen : null;
}

/** The address query follows the switch so the view can be linked. */
export function setNoteQuery(ai: boolean) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (ai) url.searchParams.set("note", "ai"); else url.searchParams.delete("note");
  window.history.replaceState(window.history.state, "", url);
}
/** ?note=ai in the address opens the AI draft once, when the page loads. */
let addressUsed = false;
export function addressAsksAi(): boolean {
  if (addressUsed || typeof window === "undefined") return false;
  addressUsed = true;
  return /[?&]note=ai\b/.test(window.location.search);
}

const plain = (text: string) => text.toLowerCase().replace(/[.!?;\s]+$/g, "").replace(/\s+/g, " ").trim();

type Shown = { key: string; line: OpLine; pointer?: boolean };
type Block = { section: OpSection; lines: Shown[] };

/** The lines that count toward the fold: "Not recorded" lines cost nothing. */
const realCount = (block: Block) => block.lines.filter((shown) => !shown.line.notRecorded).length;

/**
 * The sections to draw. All 18 are always in the note; an order already written under "Do at this check-in" is one pointer line, never said twice.
 * Folded: the first sections while their real lines (never "Not recorded") fit in FOLD_LINES; the rest are "n more sections". Opened: every section.
 */
export function noteBlocks(note: OpNote, orders: string[][], open: boolean): { blocks: Block[]; hidden: number; partial: boolean } {
  const written = new Set(orders.flat().map(plain));
  const all: Block[] = note.sections.map((section) => {
    const lines: Shown[] = [];
    let pointed = false;
    section.lines.forEach((line, index) => {
      if (section.key === "postop" && written.has(plain(line.text))) {
        if (!pointed) { lines.push({ key: `${section.key}-pointer`, line: { text: POINTER, source: line.source, t_ms: null }, pointer: true }); pointed = true; }
        return;
      }
      lines.push({ key: `${section.key}-${index}`, line });
    });
    return { section, lines };
  });
  if (open) return { blocks: all, hidden: 0, partial: false };
  const blocks: Block[] = [];
  let left = FOLD_LINES;
  let partial = false;
  for (const block of all) {
    const real = realCount(block);
    if (real > left) {
      // A section is never cut in the middle, except when it is the first one that has lines and does not fit by itself.
      if (blocks.every((item) => realCount(item) === 0)) { blocks.push({ section: block.section, lines: block.lines.slice(0, left) }); partial = true; }
      break;
    }
    blocks.push(block);
    left -= real;
  }
  return { blocks, hidden: all.length - blocks.length, partial };
}

const MARK_TITLE: Record<NoteMark, string> = { PAC: "The pre-anaesthesia check", BOOKING: "The booking", "ROOM CLOCK": "The room clock", RECORD: "The record", MONITOR: "The monitor", HEARD: "Heard in the room", FILM: "Seen on the film", "OT NOTE": "The hospital OT note", SURGEON: "Words the surgeon wrote or edited", "": "" };

export function OpNoteCard({ pack, note, orders, onSeek, switcher }: { pack: CasePack; note: OpNote; orders: string[][]; onSeek?: (ms: number) => void; switcher?: { showAi: boolean; onChange: (ai: boolean) => void } }) {
  const [open, setOpen] = useState(false);
  // The fold closes when the version changes; the card itself stays in place (no remount, so the page keeps its scroll).
  useEffect(() => { setOpen(false); }, [note.state]);
  const ai = note.state === "ai";
  const { blocks, hidden, partial } = noteBlocks(note, orders, open);
  const stamp = (line: OpLine) => roomClock(pack, line.t_ms ?? 0, line.source === "FILM" || line.source === "HEARD") ?? "";
  return (
    <section data-op-note data-note-state={note.state} data-note-origin={note.origin} className={`relative border border-zinc-300 ${ai ? "border-l-4 border-l-amber-500 bg-amber-50" : "bg-white"}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-zinc-200 px-5 py-2.5">
        <h2 className="font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-zinc-500">Operative note</h2>
        {switcher && (
          <div data-note-switch role="group" aria-label="Version of the operative note" className="flex gap-0.5 rounded-sm border border-zinc-300 bg-zinc-100 p-0.5">
            {([["Doctor's note", false], ["AI draft", true]] as const).map(([label, value]) => (
              <button key={label} type="button" data-note-switch-option={value ? "ai" : "doctor"} aria-pressed={switcher.showAi === value} onClick={() => switcher.onChange(value)} className={`rounded-[2px] px-2 py-0.5 text-[11px] font-semibold transition ${switcher.showAi === value ? (value ? "bg-amber-500 text-zinc-950" : "bg-zinc-900 text-white") : "text-zinc-500 hover:text-zinc-900"}`}>{label}</button>
            ))}
          </div>
        )}
        <p data-note-state-line className={`text-xs ${ai ? "font-semibold text-amber-900" : "text-zinc-600"}`}>{note.stateLine}</p>
      </div>
      <div className="px-5 py-3">
        {blocks.map(({ section, lines }) => (
          <div key={section.key} className="mt-2.5 first:mt-0" data-note-section={section.key}>
            <h3 className="mb-0.5 font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-zinc-500">{section.title}</h3>
            <ul>
              {lines.map(({ key, line, pointer }) => line.notRecorded ? (
                <li key={key} data-note-line="not-recorded" className="py-0.5 text-sm italic leading-5 text-zinc-400">{line.text}</li>
              ) : (
                <li key={key} data-note-line={line.source || "own"} {...(pointer ? { "data-note-pointer": "" } : {})} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 py-0.5 text-sm leading-5 text-zinc-900">
                  <span className="min-w-0 break-words">
                    {line.t_ms !== null && !pointer && (onSeek
                      ? <button type="button" data-note-time={line.t_ms} onClick={() => onSeek(line.t_ms as number)} className="mr-2 inline-flex items-center gap-1 rounded-sm border border-sky-700 px-1.5 align-baseline font-mono text-[11px] font-semibold text-sky-800 hover:border-sky-500"><Play className="size-2.5" />{stamp(line)}</button>
                      : <span data-note-time={line.t_ms} className="mr-2 font-mono text-[11px] text-zinc-500">{stamp(line)}</span>)}
                    {line.text}
                  </span>
                  <span title={MARK_TITLE[line.source]} className="pt-0.5 font-mono text-[9px] font-bold uppercase tracking-wider text-zinc-500">{line.source}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
        {partial && !open && <p data-note-more className="py-0.5 text-xs text-zinc-500">… more in the whole note</p>}
        {hidden > 0 && !open && <p data-note-hidden={hidden} className="mt-2.5 text-xs text-zinc-500">{hidden} more {hidden === 1 ? "section" : "sections"}</p>}
        {ai && note.notRecorded.length > 0 && (
          <p data-note-missing className="mt-2.5 text-sm text-zinc-900">Missing before signing: {note.notRecorded.join(", ")}.</p>
        )}
        {(hidden > 0 || partial || open) && (
          <button type="button" data-note-fold onClick={() => setOpen((value) => !value)} className="mt-2 font-mono text-[11px] font-semibold text-sky-800 hover:underline">{open ? "Show less" : "Show whole note"}</button>
        )}
      </div>
    </section>
  );
}
