import type { CasePack } from "@/lib/case-types";

/** What the live board adds to a pack. Every field is optional: empty means missing. */
export type LiveExtras = {
  /** Anaesthetic agent and MAC from the gas monitor, by time (case ms). */
  agent?: { t: number; name: string; mac?: number | null }[];
  /** Fluids given, one line each, with the time they were charted. */
  fluids?: { t: number; text: string }[];
  /** Urine output so far, mL. */
  urine_ml?: number | null;
};

/** One reading of the feed: the pack as it stands and the extras. */
export type HandoverInput = { pack: CasePack; extras: LiveExtras | null };

/** The one interface the Handover surface reads. Two sources: the pack (works now) and the live board (stub). */
export interface HandoverFeed {
  read(caseId: string, signal?: AbortSignal): Promise<HandoverInput>;
}

/** Source 1: the case pack, read through the case route. No extras. */
export const packFeed: HandoverFeed = {
  async read(caseId, signal) {
    const response = await fetch(`/api/cases/${encodeURIComponent(caseId)}`, { signal, cache: "no-store" });
    if (!response.ok) { await response.arrayBuffer(); throw new Error(`Case ${response.status}`); }
    return { pack: (await response.json()) as CasePack, extras: null };
  },
};

/**
 * Source 2: the live board. A stub with the same interface; it calls no service.
 * TODO (live board must supply, at least every 10 s while the case runs):
 *  - monitor rows in the pack row shape (contract 1.3), ventilator frames included;
 *  - the case clock: `now` as ms since manifest.clock.t0, and the table-on and table-empty milestones as they happen;
 *  - agent name and MAC from the gas monitor (LiveExtras.agent);
 *  - fluids charted with time (LiveExtras.fluids) and urine output (LiveExtras.urine_ml);
 *  - drugs and blood units as charted events with time, so the room's speech is no longer the only source;
 *  - record v2 (meta.record.pac, ot_note, course, discharged_at) pushed when the hospital record changes.
 */
export const liveFeed: HandoverFeed = {
  async read() {
    throw new Error("The live feed is not connected.");
  },
};
