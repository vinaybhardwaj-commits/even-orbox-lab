"use client";

import { createContext, useCallback, useContext } from "react";
import { roomClock } from "@/lib/milestones";
import type { CasePack } from "@/lib/case-types";

export function timecode(ms: number, compact = false) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return compact
    ? `T+${h ? `${h}:` : ""}${String(m).padStart(h ? 2 : 1, "0")}:${String(s).padStart(2, "0")}`
    : `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

/** The clock of the case (manifest t0): every time on screen is read on the room clock, the elapsed time only beside it. */
export const ClockContext = createContext<string | null>(null);

/** Room-clock time, HH:MM on every row; the film player's own timecode keeps the seconds. The elapsed time when the pack has no readable clock. */
export function stampAt(t0: string | null | undefined, ms: number, seconds: boolean) {
  return (t0 ? roomClock({ manifest: { clock: { t0 } } } as Pick<CasePack, "manifest">, ms, seconds) : null) ?? timecode(ms, true);
}
export function useStamp(seconds = false) {
  const t0 = useContext(ClockContext);
  return useCallback((ms: number) => stampAt(t0, ms, seconds), [t0, seconds]);
}
