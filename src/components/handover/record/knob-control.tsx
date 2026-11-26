"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Btn } from "./ui";

// The knob control of the Record dock: makes this case the active case of its OT (POST /api/anaes-record/active), shows who holds the knob
// and when the knob last stored an entry. The server is the judge: the answer is read again after every change and every 10 s.

type Active = { ot: string; caseId: string | null; label?: string; knob: string | null };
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

export function KnobControl({ caseId, signedAt, touch }: { caseId: string; signedAt: string | null; touch: boolean }) {
  const ot = otOfCase(caseId);
  const [active, setActive] = useState<Active | null>(null);
  const [status, setStatus] = useState<Status>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const read = useCallback(async () => {
    if (!ot) return;
    try {
      const [a, s] = await Promise.all([
        fetch(`/api/anaes-record/active?ot=${encodeURIComponent(ot)}`, { cache: "no-store" }),
        fetch(`/api/anaes-record/knob-status?ot=${encodeURIComponent(ot)}`, { cache: "no-store" }),
      ]);
      if (!alive.current) return;
      if (a.ok) { setActive((await a.json()) as Active); setError(""); } else setError("The knob could not be read just now.");
      if (s.ok) setStatus((await s.json()) as Status);
    } catch { if (alive.current) setError("The knob could not be read just now."); }
  }, [ot]);

  // Read on open and every 10 s while the dock is open.
  useEffect(() => {
    if (!ot) return;
    const first = setTimeout(() => void read(), 0);
    const every = setInterval(() => void read(), 10000);
    return () => { clearTimeout(first); clearInterval(every); };
  }, [ot, read]);

  const set = useCallback(async (target: string | null) => {
    if (!ot) return;
    setBusy(true);
    try {
      const res = await fetch("/api/anaes-record/active", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ot, caseId: target }) });
      if (!res.ok) setError("The knob could not be changed just now."); else setError("");
    } catch { setError("The knob could not be changed just now."); }
    if (alive.current) { setBusy(false); await read(); }
  }, [ot, read]);

  // Signing the record releases the knob when this case holds it. Only the moment of signing counts, so a signed case can take the knob again.
  const holds = Boolean(active && active.caseId === caseId);
  const wasSigned = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const before = wasSigned.current;
    wasSigned.current = signedAt;
    if (before === null && signedAt && holds) void set(null);
  }, [signedAt, holds, set]);

  if (!ot || !active) return null;
  const name = active.knob ? knobName(active.knob) : "";
  const size = touch ? "text-[13px]" : "text-[12px]";
  if (!active.knob) return <p data-rec-knob="none" className={`${size} text-zinc-600`}>No knob in {ot}</p>;
  const other = active.caseId && active.caseId !== caseId;
  const move = () => {
    if (other && !window.confirm(`${name} is on ${active.label ?? "another case"}. Move it here?`)) return;
    void set(caseId);
  };
  return (
    <div data-rec-knob={holds ? "here" : other ? "other" : "free"} className={`flex flex-wrap items-center gap-x-2 gap-y-1 ${size}`}>
      {holds ? (
        <>
          <span className="font-semibold text-emerald-800">{name} on this case · {ot}</span>
          <Btn touch={touch} id="knob-release" tone="quiet" disabled={busy} onClick={() => void set(null)}>Release</Btn>
        </>
      ) : (
        <Btn touch={touch} id="knob-use" disabled={busy} onClick={move}>{other ? "Move knob to this case" : "Use knob for this case"}</Btn>
      )}
      <span data-rec-knob-status className="text-zinc-600">{error || statusWords(status)}</span>
    </div>
  );
}
