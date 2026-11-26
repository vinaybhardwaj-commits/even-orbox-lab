import { activeOf } from "@/lib/knob/active";

// The cursor of the knob of each OT, as the mirror shows it: in memory only, per OT, the newest message wins, and it expires 15 s after the last message.
// It is never written to disk or to the record. The routes of this folder share it through globalThis (each route is its own bundle).

export type Cursor = {
  seq: number;
  screen: "home" | "list" | "confirm" | "offset" | "saved" | "no_case";
  section: string | null;
  path: string[];
  item: string | null;
  value: number | null;
  unit: string | null;
  offsetMin: 0 | 2 | 5 | 10;
};
export type Held = { ot: string; device: string; caseId: string | null; cursor: Cursor; receivedAt: number };

export const EXPIRE_MS = 15000;
type Listener = (held: Held | null) => void;
const G = globalThis as unknown as { __orboxKnobCursor?: { byOt: Map<string, { held: Held; timer: ReturnType<typeof setTimeout> }>; subs: Map<string, Set<Listener>> } };
const state = (G.__orboxKnobCursor ??= { byOt: new Map(), subs: new Map() });

const tell = (ot: string, held: Held | null) => { for (const fn of [...(state.subs.get(ot) ?? [])]) { try { fn(held); } catch { /* a closed stream */ } } };

export function clear(ot: string): void {
  const had = state.byOt.get(ot);
  if (!had) return;
  clearTimeout(had.timer);
  state.byOt.delete(ot);
  tell(ot, null);
}

/** Keep a message. A message with an older or equal seq than the one held (from the same device, still fresh) is ignored: `false`. */
export function put(held: Held): boolean {
  const had = state.byOt.get(held.ot);
  if (had && had.held.device === held.device && held.cursor.seq <= had.held.cursor.seq) return false;
  if (had) clearTimeout(had.timer);
  const timer = setTimeout(() => clear(held.ot), EXPIRE_MS);
  timer.unref?.();
  state.byOt.set(held.ot, { held, timer });
  tell(held.ot, held);
  return true;
}

/** The cursor now, or null: expired, or the case of the cursor is no longer the OT's active case (the knob was released or moved). */
export async function current(ot: string): Promise<Held | null> {
  const had = state.byOt.get(ot);
  if (!had) return null;
  if (Date.now() - had.held.receivedAt >= EXPIRE_MS) { clear(ot); return null; }
  if (had.held.caseId !== null && (await activeOf(ot)) !== had.held.caseId) { clear(ot); return null; }
  return had.held;
}

export function subscribe(ot: string, fn: Listener): () => void {
  const set = state.subs.get(ot) ?? new Set<Listener>();
  set.add(fn);
  state.subs.set(ot, set);
  return () => { set.delete(fn); if (!set.size) state.subs.delete(ot); };
}
