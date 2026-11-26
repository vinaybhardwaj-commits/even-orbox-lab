"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Menu, Node } from "@/lib/knob/types";
import { indexMenu, nodeTarget, sectionTarget, type Target } from "@/lib/knob/mirror-map";

// The mirror of the knob: where the knob is, as the app holds it (GET /api/anaes-record/knob-cursor/stream, polling every 500 ms when the stream is not there).
// Display only: nothing here stores, voids or changes a record. A cursor of another case, or none for 15 s, shows nothing.

export type KnobCursor = {
  caseId: string | null; device: string; seq: number;
  screen: "home" | "list" | "confirm" | "offset" | "saved" | "no_case";
  section: string | null; path: string[]; item: string | null; value: number | null; unit: string | null; offsetMin: number;
};
/** row: a section's rows; chip: the chip under the cursor; strong: Confirm or time (filled-outlined, with the ghost line); fade: the entry was saved. */
export type MirrorView = { mode: "row" | "chip" | "strong" | "fade"; target: Target; section: string | null; ghost: string | null };

export const MIRROR_EXPIRE_MS = 15000;
export const FADE_MS = 1400;
const POLL_MS = 500;
type Held = { node: Node; parent: Node | null };

/** "Knob: Ondansetron 4 mg · now · not saved" (or "· 10 min ago"); null when the item is not known in the menu. */
export function ghostLine(cursor: KnobCursor, index: Map<string, Held>): string | null {
  const held = cursor.item ? index.get(cursor.item) : undefined;
  if (!held) return null;
  const node = held.node;
  let line: string;
  if (node.kind === "adjust") line = cursor.value !== null && Number.isFinite(cursor.value) ? node.line_template.replace("{v}", String(cursor.value)) : node.label;
  else if (node.kind === "entry") line = node.line;
  else return null;
  return `Knob: ${line} · ${cursor.offsetMin === 0 ? "now" : `${cursor.offsetMin} min ago`} · not saved`;
}

export function buildView(cursor: KnobCursor | null, index: Map<string, Held>, prev: MirrorView | null): MirrorView | null {
  if (!cursor || cursor.screen === "no_case") return null;
  const section = cursor.section;
  const own = sectionTarget(section ?? "");
  const item = cursor.item ? index.get(cursor.item) : undefined;
  const itemTarget: Target | null = item && item.node.kind !== "section" ? nodeTarget(item.node, item.parent) : null;
  const plain: MirrorView = { mode: own.kind === "chip" ? "chip" : "row", target: own, section, ghost: null };
  switch (cursor.screen) {
    case "home": return plain;
    case "list": return itemTarget && itemTarget.kind === "chip" ? { mode: "chip", target: itemTarget, section, ghost: null } : plain;
    case "confirm": case "offset": return { mode: "strong", target: itemTarget && itemTarget.kind === "chip" ? itemTarget : own, section, ghost: ghostLine(cursor, index) };
    case "saved": return prev && prev.mode !== "fade" ? { ...prev, mode: "fade", ghost: null } : null;
  }
}

/** The mirror of the case on screen while it holds the knob of `ot` (null: it does not). `onShow` is called when the knob has moved (for Follow knob). */
export function useKnobMirror(caseId: string, ot: string | null, onShow?: (view: MirrorView) => void): MirrorView | null {
  const [view, setView] = useState<MirrorView | null>(null);
  const cursorRef = useRef<KnobCursor | null>(null);
  const indexRef = useRef<Map<string, Held>>(new Map());
  const viewRef = useRef<MirrorView | null>(null);
  const showRef = useRef(onShow);
  useEffect(() => { showRef.current = onShow; });

  const set = useCallback((next: MirrorView | null, announce: boolean) => {
    viewRef.current = next;
    setView(next);
    if (next && announce && next.mode !== "fade") showRef.current?.(next);
  }, []);

  useEffect(() => {
    if (!ot) return;
    let alive = true;
    let expire: ReturnType<typeof setTimeout> | undefined;
    let fade: ReturnType<typeof setTimeout> | undefined;
    let poll: ReturnType<typeof setInterval> | undefined;
    let lastSeq = -1;
    let lastPlace = "";
    let es: EventSource | null = null;
    let menuAt = 0;
    const drop = () => { cursorRef.current = null; lastSeq = -1; lastPlace = ""; clearTimeout(fade); set(null, false); };
    const loadMenu = async () => {
      menuAt = Date.now();
      try {
        const res = await fetch(`/api/anaes-record/knob-menu?caseId=${encodeURIComponent(caseId)}`, { cache: "no-store" });
        if (!res.ok || !alive) return;
        indexRef.current = indexMenu((await res.json()) as Menu);
        if (cursorRef.current) set(buildView(cursorRef.current, indexRef.current, viewRef.current), false);
      } catch { /* the mirror shows what it can without the menu */ }
    };
    const take = (c: KnobCursor | null) => {
      if (!alive) return;
      if (!c || c.caseId !== caseId) { clearTimeout(expire); if (cursorRef.current) drop(); return; }
      if (c.seq === lastSeq && cursorRef.current?.device === c.device) return; // the same message again (a poll)
      lastSeq = c.seq;
      cursorRef.current = c;
      clearTimeout(expire);
      expire = setTimeout(drop, MIRROR_EXPIRE_MS);
      if (c.item && !indexRef.current.has(c.item) && Date.now() - menuAt > 4000) void loadMenu();
      clearTimeout(fade);
      const next = buildView(c, indexRef.current, viewRef.current);
      // A keep-alive resend (same place, new seq) keeps the mirror up but never moves the dock (Follow acts only on a real move).
      const place = JSON.stringify([c.device, c.screen, c.section, c.path, c.item, c.value, c.unit, c.offsetMin]);
      const moved = place !== lastPlace;
      lastPlace = place;
      set(next, moved);
      if (next?.mode === "fade") fade = setTimeout(() => { if (viewRef.current?.mode === "fade") set(null, false); }, FADE_MS);
    };
    const pollOnce = async () => {
      try {
        const res = await fetch(`/api/anaes-record/knob-cursor?ot=${encodeURIComponent(ot)}`, { cache: "no-store" });
        if (res.ok) take(((await res.json()) as { cursor: KnobCursor | null }).cursor);
      } catch { /* try again in 500 ms */ }
    };
    const startPoll = () => { if (!poll) poll = setInterval(() => void pollOnce(), POLL_MS); };
    const stopPoll = () => { if (poll) { clearInterval(poll); poll = undefined; } };
    void loadMenu();
    if (typeof EventSource === "undefined") startPoll();
    else {
      es = new EventSource(`/api/anaes-record/knob-cursor/stream?ot=${encodeURIComponent(ot)}&caseId=${encodeURIComponent(caseId)}`);
      es.onopen = () => stopPoll();
      es.onmessage = (event) => { try { take((JSON.parse(event.data as string) as { cursor: KnobCursor | null }).cursor); } catch { /* not a cursor */ } };
      es.onerror = () => { startPoll(); void pollOnce(); };
    }
    return () => { alive = false; clearTimeout(expire); clearTimeout(fade); stopPoll(); es?.close(); cursorRef.current = null; viewRef.current = null; setView(null); };
  }, [ot, caseId, set]);

  return ot ? view : null;
}
