"use client";

import { useEffect, useState } from "react";
import { activeEntries, CARDS, type CardKey } from "@/lib/anaes-record/model";
import { Btn, type RecCtx } from "./ui";
import { DuringTab, EntryList } from "./during-tab";
import { SetupTab } from "./setup-tab";
import { CloseoutTab, closeoutProgress } from "./closeout-tab";

export type TabKey = "setup" | "during" | "closeout";

/** The line under the tabs: the signature, or "not signed" for a record that holds entries. */
export function signLine(ctx: Pick<RecCtx, "record" | "clock" | "t0">): string | null {
  const { record } = ctx;
  if (record.signed) {
    const at = new Date(record.signed.at);
    const clock = Number.isFinite(at.getTime()) ? at.toISOString().slice(11, 16) : "";
    return `Anaesthesia record signed by ${record.signed.name}${clock ? `, ${clock}` : ""}`;
  }
  return activeEntries(record).length > 0 || Object.keys(record.setup).length > 0 ? "Anaesthesia record, not signed" : null;
}

export function useRecordTabs(ctx: RecCtx) {
  const [tab, setTab] = useState<TabKey>("during");
  const [offset, setOffset] = useState(0);
  const [drafts, setDrafts] = useState<Partial<Record<CardKey, Record<string, unknown>>>>({});
  const confirmed = CARDS.filter((card) => ctx.record.setup[card]).length;
  const during = activeEntries(ctx.record).length;
  const close = closeoutProgress(ctx.record);
  const tabs: { key: TabKey; label: string; progress: string }[] = [
    { key: "setup", label: "Set-up", progress: `${confirmed} of ${CARDS.length}` },
    { key: "during", label: "During", progress: during ? `${during} ${during === 1 ? "entry" : "entries"}` : "none yet" },
    { key: "closeout", label: "Close-out", progress: `${close.done} of ${close.total}` },
  ];
  const content = tab === "setup" ? <SetupTab ctx={ctx} drafts={drafts} setDrafts={setDrafts} /> : tab === "during" ? <DuringTab ctx={ctx} offset={offset} setOffset={setOffset} /> : <CloseoutTab ctx={ctx} />;
  return { tab, setTab, tabs, content };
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

/** The entry dock, fixed to the bottom of the Handover surface (width 900 px or more): at most 30 % of the height, with the three tabs. */
export function RecordDock({ ctx, onHeight }: { ctx: RecCtx; onHeight: (px: number) => void }) {
  const { tab, setTab, tabs, content } = useRecordTabs(ctx);
  const [node, setNode] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!node) return;
    const watch = new ResizeObserver(() => onHeight(node.offsetHeight));
    watch.observe(node);
    onHeight(node.offsetHeight);
    return () => { watch.disconnect(); onHeight(0); };
  }, [node, onHeight]);
  const sign = signLine(ctx);
  const list = [...activeEntries(ctx.record)].reverse();
  return (
    <aside ref={setNode} data-rec-dock aria-label="Anaesthesia record entry" className="fixed inset-x-0 bottom-0 z-40 flex max-h-[30dvh] min-h-[120px] flex-col border-t-2 border-zinc-900 bg-white text-zinc-900 shadow-[0_-4px_12px_rgba(0,0,0,0.18)]">
      <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-zinc-200 px-2 py-1">
        <TabBar tabs={tabs} tab={tab} setTab={setTab} touch={false} />
        {sign && <p data-rec-sign className={`text-[12px] font-semibold ${ctx.record.signed ? "text-emerald-800" : "text-zinc-700"}`}>{sign}</p>}
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(260px,24rem)] gap-3 overflow-hidden px-2 py-1">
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
  const { tab, setTab, tabs, content } = useRecordTabs(ctx);
  const sign = signLine(ctx);
  return (
    <div className="flex min-w-0 flex-col gap-2" data-rec-phone-panel>
      <TabBar tabs={tabs} tab={tab} setTab={setTab} touch />
      {sign && <p data-rec-sign className={`text-[13px] font-semibold ${ctx.record.signed ? "text-emerald-800" : "text-zinc-700"}`}>{sign}</p>}
      <div className="min-w-0" data-rec-content>{content}</div>
      <div data-rec-last>
        <p className="mb-0.5 font-mono text-[9px] font-bold uppercase tracking-[0.12em] text-zinc-500">Last five entries</p>
        <EntryList ctx={ctx} list={[...activeEntries(ctx.record)].reverse()} limit={5} onCancel={(id) => void ctx.api.post({ action: "void", id })} />
      </div>
    </div>
  );
}

export { Btn };
