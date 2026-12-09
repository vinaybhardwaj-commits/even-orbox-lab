"use client";

import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import type { CasePack } from "@/lib/case-types";
import type { SavedNote } from "@/lib/risk";
import { roomClock } from "@/lib/milestones";
import { handoverFacts, stampOf, type HandoverFacts } from "@/lib/handover/facts";
import type { LiveExtras } from "@/lib/handover/feed";
import { bloodMarks, givenAt, holdsGiven, type GivenView } from "@/lib/handover/given";
import { aroundAt, channelsOf, cleanSamples, domainOf, filmBars, jumpsOf, monitorAt, oldAt, type Jump } from "@/lib/handover/timeline";
import { filmPictureAt, nextClipAfter } from "@/lib/handover/film";
import { aboutRecord, ruleSummary, SUMMARY_ORDER } from "@/lib/handover/rule-summary";
import { isSummaryText } from "@/lib/summary-rules";
import { refusal } from "@/lib/handover/summary-guard";
import { recordV2 } from "@/lib/record-v2";
import type { WaveChannel } from "@/lib/wave-types";
import { resolveNoteSheet } from "@/lib/note-agent";
import { ClockContext } from "@/components/timeline/clock";
import { AirwayColumn, AroundColumn, GivenColumn, MonitorColumn, WardColumn } from "./state-columns";
import { cursorKey, TimelineView, type Scale } from "./timeline-view";
import { FilmPanel } from "./film-panel";
import { airwayLine, lineWords, withAnaesRecord, type AnaesRecord } from "@/lib/anaes-record/model";
import { beforeOf, detectedMonitors, plannedOf } from "@/lib/anaes-record/plan";
import { useAnaesRecord } from "./record/use-record";
import { PacBlock, PacPhone } from "./pac-block";
import { clampPct, DOCK_DEFAULT, RecordDock, RecordPhonePanel } from "./record/record-layer";
import type { RecCtx } from "./record/ui";
import { proposeTimes, proposeTotals, recordPlan } from "@/lib/anaes-record/close";
import { blockView, techniqueOf } from "@/lib/anaes-record/technique";
import { drugOf, nameWords, unitLabel } from "@/lib/anaes-record/vocab";
import { BlockColumn, BlockPhone, BreathingColumn } from "./technique-panels";

type RecordPlanView = ReturnType<typeof recordPlan>;

/**
 * Handover surface: ONE time cursor. A patient bar, the warning lines that fire at the cursor, the timeline of the whole case with the cursor on it,
 * the state of the patient at the cursor in four columns, and below them the handover summary, the PAC, the plan and the scores.
 * Props: `pack`; `now` (the time the cursor starts at, case ms; default the end of the case); `onSeek` (told of every move of the cursor);
 * `extras` (what the live board adds); `showDraft` (entries of triggers.ts that V has not ratified; the /dev route only);
 * `onOpenFilm(ms)` (a press on the picture of the film panel opens the large film at that time; without it the picture is not a button).
 * A pack that holds film has the film panel beside the timeline: the picture at the cursor, its time, the phase and the caption. A press on a bar of the film lane moves the cursor.
 * The surface fills its parent and scrolls inside it: the patient bar, the warning lines, the timeline and the state row are the first screen.
 */
type SurfaceProps = { pack: CasePack; now?: number; onSeek?: (ms: number) => void; extras?: LiveExtras | null; showDraft?: boolean; onOpenFilm?: (ms: number) => void };

/** True from 760 px wide (tablets in portrait too): the dock. Under it the record is a screen of its own. Starts true so the first paint equals the server's. */
function useWide(): boolean {
  const [wide, setWide] = useState(true);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 760px)");
    const read = () => setWide(query.matches);
    read();
    query.addEventListener("change", read);
    return () => query.removeEventListener("change", read);
  }, []);
  return wide;
}

/**
 * The Handover surface and the anaesthesia record. The record's entries join the interventions of the pack (source "log") before the page reads them,
 * so the lane, the totals, the last items and the lines of the page show them through the code that exists. With no entry the pack is passed on as it is.
 */
export function HandoverSurface(props: SurfaceProps) {
  const base = props.pack;
  const caseId = base.manifest.case_id;
  const api = useAnaesRecord(caseId, true);
  // The address ?record=1 opens the Handover with Record on (read after hydration, so the first paint equals the server's); the switch overrides it.
  const fromAddress = useSyncExternalStore(() => () => undefined, () => /[?&]record=1\b/.test(window.location.search), () => false);
  const [chosen, setRecordOn] = useState<boolean | null>(null);
  const recordOn = chosen ?? fromAddress;
  // The close-out total of blood loss is the anaesthetist's own figure: one of the four sources of the range, never written over another.
  const pack = useMemo(() => withAnaesRecord(base, api.record), [base, api.record]);
  return <HandoverInner {...props} pack={pack} basePack={base} api={api} recordOn={recordOn} onRecord={setRecordOn} wide={useWide()} />;
}

function HandoverInner({ pack, basePack, api, recordOn, onRecord, wide, now, onSeek, extras = null, showDraft = false, onOpenFilm }: SurfaceProps & { basePack: CasePack; api: ReturnType<typeof useAnaesRecord>; recordOn: boolean; onRecord: (on: boolean) => void; wide: boolean }) {
  const caseId = pack.manifest.case_id;
  const domain = useMemo(() => domainOf(pack), [pack]);
  const samples = useMemo(() => cleanSamples(pack.physio), [pack.physio]);
  const channels = useMemo(() => channelsOf(samples), [samples]);
  const jumps = useMemo(() => jumpsOf(pack, domain), [pack, domain]);
  const [scale, setScale] = useState<Scale>(now !== undefined && now > domain.left && domain.stay ? "stay" : "theatre");
  const view = scale === "stay" && domain.stay ? domain.stay : { from: domain.from, to: domain.to };
  const [cursor, setCursorRaw] = useState(() => Math.min(domain.stay?.to ?? domain.to, Math.max(domain.stay?.from ?? domain.from, now ?? domain.left)));
  const [playing, setPlaying] = useState(false);
  // The film panel plays the film at normal speed and the cursor follows it; any other move of the cursor stops it.
  const [filmPlaying, setFilmPlaying] = useState(false);
  const told = useRef(onSeek);
  useEffect(() => { told.current = onSeek; });
  const setCursor = useCallback((t: number) => {
    // Whole milliseconds: a cursor placed by a pointer is the same time the keys and the chips would give.
    const next = Math.round(Math.min(view.to, Math.max(view.from, t)));
    setFilmPlaying(false);
    setCursorRaw(next);
    told.current?.(next);
  }, [view.from, view.to]);
  /** The film moves the cursor (1 s per second): the film keeps playing. */
  const followFilm = useCallback((t: number) => {
    const next = Math.round(Math.min(view.to, Math.max(view.from, t)));
    setCursorRaw(next);
    told.current?.(next);
  }, [view.from, view.to]);

  // Reads the saved note (its blood loss) and the wave index (a central line, the waves) of the open case.
  const rootRef = useRef<HTMLDivElement>(null);
  const [saved, setSaved] = useState<{ forCase: string; note: SavedNote } | null>(null);
  const [index, setIndex] = useState<{ forCase: string; cvpAt: number | null; waves: boolean; channels: WaveChannel[] } | null>(null);
  const real = pack.manifest.flag === "real";
  useEffect(() => {
    let active = true;
    const read = async (url: string) => {
      const response = await fetch(url).catch(() => null);
      if (!response) return null;
      const body = await response.text(); // always read: an unread body keeps the page from going idle
      if (!response.ok) return null;
      try { return JSON.parse(body); } catch { return null; }
    };
    if (real && resolveNoteSheet(pack.manifest)) {
      read(`/api/note-agent?sessionId=risk-block&caseId=${encodeURIComponent(caseId)}`).then((body: { saved?: boolean; state?: { lines?: { slot: string; text: string; value?: string; source?: string }[]; picks?: Record<string, number>; signed?: boolean } } | null) => {
        if (active) setSaved({ forCase: caseId, note: body?.saved && body.state?.lines ? { lines: body.state.lines, picks: body.state.picks, signed: body.state.signed === true } : null });
      });
    }
    if (!pack.hasWaves) return () => { active = false; };
    read(`/api/cases/${encodeURIComponent(caseId)}/waves/index`).then((body: { channels?: WaveChannel[] } | null) => {
      const channel = body?.channels?.find((item) => item.id === "cvp");
      if (active) setIndex({ forCase: caseId, cvpAt: real && channel ? (typeof channel.t0_rel_ms === "number" ? channel.t0_rel_ms : 0) : null, waves: Boolean(body?.channels?.length), channels: body?.channels ?? [] });
    });
    return () => { active = false; };
  }, [caseId, real, pack.hasWaves, pack.manifest]);
  const savedNote = saved?.forCase === caseId ? saved.note : null;
  const cvpAt = pack.hasWaves && index?.forCase === caseId ? index.cvpAt : null;
  const waves = Boolean(pack.hasWaves) && index?.forCase === caseId && index.waves;
  const waveChannels = pack.hasWaves && index?.forCase === caseId ? index.channels : [];

  // The heavy part (every fact of the screen) follows the cursor a frame behind while it is dragged or played; the numbers of the monitor never wait.
  const at = useDeferredValue(cursor);
  const facts = useMemo(() => handoverFacts(pack, at, { saved: savedNote, cvp: cvpAt !== null, cvpAt, extras, draft: showDraft }), [pack, at, savedNote, cvpAt, extras, showDraft]);
  const clock = useCallback((t: number) => roomClock(pack, t) ?? `${Math.floor(t / 60000)} min`, [pack]);
  // An ISO time of the record as the case clock shows it (the same helper as every entry time).
  const planClock = useCallback((iso: string) => clock(Date.parse(iso) - Date.parse(pack.manifest.clock.t0)), [clock, pack.manifest.clock.t0]);
  const monitor = useMemo(() => monitorAt(samples, cursor), [samples, cursor]);
  const oldNumbers = useMemo(() => oldAt(samples, cursor, monitor), [samples, cursor, monitor]);
  const recordLines = useMemo(() => lineWords(api.record), [api.record]);
  const given = useMemo(() => givenAt(pack, facts, at, { saved: savedNote, cvp: cvpAt !== null, recordLines }), [pack, facts, at, savedNote, cvpAt, recordLines]);
  const bloodMarkList = useMemo(() => bloodMarks(pack, { saved: savedNote, cvp: cvpAt !== null }), [pack, savedNote, cvpAt]);
  const around = useMemo(() => aroundAt(pack, at), [pack, at]);
  // The film panel: the picture at the cursor itself (not the deferred time), so the picture never lags the cursor line.
  const holdsFilm = useMemo(() => filmBars(pack).length > 0, [pack]);
  const picture = useMemo(() => filmPictureAt(pack, cursor), [pack, cursor]);
  // The film play button: from the picture under the cursor; where no film is, from the start of the next clip. A clip at its end plays again from its start.
  const playFilm = () => {
    if (filmPlaying) { setFilmPlaying(false); return; }
    setPlaying(false);
    if (picture.state === "fresh") {
      // A short clip at its end plays again from its start; a tape (5 min or more) stays at its end.
      if (picture.clip.t_end - cursor < 1500) {
        if (picture.clip.t_end - picture.clip.t_start >= 300000) return;
        followFilm(picture.clip.t_start);
      }
    } else {
      const next = nextClipAfter(pack, cursor);
      if (!next) return;
      followFilm(next.t_start);
    }
    setFilmPlaying(true);
  };

  // Play: the cursor runs at 60 times the speed of the clock, and stops at the end of the view.
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => {
      setCursorRaw((held) => {
        const next = Math.min(view.to, held + 6000);
        if (next >= view.to) setPlaying(false);
        return next;
      });
    }, 100);
    return () => window.clearInterval(timer);
  }, [playing, view.to]);
  const togglePlay = () => { if (cursor >= view.to) setCursor(view.from); setFilmPlaying(false); setPlaying((value) => !value); };

  const jump = (item: Jump) => {
    if (item.t > domain.to + 1000 && domain.stay) setScale("stay");
    setPlaying(false);
    setFilmPlaying(false);
    setCursorRaw(Math.round(item.t));
    told.current?.(Math.round(item.t));
  };
  const changeScale = (next: Scale) => {
    setScale(next);
    setFilmPlaying(false);
    if (next === "theatre") setCursorRaw((held) => Math.min(domain.to, Math.max(domain.from, held)));
  };

  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (/^(?:input|textarea|select)$/i.test(target.tagName) || target.isContentEditable) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const next = cursorKey(event, cursor, view);
    if (next === null) return;
    if (next === "play") {
      if (/^(?:button|a)$/i.test(target.tagName)) return; // a button keeps its own space
      event.preventDefault();
      togglePlay();
      return;
    }
    event.preventDefault();
    setPlaying(false);
    setCursor(next);
  };

  const opDate = useMemo(() => stampOf(pack, domain.on)?.split(" ").slice(0, 2).join(" ") ?? null, [pack, domain.on]);
  // The height the state row may have above the fold: what the root shows, less what lies above the timeline and the least the timeline keeps (45 % of the viewport).
  // When it is short the waves give way first (Monitor column), then the tiles of the ventilator tighten; the numbers are never given up.
  const [avail, setAvail] = useState<number | null>(null);
  const watchHeld = facts.z7.lines.length > 0;
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const measure = () => {
      const tl = root.querySelector<HTMLElement>('[data-zone="timeline"]');
      if (!tl) return;
      const top = tl.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop;
      setAvail(Math.max(170, Math.floor(root.clientHeight - top - (parseFloat(getComputedStyle(tl).minHeight) || 0) - 8)));
    };
    const watch = new ResizeObserver(measure);
    watch.observe(root);
    for (const element of root.querySelectorAll('[data-fold] > :not([data-state-row])')) watch.observe(element);
    return () => watch.disconnect();
  }, [watchHeld, scale]);
  const maxH = avail ?? 400;
  const closed = facts.z1.discharge !== null;
  const ended = facts.moment.ended;
  // The technique of the case (Set-up card, the pack's technique items, the booking, the machine in Standby) and what the Block panel and the summary read from it.
  const tech = useMemo(() => techniqueOf(basePack, api.record), [basePack, api.record]);
  const blockHeld = tech.neuraxial || tech.block;
  const blockV = useMemo(() => blockView({ tech, record: api.record, items: pack.interventions ?? [], t0: pack.manifest.clock.t0, cursor: at, ended, clock, route: (name) => drugOf(name)?.route, nameWords, unitLabel }), [tech, api.record, pack.interventions, pack.manifest.clock.t0, at, ended, clock]);
  // A case that is not general says its technique and block in the second sentence of the summary, in the place of the ventilator.
  const techSentence = !tech.general ? blockV.sentence : null;
  const [lines, setLines] = useState<string[]>([]);
  const [draftLine, setDraftLine] = useState("");
  const warning = facts.z7.lines;
  const after = facts.moment.after;
  const showMonitor = !after && Object.values(channels).some(Boolean) && (cursor <= domain.to + 60000 || Object.values(monitor).some((value) => value !== null));
  const showWard = after && Boolean(facts.z1.where || facts.course.length || facts.z8.orders.length);
  const ventHeld = Boolean(facts.z3) && (!after || Boolean(facts.z3?.off));
  const recordAirway = airwayLine(api.record);
  const showBreathing = tech.breathing;
  const showBlock = blockHeld && blockV.rows.length > 0;
  const showAirway = !tech.localOnly && !showBreathing && (ventHeld || recordAirway !== null);
  const aroundHeld = around.speech.length + around.events.length + around.alarms.length > 0;
  const showAround = aroundHeld;
  // A column with one line joins its neighbour: the line goes under the numbers of the monitor (or, with no monitor, under the ward).
  const givenCount = given.rows.length + given.last.length + (given.lines.length ? 1 : 0) + (given.position ? 1 : 0) + (given.labs !== null ? 1 : 0);
  const givenThin = givenCount <= 1 && given.last.length === 0;
  const showGiven = (holdsGiven(pack) || givenCount > 0) && !givenThin && givenCount > 0;
  const notes = [
    givenThin && givenCount === 1 ? (given.lines.length ? `Lines in place ${given.lines.join(", ")}` : given.position ? `Position ${given.position}` : given.rows.length ? `${given.rows[0].label} ${given.rows[0].range ?? given.rows[0].value}${given.rows[0].source ? ` (${given.rows[0].source})` : ""}` : "") : "",
    !showAirway && !showBreathing && !tech.localOnly && facts.z2.airway ? `Airway before surgery ${facts.z2.airway}` : "",
  ].filter(Boolean);
  const showFilm = holdsFilm && !after; // after theatre the panel is not drawn
  const columns = [showMonitor, showWard, showAirway, showBreathing, showBlock, showGiven, showAround].filter(Boolean).length;
  const t3 = warning.some((item) => item.id === "T3");
  // The 65 mmHg limit is an adult limit: under 16 years no line, shading, mark or row of it.
  const child = facts.z1.age !== null && facts.z1.age < 16;

  // ---- the anaesthesia record: the context its panels read ----
  const planned = useMemo(() => plannedOf(basePack), [basePack]);
  const before = useMemo(() => beforeOf(basePack), [basePack]);
  const monitorsHeld = useMemo(() => detectedMonitors(basePack), [basePack]);
  // The divider: the dock takes `dockPct` of the surface (kept in this browser). The page above it flows sideways in columns of the height that is left.
  const stored = useSyncExternalStore(() => () => undefined, () => { try { return window.localStorage.getItem("orbox-dock-pct"); } catch { return null; } }, () => null);
  const [chosenPct, setChosenPct] = useState<number | null>(null);
  const dockPct = chosenPct ?? (stored !== null && Number.isFinite(Number(stored)) ? clampPct(Number(stored)) : DOCK_DEFAULT);
  const setDockPct = (value: number) => { setChosenPct(value); try { window.localStorage.setItem("orbox-dock-pct", String(Math.round(value * 10) / 10)); } catch { /* the page works without it */ } };
  const flowMode = recordOn && wide;
  const [rootH, setRootH] = useState(0);
  const [more, setMore] = useState(false);
  const [notice, setNotice] = useState("");
  const flowRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = rootRef.current;
    const flow = flowRef.current;
    if (!flowMode || !root || !flow) return;
    const measure = () => { setRootH(root.clientHeight); setMore(flow.scrollLeft + flow.clientWidth < flow.scrollWidth - 4); };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(root); watch.observe(flow);
    for (const child of Array.from(flow.children)) watch.observe(child);
    flow.addEventListener("scroll", measure, { passive: true });
    return () => { watch.disconnect(); flow.removeEventListener("scroll", measure); };
  }, [flowMode, dockPct, scale, columns, facts.course.length]);
  const dockPx = Math.round((dockPct / 100) * rootH);
  const flowH = Math.max(120, rootH - dockPx);
  // The "More to the right" cue has a strip of its own under the columns: it never lies on text. The strip is always kept while
  // the page runs sideways, so the columns' height never depends on the scroll position (a strip that came and went at the right
  // edge changed the height, the PAC column's width with it, and the edge moved back and forth on every scroll).
  const cueH = 22;
  const colH = Math.max(170, flowH - cueH - 12);
  // An entry that changes a column that is off screen says so for 3 s.
  const watched = useRef<{ rev: number; given: string; airway: string | null; plan: string; block: string } | null>(null);
  const noticeTimer = useRef(0);
  useEffect(() => {
    if (!api.ready) return;
    const now = { rev: api.record.rev, given: JSON.stringify([given.rows, given.last, given.lines, given.position]), airway: recordAirway, plan: JSON.stringify(recordPlan(api.record, planClock)), block: JSON.stringify(blockV.rows) };
    const before = watched.current;
    watched.current = now;
    const flow = flowRef.current;
    if (!before || before.rev === now.rev || !flowMode || !flow) return;
    const out = (name: string) => { const column = flow.querySelector<HTMLElement>(`[data-col="${name}"]`); return Boolean(column) && column!.getBoundingClientRect().left >= flow.getBoundingClientRect().right - 8; };
    const named = [before.given !== now.given && out("given") ? "Given and lost" : "", before.airway !== now.airway && out("airway") ? "Airway and ventilator" : "", before.plan !== now.plan && out("plan") ? "Plan and open items" : "", before.block !== now.block && out("block") ? "Block" : ""].filter(Boolean);
    if (!named.length) return;
    window.clearTimeout(noticeTimer.current);
    window.setTimeout(() => setNotice(`${named.join(", ")} updated`), 0);
    noticeTimer.current = window.setTimeout(() => setNotice(""), 3000);
  });
  // The close-out reads the page at the end of the case: the facts and the Given and lost view there (worked out only while Record is on).
  const closeView = useMemo(() => {
    if (!recordOn) return null;
    const end = handoverFacts(pack, domain.left, { saved: savedNote, cvp: cvpAt !== null, cvpAt, extras, draft: showDraft });
    const baseJumps = jumpsOf(basePack, domain);
    return {
      given: givenAt(pack, end, domain.left, { saved: savedNote, cvp: cvpAt !== null, recordLines }),
      times: proposeTimes(pack.interventions ?? [], { induction: baseJumps.find((item) => item.id === "induction")?.t ?? null, incision: baseJumps.find((item) => item.id === "incision")?.t ?? null, ventilatorOff: end.z3?.off?.since ?? null, caseEnd: domain.left }),
    };
  }, [recordOn, pack, basePack, domain, savedNote, cvpAt, extras, showDraft, recordLines]);
  const proposals = useMemo(() => (closeView ? { times: closeView.times, totals: proposeTotals(closeView.given) } : { times: { anaes_start: null, anaes_end: null, surgery_start: null, surgery_end: null }, totals: { crystalloid: { value: null, text: "", source: "" }, red_cells: { value: null, text: "", source: "" }, plasma: { value: null, text: "", source: "" }, platelets: { value: null, text: "", source: "" }, urine: { value: null, text: "", source: "" }, loss: { value: null, text: "", source: "" } } }), [closeView]);
  const heard = useMemo(() => basePack.events.filter((event) => event.kind === "drugs/fluids" || event.kind === "haemostasis/blood loss").map((event) => ({ id: event.id, t: event.t_start, kind: event.kind as "drugs/fluids" | "haemostasis/blood loss", text: event.label })), [basePack.events]);
  const plan = useMemo(() => recordPlan(api.record, planClock), [api.record, planClock]);
  const recCtx: RecCtx = { caseId, t0: pack.manifest.clock.t0, cursor, clock, api, record: api.record, facts, given, detected: monitorsHeld.names, etco2Detected: monitorsHeld.etco2, planned, before, touch: !wide, domain: { from: domain.from, to: domain.to, left: domain.left }, proposals, heard, tech };
  if (recordOn && !wide) {
    const value = (key: "hr" | "spo2" | "etco2") => {
      const fresh = monitor[key];
      const old = oldNumbers[key];
      return fresh !== null ? { text: String(fresh), age: "now" } : old ? { text: old.text, age: agoShort(old.ageMs) } : null;
    };
    const pressure = monitor.sys !== null && monitor.dia !== null ? { text: `${monitor.sys}/${monitor.dia}`, age: "now" } : monitor.cuff ? { text: `${monitor.cuff.sys}/${monitor.cuff.dia}`, age: agoShort(monitor.cuff.ageMs) } : oldNumbers.pressure ? { text: oldNumbers.pressure.text, age: agoShort(oldNumbers.pressure.ageMs) } : null;
    const measured = [["HR", value("hr")], ["BP", pressure], ["SpO₂", value("spo2")], ["EtCO₂", facts.z3?.off ? null : value("etco2")]] as const;
    const who = [facts.z1.patient, facts.z1.age !== null && !/\d/.test(facts.z1.patient ?? "") ? `${facts.z1.age} years` : null].filter(Boolean).join(", ");
    return (
      <ClockContext.Provider value={pack.manifest.clock.t0}>
        <div data-handover data-record-phone data-case={caseId} data-cursor-now={Math.round(cursor)} className="box-border h-full w-full overflow-y-auto overflow-x-hidden bg-zinc-100 p-2 pb-6 text-zinc-900">
          <div className="flex min-w-0 flex-col gap-2">
            <section data-rec-header className="min-w-0 border border-zinc-300 bg-white p-2">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1"><p className="break-words text-[14px] font-bold leading-tight">{who}</p><p className="break-words text-[13px] font-semibold leading-tight text-zinc-800">{facts.z1.operation}</p></div>
                <button type="button" data-rec-off onClick={() => onRecord(false)} style={{ fontSize: 13 }} className="min-h-11 shrink-0 rounded-sm border border-zinc-400 bg-white px-3 text-[13px] font-semibold">Record off</button>
              </div>
              <div className="mt-1 flex items-center gap-2">
                <span data-rec-clock className="font-mono text-[18px] font-bold">{clock(cursor)}</span>
                <button type="button" data-play onClick={togglePlay} aria-pressed={playing} style={{ fontSize: 14 }} className={`min-h-11 min-w-20 rounded-sm border px-3 text-[14px] font-semibold ${playing ? "border-emerald-500 bg-emerald-500 text-zinc-950" : "border-zinc-400 bg-white"}`}>{playing ? "Pause" : "Play 60×"}</button>
                <input type="range" aria-label="Case time" data-rec-slider min={Math.round(view.from)} max={Math.round(view.to)} step={1000} value={Math.round(cursor)} onChange={(event) => { setPlaying(false); setCursor(Number(event.target.value)); }} className="min-h-11 min-w-0 flex-1" />
              </div>
            </section>
            <p data-rec-measured className="flex flex-wrap gap-x-3 gap-y-0.5 border border-zinc-300 bg-white px-2 py-1 font-mono text-[12px] font-semibold">
              {measured.map(([label, v]) => (v ? <span key={label} className="whitespace-nowrap">{label} {v.text}<span className="font-normal text-zinc-500"> {v.age === "now" ? "now" : v.age}</span></span> : null))}
              {measured.every(([, v]) => v === null) && <span className="font-normal text-zinc-500">No measured values at this time</span>}
            </p>
            {facts.z2.pac && <PacPhone pac={facts.z2.pac} record={api.record} caseMedications={facts.z2.pac.items.medications ? [] : facts.z2.medications} />}
            {showBlock && <BlockPhone rows={blockV.rows} />}
            <RecordPhonePanel ctx={recCtx} />
            <section data-rec-totals className="border border-zinc-300 bg-white px-2 py-1 text-[12px]">
              <p className="mb-0.5 font-mono text-[9px] font-bold uppercase tracking-[0.12em] text-zinc-500">Running totals</p>
              {given.rows.length ? given.rows.map((row, i) => <p key={`${row.id}-${i}`} className="flex justify-between gap-2 border-b border-zinc-100 py-0.5"><span className="text-zinc-600">{row.label}</span><span className="text-right font-semibold">{row.range ?? row.value}{row.source ? <span className="font-normal text-zinc-500"> ({row.source})</span> : null}</span></p>) : <p className="text-zinc-500">Nothing given or lost yet.</p>}
            </section>
          </div>
        </div>
      </ClockContext.Provider>
    );
  }

  const timelineEl = (fill: boolean) => {
    const timeline = <TimelineView adult={!child} etco2Off={Boolean(facts.z3?.off)} noVentLane={tech.noVentLane} pack={pack} bloodMarks={bloodMarkList} samples={samples} domain={domain} jumps={jumps} cursor={cursor} scale={scale} onScale={changeScale} onCursor={(t) => { setPlaying(false); setCursor(t); }} onJump={jump} playing={playing} onPlay={togglePlay} onFilmBar={(t) => { setPlaying(false); setCursor(t); }} recordSwitch={{ on: recordOn, onToggle: () => onRecord(!recordOn) }} fill={fill} />;
    // A pack that holds film: the timeline row is split, the timeline left and the film panel right (30 %). A pack with no film has the timeline alone.
    return holdsFilm ? (
      <div data-timeline-row className="flex min-h-0 flex-1 basis-0 gap-1">
        {timeline}
        {showFilm && <FilmPanel pack={pack} picture={picture} playing={filmPlaying} playable={picture.state === "fresh" || nextClipAfter(pack, cursor) !== null} onPlay={playFilm} onTick={followFilm} onEnd={() => setFilmPlaying(false)} onOpen={onOpenFilm} onJump={setCursor} />}
      </div>
    ) : timeline;
  };
  const stateColumns = (h: number) => (
    <>
      {showMonitor && <MonitorColumn pack={pack} monitor={facts.z3?.off ? { ...monitor, etco2: null } : monitor} old={facts.z3?.off ? { ...oldNumbers, etco2: undefined } : oldNumbers} channels={channels} cursor={cursor} playing={playing} waves={waves} waveChannels={waveChannels} facts={facts} showUnder65={!t3 && !child} notes={notes} maxH={h} />}
      {showWard && <WardColumn facts={facts} notes={notes} maxH={h} />}
      {showAirway && <AirwayColumn facts={facts} maxH={h} compact={h < 300} recordLine={recordAirway} />}
      {showBreathing && <BreathingColumn tech={tech} record={api.record} monitor={monitor} old={oldNumbers} t0={pack.manifest.clock.t0} cursor={cursor} clock={clock} airwayBefore={facts.z2.airway ?? null} recordLine={recordAirway} maxH={h} />}
      {showBlock && <BlockColumn rows={blockV.rows} maxH={h} />}
      {showGiven && <GivenColumn given={given} clock={clock} maxH={h} />}
      {showAround && <AroundColumn around={around} clock={clock} maxH={h} />}
    </>
  );
  const summaryEl = <Summary technique={techSentence} techniqueAdds={!tech.breathing} facts={facts} given={given} clock={clock} mapNow={(() => { const m = monitorAt(samples, at); return m.map ?? m.cuff?.map ?? null; })()} date={opDate} />;
  const planEl = (part: "both" | "plan" | "scores") => <Plan part={part} facts={facts} ordersInWard={showWard} lines={lines} closed={closed} draftLine={draftLine} onDraft={setDraftLine} onAdd={(value) => { setLines((held) => [...held, value]); setDraftLine(""); }} ended={ended} recordPlan={plan} />;

  if (flowMode) {
    const col = (name: string, width: number | string, child: ReactNode) => <div key={name} data-col={name} className="flex h-full shrink-0 flex-col overflow-y-auto overflow-x-hidden" style={{ width }}>{child}</div>;
    const scoresHeld = Boolean(facts.z7.scores) && ended;
    return (
      <ClockContext.Provider value={pack.manifest.clock.t0}>
        <div ref={rootRef} data-handover data-record-flow data-case={caseId} data-now={Math.round(at)} data-cursor-now={Math.round(cursor)} tabIndex={-1} onKeyDown={onKey} className="relative box-border h-full w-full overflow-hidden bg-zinc-100 text-zinc-900 outline-none">
          {/* A scrollbar that is always drawn (not the overlay one that hides until it is used): the page runs sideways. */}
          <style>{"[data-flow]::-webkit-scrollbar{height:12px}[data-flow]::-webkit-scrollbar-track{background:#d4d4d8}[data-flow]::-webkit-scrollbar-thumb{background:#71717a;border-radius:6px;border:2px solid #d4d4d8}"}</style>
          <div ref={flowRef} data-flow className="flex gap-1 overflow-x-auto overflow-y-hidden p-1" style={{ height: flowH - cueH, overscrollBehaviorX: "contain" }}>
            <div data-col="timeline" className="flex h-full shrink-0 flex-col gap-1" style={{ width: "calc(100% - 8px)" }}>
              <PatientBar pack={pack} facts={facts} />
              {warning.length > 0 && <WatchStrip lines={warning} />}
              {timelineEl(true)}
            </div>
            {showMonitor && col("monitor", waves ? 560 : 440, <MonitorColumn pack={pack} monitor={facts.z3?.off ? { ...monitor, etco2: null } : monitor} old={facts.z3?.off ? { ...oldNumbers, etco2: undefined } : oldNumbers} channels={channels} cursor={cursor} playing={playing} waves={waves} waveChannels={waveChannels} facts={facts} showUnder65={!t3 && !child} notes={notes} maxH={colH} />)}
            {showWard && col("ward", 440, <WardColumn facts={facts} notes={notes} maxH={colH} />)}
            {showAirway && col("airway", 420, <AirwayColumn facts={facts} maxH={colH} compact={colH < 300} recordLine={recordAirway} />)}
            {showBreathing && col("airway", 420, <BreathingColumn tech={tech} record={api.record} monitor={monitor} old={oldNumbers} t0={pack.manifest.clock.t0} cursor={cursor} clock={clock} airwayBefore={facts.z2.airway ?? null} recordLine={recordAirway} maxH={colH} />)}
            {showBlock && col("block", 420, <BlockColumn rows={blockV.rows} maxH={colH} />)}
            {showGiven && col("given", 420, <GivenColumn given={given} clock={clock} maxH={colH} />)}
            {showAround && col("around", 420, <AroundColumn around={around} clock={clock} maxH={colH} />)}
            {col("summary", 420, summaryEl)}
            {(facts.z2.pac || facts.z2.asa || facts.z2.diagnosis || facts.z2.plannedOperation || facts.z2.history || facts.z2.plan || facts.z2.baseline || facts.z2.fasting || facts.z2.comorbidities.length + facts.z2.medications.length + facts.z2.allergies.length > 0) && col("before", "max-content", <Before facts={facts} record={api.record} maxH={colH} />)}
            {col("plan", 420, planEl("plan"))}
            {scoresHeld && col("scores", 420, planEl("scores"))}
            {facts.course.length > 0 && col("course", 520, <CourseZone facts={facts} onSeek={setCursor} />)}
          </div>
          {(more || notice) && (
            <button type="button" data-flow-cue aria-label="More to the right: scroll one column" onClick={() => flowRef.current?.scrollBy({ left: 440, behavior: "smooth" })} className="absolute right-3 z-30 flex items-center gap-1 rounded-sm bg-zinc-900/90 px-1.5 text-white shadow" style={{ top: Math.max(8, flowH - 22), height: 20 }}>
              <span className="text-[10px] font-semibold leading-none" style={{ fontSize: 10 }}>{notice || "More to the right"}</span>
              <span aria-hidden className="text-[14px] leading-none" style={{ fontSize: 14 }}>›</span>
            </button>
          )}
          <RecordDock ctx={recCtx} heightPx={dockPx} pct={dockPct} onPct={setDockPct} surface={rootRef} />
        </div>
      </ClockContext.Provider>
    );
  }

  return (
    <ClockContext.Provider value={pack.manifest.clock.t0}>
      <div ref={rootRef} data-handover data-case={caseId} data-now={Math.round(at)} data-cursor-now={Math.round(cursor)} tabIndex={-1} onKeyDown={onKey} className="box-border h-full w-full min-w-[1100px] overflow-y-auto overflow-x-hidden bg-zinc-100 p-1 text-zinc-900 outline-none">
        <div className="flex min-h-full flex-col gap-1" data-fold>
          <PatientBar pack={pack} facts={facts} />
          {warning.length > 0 && <WatchStrip lines={warning} />}
          {timelineEl(false)}
          {columns > 0 && (
            <div data-state-row className="grid shrink-0 gap-1" style={{ gridTemplateColumns: [showMonitor ? `minmax(0, ${waves ? 1.7 : 1.1}fr)` : "", showWard ? "minmax(0, 1.3fr)" : "", showAirway ? `minmax(0, ${maxH < 300 ? 1.3 : 1}fr)` : "", showBreathing ? "minmax(0, 1fr)" : "", showBlock ? "minmax(0, 1fr)" : "", showGiven ? "minmax(0, 1.05fr)" : "", showAround ? "minmax(0, 1fr)" : ""].filter(Boolean).join(" "), alignItems: "start" }}>
              {stateColumns(maxH)}
            </div>
          )}
        </div>
        <div className="mt-1.5 flex flex-col gap-1.5" data-below>
          {summaryEl}
          <div className="grid grid-cols-12 gap-1.5">
            <Before facts={facts} record={api.record} />
            {planEl("both")}
          </div>
          {facts.course.length > 0 && <CourseZone facts={facts} onSeek={setCursor} />}
        </div>
      </div>
    </ClockContext.Provider>
  );
}

/** "6 min ago" for the age of a measured value. */
const agoShort = (ms: number) => `${Math.max(1, Math.round(ms / 60000))} min ago`;

// ---- L0 and L1 -------------------------------------------------------------------------------------------------------

function PatientBar({ pack, facts }: { pack: CasePack; facts: HandoverFacts }) {
  const { z1, z8, moment } = facts;
  const who = [z1.patient, z1.age !== null && !/\d/.test(z1.patient ?? "") ? `${z1.age} years` : null, z1.sex && !new RegExp(`\\b${z1.sex}\\b`, "i").test(z1.patient ?? "") ? z1.sex : null].filter(Boolean).join(", ");
  const side = moment.ended ? recordV2(pack).otNote?.side : undefined;
  const operation = side && !new RegExp(`\\b${side}\\b`, "i").test(z1.operation) ? `${z1.operation}, ${side}` : z1.operation;
  const stage = moment.after ? (z1.where ? `After theatre, ${z1.where}` : "After theatre") : moment.ended ? "Case end" : z1.before ? "Before theatre" : `In theatre${z1.stage && z1.stage !== "On the table" && !/^Before the patient/.test(z1.stage) ? `, ${z1.stage}` : ""}`;
  return (
    <section data-zone="Z1" className="flex shrink-0 flex-wrap items-baseline gap-x-4 gap-y-0.5 border border-zinc-300 bg-white px-3 py-1.5">
      <p className="min-w-0 break-words text-sm font-bold leading-tight" data-z1="patient">{who}</p>
      <p className="min-w-0 flex-1 break-words text-[13px] font-semibold leading-tight text-zinc-800" data-z1="operation">{operation}</p>
      <p className="shrink-0 text-[12px] font-bold text-zinc-900" data-z1="stage">{stage}</p>
      <p className="shrink-0 text-[11px] text-zinc-700">
        {z1.nowAt && <span className="font-mono" data-z1="now-at">{z1.nowAt}</span>}
        {z1.minutes !== null && <>{z1.nowAt ? ", " : ""}<span data-z1="minutes">{z1.minutes} min on the table</span></>}
        {z1.minutes === null && z1.monitorMinutes !== null && <>{z1.nowAt ? ", " : ""}<span data-z1="minutes">{z1.monitorMinutes} min on the table</span></>}
        {z8.destination && !moment.after && <>, <span data-z1="destination">{z8.destinationLabel} {z8.destination}</span></>}
      </p>
      {z1.discharge && <p data-z1="discharge" className="basis-full text-[11px] font-semibold">The patient was discharged at {z1.discharge}. This note is closed.</p>}
    </section>
  );
}

/** The recommendation lines that fire at the cursor, bold, in one strip. The data that fired a line is in its hover text. */
function WatchStrip({ lines }: { lines: HandoverFacts["z7"]["lines"] }) {
  return (
    <section data-zone="Z7" className="shrink-0 border-2 border-amber-500 bg-amber-100 px-3 py-1" aria-label="Watch for">
      <ul data-z7-lines className="flex flex-wrap gap-x-6 gap-y-0.5 text-[13px] font-bold leading-snug text-zinc-950">
        <li className="font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-amber-800">Watch for</li>
        {lines.map((item) => <li key={item.id} data-item data-trigger={item.id} title={item.basis}>{item.line}</li>)}
      </ul>
    </section>
  );
}

// ---- The summary -----------------------------------------------------------------------------------------------------

/** Every time of the facts as clock text ("19:22"): a field `t` (case ms) becomes `at`. The model never sees milliseconds. */
function withClock<T>(value: T, clock: (t: number) => string): T {
  if (Array.isArray(value)) return value.map((item) => withClock(item, clock)) as T;
  if (value && typeof value === "object") {
    // A zero or an empty value is no fact the screen shows: it is left out, so the model never writes "0 minutes".
    const kept = Object.entries(value as Record<string, unknown>).flatMap(([key, item]) => {
      if (item === 0 || item === null || item === undefined || item === "" || (Array.isArray(item) && item.length === 0)) return [];
      if (key === "t" && typeof item === "number") return [["at", clock(item)]];
      const inner = withClock(item, clock);
      // An object that held nothing is left out whole: the model is given the facts that exist and no empty key.
      return inner && typeof inner === "object" && !Array.isArray(inner) && Object.keys(inner).length === 0 ? [] : [[key, inner]];
    });
    return Object.fromEntries(kept) as T;
  }
  return value;
}

/** The facts the model reads, in the four parts of the spoken handover: no name, no series, no text written in the record, times as clock text. */
function modelFacts(facts: HandoverFacts, given: GivenView, clock: (t: number) => string, mapNow: number | null, date: string | null, technique: string | null, techniqueAdds: boolean) {
  const { z1, z2, z3, z4, z7, z8 } = facts;
  const after = facts.course.length > 0;
  const row = (id: string) => given.rows.find((item) => item.id === id)?.value ?? null;
  return withClock({
    order_of_sentences: SUMMARY_ORDER,
    patient_and_operation: { operation: z1.operation, age_years: z1.age, sex: z1.sex, operation_day: date, stage: z1.stage, now_at: z1.nowAt, minutes_on_table: z1.minutes },
    airway_and_breathing: technique !== null && !techniqueAdds ? { technique_and_block: technique, airway_before_surgery: z2.airway } : {
      ...(technique !== null ? { technique_and_block: technique } : {}),
      airway_before_surgery: z2.airway,
      off_the_ventilator_since: z3?.off?.sinceClock,
      // After theatre no ventilator value is stated.
      ...(after ? {} : z3?.off ? { last_machine_ventilation_at: z3.off.lastClock, last_values: z3.off.tiles } : { ventilator_now: z3?.tiles, ventilation_changes: z3?.marks.slice(-3) }),
    },
    circulation_blood_loss_and_given: {
      map_now: after ? undefined : mapNow, lowest_map_5_minute_median: z4?.lowestMap, lowest_heart_rate_5_minute_median: z4?.lowestHr, minutes_map_under_65: z4?.minutesUnder65,
      blood_loss: given.rows.find((item) => item.id === "blood-loss")?.range ?? row("blood-loss"), red_cells_given: row("blood"), plasma_given: row("plasma"), platelets_given: row("platelets"), crystalloid: row("crystalloid"), colloid: row("colloid"), urine: row("urine"), vasopressor_boluses: row("vasopressor"),
    },
    watch_and_plan: { warning_lines: z7.lines.map((item) => item.line), scores: z7.scores, destination: z8.destination, where_now: z1.where, where_since: z1.whereSince, pending: z8.pending },
  }, clock);
}

/** The value of `value` after it has stood still for `ms`. */
function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

function Summary({ facts, given, clock, mapNow, date, technique, techniqueAdds }: { techniqueAdds: boolean; facts: HandoverFacts; given: GivenView; clock: (t: number) => string; mapNow: number | null; date: string | null; technique: string | null }) {
  const [reader, setReader] = useState<"anaesthetist" | "intensivist">("anaesthetist");
  const [got, setGot] = useState<{ key: string; sentences: string[] } | null>(null);
  const hold = useMemo(() => JSON.stringify(modelFacts(facts, given, clock, mapNow, date, technique, techniqueAdds)), [facts, given, clock, mapNow, date, technique, techniqueAdds]);
  const key = `${facts.caseId}.${reader}.${hold}`;
  // The model is asked once the cursor has stood still for a moment: scrubbing never sends a request for each step.
  const request = useMemo(() => ({ key, hold, reader }), [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const asked = useSettled(request, 600);
  // A pack that holds no operation has nothing to open a spoken handover with: the rule summary stands, the model is not asked.
  const askable = Boolean(facts.z1.operation.trim()) && !aboutRecord.test(facts.z1.operation);
  useEffect(() => {
    if (!askable) return;
    const controller = new AbortController();
    fetch("/api/handover/summary", { method: "POST", signal: controller.signal, headers: { "content-type": "application/json" }, body: JSON.stringify({ caseId: facts.caseId, reader: asked.reader, facts: JSON.parse(asked.hold) }) })
      .then((response) => (response.ok ? response.json() : response.arrayBuffer().then(() => null)))
      .then((reply: { sentences?: string[] } | null) => setGot({ key: asked.key, sentences: reply?.sentences ?? [] }))
      .catch(() => undefined);
    return () => controller.abort();
  }, [asked, facts.caseId, askable]);
  const held = askable && got?.key === key ? got.sentences : [];
  // The spoken handover: the model text for exactly these facts; until it comes, or with no model, the same four parts built by rule.
  const byRule = useMemo(() => ruleSummary(facts, clock, given, { mapNow, date, technique, techniqueAdds }), [facts, clock, given, mapNow, date, technique, techniqueAdds]);
  const fired = facts.z7.lines.map((item) => item.line);
  const sentences = isSummaryText(held) && refusal(held, fired) === null ? held : isSummaryText(byRule) ? byRule : [];
  if (!sentences.length) return null;
  return (
    <section data-zone="summary" className="shrink-0 border border-zinc-300 bg-white px-3 py-1.5 text-[13px] leading-snug">
      <p data-summary>{sentences.join(" ")}</p>
      <p className="mt-0.5 flex gap-3 text-[11px] text-zinc-500">
        {(["anaesthetist", "intensivist"] as const).map((item) => (
          <button key={item} type="button" onClick={() => setReader(item)} className={item === reader ? "font-semibold text-zinc-900 underline" : "hover:underline"}>For the {item}</button>
        ))}
      </p>
    </section>
  );
}

// ---- L4 --------------------------------------------------------------------------------------------------------------

const Block = ({ id, title, span, children }: { id: string; title: string; span: string; children: ReactNode }) => (
  <section data-zone={id} className={`${span} min-w-0 border border-zinc-300 bg-white px-3 py-1.5`}>
    <h2 className="mb-1 font-mono text-[9px] font-bold uppercase tracking-[0.14em] text-zinc-500">{title}</h2>
    <div className="text-[12px] leading-snug">{children}</div>
  </section>
);

const Row = ({ label, children, id }: { label: string; children: ReactNode; id?: string }) => (
  <p data-item data-row={id ?? label} className="flex gap-1.5 break-inside-avoid py-px"><span className="w-28 shrink-0 text-zinc-500">{label}</span><span className="min-w-0 flex-1 break-words font-medium text-zinc-900">{children}</span></p>
);

/** Before surgery, from the PAC, in two columns. The airway is in the airway column, once. */
function Before({ facts, record, maxH }: { facts: HandoverFacts; record: AnaesRecord | null; maxH?: number }) {
  const { z2 } = facts;
  if (z2.pac) return <PacBlock pac={z2.pac} record={record} caseMedications={z2.pac.items.medications ? [] : z2.medications} maxH={maxH} />;
  const held = [z2.asa, z2.diagnosis, z2.plannedOperation, z2.history, z2.plan, z2.baseline, z2.fasting].some(Boolean) || z2.comorbidities.length + z2.medications.length + z2.allergies.length > 0;
  if (!held) return null;
  return (
    <Block id="Z2" title="Before surgery, from the PAC" span="col-span-7">
      <div data-z2 className="columns-2 gap-x-6">
        {z2.asa && <Row label="ASA">{z2.asa.replace(/^ASA\s*/i, "")}</Row>}
        {z2.diagnosis && <Row label="Diagnosis">{z2.diagnosis}</Row>}
        {z2.plannedOperation && <Row label="Planned operation">{z2.plannedOperation}</Row>}
        {z2.history && <Row label="History" id="history">{z2.history}</Row>}
        {z2.plan && <Row label="Plan">{z2.plan}</Row>}
        {z2.comorbidities.length > 0 && <Row label="Comorbidities">{z2.comorbidities.join(", ")}</Row>}
        {z2.medications.length > 0 && <Row label="Medication">{z2.medications.join(", ")}</Row>}
        {z2.allergies.length > 0 && <Row label="Allergies">{z2.allergies.join(", ")}</Row>}
        {z2.baseline && <Row label="Baseline">{z2.baseline}</Row>}
        {z2.fasting && <Row label="Fasting">{z2.fasting}</Row>}
      </div>
    </Block>
  );
}

/** Plan and open items, then the risk scores of the case end. */
function Plan({ facts, ordersInWard, lines, closed, draftLine, onDraft, onAdd, ended, recordPlan, part = "both" }: { part?: "both" | "plan" | "scores"; recordPlan: RecordPlanView; facts: HandoverFacts; ordersInWard: boolean; lines: string[]; closed: boolean; draftLine: string; onDraft: (value: string) => void; onAdd: (value: string) => void; ended: boolean }) {
  const { z8, z7 } = facts;
  const scores = z7.scores && { ...z7.scores, icu: z7.scores.icu && /\d/.test(z7.scores.icu) ? z7.scores.icu : null };
  const hasScores = Boolean(scores && (scores.sas || scores.sasa || scores.msas || scores.icu || scores.aged || scores.planned || scores.after || scores.band));
  return (
    <div className="col-span-5 flex min-w-0 flex-col gap-1.5">
      {part !== "scores" && <Block id="Z8" title="Plan and open items" span="">
        <div data-z8>
          {z8.destination && <Row label={z8.destinationLabel} id="destination">{z8.destination}</Row>}
          {z8.pending.length > 0 && <Row label="Pending" id="pending">{z8.pending.join(", ")}</Row>}
          {(ordersInWard ? [] : z8.orders).map((set, index) => (
            <div key={`${set.at ?? "none"}-${index}`} data-item data-orders data-order-source={set.source} className="mt-0.5 border-t border-zinc-100 pt-0.5 first:mt-0">
              <p className="font-semibold">{set.written ? `Orders written ${set.written}` : "Orders"} <span className="font-normal text-zinc-500">({set.source})</span></p>
              {set.lines.map((line, i) => <p key={`${i}-${line}`} className="whitespace-pre-line break-words">{line}</p>)}
            </div>
          ))}
          {recordPlan.orders && (
            <div data-item data-orders data-order-source="Anaesthesia record" className="mt-0.5 border-t border-zinc-100 pt-0.5 first:mt-0">
              <p className="font-semibold">{recordPlan.orders.title}</p>
              {recordPlan.orders.lines.map((line, i) => <p key={`${i}-${line}`} className="whitespace-pre-line break-words">{line}</p>)}
            </div>
          )}
          {recordPlan.score && <p data-item data-row="recovery-score" className="mt-0.5 break-words font-medium">{recordPlan.score}</p>}
          {recordPlan.block && <p data-item data-row="block-at-handover" className="mt-0.5 break-words font-medium">{recordPlan.block}</p>}
          {lines.map((line, i) => <p key={`${line}-${i}`} data-item data-own-line className="break-words font-medium">{line}</p>)}
          {!closed && (
            <form data-item className="mt-1 flex gap-1" onSubmit={(event) => { event.preventDefault(); const value = draftLine.trim(); if (value) onAdd(value); }}>
              <input value={draftLine} onChange={(event) => onDraft(event.target.value)} aria-label="Add a line" className="min-w-0 flex-1 border border-zinc-300 px-1.5 py-0.5 text-[11px]" />
              <button type="submit" className="border border-zinc-400 px-2 text-[11px]">Add</button>
            </form>
          )}
        </div>
      </Block>}
      {part !== "plan" && ended && hasScores && scores && (
        <Block id="Z7-scores" title="Risk scores at case end" span="">
          <div data-z7-scores>
            {scores.aged && <p data-item data-risk="aged">{scores.aged}</p>}
            <div className="flex flex-wrap gap-x-4">
              {scores.sas && <p data-item data-risk="sas"><span className="text-zinc-500">Surgical Apgar Score</span> <span className="font-semibold">{scores.sas}</span></p>}
              {scores.sasa && <p data-item data-risk="sasa"><span className="text-zinc-500">Surgical Apgar Score with ASA</span> <span className="font-semibold">{scores.sasa}</span></p>}
              {scores.msas && <p data-item data-risk="msas"><span className="text-zinc-500">Surgical Apgar Score, time-adjusted</span> <span className="font-semibold">{scores.msas}</span></p>}
              {scores.icu && <p data-item data-risk="wanderer"><span className="text-zinc-500">Calculated chance of unplanned ICU admission</span> <span className="font-semibold" data-wanderer-p>{scores.icu}</span></p>}
            </div>
            {scores.eblUsed && <p data-item data-risk="ebl-source">{scores.eblUsed}</p>}
            {scores.band && <p data-item data-risk="band">{scores.band}</p>}
            {scores.planned && <p data-item data-risk="icu-planned" className="font-semibold">ICU admission planned before surgery{scores.after ? <span className="font-normal">. {scores.after}</span> : null}</p>}
            {!scores.planned && scores.after && <p data-item data-risk="after">{scores.after}</p>}
          </div>
        </Block>
      )}
    </div>
  );
}

// ---- After theatre ---------------------------------------------------------------------------------------------------

/** One row per entry, newest first: date and time, kind, the text wrapped to 3 lines with a control that opens all of it in place. The list scrolls inside itself. */
function CourseZone({ facts, onSeek }: { facts: HandoverFacts; onSeek: (ms: number) => void }) {
  return (
    <section data-zone="course" className="border border-zinc-300 bg-white px-3 py-1.5">
      <h2 className="mb-1 font-mono text-[9px] font-bold uppercase tracking-[0.14em] text-zinc-500">After theatre, from the hospital record</h2>
      <ul data-scroll data-course className="max-h-72 space-y-1 overflow-y-auto overflow-x-hidden pr-1 text-[12px] leading-snug">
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
