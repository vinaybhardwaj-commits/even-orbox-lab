"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CasePack } from "@/lib/case-types";
import { WaveStrip } from "@/components/wave-strip";
import { defaultChannels, orderChannels, type WaveChannel } from "@/lib/wave-types";
import { useStamp } from "@/components/timeline/clock";
import { type HandoverFacts } from "@/lib/handover/facts";
import type { GivenView } from "@/lib/handover/given";
import { filmFrameAt, type Around, type Monitor, type OldMonitor, type OldValue } from "@/lib/handover/timeline";

// L3: the state of the patient at the cursor, four columns. A column with nothing to show is not drawn.

const COLOUR = { hr: "#68d391", abp: "#ef6262", spo2: "#66d9ef", etco2: "#fcd34d", rr: "#c4b5fd", pi: "#e4e4e7", vent: "#f0abfc" };

/** The heading of a column. */
const Head = ({ children }: { children: ReactNode }) => <h2 className="mb-1 shrink-0 font-mono text-[9px] font-bold uppercase tracking-[0.14em] text-zinc-500">{children}</h2>;

/** "6 min ago": the age of a number that is not fresh, in whole minutes (at least 1). */
const agoText = (ageMs: number) => `${Math.max(1, Math.round(ageMs / 60000))} min ago`;

/**
 * One large number of the monitor: its name and unit on the left, the value, 28 px, in the colour of its trace.
 * A number older than its limit shows its last value in grey with its age under the name; a row with no value at all is not drawn.
 */
function Reading({ id, label, unit, colour, value, sub, old, height = 34 }: { id: string; label: string; unit: string; colour: string; value: string | null; sub?: string | null; old?: OldValue | null; height?: number }) {
  const aged = value === null && old ? old : null;
  if (value === null && !aged) return null;
  const shown = aged ? aged.text : value;
  const under = aged ? [id === "pressure" && aged.map !== null ? `MAP ${aged.map}` : "", agoText(aged.ageMs)].filter(Boolean).join(" · ") : sub;
  return (
    <div data-number={id} data-old={aged ? "" : undefined} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1 border-b border-zinc-800 px-2" style={{ height }}>
      <div className="min-w-0 leading-tight"><p className="truncate font-mono text-[9px] font-bold uppercase tracking-wide" style={{ color: aged ? "#71717a" : colour }}>{label} <span className="font-normal text-zinc-500">{unit}</span></p>{under && <p className="truncate font-mono text-[10px] text-zinc-400" data-number-sub {...(aged ? { "data-age": Math.round(aged.ageMs) } : {})}>{under}</p>}</div>
      <p data-value className="text-right font-mono font-bold leading-none tabular-nums" style={{ color: aged ? "#71717a" : colour, fontSize: aged ? 24 : 28 }}>{shown}</p>
    </div>
  );
}

export type MonitorChannels = { hr: boolean; pressure: boolean; cuff: boolean; spo2: boolean; etco2: boolean; rr: boolean; pi: boolean };

/**
 * Column A: the numbers of the monitor at the cursor, under them the lowest MAP, the lowest heart rate and the minutes under 65 (full-size rows), and the waves.
 * `maxH` is the height the screen leaves. When it is short the waves give way first: they drop to two traces, to one, to none; the numbers and the rows never.
 */
export function MonitorColumn({ pack, monitor, old = {}, channels, cursor, playing, waves, waveChannels = [], facts, showUnder65, notes = [], maxH = 322 }: { pack: CasePack; monitor: Monitor; old?: OldMonitor; channels: MonitorChannels; cursor: number; playing: boolean; waves: boolean; waveChannels?: WaveChannel[]; facts: HandoverFacts; showUnder65: boolean; notes?: string[]; maxH?: number }) {
  const pressure = monitor.sys !== null && monitor.dia !== null ? `${monitor.sys}/${monitor.dia}` : monitor.cuff ? `${monitor.cuff.sys}/${monitor.cuff.dia}` : null;
  const sub = monitor.map !== null ? `MAP ${monitor.map}` : monitor.cuff ? `MAP ${monitor.cuff.map}` : null;
  const held = {
    hr: monitor.hr !== null || Boolean(old.hr),
    pressure: pressure !== null || Boolean(old.pressure),
    spo2: monitor.spo2 !== null || Boolean(old.spo2),
    etco2: monitor.etco2 !== null || Boolean(old.etco2),
    rr: monitor.rr !== null || Boolean(old.rr),
    pi: monitor.pi !== null || Boolean(old.pi),
  };
  const count = [channels.hr && held.hr, (channels.pressure || channels.cuff) && held.pressure, channels.spo2 && held.spo2, channels.etco2 && held.etco2, channels.rr && held.rr, channels.pi && held.pi].filter(Boolean).length;
  const rowH = maxH < 300 ? 30 : 34;
  const z4 = facts.z4;
  const rows = z4 ? [z4.lowestMap, z4.lowestHr, showUnder65 && z4.minutesUnder65 ? 1 : null].filter(Boolean).length : 0;
  const underRows = rows * 15 + (rows ? 6 : 0) + notes.length * 12;
  const content = maxH - 22;
  const topH = Math.min(288, Math.max(count * rowH, content - underRows));
  // The waves: only where a wave is recorded at the cursor, and only whole traces (two, one or none) in the height that is left.
  const holderRef = useRef<HTMLDivElement>(null);
  const [leads, setLeads] = useState(false);
  const strip = waves ? waveRowsFor(waveChannels, cursor, topH - WAVE_HEAD, leads) : { shown: 0, height: 0 };
  const showWaves = strip.shown > 0;
  // The strip keeps its own Leads switch: follow it from its button, so the rows counted are the rows that are on.
  useEffect(() => {
    const holder = holderRef.current;
    if (!holder) { setLeads(false); return; }
    const read = () => setLeads(holder.querySelector("[data-wave-leads]")?.getAttribute("aria-pressed") === "true");
    read();
    const watch = new MutationObserver(read);
    watch.observe(holder, { attributes: true, attributeFilter: ["aria-pressed"], subtree: true, childList: true });
    return () => watch.disconnect();
  }, [showWaves]);
  const pressureOld = old.pressure;
  const numbers = (
    <div data-numbers className={showWaves ? "flex w-[196px] shrink-0 flex-col border-l border-zinc-800" : "flex min-w-0 flex-1 flex-col"}>
      {channels.hr && <Reading height={rowH} id="hr" label={monitor.hr !== null && monitor.hrFrom === "pulse" ? "Pulse" : "Heart rate"} unit="/min" colour={COLOUR.hr} value={monitor.hr !== null ? String(monitor.hr) : null} old={old.hr} />}
      {(channels.pressure || channels.cuff) && <Reading height={rowH} id="pressure" label={monitor.sys === null && monitor.cuff ? `NIBP ${Math.max(1, Math.round(monitor.cuff.ageMs / 60000))} min` : pressureOld?.map !== undefined && old.cuff ? "NIBP" : "ABP"} unit="" colour={COLOUR.abp} value={pressure} sub={sub} old={pressureOld} />}
      {channels.spo2 && <Reading height={rowH} id="spo2" label="SpO₂" unit="%" colour={COLOUR.spo2} value={monitor.spo2 !== null ? String(monitor.spo2) : null} old={old.spo2} />}
      {channels.etco2 && <Reading height={rowH} id="etco2" label="EtCO₂" unit="mmHg" colour={COLOUR.etco2} value={monitor.etco2 !== null ? String(monitor.etco2) : null} old={old.etco2} />}
      {channels.rr && <Reading height={rowH} id="rr" label="Resp. rate" unit="/min" colour={COLOUR.rr} value={monitor.rr !== null ? String(monitor.rr) : null} old={old.rr} />}
      {channels.pi && <Reading height={rowH} id="pi" label="PI" unit="" colour={COLOUR.pi} value={monitor.pi !== null ? String(monitor.pi) : null} old={old.pi} />}
    </div>
  );
  return (
    <section data-zone="monitor" className="flex min-h-0 min-w-0 flex-col border border-zinc-700 bg-[#090b0c] px-2 py-1 text-zinc-200" style={{ maxHeight: maxH }}>
      <Head>Monitor</Head>
      <div className="flex min-w-0" style={showWaves ? { height: topH } : undefined}>
        {showWaves && <div ref={holderRef} data-wave-holder className="min-w-[184px] flex-1 overflow-hidden [&_[data-wave-box]]:overflow-hidden [&_[data-wave-box]]:max-h-[var(--wave-max)] [&_[data-wave-window-option]]:whitespace-nowrap [&_[data-wave-leads]]:whitespace-nowrap" style={{ ["--wave-max" as string]: `${strip.height}px` }}><WaveStrip caseId={pack.manifest.case_id} playhead={cursor} playing={playing} /></div>}
        {numbers}
      </div>
      <SoFar facts={facts} showUnder65={showUnder65} />
      {notes.map((line) => <p key={line} data-row={/^Lines/.test(line) ? "lines" : /^Blood loss/.test(line) ? "blood-loss" : /^Red cells/.test(line) ? "blood" : "airway"} className="px-2 font-mono text-[9px] leading-[11px] text-zinc-400">{line}</p>)}
    </section>
  );
}

// The rows of the wave strip: the height of each (as the strip draws it), the header of its window buttons, and the border under the header.
const WAVE_ROW_H: Record<string, number> = { ecg: 64, pleth: 36, abp: 52, co2: 40, resp: 32, other: 36 };
const WAVE_HEAD = 33;

/** How many whole traces of the strip fit in `room` px, and their height. None when no trace is recorded at the cursor. The 10 s window is the one the strip opens with. */
function waveRowsFor(channels: WaveChannel[], cursor: number, room: number, leads: boolean): { shown: number; height: number } {
  const drawn = (leads ? orderChannels(channels) : defaultChannels(channels)).filter((channel) => channel.id !== "cvp" || (channel.t1_rel_ms > cursor - 10000 && channel.t0_rel_ms <= cursor));
  if (!drawn.some((channel) => channel.t0_rel_ms <= cursor && cursor < channel.t1_rel_ms)) return { shown: 0, height: 0 };
  let height = 0;
  let shown = 0;
  for (const channel of drawn) {
    const next = height + (WAVE_ROW_H[channel.group] ?? 36);
    if (next > room) break;
    height = next;
    shown += 1;
  }
  return { shown, height };
}

/** The running extremes up to the cursor, under the numbers of the monitor: each appears here and nowhere else. The minutes under 65 are left out when the warning line states them. */
export function SoFar({ facts, showUnder65 }: { facts: HandoverFacts; showUnder65: boolean }) {
  const clock = useStamp();
  const { z4 } = facts;
  if (!z4 || !(z4.lowestMap || z4.lowestHr || (showUnder65 && z4.minutesUnder65))) return null;
  return (
    <div data-z4="so-far" className="border-t border-zinc-800 px-2 pt-1 text-[12px] leading-[15px] text-zinc-300">
      {z4.lowestMap && <p data-z4="lowest-map" className="font-semibold">Lowest MAP <span className="text-[9px] font-normal text-zinc-500">(5-minute median)</span> <b className="whitespace-nowrap text-zinc-50">{z4.lowestMap.value} mmHg</b> at {clock(z4.lowestMap.t)}</p>}
      {z4.lowestHr && <p data-z4="lowest-rate" className="font-semibold">Lowest heart rate <span className="text-[9px] font-normal text-zinc-500">(5-minute median)</span> <b className="whitespace-nowrap text-zinc-50">{z4.lowestHr.value} per minute</b> at {clock(z4.lowestHr.t)}</p>}
      {showUnder65 && z4.minutesUnder65 !== null && z4.minutesUnder65 > 0 && <p data-z4="under-65" className="font-semibold">MAP under 65 for <b className="whitespace-nowrap text-zinc-50">{z4.minutesUnder65} min</b></p>}
    </div>
  );
}

const split = (value: string) => { const match = /^(-?[\d.]+)\s*(.*)$/.exec(value); return match ? { number: match[1], unit: match[2] } : { number: value, unit: "" }; };

function TileGrid({ tiles, small = false, compact = false }: { tiles: { label: string; value: string }[]; small?: boolean; compact?: boolean }) {
  if (small) {
    // The last settings of a ventilator that is off: small and grey, never live numbers.
    return (
      <p data-last-settings className="flex flex-wrap gap-x-3 font-mono text-[10px] leading-snug text-zinc-500">
        {tiles.map((tile) => <span key={tile.label} data-tile={tile.label}>{tile.label} {tile.value}</span>)}
      </p>
    );
  }
  return (
    <div className={`grid gap-x-2 ${compact ? "grid-cols-3" : "grid-cols-2"}`}>
      {tiles.map((tile) => {
        const value = tile.label === "Mode" ? { number: tile.value, unit: "" } : split(tile.value);
        return (
          <div key={tile.label} data-tile={tile.label} className={`min-w-0 border-b border-zinc-800 py-0.5 ${compact && tile.label === "Mode" ? "col-span-3" : ""}`}>
            <p className="truncate font-mono text-[9px] uppercase tracking-wide text-zinc-500">{tile.label}</p>
            <p className="flex items-baseline gap-1 truncate font-mono font-bold leading-tight" style={{ color: COLOUR.vent, fontSize: tile.label === "Mode" ? 22 : 28 }}>{value.number}{value.unit && <span className="text-[9px] font-normal normal-case text-zinc-500">{value.unit}</span>}</p>
          </div>
        );
      })}
    </div>
  );
}

/** Column B: the ventilator at the cursor (or since when it is off) and the airway the PAC holds. */
export function AirwayColumn({ facts, maxH = 322, compact = false }: { facts: HandoverFacts; maxH?: number; compact?: boolean }) {
  const { z3, z2 } = facts;
  const tiles = (z3?.off ? z3.off.tiles : z3?.tiles ?? []).filter((tile) => tile.label !== "EtCO₂");
  return (
    <section data-zone="airway" data-z3 className="flex min-h-0 min-w-0 flex-col border border-zinc-700 bg-[#0c0f10] px-2 py-1.5 text-zinc-200" style={{ maxHeight: maxH }}>
      <Head>Airway and ventilator</Head>
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden pr-1" data-scroll>
        {z3?.off ? (
          <div data-off-ventilator className="min-w-0">
            <div className="mb-1 text-[11px]">
              <p className="font-semibold text-zinc-100">Off the ventilator since {z3.off.sinceClock}.</p>
              {tiles.length > 0 && <p className="text-zinc-400">Last machine ventilation {z3.off.lastClock}</p>}
            </div>
            <TileGrid tiles={tiles} small />
          </div>
        ) : tiles.length > 0 && <TileGrid tiles={tiles} compact={compact} />}
        {z2.airway && <p data-row="airway" className="mt-1 text-[11px] leading-snug"><span className="text-zinc-500">Airway before surgery </span><span className="font-medium text-zinc-100">{z2.airway}</span></p>}
      </div>
    </section>
  );
}

/** Column C: what was given and lost up to the cursor, in totals; then the last three items, each with its source. */
export function GivenColumn({ given, clock, maxH = 322 }: { given: GivenView; clock: (t: number) => string; maxH?: number }) {
  const held = given.rows.length > 0 || given.last.length > 0 || given.lines.length > 0 || given.position !== null || given.labs !== null;
  return (
    <section data-zone="given" data-z5 className="flex min-h-0 min-w-0 flex-col border border-zinc-700 bg-[#0c0f10] px-2 py-1.5 text-zinc-200" style={{ maxHeight: maxH }}>
      <Head>Given and lost so far</Head>
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden pr-1 text-[11px] leading-snug" data-scroll>
        {given.rows.map((row, i) => (
          <p key={`${row.id}-${i}`} data-row={row.id} className="flex items-baseline justify-between gap-2 border-b border-zinc-800/70 py-0.5"><span className="text-zinc-400">{row.label}</span><span className="font-mono text-[13px] font-bold text-zinc-50">{row.value}</span></p>
        ))}
        {given.lines.length > 0 && <p data-row="lines" className="flex items-baseline justify-between gap-2 border-b border-zinc-800/70 py-0.5"><span className="text-zinc-400">Lines in place</span><span className="text-right font-semibold text-zinc-100">{given.lines.join(", ")}</span></p>}
        {given.position && <p data-row="position" className="flex items-baseline justify-between gap-2 border-b border-zinc-800/70 py-0.5"><span className="text-zinc-400">Position</span><span className="font-semibold text-zinc-100">{given.position}</span></p>}
        {given.labs !== null && <p data-row="labs" className="flex items-baseline justify-between gap-2 border-b border-zinc-800/70 py-0.5"><span className="text-zinc-400">Labs</span><span className="font-semibold text-zinc-100">Sent at {clock(given.labs)}</span></p>}
        {given.last.length > 0 && <p className="mt-1 font-mono text-[9px] uppercase tracking-wide text-zinc-500">Last items</p>}
        {given.last.map((item) => (
          <p key={item.id} data-row="last" title={item.source} className="flex gap-1.5 py-px"><span className="w-10 shrink-0 font-mono text-zinc-400" data-last-at>{clock(item.t)}</span><span className="min-w-0 flex-1 break-words text-zinc-100">{item.line}</span></p>
        ))}
        {!held && <p className="text-zinc-500">Nothing given or lost yet.</p>}
      </div>
    </section>
  );
}

/** The frame of the film at the cursor. A film that cannot be shown leaves no box. */
function FilmFrame({ pack, now, onOpen }: { pack: CasePack; now: number; onOpen: () => void }) {
  const frame = filmFrameAt(pack, now);
  const ref = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const url = frame?.url ?? null;
  const seconds = frame?.seconds ?? 0;
  useEffect(() => {
    const video = ref.current;
    if (!video || !url) return;
    const timer = window.setTimeout(() => { if (Math.abs(video.currentTime - seconds) > 0.2) video.currentTime = seconds; }, 120);
    return () => window.clearTimeout(timer);
  }, [url, seconds]);
  if (!frame || failed === frame.url) return null;
  return (
    <button type="button" data-film-frame onClick={onOpen} title="Open the film here" className="relative block aspect-video w-full overflow-hidden border border-zinc-700 bg-black">
      <video ref={ref} src={`${frame.url}#t=${Math.max(0, seconds).toFixed(1)}`} preload="metadata" muted playsInline className="pointer-events-none h-full w-full object-cover" onError={() => setFailed(frame.url)} />
    </button>
  );
}

/** Column D: what was said, what happened and which alarm is on within 3 minutes up to the cursor, and the film at that time. */
export function AroundColumn({ pack, around, now, clock, onOpenFilm, maxH = 322 }: { pack: CasePack; around: Around; now: number; clock: (t: number) => string; onOpenFilm: (t: number) => void; maxH?: number }) {
  return (
    <section data-zone="around" className="flex min-h-0 min-w-0 flex-col border border-zinc-700 bg-[#0c0f10] px-2 py-1.5 text-zinc-200" style={{ maxHeight: maxH }}>
      <Head>Around this time</Head>
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden pr-1 text-[11px] leading-snug" data-scroll>
        <FilmFrame pack={pack} now={now} onOpen={() => onOpenFilm(now)} />
        {around.speech.map((line) => (
          <p key={line.id} data-around="speech" className="mt-0.5 flex gap-1.5"><span className="w-10 shrink-0 font-mono text-emerald-300">{clock(line.t)}</span><span className="min-w-0 flex-1 break-words text-zinc-100">{line.text}</span></p>
        ))}
        {around.events.map((event) => (
          <p key={event.id} data-around="event" className="mt-0.5 flex gap-1.5"><span className="w-10 shrink-0 font-mono text-zinc-400">{clock(event.t)}</span><span className="min-w-0 flex-1 break-words text-zinc-300">{event.text}</span></p>
        ))}
        {around.alarms.map((alarm) => (
          <p key={alarm.id} data-around="alarm" className="mt-0.5 flex gap-1.5"><span className={`mt-1 size-2 shrink-0 rounded-full ${alarm.priority === "high" ? "bg-red-500" : alarm.priority === "medium" ? "bg-amber-400" : "bg-sky-400"}`} /><span className="min-w-0 flex-1 break-words font-semibold text-rose-200">{alarm.text}</span></p>
        ))}
      </div>
    </section>
  );
}

/** Column for the time after theatre, in the place of the monitor: where the patient is, the latest progress note, the orders and the moves. */
export function WardColumn({ facts, notes = [], maxH = 322 }: { facts: HandoverFacts; notes?: string[]; maxH?: number }) {
  const { z1, z8, course } = facts;
  const note = course.find((row) => row.kind === "Progress note");
  const moves = course.filter((row) => row.kind === "Move");
  const sets = z8.orders;
  return (
    <section data-zone="ward" className="flex min-h-0 min-w-0 flex-col border border-zinc-700 bg-[#0c0f10] px-2 py-1.5 text-zinc-200" style={{ maxHeight: maxH }}>
      <Head>On the ward</Head>
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden pr-1 text-[12px] leading-snug" data-scroll>
        {z1.where && <p data-row="where" className="mb-1"><span className="text-zinc-500">Now in </span><span className="text-[15px] font-bold text-zinc-50">{z1.where}</span>{z1.whereSince && <span className="text-zinc-400"> since {z1.whereSince}</span>}</p>}
        <SoFar facts={facts} showUnder65 />
        {notes.map((line) => <p key={line} data-row={/^Lines/.test(line) ? "lines" : /^Blood loss/.test(line) ? "blood-loss" : /^Red cells/.test(line) ? "blood" : "airway"} className="py-0.5 text-[12px] font-semibold text-zinc-200">{line}</p>)}
        {note && (
          <div data-row="progress-note" className="mb-1 border-t border-zinc-800 pt-1">
            <p className="font-mono text-[9px] uppercase tracking-wide text-zinc-500">Latest progress note, {note.at}{note.by ? `, ${note.by}` : ""}</p>
            <p className="whitespace-pre-line break-words text-zinc-100">{note.text}</p>
          </div>
        )}
        {sets.length > 0 && (
          <div data-row="orders" className="mb-1 border-t border-zinc-800 pt-1">
            {sets.map((set, i) => (
              <div key={`${set.at ?? "none"}-${i}`} data-orders className="mb-1">
                <p className="font-mono text-[9px] uppercase tracking-wide text-zinc-500">{set.written ? `Orders written ${set.written}` : "Orders"}</p>
                {set.lines.map((line, k) => <p key={`${k}-${line}`} className="whitespace-pre-line break-words text-zinc-100">{line}</p>)}
              </div>
            ))}
          </div>
        )}
        {moves.length > 0 && (
          <div data-row="moves" className="border-t border-zinc-800 pt-1">
            <p className="font-mono text-[9px] uppercase tracking-wide text-zinc-500">Moves</p>
            {moves.map((row) => <p key={row.t} className="flex gap-1.5"><span className="shrink-0 font-mono text-zinc-400">{row.at}</span><span className="min-w-0 flex-1 break-words text-zinc-100">{row.text}</span></p>)}
          </div>
        )}
      </div>
    </section>
  );
}
