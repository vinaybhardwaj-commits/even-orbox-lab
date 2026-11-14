"use client";

import { ruleSummary } from "@/lib/handover/rule-summary";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { CasePack, PhysioSample } from "@/lib/case-types";
import type { SavedNote } from "@/lib/risk";
import { roomClock } from "@/lib/milestones";
import { tracePath } from "@/lib/physio";
import { handoverFacts, LOWEST_HR, LOWEST_MAP, type HandoverFacts } from "@/lib/handover/facts";
import type { LiveExtras } from "@/lib/handover/feed";
import { isSummaryText } from "@/lib/summary-rules";

/**
 * Handover surface, zones Z1 to Z8, one screen at 1180 x 820 with no scrolling.
 * `now` is a time on the case clock (ms from manifest.clock.t0). Every zone shows the state as of `now` and nothing later.
 * Optional: `extras` (what the live board adds), `showDraft` (show entries of triggers.ts that V has not ratified; the /dev route only),
 * `controls` (the stops of "now", drawn in the first zone). The surface fills its parent: the parent gives the height.
 */
export function HandoverSurface({ pack, now, onSeek, extras = null, showDraft = false, controls }: { pack: CasePack; now: number; onSeek: (ms: number) => void; extras?: LiveExtras | null; showDraft?: boolean; controls?: ReactNode }) {
  const [saved, setSaved] = useState<{ forCase: string; note: SavedNote } | null>(null);
  const [cvp, setCvp] = useState<{ forCase: string; at: number | null } | null>(null);
  const caseId = pack.manifest.case_id;
  const real = pack.manifest.flag === "real";
  useEffect(() => {
    if (!real) return;
    let active = true;
    const read = async (url: string) => {
      const response = await fetch(url).catch(() => null);
      if (!response) return null;
      const body = await response.text(); // always read: an unread body keeps the page from going idle
      if (!response.ok) return null;
      try { return JSON.parse(body); } catch { return null; }
    };
    read(`/api/note-agent?sessionId=risk-block&caseId=${encodeURIComponent(caseId)}`).then((body: { saved?: boolean; state?: { lines?: { slot: string; text: string; value?: string; source?: string }[]; picks?: Record<string, number> } } | null) => {
      if (active) setSaved({ forCase: caseId, note: body?.saved && body.state?.lines ? { lines: body.state.lines, picks: body.state.picks } : null });
    });
    read(`/api/cases/${encodeURIComponent(caseId)}/waves/index`).then((body: { channels?: { id: string; t0_rel_ms?: number }[] } | null) => {
      const channel = body?.channels?.find((item) => item.id === "cvp");
      if (active) setCvp({ forCase: caseId, at: channel ? (typeof channel.t0_rel_ms === "number" ? channel.t0_rel_ms : 0) : null });
    });
    return () => { active = false; };
  }, [caseId, real]);
  const savedNote = saved?.forCase === caseId ? saved.note : null;
  const cvpAt = cvp?.forCase === caseId ? cvp.at : null;
  const hasCvp = cvpAt !== null;
  const facts = useMemo(() => handoverFacts(pack, now, { saved: savedNote, cvp: hasCvp, cvpAt, extras, draft: showDraft }), [pack, now, savedNote, hasCvp, cvpAt, extras, showDraft]);
  const clock = (t: number) => roomClock(pack, t) ?? `${Math.floor(t / 60000)} min`;
  const closed = facts.z1.discharge !== null;
  const [lines, setLines] = useState<string[]>([]);
  const [draftLine, setDraftLine] = useState("");

  const after = facts.course.length > 0;
  return (
    <div data-handover data-case={caseId} data-now={Math.round(now)} className="box-border flex h-full min-h-0 w-full min-w-[1180px] flex-col gap-1.5 overflow-hidden bg-zinc-100 p-2 text-zinc-900">
      <Z1 facts={facts} controls={controls} />
      <Summary facts={facts} clock={clock} />
      {after && facts.z3 && <Z3Strip facts={facts} />}
      <div className="grid min-h-0 flex-1 grid-cols-12 grid-rows-[minmax(0,1.9fr)_minmax(0,1fr)_minmax(0,1.5fr)] gap-1.5">
        <Zone id="Z2" title="Before surgery, from the PAC" span="col-span-5"><Z2 facts={facts} /></Zone>
        {after ? <CourseZone facts={facts} onSeek={onSeek} /> : <Zone id="Z3" title="Airway and ventilation" span="col-span-7"><Z3 facts={facts} clock={clock} onSeek={onSeek} /></Zone>}
        <Zone id="Z4" title="Circulation" span="col-span-8"><Z4 facts={facts} clock={clock} onSeek={onSeek} /></Zone>
        <Zone id="Z5" title="Given and lost" span="col-span-4"><Z5 facts={facts} clock={clock} /></Zone>
        <Zone id="Z6" title="Events" span="col-span-3"><Z6 facts={facts} clock={clock} onSeek={onSeek} /></Zone>
        <Zone id="Z7" title="Watch for" span="col-span-4"><Z7 facts={facts} clock={clock} /></Zone>
        <Zone id="Z8" title="Plan and open items" span="col-span-5">
          <Z8 facts={facts} lines={lines} />
          {!closed && (
            <form data-item className="mt-1 flex gap-1" onSubmit={(event) => { event.preventDefault(); const value = draftLine.trim(); if (value) { setLines((held) => [...held, value]); setDraftLine(""); } }}>
              <input value={draftLine} onChange={(event) => setDraftLine(event.target.value)} aria-label="Add a line" className="min-w-0 flex-1 border border-zinc-300 px-1.5 py-0.5 text-[11px]" />
              <button type="submit" className="border border-zinc-400 px-2 text-[11px]">Add</button>
            </form>
          )}
        </Zone>
      </div>
    </div>
  );
}

/** How many items of a scrolling box are out of sight below its edge. Items carry data-item. */
function useMore(ref: RefObject<HTMLElement | null>): number {
  const [more, setMore] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      const edge = element.getBoundingClientRect().bottom;
      const hidden = [...element.querySelectorAll("[data-item]")].filter((item) => item.getBoundingClientRect().bottom > edge + 1).length;
      setMore((held) => (held === hidden ? held : hidden));
    };
    measure();
    element.addEventListener("scroll", measure, { passive: true });
    const watch = new ResizeObserver(measure);
    watch.observe(element);
    return () => { element.removeEventListener("scroll", measure); watch.disconnect(); };
  });
  return more;
}

/** A zone: its text wraps; what does not fit scrolls inside the zone and the title states how many items are out of sight. */
function Zone({ id, title, span, children }: { id: string; title: string; span: string; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null);
  const more = useMore(body);
  return (
    <section data-zone={id} className={`${span} flex min-h-0 flex-col overflow-hidden border border-zinc-300 bg-white px-2 py-1.5`}>
      <h2 className="mb-1 flex shrink-0 items-baseline justify-between font-mono text-[9px] font-bold uppercase tracking-[0.14em] text-zinc-500"><span>{title}</span>{more > 0 && <span data-more={more} className="normal-case tracking-normal text-zinc-700">{more} more</span>}</h2>
      <div ref={body} data-scroll className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden pr-1 text-[11px] leading-snug">{children}</div>
    </section>
  );
}

const Row = ({ label, children, id }: { label: string; children: ReactNode; id?: string }) => (
  <p data-item data-row={id ?? label} className="flex gap-1.5"><span className="w-28 shrink-0 text-zinc-500">{label}</span><span className="min-w-0 flex-1 break-words font-medium text-zinc-900">{children}</span></p>
);

/** A row whose text wraps: the whole text. */
const WrapRow = ({ label, children, id }: { label: string; children: ReactNode; id?: string }) => (
  <p data-item data-row={id ?? label} className="flex gap-1.5"><span className="w-28 shrink-0 text-zinc-500">{label}</span><span className="min-w-0 flex-1 break-words font-medium text-zinc-900">{children}</span></p>
);

// ---- Z1 ------------------------------------------------------------------------------------------------------------

function Z1({ facts, controls }: { facts: HandoverFacts; controls?: ReactNode }) {
  const { z1 } = facts;
  const who = [z1.patient, z1.age !== null && !/\d/.test(z1.patient ?? "") ? `${z1.age} years` : null, z1.sex && !new RegExp(`\\b${z1.sex}\\b`, "i").test(z1.patient ?? "") ? z1.sex : null].filter(Boolean).join(", ");
  return (
    <section data-zone="Z1" className="shrink-0 border border-zinc-300 bg-white px-3 py-1.5">
      <div className="flex items-baseline justify-between gap-4">
        <div className="min-w-0">
          <h1 className="break-words text-sm font-semibold leading-tight">{z1.operation}</h1>
          <p className="mt-0.5 break-words text-[11px] text-zinc-700" data-z1="patient">{who}</p>
        </div>
        {controls}
        <div className="shrink-0 text-right text-[11px]">
          <p className="font-semibold" data-z1="stage">{z1.stage}</p>
          <p className="text-zinc-700">{z1.nowAt && <span className="font-mono" data-z1="now-at">{z1.nowAt}</span>}{z1.minutes !== null && <>{z1.nowAt ? ", " : ""}<span data-z1="minutes">{z1.minutes} min on the table</span></>}</p>
          {z1.where && <p className="text-zinc-700" data-z1="where">Now in {z1.where}</p>}
        </div>
      </div>
      {z1.discharge && <p data-z1="discharge" className="mt-0.5 text-[11px] font-semibold">The patient was discharged at {z1.discharge}. This note is closed.</p>}
    </section>
  );
}

// ---- Role summary under Z1 -----------------------------------------------------------------------------------------

/** Every time of the facts as clock text ("19:22"): a field `t` (case ms) becomes `at`. The model never sees milliseconds. */
function withClock<T>(value: T, clock: (t: number) => string): T {
  if (Array.isArray(value)) return value.map((item) => withClock(item, clock)) as T;
  if (value && typeof value === "object") {
    // A zero or an empty value is no fact the zones show: it is left out, so the model never writes "0 minutes".
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).flatMap(([key, item]) => (item === 0 || item === null || item === undefined ? [] : key === "t" && typeof item === "number" ? [["at", clock(item)]] : [[key, withClock(item, clock)]]))) as T;
  }
  return value;
}

/** The facts the model reads: no name, no series, no text written in the record, times as clock text. */
function modelFacts(facts: HandoverFacts, clock: (t: number) => string) {
  return withClock(modelFactsRaw(facts), clock);
}

function modelFactsRaw(facts: HandoverFacts) {
  const { z1, z2, z3, z4, z5, z7, z8 } = facts;
  if (facts.course.length > 0) {
    // After theatre: where the patient is, what the record says since, then blood loss, red cells given and the lowest MAP. No ventilator values.
    const latest = facts.course[0];
    return {
      stage: z1.stage, now_at: z1.nowAt, operation: z1.operation, age_years: z1.age, sex: z1.sex,
      order_of_sentences: ["where the patient is now and since when", "the latest note since theatre, in one sentence", "blood loss, red cells given, lowest MAP"],
      where_now: z1.where, where_since: z1.whereSince,
      latest_record_entry: { at: latest.at, kind: latest.kind, text: latest.text.slice(0, 400) },
      blood_loss: z5.bloodLoss, red_cells_given: z5.blood, lowest_map_5_minute_median: z4?.lowestMap ?? null,
    };
  }
  return {
    stage: z1.stage, now_at: z1.nowAt, operation: z1.operation, age_years: z1.age, sex: z1.sex, minutes_on_table: z1.minutes, now_in: z1.where,
    before_surgery: { asa: z2.asa, baseline: z2.baseline },
    ventilation: z3?.off ? { off_the_ventilator_since: z3.off.sinceClock, last_machine_ventilation_at: z3.off.lastClock, last_values: z3.off.tiles } : z3?.tiles, ventilation_changes: z3?.marks.slice(-6),
    circulation: z4 && { lowest_map_5_minute_median: z4.lowestMap, lowest_heart_rate_5_minute_median: z4.lowestHr, minutes_map_under_65: z4.minutesUnder65, lines: z4.lines },
    given_and_lost: { drugs: z5.drugs, fluids: z5.fluids, red_cells_given: z5.blood, blood_loss: z5.bloodLoss, urine: z5.urine, labs: z5.labs },
    watch: { parts: z7.parts, scores: z7.scores, lines: z7.lines.map((item) => item.line) }, plan: { destination: z8.destination },
  };
}

function Summary({ facts, clock }: { facts: HandoverFacts; clock: (t: number) => string }) {
  const [reader, setReader] = useState<"anaesthetist" | "intensivist">("anaesthetist");
  const [got, setGot] = useState<{ key: string; sentences: string[] } | null>(null);
  const payload = useMemo(() => modelFacts(facts, clock), [facts]); // eslint-disable-line react-hooks/exhaustive-deps
  const hold = JSON.stringify(payload);
  // Held by the facts themselves: a summary is shown only for the facts the zones show now.
  const key = `${facts.caseId}.${reader}.${hold}`;
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/handover/summary", { method: "POST", signal: controller.signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ caseId: facts.caseId, reader, facts: JSON.parse(hold) }) })
      .then((response) => (response.ok ? response.json() : response.arrayBuffer().then(() => null)))
      .then((body: { sentences?: string[] } | null) => setGot({ key, sentences: body?.sentences ?? [] }))
      .catch(() => undefined);
    return () => controller.abort();
  }, [key, hold, facts.caseId, reader]);
  const held = got?.key === key ? got.sentences : [];
  // Words only: one to six sentences. Never a code, null or an empty answer.
  // With no model text the same row is built by rule from the zone facts, in the same order.
  const byRule = useMemo(() => ruleSummary(facts, clock), [facts]); // eslint-disable-line react-hooks/exhaustive-deps
  const sentences = isSummaryText(held) ? held : got?.key === key && isSummaryText(byRule) ? byRule : [];
  if (!sentences.length) return null;
  return (
    <section data-zone="summary" className="shrink-0 border border-zinc-300 bg-white px-3 py-1 text-[11px] leading-snug">
      <p data-summary>{sentences.join(" ")}</p>
      <p className="mt-0.5 flex gap-3 text-zinc-500">
        {(["anaesthetist", "intensivist"] as const).map((item) => (
          <button key={item} type="button" onClick={() => setReader(item)} className={item === reader ? "font-semibold text-zinc-900 underline" : "hover:underline"}>For the {item}</button>
        ))}
      </p>
    </section>
  );
}

// ---- Z2 ------------------------------------------------------------------------------------------------------------

function Z2({ facts }: { facts: HandoverFacts }) {
  const { z2 } = facts;
  return (
    <div data-z2>
      {z2.asa && <WrapRow label="ASA">{z2.asa.replace(/^ASA\s*/i, "")}</WrapRow>}
      {z2.diagnosis && <WrapRow label="Diagnosis">{z2.diagnosis}</WrapRow>}
      {z2.plannedOperation && <WrapRow label="Planned operation">{z2.plannedOperation}</WrapRow>}
      {z2.history && <WrapRow label="History" id="history">{z2.history}</WrapRow>}
      {z2.plan && <WrapRow label="Plan">{z2.plan}</WrapRow>}
      {z2.comorbidities.length > 0 && <WrapRow label="Comorbidities">{z2.comorbidities.join(", ")}</WrapRow>}
      {z2.medications.length > 0 && <WrapRow label="Medication">{z2.medications.join(", ")}</WrapRow>}
      {z2.allergies.length > 0 && <WrapRow label="Allergies">{z2.allergies.join(", ")}</WrapRow>}
      {z2.airway && <WrapRow label="Airway">{z2.airway}</WrapRow>}
      {z2.baseline && <WrapRow label="Baseline">{z2.baseline}</WrapRow>}
      {z2.fasting && <WrapRow label="Fasting">{z2.fasting}</WrapRow>}
    </div>
  );
}

// ---- Z3 ------------------------------------------------------------------------------------------------------------

const MODE_BG: Record<string, string> = { Manual: "bg-amber-200", VCV: "bg-emerald-200", "SIMV+PS": "bg-sky-200", Standby: "bg-zinc-200" };
/** A mode name is written in its block only when the block is wide enough for it (about 6 px a letter in a 640 px line). */
const LINE_PX = 640;

function Z3({ facts, clock, onSeek }: { facts: HandoverFacts; clock: (t: number) => string; onSeek: (ms: number) => void }) {
  const { z3 } = facts;
  if (!z3) return null;
  const span = Math.max(1, z3.to - z3.from);
  const pct = (t: number) => `${Math.min(100, Math.max(0, ((t - z3.from) / span) * 100))}%`;
  return (
    <div data-z3>
      {z3.off ? <OffLine off={z3.off} /> : (
        <div className="flex flex-wrap gap-x-4 gap-y-0.5">
          {z3.tiles.map((tile) => <p key={tile.label} data-item data-tile={tile.label}><span className="text-zinc-500">{tile.label}</span> <span className="font-semibold">{tile.value}</span></p>)}
        </div>
      )}
      <div className="relative mt-1.5 h-5 overflow-hidden border border-zinc-300 bg-zinc-50" data-vent-line>
        {z3.runs.filter((run) => run.t_end > z3.from).map((run) => {
          const width = Math.max(0, ((Math.min(run.t_end, z3.to) - Math.max(run.t_start, z3.from)) / span) * 100);
          const named = (width / 100) * LINE_PX >= run.mode.length * 6 + 8;
          return (
            <span key={`${run.mode}-${run.t_start}`} title={run.mode} className={`absolute inset-y-0 overflow-hidden whitespace-nowrap text-[9px] leading-[18px] ${named ? "px-1" : ""} ${MODE_BG[run.mode] ?? "bg-violet-200"}`} style={{ left: pct(run.t_start), width: `${width}%` }}>{named ? run.mode : ""}</span>
          );
        })}
        {z3.marks.map((mark) => (
          <button key={mark.t} type="button" data-mark={mark.t} onClick={() => onSeek(mark.t)} title={`${clock(mark.t)} ${mark.label}`} aria-label={`${clock(mark.t)} ${mark.label}`} className="absolute inset-y-0 w-1.5 cursor-pointer" style={{ left: `calc(${pct(mark.t)} - ${(Math.min(100, Math.max(0, ((mark.t - z3.from) / span) * 100)) / 100) * 6}px)` }}><span className="mx-auto block h-full w-px bg-zinc-900" /></button>
        ))}
      </div>
      <ul className="mt-1 space-y-0.5" data-changes>
        {[...z3.marks].reverse().map((mark) => (
          <li key={mark.t} data-item><button type="button" onClick={() => onSeek(mark.t)} className="text-left hover:underline"><span className="font-mono text-zinc-500">{clock(mark.t)}</span> {mark.label}</button></li>
        ))}
      </ul>
    </div>
  );
}

/** The patient is off the machine: since when, and the last minute of machine ventilation with its mode and values. */
function OffLine({ off, compact = false }: { off: NonNullable<NonNullable<HandoverFacts["z3"]>["off"]>; compact?: boolean }) {
  const tiles = off.tiles.map((tile) => <span key={tile.label} data-item data-tile={tile.label}><span className="text-zinc-500">{tile.label}</span> <span className="font-semibold">{tile.value}</span></span>);
  const last = tiles.length > 0 ? <span className="text-zinc-500">Last machine ventilation {off.lastClock},</span> : null;
  if (compact) {
    return (
      <p data-off-ventilator className="flex min-w-0 flex-wrap gap-x-3 gap-y-0"><span className="font-semibold">Off the ventilator since {off.sinceClock}.</span>{last}{tiles}</p>
    );
  }
  return (
    <div data-off-ventilator className="min-w-0">
      <p className="font-semibold">Off the ventilator since {off.sinceClock}.</p>
      {tiles.length > 0 && <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px]">{last}{tiles}</p>}
    </div>
  );
}

/** After theatre: Z3 shrinks to its off-the-ventilator line and the last values. */
function Z3Strip({ facts }: { facts: HandoverFacts }) {
  const off = facts.z3?.off;
  if (!off) return null;
  return (
    <section data-zone="Z3" className="shrink-0 border border-zinc-300 bg-white px-3 py-1 text-[11px] leading-snug">
      <div data-z3 className="flex items-baseline gap-3"><h2 className="shrink-0 font-mono text-[9px] font-bold uppercase tracking-[0.14em] text-zinc-500">Airway and ventilation</h2><OffLine off={off} compact /></div>
    </section>
  );
}

// ---- Z4 ------------------------------------------------------------------------------------------------------------

const NULL_ROW = { sys: null, dia: null, etco2: null, temp: null, nibp_sys: null, nibp_dia: null, nibp_map: null, rr: null, pulse: null, pi: null } as const;
const range = (values: number[], min: number): [number, number] => {
  if (!values.length) return [0, min];
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const half = Math.max((hi - lo) / 2 * 1.12, min / 2);
  return [(lo + hi) / 2 - half, (lo + hi) / 2 + half];
};

function Z4({ facts, clock, onSeek }: { facts: HandoverFacts; clock: (t: number) => string; onSeek: (ms: number) => void }) {
  const { z4 } = facts;
  const width = 700;
  const height = 96;
  const chart = useMemo(() => {
    if (!z4) return null;
    const span = Math.max(1, z4.to - z4.from);
    const x = (t: number) => ((t - z4.from) / span) * width;
    const samples = z4.series.map((row) => ({ ...NULL_ROW, t: row.t, hr: row.hr, abp_map: row.map, spo2: row.spo2 })) as unknown as PhysioSample[];
    const rows = [
      { key: "abp_map" as const, label: "MAP", colour: "#dc2626", values: z4.series.flatMap((row) => (row.map !== null ? [row.map] : [])), min: 40 },
      { key: "hr" as const, label: "Heart rate", colour: "#059669", values: z4.series.flatMap((row) => (row.hr !== null ? [row.hr] : [])), min: 30 },
      { key: "spo2" as const, label: "SpO₂", colour: "#0891b2", values: z4.series.flatMap((row) => (row.spo2 !== null ? [row.spo2] : [])), min: 8 },
    ].filter((row) => row.values.length);
    const rowH = (height - 6) / Math.max(1, rows.length);
    const drawn = rows.map((row, i) => {
      const [lo, hi] = range(row.values, row.min);
      const y = (value: number) => 3 + i * rowH + 2 + (rowH - 4) - ((value - lo) / (hi - lo)) * (rowH - 4);
      return { ...row, d: tracePath(samples, row.key, (t, value) => [x(t), y(value)]), top: 3 + i * rowH, rowH, limit: row.key === "abp_map" && 65 > lo && 65 < hi ? y(65) : null };
    });
    return { x, span, drawn };
  }, [z4]);
  if (!z4 || !chart) return null;
  return (
    <div data-z4 className="flex h-full flex-col">
      <div className="flex flex-wrap gap-x-4 gap-y-0.5">
        {z4.lowestMap && <p data-z4="lowest-map"><span className="text-zinc-500">{LOWEST_MAP}</span> <span className="font-semibold">{z4.lowestMap.value} mmHg</span> <span className="font-mono text-zinc-500">at {clock(z4.lowestMap.t)}</span></p>}
        {z4.lowestHr && <p data-z4="lowest-rate"><span className="text-zinc-500">{LOWEST_HR}</span> <span className="font-semibold">{z4.lowestHr.value} per minute</span> <span className="font-mono text-zinc-500">at {clock(z4.lowestHr.t)}</span></p>}
        {z4.minutesUnder65 !== null && z4.minutesUnder65 > 0 && <p data-z4="under-65"><span className="text-zinc-500">MAP under 65</span> <span className="font-semibold">{z4.minutesUnder65} min</span></p>}
        {z4.lines.length > 0 && <p data-z4="lines"><span className="text-zinc-500">Lines</span> <span className="font-semibold">{z4.lines.join(", ")}</span></p>}
      </div>
      <div className="relative mt-1 min-h-0 flex-1">
        <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="block h-full w-full cursor-pointer border border-zinc-200 bg-zinc-50" data-trend onClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          onSeek(z4.from + ((event.clientX - box.left) / box.width) * chart.span);
        }}>
          {chart.drawn.map((row) => (
            <g key={row.key}>
              {row.limit !== null && <line x1="0" x2={width} y1={row.limit} y2={row.limit} stroke="#dc2626" strokeOpacity=".4" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />}
              <path d={row.d} fill="none" stroke={row.colour} strokeWidth="1.4" strokeLinecap="round" vectorEffect="non-scaling-stroke" data-trace={row.key} />
            </g>
          ))}
          {z4.marks.map((mark) => <line key={`${mark.t}-${mark.label}`} x1={chart.x(mark.t)} x2={chart.x(mark.t)} y1="0" y2={height} stroke="#52525b" strokeOpacity=".35" strokeWidth="1" vectorEffect="non-scaling-stroke" data-event-mark={mark.t}><title>{`${clock(mark.t)} ${mark.label}`}</title></line>)}
        </svg>
        {chart.drawn.map((row) => <span key={row.key} className="pointer-events-none absolute left-1 font-mono text-[9px] font-bold" style={{ top: `${(row.top / height) * 100}%`, color: row.colour }}>{row.label}</span>)}
      </div>
    </div>
  );
}

// ---- Z5 ------------------------------------------------------------------------------------------------------------

function Z5({ facts, clock }: { facts: HandoverFacts; clock: (t: number) => string }) {
  const { z5 } = facts;
  return (
    <div data-z5>
      {z5.bloodLoss && <Row label="Blood loss" id="blood-loss">{z5.bloodLoss}</Row>}
      {z5.blood && <Row label="Red cells given" id="blood">{z5.blood}</Row>}
      {z5.urine && <Row label="Urine" id="urine">{z5.urine}</Row>}
      {z5.fluids.map((text) => <Row key={text} label="Fluids" id="fluids">{text}</Row>)}
      {z5.labs && <Row label="Labs" id="labs">Sent{z5.labs.t !== null ? ` at ${clock(z5.labs.t)}` : ""}</Row>}
      {z5.drugs.length > 0 && <p data-item className="mt-0.5 text-zinc-500">Heard in the room</p>}
      {z5.drugs.map((drug) => (
        <p key={`${drug.text}-${drug.t}`} data-item data-row="drug" className="flex gap-1.5"><span className="w-10 shrink-0 font-mono text-zinc-500">{drug.t !== null ? clock(drug.t) : ""}</span><span className="min-w-0 flex-1 break-words font-medium text-zinc-900">{drug.text}</span></p>
      ))}
    </div>
  );
}

// ---- Z6 ------------------------------------------------------------------------------------------------------------

function Z6({ facts, clock, onSeek }: { facts: HandoverFacts; clock: (t: number) => string; onSeek: (ms: number) => void }) {
  return (
    <ul data-z6 className="space-y-0.5">
      {facts.z6.length > 0 && <li data-item className="text-zinc-500">From the room record</li>}
      {facts.z6.map((row, i) => (
        <li key={`${row.t}-${i}`} data-item className="flex gap-1.5"><button type="button" onClick={() => onSeek(row.t)} className="w-10 shrink-0 text-left font-mono text-zinc-500 hover:underline">{clock(row.t)}</button><span className="min-w-0 flex-1 break-words">{row.text}</span></li>
      ))}
    </ul>
  );
}

// ---- Z7 ------------------------------------------------------------------------------------------------------------

const Chip = ({ label, id, children }: { label: string; id?: string; children: ReactNode }) => (
  <p data-item data-row={id ?? label}><span className="text-zinc-500">{label}</span> <span className="font-medium text-zinc-900">{children}</span></p>
);

function Z7({ facts, clock }: { facts: HandoverFacts; clock: (t: number) => string }) {
  const { z7 } = facts;
  const scores = z7.scores;
  return (
    <div data-z7>
      {z7.lines.length > 0 && (
        <ul data-z7-lines className="mb-0.5 space-y-0.5 border-b border-zinc-200 pb-0.5">
          {z7.lines.map((item) => <li key={item.id} data-item data-trigger={item.id}><span className="font-semibold">{item.line}</span> <span className="text-zinc-500">{item.basis}.</span></li>)}
        </ul>
      )}
      <div className="flex flex-wrap gap-x-4">
        {z7.parts.map((part) => <Chip key={part.label} label={part.label}>{part.value}{part.t !== undefined ? <span className="font-mono font-normal text-zinc-500"> at {clock(part.t)}</span> : null}</Chip>)}
      </div>
      {scores && (
        <div data-z7-scores className="mt-0.5 border-t border-zinc-200 pt-0.5">
          {scores.aged && <p data-item data-risk="aged">{scores.aged}</p>}
          <div className="flex flex-wrap gap-x-4">
            {scores.sas && <p data-item data-risk="sas"><span className="text-zinc-500">Surgical Apgar Score</span> <span className="font-semibold">{scores.sas}</span></p>}
            {scores.sasa && <p data-item data-risk="sasa"><span className="text-zinc-500">Surgical Apgar Score with ASA</span> <span className="font-semibold">{scores.sasa}</span></p>}
            {scores.msas && <p data-item data-risk="msas"><span className="text-zinc-500">Surgical Apgar Score, time-adjusted</span> <span className="font-semibold">{scores.msas}</span></p>}
            {scores.icu && <p data-item data-risk="wanderer"><span className="text-zinc-500">Calculated chance of unplanned ICU admission</span> <span className="font-semibold" data-wanderer-p>{scores.icu}</span></p>}
          </div>
          {scores.band && <p data-item data-risk="band">{scores.band}</p>}
          {scores.planned && <p data-item data-risk="icu-planned" className="font-semibold">ICU admission planned before surgery{scores.after ? <span className="font-normal">. {scores.after}</span> : null}</p>}
          {!scores.planned && scores.after && <p data-item data-risk="after">{scores.after}</p>}
        </div>
      )}
    </div>
  );
}

// ---- Z8 ------------------------------------------------------------------------------------------------------------

function Z8({ facts, lines }: { facts: HandoverFacts; lines: string[] }) {
  const { z8 } = facts;
  return (
    <div data-z8>
      {z8.destination && <WrapRow label={z8.destinationLabel} id="destination">{z8.destination}</WrapRow>}
      {z8.pending.length > 0 && <WrapRow label="Pending" id="pending">{z8.pending.join("; ")}</WrapRow>}
      {z8.orders.map((set, index) => (
        <div key={`${set.at ?? "none"}-${index}`} data-item data-orders data-order-source={set.source} className="mt-0.5 border-t border-zinc-100 pt-0.5 first:mt-0">
          <p className="font-semibold">{set.written ? `Orders written ${set.written}` : "Orders"} <span className="font-normal text-zinc-500">({set.source})</span></p>
          {set.lines.map((line, i) => <p key={`${i}-${line}`} className="whitespace-pre-line break-words">{line}</p>)}
        </div>
      ))}
      {lines.map((line, i) => <p key={`${line}-${i}`} data-item data-own-line className="break-words font-medium">{line}</p>)}
    </div>
  );
}

// ---- After theatre -------------------------------------------------------------------------------------------------

/** One row per entry, newest first: date and time, kind, the text wrapped to 3 lines with a control that opens all of it in place. The zone scrolls inside itself. */
function CourseZone({ facts, onSeek }: { facts: HandoverFacts; onSeek: (ms: number) => void }) {
  const body = useRef<HTMLUListElement>(null);
  const more = useMore(body);
  return (
    <section data-zone="course" className="col-span-7 flex min-h-0 flex-col overflow-hidden border border-zinc-300 bg-white px-2 py-1.5">
      <h2 className="mb-1 flex shrink-0 items-baseline justify-between font-mono text-[9px] font-bold uppercase tracking-[0.14em] text-zinc-500"><span>After theatre, from the hospital record</span>{more > 0 && <span data-more={more} className="normal-case tracking-normal text-zinc-700">{more} more</span>}</h2>
      <ul ref={body} data-scroll data-course className="min-h-0 flex-1 space-y-1 overflow-y-auto overflow-x-hidden pr-1 text-[11px] leading-snug">
        {facts.course.map((row, i) => <CourseItem key={`${row.t}-${i}`} row={row} onSeek={onSeek} />)}
      </ul>
    </section>
  );
}

/** The text of a course entry shows in three lines; "More" opens all of it. A collapsed text is not cut by an ellipsis: the control says there is more. */
function CourseItem({ row, onSeek }: { row: HandoverFacts["course"][number]; onSeek: (ms: number) => void }) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (element && !open) setLong(element.scrollHeight > element.clientHeight + 1);
  }, [row.text, open]);
  return (
    <li data-item data-course-row className="flex items-start gap-2 border-b border-zinc-100 pb-1">
      <button type="button" onClick={() => onSeek(row.t)} className="w-24 shrink-0 text-left font-mono text-zinc-500 hover:underline" data-course-at>{row.at}</button>
      <span className="w-24 shrink-0 text-zinc-500" data-course-kind>{row.kind}</span>
      <span className="min-w-0 flex-1">
        <span ref={box} data-course-text {...(long && !open ? { "data-collapsed": "" } : {})} className="block overflow-hidden whitespace-pre-line break-words font-medium text-zinc-900" style={open ? undefined : { maxHeight: "calc(3 * 1.375em)" }}>{row.text}</span>
        {(long || open) && <button type="button" onClick={() => setOpen((value) => !value)} className="text-zinc-500 underline" data-course-more>{open ? "Less" : "More"}</button>}
      </span>
    </li>
  );
}
