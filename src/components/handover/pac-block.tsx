"use client";

import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Pac, PacId } from "@/lib/pac";
import type { AnaesRecord } from "@/lib/anaes-record/model";
import { sameValue } from "./record/setup-tab";

/**
 * The PAC block: what the pre-anaesthesia check holds, for the whole life of the case. A field the PAC lacks says "Not in the PAC".
 * A value the anaesthetist changed on the Set-up card shows the new value with "Today" and the PAC value beside it ("PAC: 70 kg").
 */

type Row = { id: PacId | "mallampati"; label: string; always: boolean };

/** In the order the spec gives; rows with `always` show "Not in the PAC" when empty, the others only when held. */
const ROWS: Row[] = [
  { id: "asa", label: "ASA", always: true },
  { id: "airway", label: "Airway", always: true },
  { id: "weight", label: "Weight", always: true },
  { id: "height", label: "Height", always: true },
  { id: "baseline", label: "Baseline", always: true },
  { id: "fasting", label: "Fasting", always: true },
  { id: "allergies", label: "Allergies", always: true },
  { id: "comorbidities", label: "Comorbidities", always: true },
  { id: "medications", label: "Medication", always: true },
  { id: "investigations", label: "Investigations", always: true },
  { id: "plan", label: "Plan", always: true },
  { id: "premedication", label: "Premedication", always: false },
  { id: "remarks", label: "Remarks", always: true },
  { id: "diagnosis", label: "Diagnosis", always: false },
  { id: "planned_operation", label: "Planned operation", always: false },
  { id: "history", label: "History", always: false },
  { id: "examination", label: "Examination", always: false },
];

/** The field of the Before card (anaesthesia record) that replaces each PAC row, and how the PAC value is written for comparing. */
const TODAY: Partial<Record<PacId, { key: string; unit: string; pac: (pac: Pac) => string | null }>> = {
  asa: { key: "asa", unit: "", pac: (pac) => (pac.asa !== null ? String(pac.asa) : null) },
  weight: { key: "weight", unit: " kg", pac: (pac) => (pac.weightKg !== null ? String(pac.weightKg) : null) },
  fasting: { key: "npo", unit: "", pac: (pac) => pac.facts.fasting ?? null },
  allergies: { key: "allergy", unit: "", pac: (pac) => (pac.facts.allergies.length ? pac.facts.allergies.join(", ") : null) },
  premedication: { key: "premed", unit: "", pac: (pac) => pac.facts.premedication ?? null },
};

const clockOf = (iso: string) => {
  const at = new Date(iso);
  return Number.isFinite(at.getTime()) ? `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}` : "";
};

/** What the record changed today, by row id: the new words, the PAC words, who and when. */
function changesOf(pac: Pac, record: AnaesRecord | null): Partial<Record<PacId | "mallampati", { now: string; was: string | null; by: string; at: string }>> {
  const card = record?.setup.before;
  const out: Partial<Record<PacId | "mallampati", { now: string; was: string | null; by: string; at: string }>> = {};
  if (!card) return out;
  const at = clockOf(card.confirmed_at);
  for (const [id, def] of Object.entries(TODAY) as [PacId, NonNullable<(typeof TODAY)[PacId]>][]) {
    const raw = card.data[def.key];
    const value = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : "";
    if (!value) continue;
    const held = def.pac(pac);
    if (held !== null && sameValue(value, held)) continue;
    out[id] = { now: `${value}${def.unit}`, was: held !== null ? `${held}${def.unit}` : null, by: card.by, at };
  }
  const grade = card.data.mallampati;
  if (typeof grade === "string" && grade.trim() && !sameValue(grade, pac.mallampati)) out.mallampati = { now: `Mallampati ${grade.trim()}`, was: pac.mallampati ? `Mallampati ${pac.mallampati}` : null, by: card.by, at };
  return out;
}

function Value({ id, label, pac, change, extra }: { id: string; label: string; pac: string | null; change?: { now: string; was: string | null; by: string; at: string }; extra?: { now: string; was: string | null; by: string; at: string } }) {
  const shown = (c: NonNullable<typeof change>) => (
    <span data-pac-today title={`Entered ${c.at ? `at ${c.at} ` : ""}by ${c.by}`.trim()}>
      <span className="font-medium text-zinc-900">{c.now}</span> <span className="text-[10px] font-semibold uppercase tracking-wide text-sky-800">Today</span>
      {c.was !== null && <span data-pac-was className="ml-1 text-zinc-500">PAC: {c.was}</span>}
    </span>
  );
  return (
    <p data-item data-row={id} data-pac-row={id} className="flex gap-1.5 break-inside-avoid py-px">
      <span className="w-28 shrink-0 text-zinc-500">{label}</span>
      <span className="min-w-0 flex-1 break-words">
        {change ? shown(change) : pac !== null ? <span className="font-medium text-zinc-900">{pac}</span> : extra ? null : <span data-pac-empty className="font-normal text-zinc-400">Not in the PAC</span>}
        {extra && <>{change || pac !== null ? <br /> : null}{shown(extra)}</>}
      </span>
    </p>
  );
}

/** The rows of the block, in order. */
function Rows({ pac, record, caseMedications }: { pac: Pac; record: AnaesRecord | null; caseMedications: string[] }) {
  const changes = changesOf(pac, record);
  return (
    <>
      {ROWS.map((row) => {
        const item = row.id === "mallampati" ? null : pac.items[row.id];
        const change = row.id === "mallampati" ? undefined : changes[row.id];
        const extra = row.id === "airway" ? changes.mallampati : undefined;
        if (!row.always && !item && !change) return null;
        // The pack's own case medication stays the Medication row; the PAC's current medication is a row of its own beside it.
        if (row.id === "medications" && caseMedications.length) return (
          <Fragment key={row.id}>
            <Value id="Medication" label="Medication" pac={caseMedications.join(", ")} />
            <Value id="pac-medication" label="PAC medication" pac={item ? item.text : null} />
          </Fragment>
        );
        return <Value key={row.id} id={row.id === "plan" ? "plan" : row.id === "history" ? "history" : row.label} label={row.label} pac={item ? item.text : null} change={change} extra={extra} />;
      })}
    </>
  );
}

/** The narrowest a column of the block is drawn, px, and the most columns it flows into. */
const COL_W = 215;
const MAX_COLS = 6;

/**
 * The desktop block, in the zone that holds the patient's facts before surgery. With `maxH` (the page flowing sideways under a divider) the block gets as many columns as it needs to fit
 * the height left, never a vertical scroll: it measures its own height for two columns, then three, and so on. Without `maxH` it is two columns of the stacked page.
 */
export function PacBlock({ pac, record, caseMedications = [], maxH }: { pac: Pac; record: AnaesRecord | null; caseMedications?: string[]; maxH?: number }) {
  const section = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = section.current;
    const el = body.current;
    if (!box || !el) return;
    if (!maxH) { box.style.width = ""; el.style.columnCount = ""; el.style.columnGap = ""; return; }
    const head = box.clientHeight - el.clientHeight;
    let n = 2;
    for (; n <= MAX_COLS; n++) {
      box.style.width = `${n * COL_W + 24}px`;
      el.style.columnCount = String(n);
      el.style.columnGap = "16px";
      if (el.scrollHeight + head <= maxH) break;
    }
  }, [maxH, pac, record, caseMedications]);
  return (
    <section ref={section} data-zone="Z2" data-pac-block className={`${maxH ? "" : "col-span-7"} min-w-0 border border-zinc-300 bg-white px-3 py-1.5`}>
      <h2 className="mb-1 flex items-baseline justify-between gap-2 font-mono text-[9px] font-bold uppercase tracking-[0.14em] text-zinc-500"><span>Before surgery, from the PAC</span><span data-pac-date className="font-normal normal-case tracking-normal">{pac.source}</span></h2>
      <div className="text-[12px] leading-snug">
        <div ref={body} data-z2 className="columns-2 gap-x-6"><Rows pac={pac} record={record} caseMedications={caseMedications} /></div>
      </div>
    </section>
  );
}

/** The phone screen: one collapsible section, closed, with ASA, allergy and airway on its header line. */
export function PacPhone({ pac, record, caseMedications = [] }: { pac: Pac; record: AnaesRecord | null; caseMedications?: string[] }): ReactNode {
  const [open, setOpen] = useState(false);
  const changes = changesOf(pac, record);
  const asa = changes.asa?.now ?? (pac.asa !== null ? String(pac.asa) : null);
  const allergy = changes.allergies?.now ?? (pac.items.allergies?.text ?? null);
  const airway = pac.items.airway?.text ?? null;
  const head = [asa ? `ASA ${asa}` : "ASA not in the PAC", allergy ? `Allergy: ${allergy}` : "Allergy not in the PAC", airway ? `Airway: ${airway}` : "Airway not in the PAC"];
  return (
    <section data-pac-phone data-zone="Z2" className="min-w-0 border border-zinc-300 bg-white">
      <button type="button" data-pac-toggle aria-expanded={open} onClick={() => setOpen((value) => !value)} style={{ fontSize: 13 }} className="flex min-h-11 w-full min-w-0 items-start gap-2 px-2 py-1.5 text-left">
        <span className="min-w-0 flex-1">
          <span className="block font-mono text-[9px] font-bold uppercase tracking-[0.12em] text-zinc-500">PAC{pac.dateWords ? `, ${pac.dateWords}` : ""}</span>
          <span data-pac-head className="block break-words text-[13px] font-semibold leading-snug text-zinc-900">{head.join(" · ")}</span>
        </span>
        <span aria-hidden className="shrink-0 text-[14px] text-zinc-600">{open ? "▾" : "▸"}</span>
      </button>
      {open && <div data-pac-body className="border-t border-zinc-200 px-2 py-1 text-[13px] leading-snug"><Rows pac={pac} record={record} caseMedications={caseMedications} /></div>}
    </section>
  );
}
