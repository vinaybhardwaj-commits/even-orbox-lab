"use client";

import type { ReactNode } from "react";
import type { AnaesRecord } from "@/lib/anaes-record/model";
import type { RecordApi } from "./use-record";
import type { PacFill } from "@/lib/pac";
import type { HandoverFacts } from "@/lib/handover/facts";
import type { GivenView } from "@/lib/handover/given";
import type { TimeKey, TimeProposal, TotalKey, TotalProposal } from "@/lib/anaes-record/close";
import type { TechniqueView } from "@/lib/anaes-record/technique";

/** What the record panels need from the Handover surface. */
export type RecCtx = {
  caseId: string;
  t0: string;
  /** The cursor, case ms. */
  cursor: number;
  clock: (ms: number) => string;
  api: RecordApi;
  record: AnaesRecord;
  facts: HandoverFacts;
  given: GivenView;
  /** Monitors the capture holds: "ECG", "SpO₂" ... */
  detected: string[];
  etco2Detected: boolean;
  /** What the pack holds of the plan: technique words and an airway kind, else null. */
  planned: { techniques: string[]; airway: string | null } | null;
  /** The pre-anaesthesia facts of the pack for card 1. */
  before: Record<string, PacFill>;
  touch: boolean;
  domain: { from: number; to: number; left: number };
  /** The close-out proposals: the four times and the four totals as the page states them at the end of the case. */
  proposals: { times: Record<TimeKey, TimeProposal>; totals: Record<TotalKey, TotalProposal> };
  /** The pack's events of kind drugs/fluids and haemostasis/blood loss, for "Heard in the room". */
  heard: { id: string; t: number; kind: "drugs/fluids" | "haemostasis/blood loss"; text: string }[];
  /** The technique of the case and where it came from: the panels and the entries of the record follow it. */
  tech: TechniqueView;
};

export function Btn({ children, onClick, active = false, disabled = false, touch = false, tone = "plain", title, id, type = "button" }: { children: ReactNode; onClick?: () => void; active?: boolean; disabled?: boolean; touch?: boolean; tone?: "plain" | "go" | "warn" | "quiet"; title?: string; id?: string; type?: "button" | "submit" }) {
  const tones = {
    plain: active ? "border-zinc-900 bg-zinc-900 text-white" : "border-zinc-400 bg-white text-zinc-900 hover:bg-zinc-100",
    go: "border-emerald-700 bg-emerald-700 text-white hover:bg-emerald-800",
    warn: "border-rose-400 bg-white text-rose-800 hover:bg-rose-50",
    quiet: "border-transparent bg-transparent text-zinc-600 underline hover:text-zinc-900",
  };
  return (
    <button type={type} data-rec-btn={id} title={title} disabled={disabled} onClick={onClick} style={{ fontSize: touch ? 14 : 11, lineHeight: 1.15 }} className={`inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-sm border px-2 text-[12px] font-semibold leading-none disabled:cursor-not-allowed disabled:opacity-40 ${tones[tone]} ${touch ? "min-h-11 min-w-11 px-3 text-[14px]" : "min-h-6 text-[11px]"}`}>{children}</button>
  );
}

export const Label = ({ children }: { children: ReactNode }) => <span className="mr-1 shrink-0 font-mono text-[9px] font-bold uppercase tracking-[0.12em] text-zinc-500">{children}</span>;

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-1" data-rec-row={label}><span className="w-[4.5rem] shrink-0 font-mono text-[9px] font-bold uppercase tracking-[0.12em] text-zinc-500">{label}</span>{children}</div>;
}

export function Field({ label, children, wide = false }: { label: string; children: ReactNode; wide?: boolean }) {
  return <label className={`flex min-w-0 flex-col gap-0.5 text-[10px] font-semibold text-zinc-600 ${wide ? "col-span-2" : ""}`}>{label}{children}</label>;
}

/** The page sets `font: inherit` on buttons and fields outside the style layers, so a font size is given inline. */
export const fieldStyle = (touch: boolean) => ({ fontSize: touch ? 16 : 13, lineHeight: 1.2 });
/** A select shows its chosen option whole ("Not recorded", "mcg/kg/min", "nasal cannula"): it is never narrower than the longest of those. */
export const selectStyle = (touch: boolean) => ({ ...fieldStyle(touch), minWidth: touch ? 150 : 116 });
/** A text field shows its placeholder whole ("Not recorded", "Now or 14:30"). */
export const textStyle = (touch: boolean) => ({ ...fieldStyle(touch), minWidth: touch ? 140 : 100 });
export const inputClass = (touch: boolean) => `min-w-0 rounded-sm border border-zinc-400 bg-white px-1.5 text-[13px] font-medium text-zinc-900 ${touch ? "min-h-11" : "min-h-6"}`;

/** A one-line note under a form: the refusal or the saved line. */
export const Say = ({ children, tone = "plain", id }: { children: ReactNode; tone?: "plain" | "bad"; id?: string }) => <p data-rec-say={id} role={tone === "bad" ? "alert" : "status"} className={`text-[12px] font-semibold leading-snug ${tone === "bad" ? "text-rose-800" : "text-zinc-800"}`}>{children}</p>;

/** A real-world time (the signature) as the clock of this device, "15:57"; the case clock of the page does not apply to it. */
export function localClock(iso: string): string {
  const at = new Date(iso);
  return Number.isFinite(at.getTime()) ? `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}` : "";
}
