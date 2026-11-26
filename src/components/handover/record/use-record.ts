"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { emptyRecord, type AnaesRecord } from "@/lib/anaes-record/model";

/** A short label of this device for the entries it writes: "Phone a3f" (kept in this browser). */
export function deviceLabel(): string {
  if (typeof window === "undefined") return "Device";
  try {
    const held = window.localStorage.getItem("orbox-device");
    if (held) return held;
    const kind = window.innerWidth < 600 ? "Phone" : window.innerWidth < 1000 ? "Tablet" : "Desktop";
    const made = `${kind} ${Math.random().toString(36).slice(2, 5)}`;
    window.localStorage.setItem("orbox-device", made);
    return made;
  } catch { return "Device"; }
}

/** What a write returns: the record, and the ids the server created for it (the entries to cancel for an Undo). */
export type PostResult = { record: AnaesRecord; ids: string[] };

export type RecordApi = {
  record: AnaesRecord;
  /** True once the first read has come back. */
  ready: boolean;
  /** One plain line when the last write was refused or failed; "" otherwise. */
  error: string;
  /** Missing items of a refused signature. */
  missing: string[];
  post: (body: Record<string, unknown>) => Promise<PostResult | null>;
  clearError: () => void;
};

/** Reads the record of the case while `on` is true, again every 3 s (a second browser sees an entry within 5 s), and writes through POST. */
export function useAnaesRecord(caseId: string, on: boolean): RecordApi {
  const [state, setState] = useState<{ caseId: string; record: AnaesRecord } | null>(null);
  const [error, setError] = useState("");
  const [missing, setMissing] = useState<string[]>([]);
  const rev = useRef(-1);
  const by = useRef("Device");
  useEffect(() => { by.current = deviceLabel(); }, []);

  const take = useCallback((record: AnaesRecord) => {
    // A reply older than the record shown (a poll that started before a write) is ignored.
    if (record.caseId !== caseId || record.rev <= rev.current) return;
    rev.current = record.rev;
    setState({ caseId, record });
  }, [caseId]);

  useEffect(() => {
    rev.current = -1;
    if (!on) return;
    let active = true;
    const read = async () => {
      try {
        const response = await fetch(`/api/anaes-record?caseId=${encodeURIComponent(caseId)}`, { cache: "no-store" });
        const text = await response.text();
        if (!response.ok) return;
        const body = JSON.parse(text) as { record?: AnaesRecord };
        if (active && body.record) take(body.record);
      } catch { /* the next poll tries again */ }
    };
    read();
    const timer = window.setInterval(() => { if (document.visibilityState !== "hidden") read(); }, 3000);
    return () => { active = false; window.clearInterval(timer); };
  }, [caseId, on, take]);

  const post = useCallback(async (body: Record<string, unknown>) => {
    setError(""); setMissing([]);
    try {
      const response = await fetch("/api/anaes-record", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ caseId, by: by.current, ...body }) });
      const text = await response.text();
      let parsed: { record?: AnaesRecord; ids?: string[]; error?: string; missing?: string[] } = {};
      try { parsed = JSON.parse(text); } catch { /* not JSON */ }
      if (!response.ok || !parsed.record) { setError(parsed.error === "case_closed" ? "That knob entry belongs to a case the knob no longer holds, so it could not be changed from here." : (parsed.error ?? "That could not be saved. Please try again.")); setMissing(parsed.missing ?? []); return null; }
      take(parsed.record);
      return { record: parsed.record, ids: Array.isArray(parsed.ids) ? parsed.ids : [] };
    } catch { setError("That could not be saved. Check the connection and try again."); return null; }
  }, [caseId, take]);

  const record = state && state.caseId === caseId ? state.record : emptyRecord(caseId);
  return { record, ready: state?.caseId === caseId, error, missing, post, clearError: () => { setError(""); setMissing([]); } };
}
