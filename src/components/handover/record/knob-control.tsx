"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Btn } from "./ui";

// The knob control of the Record dock: makes this case the active case of its OT (POST /api/anaes-record/active), shows who holds the knob
// and when the knob last stored an entry. The server is the judge: the answer is read again after every change and every 10 s.

type Active = { ot: string; caseId: string | null; label?: string; knob: string | null };
type Reading = { items: Active[]; status: Status };
type Status = { lastEntryAt: string | null } | null;

/** The OT of a case from its pack id ("ot3-20261111-case2" is OT3); null when the id names none. */
export const otOfCase = (caseId: string): string | null => { const m = /^ot(\d{1,2})[-_]/i.exec(caseId); return m ? `OT${Number(m[1])}` : null; };
/** "knob1" is read as "Knob 1". */
export const knobName = (device: string): string => { const m = /^knob(\d+)$/i.exec(device); return m ? `Knob ${m[1]}` : device;};
const clockOf = (iso: string): string => new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });

/** "Linked, seen 5 s ago" style words from the newest knob entry: "Last knob entry 14:02", or "No knob entry yet". */
export function statusWords(status: Status): string {
  if (!status?.lastEntryAt || !Number.isFinite(Date.parse(status.lastEntryAt))) return "No knob entry yet";
  return `Last knob entry ${clockOf(status.lastEntryAt)}`;
}

export function KnobControl({ caseId, signedAt, touch, onHeld }: { caseId: string; signedAt: string | null; touch: boolean; /** Tells the dock which OT's knob this case holds (null: none), for the mirror. */ onHeld?: (ot: string | null) => void }) {
  // A case whose OT is known from its id offers only that OT's knob; any other case offers the knob of every OT that has one.
  const own = otOfCase(caseId);
  const [items, setItems] = useState<Active[] | null>(null);
  const [status, setStatus] = useState<Status>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const read = useCallback(async (): Promise<Reading | null> => {
    try {
      let list: Active[];
      if (own) {
        const a = await fetch(`/api/anaes-record/active?ot=${encodeURIComponent(own)}`, { cache: "no-store" });
        if (!a.ok) throw new Error("read");
        list = [(await a.json()) as Active];
      } else {
        const a = await fetch("/api/anaes-record/active?list=1", { cache: "no-store" });
        if (!a.ok) throw new Error("read");
        list = ((await a.json()) as { knobs: Active[] }).knobs;
      }
      // The status line follows the OT that holds this case, else the first OT offered.
      const target = list.find((item) => item.caseId === caseId && item.knob) ?? list.find((item) => item.knob);
      let st: Status = null;
      if (target) { const s = await fetch(`/api/anaes-record/knob-status?ot=${encodeURIComponent(target.ot)}`, { cache: "no-store" }); if (s.ok) st = (await s.json()) as Status; }
      return { items: list, status: st };
    } catch { return null; }
  }, [own, caseId]);

  const refresh = useCallback(async () => {
    const got = await read();
    if (!alive.current) return;
    if (got) { setItems(got.items); setStatus(got.status); setError(""); } else setError("The knob could not be read just now.");
  }, [read]);

  // Read on open and every 10 s while the dock is open.
  useEffect(() => {
    const first = setTimeout(() => void refresh(), 0);
    const every = setInterval(() => void refresh(), 10000);
    return () => { clearTimeout(first); clearInterval(every); };
  }, [refresh]);

  const set = useCallback(async (ot: string, target: string | null) => {
    setBusy(true);
    try {
      const res = await fetch("/api/anaes-record/active", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ot, caseId: target }) });
      setError(res.ok ? "" : "The knob could not be changed just now.");
    } catch { setError("The knob could not be changed just now."); }
    if (alive.current) { setBusy(false); await refresh(); }
  }, [refresh]);

  // Signing the record releases the knob when this case holds it. Only the moment of signing counts, so a signed case can take the knob again.
  const held = items?.find((item) => item.caseId === caseId && item.knob) ?? null;
  const heldOt = held?.ot ?? null;
  const wasSigned = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const before = wasSigned.current;
    wasSigned.current = signedAt;
    if (before === null && signedAt && heldOt) void set(heldOt, null);
  }, [signedAt, heldOt, set]);

  useEffect(() => { onHeld?.(heldOt); }, [heldOt, onHeld]);

  if (!items) return null;
  const size = touch ? "text-[13px]" : "text-[12px]";
  if (own && !items[0]?.knob) return <p data-rec-knob="none" className={`${size} text-zinc-600`}>No knob in {own}</p>;
  const offered = items.filter((item) => item.knob);
  if (!offered.length) return null;
  const line = <span data-rec-knob-status className="text-zinc-600">{error || statusWords(status)}</span>;
  if (held) {
    return (
      <div data-rec-knob="here" className={`flex flex-wrap items-center gap-x-2 gap-y-1 ${size}`}>
        <span className="font-semibold text-emerald-800">{knobName(held.knob!)} on this case · {held.ot}</span>
        <Btn touch={touch} id="knob-release" tone="quiet" disabled={busy} onClick={() => void set(held.ot, null)}>Release</Btn>
        {line}
      </div>
    );
  }
  const anyOther = offered.some((item) => item.caseId);
  return (
    <div data-rec-knob={anyOther ? "other" : "free"} className={`flex flex-wrap items-center gap-x-2 gap-y-1 ${size}`}>
      {offered.map((item) => {
        const name = knobName(item.knob!);
        const other = Boolean(item.caseId);
        const where = own ? "" : ` (${item.ot})`;
        // With one knob the words are the ruled ones; with an unknown OT the knob and its OT are named.
        const noun = own ? "knob" : `${name.toLowerCase()}${where}`;
        return (
          <Btn key={item.ot} touch={touch} id={own ? "knob-use" : `knob-use-${item.ot}`} disabled={busy} onClick={() => {
            if (other && !window.confirm(`${name} is on ${item.label ?? "another case"}. Move it here?`)) return;
            void set(item.ot, caseId);
          }}>{other ? `Move ${noun} to this case` : `Use ${noun} for this case`}</Btn>
        );
      })}
      {line}
    </div>
  );
}
