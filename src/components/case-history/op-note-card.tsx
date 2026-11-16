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

/** The operative note of the open case, read from the server (the signed note, the unsigned draft or the AI draft). Null until read, and when the case is unknown. */
export function useOperativeNote(pack: CasePack): OpNote | null {
  const [seen, setSeen] = useState<{ forCase: string; ai: boolean; note: OpNote | null } | null>(null);
  const caseId = pack.manifest.case_id;
  // The page address ?note=ai shows the AI draft for a case that has a surgeon's note (the demo). No control on the screen.
  const ai = typeof window !== "undefined" && /[?&]note=ai\b/.test(window.location.search);
  useEffect(() => {
    let active = true;
    fetch(`/api/note-agent?opnote=1&caseId=${encodeURIComponent(caseId)}&sessionId=opnote${ai ? "&ai=1" : ""}`, { cache: "no-store" })
      .then(async (response) => { const text = await response.text(); if (!response.ok) return null; try { return JSON.parse(text) as { note?: OpNote }; } catch { return null; } })
      .then((body) => { if (active) setSeen({ forCase: caseId, ai, note: body?.note ?? null }); })
      .catch(() => { if (active) setSeen({ forCase: caseId, ai, note: null }); });
    return () => { active = false; };
  }, [caseId, ai]);
  return seen && seen.forCase === caseId && seen.ai === ai ? seen.note : null;
}

const plain = (text: string) => text.toLowerCase().replace(/[.!?;\s]+$/g, "").replace(/\s+/g, " ").trim();

type Shown = { key: string; line: OpLine; pointer?: boolean };
type Block = { section: OpSection; lines: Shown[] };

/** The sections to draw: the post-operative orders only in the opened note; an order already written under "Do at this check-in" is one pointer line, never said twice. */
export function noteBlocks(note: OpNote, orders: string[][], open: boolean): { blocks: Block[]; total: number; shown: number; more: boolean } {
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
  }).filter((block) => block.lines.length > 0);
  const notRecorded: Block | null = note.state === "ai" && note.notRecorded.length ? { section: { key: "closure", title: "", lines: [] }, lines: [{ key: "not-recorded", line: { text: `Not recorded: ${note.notRecorded.join(", ")}.`, source: "", t_ms: null } }] } : null;
  const blocks = [...all, ...(notRecorded ? [notRecorded] : [])];
  const body = blocks.filter((block) => block.section.key !== "postop");
  const total = blocks.reduce((sum, block) => sum + block.lines.length, 0);
  if (open) return { blocks, total, shown: total, more: false };
  // Folded: a field is never cut in the middle; one that does not fit goes whole behind "Show whole note". The orders wait in the opened note.
  // A hospital note shows its Procedure field and the start of its Steps field (6 lines, then "more in the whole note") first, then the other fields in the form's order while they fit.
  const pick = new Map<Block, number>();
  let left = FOLD_LINES;
  const take = (block: Block, count: number) => { pick.set(block, count); left -= count; };
  let more = false;
  if (note.origin === "record") {
    const procedure = body.find((block) => block.section.title === "Procedure");
    const steps = body.find((block) => block.section.title === "Steps");
    if (procedure) take(procedure, Math.min(procedure.lines.length, left));
    if (steps) { const n = Math.min(steps.lines.length, 6, left); take(steps, n); if (n < steps.lines.length) more = true; }
    for (const block of body) { if (pick.has(block)) continue; if (block.lines.length > left) break; take(block, block.lines.length); }
  } else {
    for (const block of body) {
      if (block.lines.length > left) { if (pick.size === 0) { take(block, left); more = true; } break; }
      take(block, block.lines.length);
    }
  }
  const cut: Block[] = body.filter((block) => pick.has(block)).map((block) => ({ section: block.section, lines: block.lines.slice(0, pick.get(block)) }));
  return { blocks: cut, total, shown: cut.reduce((sum, block) => sum + block.lines.length, 0), more };
}

const MARK_TITLE: Record<NoteMark, string> = { PAC: "The pre-anaesthesia check", BOOKING: "The booking", "ROOM CLOCK": "The room clock", RECORD: "The record", MONITOR: "The monitor", HEARD: "Heard in the room", FILM: "Seen on the film", "OT NOTE": "The hospital OT note", "": "" };

export function OpNoteCard({ pack, note, orders, onSeek }: { pack: CasePack; note: OpNote; orders: string[][]; onSeek?: (ms: number) => void }) {
  const [open, setOpen] = useState(false);
  const ai = note.state === "ai";
  const { blocks, total, shown, more } = noteBlocks(note, orders, open);
  const hidden = total - shown;
  const stamp = (line: OpLine) => roomClock(pack, line.t_ms ?? 0, line.source === "FILM" || line.source === "HEARD") ?? "";
  return (
    <section data-op-note data-note-state={note.state} data-note-origin={note.origin} className={`relative border border-zinc-300 ${ai ? "border-l-4 border-l-amber-500 bg-amber-50" : "bg-white"}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-zinc-200 px-5 py-2.5">
        <h2 className="font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-zinc-500">Operative note</h2>
        <p data-note-state-line className={`text-xs ${ai ? "font-semibold text-amber-900" : "text-zinc-600"}`}>{note.stateLine}</p>
      </div>
      <div className="px-5 py-3">
        {blocks.map(({ section, lines }) => (
          <div key={section.key + section.title} className="mt-2.5 first:mt-0" data-note-section={section.title ? section.key : "not-recorded"}>
            {section.title && <h3 className="mb-0.5 font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-zinc-500">{section.title}</h3>}
            <ul>
              {lines.map(({ key, line, pointer }) => (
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
            {more && !open && section.title === "Steps" && <p data-note-more className="py-0.5 text-xs text-zinc-500">… more in the whole note</p>}
          </div>
        ))}
        {(hidden > 0 || open) && (
          <button type="button" data-note-fold onClick={() => setOpen((value) => !value)} className="mt-2 font-mono text-[11px] font-semibold text-sky-800 hover:underline">{open ? "Show less" : "Show whole note"}</button>
        )}
      </div>
    </section>
  );
}
