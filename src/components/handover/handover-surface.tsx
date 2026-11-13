"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { CasePack, PhysioSample } from "@/lib/case-types";
import type { SavedNote } from "@/lib/risk";
import { roomClock } from "@/lib/milestones";
import { tracePath } from "@/lib/physio";
import { handoverFacts, type HandoverFacts } from "@/lib/handover/facts";
import type { LiveExtras } from "@/lib/handover/feed";

/**
 * Handover surface, zones Z1 to Z8, one screen at 1180 x 820 with no scrolling.
 * `now` is a time on the case clock (ms from manifest.clock.t0). Every zone shows the state as of `now` and nothing later.
 * Optional: `extras` (what the live board adds), `showDraft` (show entries of triggers.ts that V has not ratified; the /dev route only),
 * `controls` (the stops of "now", drawn in the first zone). The surface fills its parent: the parent gives the height.
 */
export function HandoverSurface({ pack, now, onSeek, extras = null, showDraft = false, controls }: { pack: CasePack; now: number; onSeek: (ms: number) => void; extras?: LiveExtras | null; showDraft?: boolean; controls?: ReactNode }) {
  const [saved, setSaved] = useState<{ forCase: string; note: SavedNote } | null>(null);
  const [cvp, setCvp] = useState<{ forCase: string; value: boolean } | null>(null);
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
    read(`/api/cases/${encodeURIComponent(caseId)}/waves/index`).then((body: { channels?: { id: string }[] } | null) => {
      if (active) setCvp({ forCase: caseId, value: Boolean(body?.channels?.some((channel) => channel.id === "cvp")) });
    });
    return () => { active = false; };
  }, [caseId, real]);
  const savedNote = saved?.forCase === caseId ? saved.note : null;
  const hasCvp = cvp?.forCase === caseId && cvp.value;
  const facts = useMemo(() => handoverFacts(pack, now, { saved: savedNote, cvp: hasCvp, extras, draft: showDraft }), [pack, now, savedNote, hasCvp, extras, showDraft]);
  const clock = (t: number) => roomClock(pack, t) ?? `${Math.floor(t / 60000)} min`;
  const closed = facts.z1.discharge !== null;
  const [lines, setLines] = useState<string[]>([]);
  const [draftLine, setDraftLine] = useState("");

  return (
    <div data-handover data-now={Math.round(now)} className="box-border flex h-full min-h-0 w-full min-w-[1180px] flex-col gap-1.5 overflow-hidden bg-zinc-100 p-2 text-zinc-900">
      <Z1 facts={facts} clock={clock} controls={controls} />
      <Summary facts={facts} />
      {facts.course.length > 0 && <CourseStrip facts={facts} clock={clock} onSeek={onSeek} />}
      <div className={`grid min-h-0 flex-1 grid-cols-12 ${facts.course.length > 0 ? "grid-rows-[minmax(0,0.9fr)_minmax(0,0.7fr)_minmax(0,1.5fr)]" : "grid-rows-[minmax(0,0.85fr)_minmax(0,0.85fr)_minmax(0,1.4fr)]"} gap-1.5`}>
        <Zone id="Z2" title="Before surgery" span="col-span-4"><Z2 facts={facts} /></Zone>
        <Zone id="Z3" title="Airway and ventilation" span="col-span-8"><Z3 facts={facts} clock={clock} onSeek={onSeek} /></Zone>
        <Zone id="Z4" title="Circulation" span="col-span-8"><Z4 facts={facts} clock={clock} onSeek={onSeek} /></Zone>
        <Zone id="Z5" title="Given and lost" span="col-span-4"><Z5 facts={facts} clock={clock} /></Zone>
        <Zone id="Z6" title="Events" span="col-span-4"><Z6 facts={facts} clock={clock} onSeek={onSeek} /></Zone>
        <Zone id="Z7" title="Watch for" span="col-span-4"><Z7 facts={facts} clock={clock} /></Zone>
        <Zone id="Z8" title="Plan and open items" span="col-span-4">
          <Z8 facts={facts} lines={lines} />
          {!closed && (
            <form className="mt-1 flex gap-1" onSubmit={(event) => { event.preventDefault(); const value = draftLine.trim(); if (value) { setLines((held) => [...held, value]); setDraftLine(""); } }}>
              <input value={draftLine} onChange={(event) => setDraftLine(event.target.value)} aria-label="Add a line" className="min-w-0 flex-1 border border-zinc-300 px-1.5 py-0.5 text-[11px]" />
              <button type="submit" className="border border-zinc-400 px-2 text-[11px]">Add</button>
            </form>
          )}
        </Zone>
      </div>
    </div>
  );
}

function Zone({ id, title, span, children }: { id: string; title: string; span: string; children: ReactNode }) {
  return (
    <section data-zone={id} className={`${span} flex min-h-0 flex-col overflow-hidden border border-zinc-300 bg-white px-2 py-1.5`}>
      <h2 className="mb-1 shrink-0 font-mono text-[9px] font-bold uppercase tracking-[0.14em] text-zinc-500">{title}</h2>
      <div className="min-h-0 flex-1 overflow-hidden text-[11px] leading-snug">{children}</div>
    </section>
  );
}

const Row = ({ label, children, id }: { label: string; children: ReactNode; id?: string }) => (
  <p data-row={id ?? label} className="flex gap-1.5 truncate"><span className="w-28 shrink-0 text-zinc-500">{label}</span><span className="min-w-0 flex-1 truncate font-medium text-zinc-900">{children}</span></p>
);

// ---- Z1 ------------------------------------------------------------------------------------------------------------

function Z1({ facts, clock, controls }: { facts: HandoverFacts; clock: (t: number) => string; controls?: ReactNode }) {
  const { z1 } = facts;
  const who = [z1.patient, z1.age !== null && !/\d/.test(z1.patient ?? "") ? `${z1.age} years` : null, z1.sex && !new RegExp(`\\b${z1.sex}\\b`, "i").test(z1.patient ?? "") ? z1.sex : null].filter(Boolean).join(", ");
  void clock;
  return (
    <section data-zone="Z1" className="shrink-0 border border-zinc-300 bg-white px-3 py-1.5">
      <div className="flex items-baseline justify-between gap-4">
        <div className="min-w-0">
          <h1 className="line-clamp-2 text-sm font-semibold leading-tight">{z1.operation}</h1>
          <p className="mt-0.5 truncate text-[11px] text-zinc-700" data-z1="patient">{who}</p>
        </div>
        {controls}
        <div className="shrink-0 text-right text-[11px]">
          <p className="font-semibold" data-z1="stage">{z1.stage}</p>
          {z1.minutes !== null && <p className="text-zinc-700" data-z1="minutes">{z1.minutes} min on the table</p>}
        </div>
      </div>
      {z1.discharge && <p data-z1="discharge" className="mt-0.5 text-[11px] font-semibold">The patient was discharged at {z1.discharge}. This note is closed.</p>}
    </section>
  );
}

// ---- Role summary under Z1 -----------------------------------------------------------------------------------------

/** The facts the model reads: no name, no series. */
function modelFacts(facts: HandoverFacts) {
  const { z1, z2, z3, z4, z5, z7, z8 } = facts;
  return {
    stage: z1.stage, operation: z1.operation, age_years: z1.age, sex: z1.sex, minutes_on_table: z1.minutes,
    before_surgery: z2,
    ventilation: z3?.tiles, ventilation_changes: z3?.marks.slice(-6),
    circulation: z4 && { lowest_map: z4.lowestMap, lowest_rate: z4.lowestHr, minutes_map_under_65: z4.minutesUnder65, lines: z4.lines },
    given_and_lost: z5, watch: { parts: z7.parts, scores: z7.scores, lines: z7.lines.map((item) => item.line) }, plan: z8,
  };
}

function Summary({ facts }: { facts: HandoverFacts }) {
  const [reader, setReader] = useState<"anaesthetist" | "intensivist">("anaesthetist");
  const [got, setGot] = useState<{ key: string; sentences: string[] } | null>(null);
  const payload = useMemo(() => modelFacts(facts), [facts]);
  const bucket = Math.floor(facts.now / 300000);
  const key = `${facts.caseId}.${reader}.${bucket}`;
  const hold = JSON.stringify(payload);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/handover/summary", { method: "POST", signal: controller.signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ caseId: facts.caseId, reader, now: facts.now, facts: JSON.parse(hold) }) })
      .then((response) => (response.ok ? response.json() : response.arrayBuffer().then(() => null)))
      .then((body: { sentences?: string[] } | null) => setGot({ key, sentences: body?.sentences ?? [] }))
      .catch(() => undefined);
    return () => controller.abort();
  }, [key, hold, facts.caseId, facts.now, reader]);
  const sentences = got?.key === key ? got.sentences : [];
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
      {z2.asa && <Row label="ASA">{z2.asa.replace(/^ASA\s*/i, "")}</Row>}
      {z2.plan && <Row label="Plan">{z2.plan}</Row>}
      {z2.comorbidities.length > 0 && <Row label="Comorbidities">{z2.comorbidities.join(", ")}</Row>}
      {z2.medications.length > 0 && <Row label="Medication">{z2.medications.join(", ")}</Row>}
      {z2.allergies.length > 0 && <Row label="Allergies">{z2.allergies.join(", ")}</Row>}
      {z2.airway && <Row label="Airway">{z2.airway}</Row>}
      {z2.baseline && <Row label="Baseline">{z2.baseline}</Row>}
      {z2.fasting && <Row label="Fasting">{z2.fasting}</Row>}
    </div>
  );
}

// ---- Z3 ------------------------------------------------------------------------------------------------------------

const MODE_BG: Record<string, string> = { Manual: "bg-amber-200", VCV: "bg-emerald-200", "SIMV+PS": "bg-sky-200", Standby: "bg-zinc-200" };

function Z3({ facts, clock, onSeek }: { facts: HandoverFacts; clock: (t: number) => string; onSeek: (ms: number) => void }) {
  const { z3 } = facts;
  if (!z3) return null;
  const span = Math.max(1, z3.to - z3.from);
  const pct = (t: number) => `${Math.min(100, Math.max(0, ((t - z3.from) / span) * 100))}%`;
  return (
    <div data-z3>
      <div className="flex flex-wrap gap-x-4 gap-y-0.5">
        {z3.tiles.map((tile) => <p key={tile.label} data-tile={tile.label}><span className="text-zinc-500">{tile.label}</span> <span className="font-semibold">{tile.value}</span></p>)}
      </div>
      <div className="relative mt-1.5 h-5 border border-zinc-300 bg-zinc-50" data-vent-line>
        {z3.runs.filter((run) => run.t_end > z3.from).map((run) => (
          <span key={`${run.mode}-${run.t_start}`} className={`absolute inset-y-0 overflow-hidden whitespace-nowrap px-1 text-[9px] leading-5 ${MODE_BG[run.mode] ?? "bg-violet-200"}`} style={{ left: pct(run.t_start), width: `${Math.max(0, ((Math.min(run.t_end, z3.to) - Math.max(run.t_start, z3.from)) / span) * 100)}%` }}>{run.mode}</span>
        ))}
        {z3.marks.map((mark) => (
          <button key={mark.t} type="button" data-mark={mark.t} onClick={() => onSeek(mark.t)} title={`${clock(mark.t)} ${mark.label}`} aria-label={`${clock(mark.t)} ${mark.label}`} className="absolute -inset-y-1 w-1.5 -translate-x-1/2 cursor-pointer" style={{ left: pct(mark.t) }}><span className="mx-auto block h-full w-px bg-zinc-900" /></button>
        ))}
      </div>
      <ul className="mt-1 space-y-0.5" data-changes>
        {[...z3.marks].reverse().slice(0, 4).map((mark) => (
          <li key={mark.t} className="truncate"><button type="button" onClick={() => onSeek(mark.t)} className="text-left hover:underline"><span className="font-mono text-zinc-500">{clock(mark.t)}</span> {mark.label}</button></li>
        ))}
      </ul>
    </div>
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
      { key: "hr" as const, label: "Rate", colour: "#059669", values: z4.series.flatMap((row) => (row.hr !== null ? [row.hr] : [])), min: 30 },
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
        {z4.lowestMap && <p data-z4="lowest-map"><span className="text-zinc-500">{z4.lowestMap.cuff ? "Lowest cuff MAP" : "Lowest MAP"}</span> <span className="font-semibold">{z4.lowestMap.value} mmHg</span> <span className="font-mono text-zinc-500">at {clock(z4.lowestMap.t)}</span></p>}
        {z4.lowestHr && <p data-z4="lowest-rate"><span className="text-zinc-500">Lowest rate</span> <span className="font-semibold">{z4.lowestHr.value} per minute</span> <span className="font-mono text-zinc-500">at {clock(z4.lowestHr.t)}</span></p>}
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
      {z5.blood && <Row label="Blood" id="blood">{z5.blood}</Row>}
      {z5.urine && <Row label="Urine" id="urine">{z5.urine}</Row>}
      {z5.fluids.map((text) => <Row key={text} label="Fluids" id="fluids">{text}</Row>)}
      {z5.labs && <Row label="Labs" id="labs">Sent{z5.labs.t !== null ? ` at ${clock(z5.labs.t)}` : ""}</Row>}
      {z5.drugs.map((drug) => <Row key={`${drug.text}-${drug.t}`} label={drug.t !== null ? clock(drug.t) : "Given"} id="drug">{drug.text}</Row>)}
    </div>
  );
}

// ---- Z6 ------------------------------------------------------------------------------------------------------------

function Z6({ facts, clock, onSeek }: { facts: HandoverFacts; clock: (t: number) => string; onSeek: (ms: number) => void }) {
  return (
    <ul data-z6 className="space-y-0.5">
      {facts.z6.slice(0, 7).map((row, i) => (
        <li key={`${row.t}-${i}`} className="flex gap-1.5"><button type="button" onClick={() => onSeek(row.t)} className="w-10 shrink-0 text-left font-mono text-zinc-500 hover:underline">{clock(row.t)}</button><span className="line-clamp-1">{row.text}</span></li>
      ))}
    </ul>
  );
}

// ---- Z7 ------------------------------------------------------------------------------------------------------------

function Z7({ facts, clock }: { facts: HandoverFacts; clock: (t: number) => string }) {
  const { z7 } = facts;
  const scores = z7.scores;
  return (
    <div data-z7>
      {z7.parts.map((part) => <Row key={part.label} label={part.label} id={part.label}>{part.value}{part.t !== undefined ? <span className="font-mono font-normal text-zinc-500"> at {clock(part.t)}</span> : null}</Row>)}
      {scores && (
        <div data-z7-scores className="mt-0.5 border-t border-zinc-200 pt-0.5">
          {scores.aged && <p data-risk="aged">{scores.aged}</p>}
          {scores.sas && <p data-risk="sas"><span className="text-zinc-500">Surgical Apgar Score</span> <span className="font-semibold">{scores.sas}</span></p>}
          {scores.sasa && <p data-risk="sasa"><span className="text-zinc-500">SASA</span> <span className="font-semibold">{scores.sasa}</span></p>}
          {scores.msas && <p data-risk="msas"><span className="text-zinc-500">Time-adjusted SAS</span> <span className="font-semibold">{scores.msas}</span></p>}
          {scores.band && <p data-risk="band" className="line-clamp-2">{scores.band}</p>}
          {scores.planned && <p data-risk="icu-planned" className="font-semibold">ICU admission planned before surgery</p>}
          {scores.after && <p data-risk="after">{scores.after}</p>}
          {scores.icu && <p data-risk="wanderer"><span className="text-zinc-500">Unplanned ICU admission (Wanderer 2013)</span> <span className="font-semibold" data-wanderer-p>{scores.icu}</span></p>}
        </div>
      )}
      {z7.lines.length > 0 && (
        <ul data-z7-lines className="mt-0.5 space-y-0.5 border-t border-zinc-200 pt-0.5">
          {z7.lines.map((item) => <li key={item.id} data-trigger={item.id}><span className="font-semibold">{item.line}</span> <span className="text-zinc-500">{item.basis}.</span></li>)}
        </ul>
      )}
    </div>
  );
}

// ---- Z8 ------------------------------------------------------------------------------------------------------------

function Z8({ facts, lines }: { facts: HandoverFacts; lines: string[] }) {
  const { z8 } = facts;
  return (
    <div data-z8>
      {z8.destination && <Row label="Destination" id="destination">{z8.destination}</Row>}
      {z8.pending.length > 0 && <Row label="Pending" id="pending">{z8.pending.join("; ")}</Row>}
      {z8.analgesia.length > 0 && <Row label="Analgesia" id="analgesia">{z8.analgesia.join("; ")}</Row>}
      {z8.orders.length > 0 && <Row label="Orders" id="orders">{z8.orders.join("; ")}</Row>}
      {lines.map((line, i) => <p key={`${line}-${i}`} data-own-line className="truncate font-medium">{line}</p>)}
    </div>
  );
}

// ---- After theatre -------------------------------------------------------------------------------------------------

function CourseStrip({ facts, clock, onSeek }: { facts: HandoverFacts; clock: (t: number) => string; onSeek: (ms: number) => void }) {
  return (
    <section data-zone="course" className="shrink-0 border border-zinc-300 bg-white px-3 py-1">
      <h2 className="font-mono text-[9px] font-bold uppercase tracking-[0.14em] text-zinc-500">After theatre</h2>
      <ul className="mt-0.5 flex gap-4 overflow-hidden text-[11px] leading-snug" data-course>
        {facts.course.slice(0, 5).map((row, i) => (
          <li key={`${row.t}-${i}`} className="flex w-[216px] shrink-0 gap-1 truncate"><button type="button" onClick={() => onSeek(row.t)} className="font-mono text-zinc-500 hover:underline">{clock(row.t)}</button> <span className="truncate" title={row.text}>{row.text}</span></li>
        ))}
      </ul>
    </section>
  );
}
