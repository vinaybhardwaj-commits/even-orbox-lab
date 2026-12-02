"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { activeEntries, type AnaesRecord, type RecEntry } from "@/lib/anaes-record/model";
import { entryLine } from "@/lib/anaes-record/bodies";
import type { AdjustNode, EntryNode, ListNode, Menu, Node, SectionNode } from "@/lib/knob/types";
import { addRequest, deviceOf, highestSeq, lineOfBody, nextSeq, stepperOf, voidRequest, withValue, type Stepper } from "@/lib/tablet/entries";

// One screen for the anaesthesia machine. Every button is at least 64 px high; nothing needs hover, a long press or a swipe.
const POLL_MS = 3000;
const UNDO_MS = 10000;
const SECTIONS = ["drugs", "events", "fluids", "blood", "urine", "bloodloss", "position", "problem"];

type Active = { caseId: string | null; label?: string };
type Sheet =
  | { kind: "confirm"; caseId: string; node: EntryNode | AdjustNode; step: Stepper | null; index: number }
  | { kind: "list"; caseId: string; node: ListNode };
type Undo = { caseId: string; ids: string[]; line: string; until: number };

const tone = {
  base: "min-h-16 min-w-16 rounded-lg border-2 px-3 text-xl font-bold leading-tight [overflow-wrap:anywhere] active:brightness-125",
  plain: "border-zinc-400 bg-zinc-800 text-white",
  go: "border-emerald-300 bg-emerald-700 text-white",
  warn: "border-amber-300 bg-amber-700 text-white",
  quiet: "border-zinc-300 bg-zinc-950 text-white",
  on: "border-sky-200 bg-sky-700 text-white",
};
function Big({ kind = "plain", className = "", ...rest }: { kind?: keyof typeof tone } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...rest} className={`${tone.base} ${tone[kind]} disabled:opacity-40 ${className}`} />;
}

const clockOf = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? iso : d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }); };
const SANS = "[font-family:system-ui,Roboto,'Segoe_UI',sans-serif]";
// Touch hygiene for iPad Safari: no double-tap zoom, no callout, no tap flash, no selection.
const TOUCH = "select-none [-webkit-touch-callout:none] [-webkit-tap-highlight-color:transparent] [touch-action:manipulation]";
// Everything is in rem, so one font size scales the whole page with the screen: 16 px on a phone, up to 24 px on a 12.9" iPad.
const SCALE = { fontSize: "clamp(16px, 2.1vmin, 24px)" } as const;
const SAFE = { paddingTop: "calc(0.5rem + env(safe-area-inset-top))", paddingRight: "calc(0.5rem + env(safe-area-inset-right))", paddingBottom: "calc(0.5rem + env(safe-area-inset-bottom))", paddingLeft: "calc(0.5rem + env(safe-area-inset-left))" } as const;
const newestFirst = (entries: RecEntry[]) => entries.map((entry, i) => ({ entry, i })).sort((a, b) => Date.parse(b.entry.t) - Date.parse(a.entry.t) || b.i - a.i).map((x) => x.entry);
const plainError = async (res: Response) => { try { const j = (await res.json()) as { error?: string }; if (j.error) return j.error === "case_closed" ? "That case is no longer active for this OT. Nothing was stored." : j.error; } catch { /* no body */ } return "The server refused it. Nothing was stored."; };

export function TabletPage({ ot, device: rawDevice }: { ot: string; device?: string }) {
  const device = deviceOf(rawDevice);
  const [active, setActive] = useState<Active | undefined>(undefined);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [record, setRecord] = useState<AnaesRecord | null>(null);
  const [tab, setTab] = useState("drugs");
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [undo, setUndo] = useState<Undo | null>(null);
  const [left, setLeft] = useState(0);
  const [offline, setOffline] = useState(false);
  const caseRef = useRef<string | null>(null);
  const inflight = useRef(false);
  const sheetRef = useRef<Sheet | null>(null);
  useEffect(() => { sheetRef.current = sheet; }, [sheet]);

  const readActive = useCallback(async (): Promise<Active | null> => {
    try {
      const res = await fetch(`/api/anaes-record/active?ot=${encodeURIComponent(ot)}`, { cache: "no-store" });
      if (!res.ok) return null;
      const j = (await res.json()) as { caseId: string | null; label?: string };
      return { caseId: j.caseId ?? null, ...(j.label ? { label: j.label } : {}) };
    } catch { return null; }
  }, [ot]);

  const readCase = useCallback(async (caseId: string) => {
    try {
      const [m, r] = await Promise.all([
        fetch(`/api/anaes-record/knob-menu?caseId=${encodeURIComponent(caseId)}`, { cache: "no-store" }),
        fetch(`/api/anaes-record?caseId=${encodeURIComponent(caseId)}`, { cache: "no-store" }),
      ]);
      if (caseRef.current !== caseId) return;
      const menuJson = m.ok ? ((await m.json()) as Menu) : null;
      if (caseRef.current !== caseId) return;
      const recJson = r.ok ? ((await r.json()) as { record: AnaesRecord }) : null;
      if (caseRef.current !== caseId) return;
      if (menuJson) setMenu(menuJson);
      if (recJson) setRecord(recJson.record);
    } catch { /* the next poll tries again */ }
  }, []);

  // A new active case closes an open sheet and stores nothing.
  const apply = useCallback((next: Active) => {
    const was = caseRef.current;
    caseRef.current = next.caseId;
    setActive(next);
    if (was !== next.caseId) {
      setMenu(null); setRecord(null); setUndo(null); setTab("drugs");
      if (sheetRef.current) {
        setSheet(null);
        setNotice(next.caseId ? `Case changed to ${next.label ?? "the new case"}. Nothing was stored.` : "The case is no longer active. Nothing was stored.");
      }
    }
  }, []);

  const poll = useCallback(async () => {
    const next = await readActive();
    if (!next) { setOffline(true); return; }
    setOffline(false);
    apply(next);
    if (next.caseId) await readCase(next.caseId);
  }, [readActive, apply, readCase]);

  useEffect(() => {
    const first = setTimeout(() => void poll(), 0);
    const timer = setInterval(() => void poll(), POLL_MS);
    const onFocus = () => void poll();
    window.addEventListener("focus", onFocus);
    return () => { clearTimeout(first); clearInterval(timer); window.removeEventListener("focus", onFocus); };
  }, [poll]);

  // Keep the screen awake while the page is open.
  useEffect(() => {
    let lock: { release: () => Promise<void> } | null = null;
    const hold = async () => {
      try { const wl = (navigator as unknown as { wakeLock?: { request: (t: "screen") => Promise<{ release: () => Promise<void> }> } }).wakeLock; if (wl && document.visibilityState === "visible") lock = await wl.request("screen"); } catch { /* not allowed here */ }
    };
    void hold();
    const onVisible = () => void hold();
    document.addEventListener("visibilitychange", onVisible);
    return () => { document.removeEventListener("visibilitychange", onVisible); void lock?.release().catch(() => undefined); };
  }, []);

  // The Undo bar counts down 10 s.
  useEffect(() => {
    if (!undo) return;
    const tick = () => { const rest = undo.until - Date.now(); if (rest <= 0) setUndo(null); else setLeft(Math.ceil(rest / 1000)); };
    tick();
    const timer = setInterval(tick, 250);
    return () => clearInterval(timer);
  }, [undo]);

  const open = (caseId: string, node: Node) => {
    setNotice(""); setError("");
    if (node.kind === "list") setSheet({ kind: "list", caseId, node });
    else if (node.kind === "entry" || node.kind === "adjust") { const step = stepperOf(node); setSheet({ kind: "confirm", caseId, node, step, index: step?.index ?? 0 }); }
  };

  const confirm = async (s: Extract<Sheet, { kind: "confirm" }>) => {
    if (inflight.current || menu?.signed) return;
    inflight.current = true;
    setBusy(true); setError("");
    try {
      // The case may have changed since the sheet opened: ask again, right before the write.
      const now = await readActive();
      if (!now) { setSheet(null); setError("The server could not be reached. Nothing was stored."); return; }
      if (now.caseId !== s.caseId) { apply(now); setSheet(null); setNotice(now.caseId ? `Case changed to ${now.label ?? "the new case"}. Nothing was stored.` : "The case is no longer active. Nothing was stored."); return; }
      const body = s.step ? withValue(s.node.body, s.step.field, s.step.values[s.index]!) : s.node.body;
      let res: Response;
      try {
        res = await fetch("/api/anaes-record", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(addRequest(s.caseId, device, nextSeq(device, typeof localStorage === "undefined" ? null : localStorage, undefined, record ? highestSeq(device, record.entries) : 0), body, undefined, ot)) });
      } catch {
        // The write may or may not have landed: never send it again by itself.
        setSheet(null); setError("No answer from the server. Check Last 5 before you try again.");
        return;
      }
      if (!res.ok) { setError(await plainError(res)); setSheet(null); return; }
      const done = (await res.json()) as { ids: string[]; record: AnaesRecord };
      setRecord(done.record);
      setSheet(null);
      setUndo({ caseId: s.caseId, ids: done.ids, line: lineOfBody(body), until: Date.now() + UNDO_MS });
      void readCase(s.caseId);
    } finally { inflight.current = false; setBusy(false); }
  };

  const doUndo = async () => {
    if (!undo || inflight.current) return;
    const u = undo;
    inflight.current = true;
    setBusy(true); setError("");
    try {
      const res = await fetch("/api/anaes-record", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(voidRequest(u.caseId, device, u.ids, ot)) });
      if (!res.ok) { setError(await plainError(res)); return; }
      setRecord(((await res.json()) as { record: AnaesRecord }).record);
      setUndo(null); setNotice(`Cancelled: ${u.line}.`);
    } catch { setError("No answer from the server. Check Last 5 before you try again."); }
    finally { inflight.current = false; setBusy(false); }
  };

  // ---- screens ----
  if (active === undefined) return <Full text="Looking for the active case…" small={offline ? "The server cannot be reached." : ""} />;
  if (!active.caseId) return <Full text={`No active case for ${ot}`} small={offline ? "The server cannot be reached. Nothing can be stored." : "Nothing can be stored."} />;

  const sections = menu ? SECTIONS.flatMap((id) => menu.home.find((s) => s.id === id) ?? []) : [];
  const section: SectionNode | undefined = sections.find((s) => s.id === tab) ?? sections[0];
  const last = record ? newestFirst(activeEntries(record)).slice(0, 5) : [];
  const caseId = active.caseId;

  return (
    <main data-tablet style={{ ...SCALE, ...SAFE }} className={`fixed inset-0 flex ${TOUCH} flex-col ${SANS} gap-2 bg-black text-white [overscroll-behavior:none] landscape:flex-row`}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
        <header className="flex min-h-16 items-center gap-3 rounded-lg border-2 border-zinc-500 bg-zinc-900 px-3">
          <span className="text-2xl font-black">{ot}</span>
          <span data-tab-case className="min-w-0 flex-1 truncate text-xl font-semibold">{active.label ?? "Case"}</span>
          {offline && <span data-tab-offline className="rounded bg-red-700 px-2 py-1 text-lg font-bold">No link</span>}
          <span className="font-mono text-base text-zinc-300">{device}</span>
        </header>
        {menu?.signed && <p className="rounded-lg border-2 border-amber-300 bg-amber-900 p-3 text-xl font-bold">This record is signed. Nothing can be stored until it is reopened.</p>}
        <nav data-tab-nav className="grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(6.5rem,1fr))]">
          {sections.map((s) => <Big key={s.id} data-tab-section={s.id} kind={s.id === section?.id ? "on" : "quiet"} onClick={() => setTab(s.id)}>{s.label}</Big>)}
        </nav>
        <div data-tab-grid className="grid min-h-0 flex-1 auto-rows-min content-start gap-2 overflow-y-auto [grid-template-columns:repeat(auto-fill,minmax(9.5rem,1fr))]">
          {!menu && <p className="col-span-full p-3 text-xl">Loading the tray…</p>}
          {section?.children.map((node) => {
            if (node.kind === "case" || node.kind === "last" || node.kind === "section") return null;
            return <Big key={node.id} data-tab-node={node.id} className="min-h-20" disabled={!!menu?.signed} onClick={() => open(caseId, node)}>{node.label}{node.kind === "list" ? " ›" : ""}</Big>;
          })}
        </div>
        {undo && (
          <div data-tab-undo className="flex min-h-20 items-center gap-3 rounded-lg border-2 border-emerald-300 bg-emerald-950 px-3">
            <span className="min-w-0 flex-1 text-xl font-semibold">Stored: {undo.line}</span>
            <Big kind="warn" disabled={busy || !!menu?.signed} onClick={() => void doUndo()}>Undo ({left})</Big>
          </div>
        )}
        {notice && <p data-tab-notice role="status" className="rounded-lg border-2 border-sky-300 bg-sky-950 p-3 text-xl font-semibold">{notice}</p>}
        {error && <p data-tab-error role="alert" className="rounded-lg border-2 border-red-300 bg-red-950 p-3 text-xl font-semibold">{error}</p>}
      </div>
      <aside data-tab-last className="flex shrink-0 flex-col gap-1 rounded-lg border-2 border-zinc-600 bg-zinc-950 p-2 landscape:w-[34%] portrait:max-h-[30%] portrait:overflow-hidden">
        <h2 className="text-lg font-bold uppercase tracking-wide text-zinc-300">Last 5</h2>
        {last.length === 0 && <p className="text-lg text-zinc-300">No entries yet.</p>}
        <ul className="flex flex-col divide-y divide-zinc-700">
          {last.map((entry) => (
            <li key={entry.id} data-tab-entry={entry.id} className="flex items-center gap-2 py-1 text-lg">
              <span className="w-14 shrink-0 font-mono text-zinc-300">{clockOf(entry.t)}</span>
              <span className="line-clamp-1 min-w-0 flex-1 break-words font-semibold">{entryLine(entry, entry.t)}</span>
              {entry.from?.startsWith("tab:") && <span data-tab-mine className="shrink-0 rounded border-2 border-zinc-300 px-1 text-sm font-bold uppercase">tablet</span>}
              {entry.from?.startsWith("knob:") && <span className="shrink-0 rounded border-2 border-zinc-500 px-1 text-sm font-bold uppercase">knob</span>}
            </li>
          ))}
        </ul>
      </aside>
      {sheet?.kind === "list" && (
        <Sheet title={sheet.node.label}>
          <div className="grid min-h-0 flex-1 auto-rows-min content-start gap-2 overflow-y-auto [grid-template-columns:repeat(auto-fill,minmax(14rem,1fr))]">
            {sheet.node.children.map((child) => (child.kind === "entry" || child.kind === "adjust" || child.kind === "list") ? <Big key={child.id} data-tab-node={child.id} className="min-h-20" disabled={!!menu?.signed} onClick={() => open(sheet.caseId, child)}>{child.label}{child.kind === "list" ? " ›" : ""}</Big> : null)}
          </div>
          <Big kind="quiet" onClick={() => setSheet(null)}>Close</Big>
        </Sheet>
      )}
      {sheet?.kind === "confirm" && (() => {
        const s = sheet;
        const body = s.step ? withValue(s.node.body, s.step.field, s.step.values[s.index]!) : s.node.body;
        const set = (index: number) => setSheet({ ...s, index });
        return (
          <Sheet title="Confirm">
            <p data-tab-line className="text-3xl font-black leading-tight">{lineOfBody(body)}</p>
            {s.step && (
              <div data-tab-stepper className="flex items-center gap-3">
                <Big aria-label="Less" data-tab-minus className="min-h-24 min-w-24 text-5xl" disabled={s.index <= 0} onClick={() => set(s.index - 1)}>−</Big>
                <div className="flex-1 text-center"><span data-tab-value className="text-5xl font-black">{s.step.values[s.index]}</span> <span className="text-2xl font-semibold">{s.step.unit}</span></div>
                <Big aria-label="More" data-tab-plus className="min-h-24 min-w-24 text-5xl" disabled={s.index >= s.step.values.length - 1} onClick={() => set(s.index + 1)}>+</Big>
              </div>
            )}
            <div className="mt-auto grid grid-cols-2 gap-2">
              <Big kind="quiet" className="min-h-24" disabled={busy} onClick={() => setSheet(null)}>Cancel</Big>
              <Big kind="go" data-tab-confirm className="min-h-24 text-2xl" disabled={busy || !!menu?.signed} onClick={() => void confirm(s)}>Confirm</Big>
            </div>
          </Sheet>
        );
      })()}
    </main>
  );
}

function Sheet({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div data-tab-sheet className={`fixed inset-0 z-10 flex ${TOUCH} ${SANS} flex-col items-center justify-end bg-black/70`}>
      <div role="dialog" aria-label={title} style={{ paddingBottom: "calc(0.75rem + env(safe-area-inset-bottom))" }} className="flex max-h-[85%] min-h-[40%] w-full max-w-[56rem] flex-col gap-3 rounded-t-2xl border-2 border-zinc-300 bg-zinc-900 px-3 pt-3">
        <h2 className="text-lg font-bold uppercase tracking-wide text-zinc-300">{title}</h2>
        {children}
      </div>
    </div>
  );
}

function Full({ text, small }: { text: string; small?: string }) {
  return (
    <main data-tablet-full style={SCALE} className={`fixed inset-0 flex ${TOUCH} flex-col items-center justify-center gap-4 ${SANS} bg-black p-6 text-center text-white`}>
      <p className="text-5xl font-black">{text}</p>
      {small && <p className="text-2xl text-zinc-300">{small}</p>}
    </main>
  );
}
