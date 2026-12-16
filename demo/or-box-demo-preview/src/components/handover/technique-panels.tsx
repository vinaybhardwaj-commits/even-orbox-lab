"use client";

import type { ReactNode } from "react";
import { activeEntries, type AnaesRecord } from "@/lib/anaes-record/model";
import { lastEntry, type BlockRow, type TechniqueView } from "@/lib/anaes-record/technique";
import type { Monitor, OldMonitor } from "@/lib/handover/timeline";

// The panels a technique other than general draws in the state row: "Breathing and oxygen" in place of the airway and ventilator panel (no machine ventilated the patient),
// and "Block" (neuraxial block or nerve block). Same dark column as the others; a column with nothing to show is not drawn.

const Head = ({ children }: { children: ReactNode }) => <h2 className="mb-1 shrink-0 font-mono text-[9px] font-bold uppercase tracking-[0.14em] text-zinc-500">{children}</h2>;

const OXYGEN_DEVICES = ["face mask", "nasal cannula", "simple oxygen mask", "non-rebreather mask"];
const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const textOf = (value: unknown) => (typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "");
const ago = (ageMs: number) => `${Math.max(1, Math.round(ageMs / 60000))} min ago`;

/** What the panel says about the oxygen, from the airway card (device and flow) or the last "oxygen by mask" entry up to the cursor. */
export function oxygenWords(record: AnaesRecord | null, t0: string, cursor: number, clock: (ms: number) => string): string | null {
  const data = record?.setup.airway?.data;
  const type = textOf(data?.type);
  if (data && OXYGEN_DEVICES.includes(type)) return `${cap(type)}${textOf(data.flow) ? `, ${textOf(data.flow)} L/min` : ""}`;
  const entry = lastEntry(record, t0, cursor, "oxygen_by_mask");
  if (entry) return `By mask since ${clock(Date.parse(entry.t) - Date.parse(t0))}`;
  if (type === "none") return "Room air";
  return null;
}

type RowProps = { id: string; label: string; value: string; sub?: string | null; strong?: boolean };
const PanelRow = ({ id, label, value, sub, strong = false }: RowProps) => (
  <div data-row={id} className="border-b border-zinc-800/70 py-0.5">
    <p className="flex items-baseline justify-between gap-2"><span className="shrink-0 text-zinc-400">{label}</span><span className={`min-w-0 break-words text-right ${strong ? "font-mono text-[15px] font-bold text-zinc-50" : "font-semibold text-zinc-100"}`}>{value}</span></p>
    {sub && <p className="break-words text-right text-[10px] text-zinc-400">{sub}</p>}
  </div>
);

/** Column B for a case no machine ventilated: spontaneous breathing, the oxygen, SpO₂ and the respiratory rate where the monitor has them. */
export function BreathingColumn({ tech, record, monitor, old, t0, cursor, clock, airwayBefore, recordLine, maxH = 322 }: { tech: TechniqueView; record: AnaesRecord; monitor: Monitor; old: OldMonitor; t0: string; cursor: number; clock: (ms: number) => string; airwayBefore: string | null; recordLine: string | null; maxH?: number }) {
  const card = record.setup.airway?.data;
  const vent = textOf(card?.vent);
  const spontaneousEntry = activeEntries(record).some((entry) => entry.entry === "spontaneous_breathing" && Date.parse(entry.t) - Date.parse(t0) <= cursor);
  const why = tech.unnamed ? "No ventilation recorded" : tech.standbyWhole ? "Anaesthesia machine in Standby" : "No ventilator values in the capture";
  const oxygen = oxygenWords(record, t0, cursor, clock);
  const reading = (fresh: number | null, aged: OldMonitor["spo2"], unit: string): { value: string; sub: string | null } | null => (fresh !== null ? { value: `${fresh}${unit}`, sub: null } : aged ? { value: `${aged.text}${unit}`, sub: ago(aged.ageMs) } : null);
  const spo2 = reading(monitor.spo2, old.spo2, " %");
  const rr = reading(monitor.rr, old.rr, " /min");
  return (
    <section data-zone="airway" data-z3 data-breathing className="flex min-h-0 min-w-0 flex-col border border-zinc-700 bg-[#0c0f10] px-2 py-1.5 text-zinc-200" style={{ maxHeight: maxH }}>
      <Head>Breathing and oxygen</Head>
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden pr-1 text-[11px] leading-snug" data-scroll>
        <PanelRow id="breathing" label="Breathing" value={vent === "controlled" && !spontaneousEntry ? "Controlled (Set-up)" : "Spontaneous"} sub={why} />
        <PanelRow id="oxygen" label="Oxygen" value={oxygen ?? "Not recorded"} />
        {spo2 && <PanelRow id="spo2" label="SpO₂" value={spo2.value} sub={spo2.sub} strong />}
        {rr && <PanelRow id="rr" label="Respiratory rate" value={rr.value} sub={rr.sub} strong />}
        {airwayBefore && <p data-row="airway" className="mt-1 leading-snug"><span className="text-zinc-500">Airway before surgery </span><span className="font-medium text-zinc-100">{airwayBefore}</span></p>}
        {recordLine && <p data-row="airway-record" className="mt-1 break-words font-semibold leading-snug text-sky-200">{recordLine}</p>}
      </div>
    </section>
  );
}

/** The Block panel: technique, level, injection, the last block height and Bromage score (or the block check of a nerve block), and the block at handover. */
export function BlockColumn({ rows, maxH = 322 }: { rows: BlockRow[]; maxH?: number }) {
  return (
    <section data-zone="block" className="flex min-h-0 min-w-0 flex-col border border-zinc-700 bg-[#0c0f10] px-2 py-1.5 text-zinc-200" style={{ maxHeight: maxH }}>
      <Head>Block</Head>
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden pr-1 text-[11px] leading-snug" data-scroll>
        {rows.map((row) => <PanelRow key={row.id} id={row.id} label={row.label} value={row.value} strong={row.id === "height" || row.id === "bromage"} />)}
      </div>
    </section>
  );
}

/** The same two panels on the phone screen (light page). */
export function BlockPhone({ rows }: { rows: BlockRow[] }) {
  if (!rows.length) return null;
  return (
    <section data-rec-block className="border border-zinc-300 bg-white px-2 py-1 text-[12px]">
      <p className="mb-0.5 font-mono text-[9px] font-bold uppercase tracking-[0.12em] text-zinc-500">Block</p>
      {rows.map((row) => <p key={row.id} data-row={row.id} className="flex justify-between gap-2 border-b border-zinc-100 py-0.5"><span className="shrink-0 text-zinc-600">{row.label}</span><span className="min-w-0 break-words text-right font-semibold">{row.value}</span></p>)}
    </section>
  );
}
