// How the knob (or its simulator) reaches the app. The gateway transport (WebSocket) comes later; the in-page "direct" transport talks to the app's own routes
// and builds the same record body the gateway will build: { caseId, action: "add", by: "Knob <device>", entry | entries } with `t` on every entry and `from` = "knob:<device>:<seq>".

import type { KnobBody, Menu } from "./types";

export type EntryRequest = { seq: number; caseId: string; /** ISO, made by the device. */ t: string; /** Minutes the person put `t` before the press, so the press was at `t` + `off`. */ off: number; /** The real moment of the press (ISO), when `t` is not on the real clock: the simulator replaying another day. */ made?: string; body: KnobBody };
export type EntryAck = { ok: true; ids: string[]; dup?: boolean } | { ok: false; error: string };
export type UndoAck = { ok: boolean; error?: string };

export interface KnobTransport {
  readonly name: string;
  /** The active case of an OT: null means "No active case". */
  active(ot: string): Promise<{ caseId: string | null; label?: string }>;
  menu(caseId: string): Promise<Menu>;
  entry(request: EntryRequest): Promise<EntryAck>;
  undo(seq: number): Promise<UndoAck>;
}

const ROUTE = "/api/anaes-record";
/** The words of apply.ts for a void of an entry that is already cancelled. */
export const ALREADY_CANCELLED = /already cancelled/i;
const plain = async (res: Response): Promise<{ error?: string } & Record<string, unknown>> => { try { return (await res.json()) as never; } catch { return {}; } };

/** The device name is at most 16 characters of [a-z0-9-]; `from` is at most 60 characters. */
export const deviceName = (name: string) => name.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 16) || "sim";
export const fromOf = (device: string, seq: number) => `knob:${device}:${seq}`.slice(0, 60);

/** The body the gateway builds for an entry message. */
export function recordBody(device: string, request: EntryRequest, ot?: string): Record<string, unknown> {
  const stamp = (entry: Record<string, unknown>) => ({ ...entry, t: request.t, from: fromOf(device, request.seq) });
  // `made`: the moment of the press. The app files the entry only in the case that was active then; it does not store it.
  const head = { caseId: request.caseId, action: "add", by: `Knob ${device}`, ...(ot ? { ot } : {}), made: request.made ?? new Date(Date.parse(request.t) + request.off * 60000).toISOString() };
  return "entries" in request.body
    ? { ...head, entries: request.body.entries.map((entry) => stamp(entry)) }
    : { ...head, entry: stamp(request.body.entry) };
}

/** In-page transport: calls the app's routes directly. Behind a flag in the simulator; not the knob's real path. */
export function directTransport(device = "sim", ot = ""): KnobTransport {
  const name = deviceName(device);
  const stored = new Map<number, { caseId: string; ids: string[] }>();
  const sending = new Map<number, Promise<EntryAck>>();
  async function send(request: EntryRequest): Promise<EntryAck> {
    try {
      // The duplicate guard of the gateway: an entry (cancelled or not) that already holds this `from` is answered with its ids and nothing is written.
      const held = await fetch(`${ROUTE}?caseId=${encodeURIComponent(request.caseId)}`, { cache: "no-store" });
      const record = (await plain(held)) as { record?: { entries: { id: string; from?: string }[] } };
      const from = fromOf(name, request.seq);
      const twins = record.record?.entries.filter((e) => e.from === from).map((e) => e.id) ?? [];
      if (twins.length) { stored.set(request.seq, { caseId: request.caseId, ids: twins }); return { ok: true, ids: twins, dup: true }; }
      const res = await fetch(ROUTE, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(recordBody(name, request, ot)) });
      const data = await plain(res);
      if (!res.ok) return { ok: false, error: data.error ?? "The entry was not saved." };
      const ids = (data as unknown as { ids: string[] }).ids;
      stored.set(request.seq, { caseId: request.caseId, ids });
      return { ok: true, ids };
    } catch { return { ok: false, error: "The app could not be reached." }; }
  }
  return {
    name: `direct (${name})`,
    async active(ot) {
      const res = await fetch(`${ROUTE}/active?ot=${encodeURIComponent(ot)}`, { cache: "no-store" });
      const data = await plain(res);
      if (!res.ok) throw new Error(data.error ?? "The active case could not be read.");
      return data as unknown as { caseId: string | null; label?: string };
    },
    async menu(caseId) {
      const res = await fetch(`${ROUTE}/knob-menu?caseId=${encodeURIComponent(caseId)}`, { cache: "no-store" });
      const data = await plain(res);
      if (!res.ok) throw new Error(data.error ?? "The menu could not be read.");
      return data as unknown as Menu;
    },
    entry(request) {
      const run = send(request);
      sending.set(request.seq, run);
      return run;
    },
    async undo(seq) {
      await sending.get(seq); // an undo pressed while the entry is on its way waits for the answer
      const mine = stored.get(seq);
      if (!mine) return { ok: true }; // never stored here: there is nothing to cancel
      try {
        const res = await fetch(ROUTE, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ caseId: mine.caseId, action: "void", ids: mine.ids, by: `Knob ${name}`, ...(ot ? { ot } : {}) }) });
        const data = await plain(res);
        // "Already cancelled" is ok. Any other refusal (a signed record also answers 409) is not: the server's plain line goes back to the device.
        if (!res.ok && !(res.status === 409 && ALREADY_CANCELLED.test(data.error ?? ""))) return { ok: false, error: data.error ?? "The entry was not undone." };
        return { ok: true };
      } catch { return { ok: false, error: "The app could not be reached." }; }
    },
  };
}
