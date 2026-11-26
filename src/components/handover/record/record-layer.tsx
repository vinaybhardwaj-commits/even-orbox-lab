"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { activeEntries, CARDS, type CardKey } from "@/lib/anaes-record/model";
import { Btn, localClock, type RecCtx } from "./ui";
import { DuringTab, EntryList, newestFirst, type Ghost } from "./during-tab";
import { KnobControl } from "./knob-control";
import { useKnobMirror } from "./use-mirror";
import { MIRROR_CSS, useMirrorMarks } from "./mirror-marks";
import { SetupTab } from "./setup-tab";
import { CloseoutTab, closeoutProgress } from "./closeout-tab";

export type TabKey = "setup" | "during" | "closeout";

/** The line under the tabs: the signature, or "not signed" for a record that holds entries. */
export function signLine(ctx: Pick<RecCtx, "record" | "clock" | "t0">): string | null {
  const { record } = ctx;
  if (record.signed) {
    const clock = localClock(record.signed.at);
    return `Anaesthesia record signed by ${record.signed.name}${clock ? `, ${clock}` : ""}`;
  }
  return activeEntries(record).length > 0 || Object.keys(record.setup).length > 0 ? "Anaesthesia record, not signed" : null;
}

/** The mirror of the knob in a dock or a phone panel: which OT's knob this case holds, the view of where the knob is, the "Follow knob" switch. Display only. */
export function useKnobMirrorPanel(caseId: string, setTab: (key: TabKey) => void, rootRef: React.RefObject<HTMLElement | null>) {
  const [heldOt, setHeldOt] = useState<string | null>(null);
  const [follow, setFollow] = useState(true);
  const followRef = useRef(true);
  useEffect(() => { followRef.current = follow; }, [follow]);
  // Follow knob: the During tab opens when the knob moves; with Follow off nothing in the dock moves.
  const onShow = useCallback(() => { if (followRef.current) setTab("during"); }, [setTab]);
  const view = useKnobMirror(caseId, heldOt, onShow);
  useMirrorMarks(rootRef, view, follow);
  const ghost: Ghost | null = view?.ghost ? { text: view.ghost, target: view.target, section: view.section } : null;
  const toggle = heldOt ? (
    <>
    <style>{MIRROR_CSS}</style>
    <label data-rec-follow-label className="inline-flex cursor-pointer items-center gap-1 text-[12px] font-semibold text-zinc-800">
      <input type="checkbox" role="switch" data-rec-follow aria-checked={follow} checked={follow} onChange={(event) => setFollow(event.target.checked)} className="size-4 accent-blue-600" />
      Follow knob
    </label>
    </>
  ) : null;
  return { onHeld: setHeldOt, ghost, toggle };
}

export function useRecordTabs(ctx: RecCtx, rootRef: React.RefObject<HTMLElement | null>) {
  const [tab, setTab] = useState<TabKey>("during");
  const { onHeld, ghost, toggle } = useKnobMirrorPanel(ctx.caseId, setTab, rootRef);
  const [offset, setOffset] = useState(0);
  const [drafts, setDrafts] = useState<Partial<Record<CardKey, Record<string, unknown>>>>({});
  const cards = ctx.tech.localOnly ? CARDS.filter((card) => card !== "airway") : CARDS;
  const confirmed = cards.filter((card) => ctx.record.setup[card]).length;
  const during = activeEntries(ctx.record).length;
  const close = closeoutProgress(ctx.record);
  const tabs: { key: TabKey; label: string; progress: string }[] = [
    { key: "setup", label: "Set-up", progress: `${confirmed} of ${cards.length}` },
    { key: "during", label: "During", progress: during ? `${during} ${during === 1 ? "entry" : "entries"}` : "none yet" },
    { key: "closeout", label: "Close-out", progress: `${close.done} of ${close.total}` },
  ];
  const content = tab === "setup" ? <SetupTab ctx={ctx} drafts={drafts} setDrafts={setDrafts} /> : tab === "during" ? <DuringTab ctx={ctx} offset={offset} setOffset={setOffset} ghost={ghost} /> : <CloseoutTab ctx={ctx} />;
  return { tab, setTab, tabs, content, onHeld, follow: toggle };
}

function TabBar({ tabs, tab, setTab, touch }: { tabs: ReturnType<typeof useRecordTabs>["tabs"]; tab: TabKey; setTab: (key: TabKey) => void; touch: boolean }) {
  return (
    <div role="tablist" aria-label="Anaesthesia record" className={`flex gap-0.5 ${touch ? "w-full" : ""}`}>
      {tabs.map((item) => (
        <button key={item.key} style={{ fontSize: touch ? 13 : 12, lineHeight: 1.15 }} role="tab" aria-selected={tab === item.key} data-rec-tab={item.key} type="button" onClick={() => setTab(item.key)} className={`rounded-sm border px-3 text-[12px] font-bold ${touch ? "min-h-11 flex-1 text-[13px]" : "min-h-6"} ${tab === item.key ? "border-zinc-900 bg-zinc-900 text-white" : "border-zinc-400 bg-white text-zinc-900 hover:bg-zinc-100"}`}>
          {item.label} <span className={`${touch ? "block" : ""} font-mono text-[10px] font-semibold ${tab === item.key ? "text-zinc-300" : "text-zinc-500"}`} data-rec-progress={item.key}>{item.progress}</span>
        </button>
      ))}
    </div>
  );
}

export const DOCK_MIN = 20;
export const DOCK_MAX = 75;
export const DOCK_DEFAULT = 34;
export const clampPct = (value: number) => Math.min(DOCK_MAX, Math.max(DOCK_MIN, value));

/**
 * The entry dock at the bottom of the Handover surface (width 900 px or more). Its height is `pct` of the surface (20 to 75 %); the grip on its top edge moves it
 * (pointer: mouse, touch, pen; keyboard: arrow up and down move it 5 %; a double click or double tap brings it back to the default).
 * The tab row stays at the top of the dock; only the body scrolls.
 */
export function RecordDock({ ctx, heightPx, pct, onPct, surface }: { ctx: RecCtx; heightPx: number; pct: number; onPct: (value: number) => void; surface: { current: HTMLElement | null } }) {
  const root = useRef<HTMLElement | null>(null);
  const { tab, setTab, tabs, content, onHeld, follow } = useRecordTabs(ctx, root);
  const sign = signLine(ctx);
  const list = newestFirst(activeEntries(ctx.record));
  const dragging = useRef(false);
  const lastTap = useRef(0);
  const moved = useRef(false);
  const at = (clientY: number) => {
    const rect = surface.current?.getBoundingClientRect();
    if (rect && rect.height > 0) onPct(clampPct(((rect.bottom - clientY) / rect.height) * 100));
  };
  return (
    <aside ref={root} data-rec-dock aria-label="Anaesthesia record entry" style={{ height: heightPx }} className="absolute inset-x-0 bottom-0 z-40 flex min-h-0 flex-col border-t-2 border-zinc-900 bg-white text-zinc-900 shadow-[0_-4px_12px_rgba(0,0,0,0.18)]">
      <div
        role="separator" aria-orientation="horizontal" aria-label="Divider between the page and the record: drag, or use the arrow keys" aria-valuemin={DOCK_MIN} aria-valuemax={DOCK_MAX} aria-valuenow={Math.round(pct)}
        tabIndex={0} data-rec-grip title="Drag to move. Double click to reset."
        style={{ touchAction: "none" }}
        className="group flex h-2 shrink-0 cursor-row-resize items-center justify-center bg-zinc-200 outline-none hover:bg-zinc-300 focus-visible:bg-sky-200 [@media(pointer:coarse)]:h-4"
        onPointerDown={(event) => { dragging.current = true; moved.current = false; try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* not held */ } }}
        onPointerMove={(event) => { if (dragging.current) { moved.current = true; at(event.clientY); } }}
        onPointerUp={(event) => {
          dragging.current = false;
          try { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* not held */ }
          if (!moved.current) { const now = Date.now(); if (now - lastTap.current < 400) { onPct(DOCK_DEFAULT); lastTap.current = 0; } else lastTap.current = now; }
        }}
        onPointerCancel={() => { dragging.current = false; }}
        onDoubleClick={() => onPct(DOCK_DEFAULT)}
        onKeyDown={(event) => {
          if (event.key === "ArrowUp") { event.preventDefault(); onPct(clampPct(pct + 5)); }
          else if (event.key === "ArrowDown") { event.preventDefault(); onPct(clampPct(pct - 5)); }
          else if (event.key === "Home") { event.preventDefault(); onPct(DOCK_DEFAULT); }
        }}
      >
        <span className="h-[3px] w-14 rounded-full bg-zinc-500 group-hover:bg-zinc-700" />
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-zinc-200 bg-white px-2 py-1">
        <TabBar tabs={tabs} tab={tab} setTab={setTab} touch={false} />
        <KnobControl caseId={ctx.caseId} signedAt={ctx.record.signed?.at ?? null} touch={false} onHeld={onHeld} />
        {follow}
        {sign && <p data-rec-sign className={`text-[12px] font-semibold ${ctx.record.signed ? "text-emerald-800" : "text-zinc-700"}`}>{sign}</p>}
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(260px,24rem)] gap-3 overflow-hidden px-2 pb-1 pt-1.5">
        <div className="min-h-0 overflow-y-auto overflow-x-hidden pr-1" data-scroll data-rec-content>{content}</div>
        <div className="min-h-0 overflow-y-auto border-l border-zinc-200 pl-2" data-scroll data-rec-list>
          <p className="mb-0.5 font-mono text-[9px] font-bold uppercase tracking-[0.12em] text-zinc-500">This case, newest first</p>
          <EntryList ctx={ctx} list={list} onCancel={(id) => void ctx.api.post({ action: "void", id })} />
        </div>
      </div>
    </aside>
  );
}

/** The panel of the phone screen: the tabs at full width, then the tab. */
export function RecordPhonePanel({ ctx }: { ctx: RecCtx }) {
  const root = useRef<HTMLDivElement | null>(null);
  const { tab, setTab, tabs, content, onHeld, follow } = useRecordTabs(ctx, root);
  const sign = signLine(ctx);
  return (
    <div ref={root} className="flex min-w-0 flex-col gap-2" data-rec-phone-panel>
      <TabBar tabs={tabs} tab={tab} setTab={setTab} touch />
      <KnobControl caseId={ctx.caseId} signedAt={ctx.record.signed?.at ?? null} touch onHeld={onHeld} />
      {follow}
      {sign && <p data-rec-sign className={`text-[13px] font-semibold ${ctx.record.signed ? "text-emerald-800" : "text-zinc-700"}`}>{sign}</p>}
      <div className="min-w-0" data-rec-content>{content}</div>
      <div data-rec-last>
        <p className="mb-0.5 font-mono text-[9px] font-bold uppercase tracking-[0.12em] text-zinc-500">Last five entries</p>
        <EntryList ctx={ctx} list={newestFirst(activeEntries(ctx.record))} limit={5} onCancel={(id) => void ctx.api.post({ action: "void", id })} />
      </div>
    </div>
  );
}

export { Btn };
