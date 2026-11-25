"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Play,
} from "lucide-react";
import { SurgeonNote } from "@/components/note-surgeon";
import { ClockContext } from "@/components/timeline/clock";
import type { SpeechView } from "@/components/timeline/blended-timeline";
import { FilmPlayer } from "@/components/film/film-player";
import { CaseFilm } from "@/components/film/case-film";
import { filmSegments, hasFilm } from "@/components/film/film-at";
import { HandoverSurface } from "@/components/handover/handover-surface";
import { CaseHistorySurface } from "@/components/case-history/case-history-surface";
import { firedTriggers } from "@/lib/handover/triggers";
import { afterTheatreMs, caseStartMs } from "@/lib/record-v2";
import type {
  CaseListItem,
  CasePack,
  Citation,
  Role,
} from "@/lib/case-types";
import { loadCase } from "@/lib/load-case";
import { withAnaesRecord } from "@/lib/anaes-record/model";
import { useAnaesRecord } from "@/components/handover/record/use-record";
import { recordFacts, saidBloodLoss } from "@/lib/note-agent/extras";
import type { RiskContext, SavedNote } from "@/lib/risk";
import { resolveNoteSheet } from "@/lib/note-agent";

const KIND_TAG = { none: "No video", lap: "Lap", open: "Open field" } as const;
const ROLES: Role[] = ["Surgeon note", "Handover", "Case history"];

function TopBar({
  cases,
  caseId,
  role,
  onCase,
  onRole,
}: {
  cases: CaseListItem[];
  caseId: string;
  role: Role;
  onCase: (id: string) => void;
  onRole: (role: Role) => void;
}) {
  return (
    <header className="sticky top-0 z-50 border-b border-zinc-800 bg-[#101214] text-zinc-100">
      <div className="mx-auto flex max-w-[1600px] flex-wrap items-center gap-2 px-3 py-2 sm:h-14 sm:flex-nowrap sm:gap-3 sm:py-0 md:px-6">
        <div className="mr-auto flex shrink-0 items-center gap-2">
          <div className="grid size-7 place-items-center rounded-sm border border-zinc-700 bg-zinc-900 font-mono text-[10px] font-bold text-emerald-300">OR</div>
          <span className="hidden text-xs font-semibold tracking-[0.16em] text-zinc-300 sm:block">EVEN / BOX</span>
        </div>
        <label className="sr-only" htmlFor="case-select">Case</label>
        <select id="case-select" title={cases.find((item) => item.id === caseId)?.label} value={caseId} onChange={(event) => onCase(event.target.value)} className="h-11 min-w-0 flex-1 rounded-sm border border-zinc-700 bg-zinc-900 px-2 text-sm font-medium text-zinc-100 outline-none focus:border-zinc-500 sm:h-8 sm:max-w-[44rem] sm:flex-initial sm:text-xs">
          {cases.map((item) => <option key={item.id} value={item.id}>{item.label} · {KIND_TAG[item.kind]}</option>)}
        </select>
        <div className="flex w-full gap-0.5 rounded-sm border border-zinc-700 bg-zinc-900 p-0.5 sm:w-auto sm:shrink-0 sm:gap-0" aria-label="Role switcher">
          {ROLES.map((item) => (
            <button key={item} onClick={() => onRole(item)} aria-pressed={role === item} className={`min-h-11 flex-1 rounded-[2px] px-2.5 text-xs font-semibold transition sm:min-h-0 sm:flex-none sm:py-1.5 sm:text-[11px] ${role === item ? "bg-zinc-100 text-zinc-950" : "text-zinc-400 hover:text-white active:text-white"}`}>
              {item}
            </button>
          ))}
        </div>
      </div>
    </header>
  );
}

function LoadingSurface() {
  return (
    <div className="grid min-h-[80vh] place-items-center bg-[#e8e9e7]">
      <div className="flex items-center gap-3 font-mono text-xs uppercase tracking-widest text-zinc-500">
        <Activity className="size-4 animate-pulse" /> Loading case package
      </div>
    </div>
  );
}


/** The saved note of the open case (its Blood loss sentences), read from the note store; null until read or when the case has no note. */
function useSavedNote(pack: CasePack | null, role: Role): SavedNote {
  const [saved, setSaved] = useState<{ forCase: string; note: SavedNote } | null>(null);
  const open = pack?.manifest.case_id ?? null;
  const hasNote = Boolean(pack && pack.manifest.flag === "real" && resolveNoteSheet(pack.manifest));
  useEffect(() => {
    if (!open || !hasNote) return;
    let active = true;
    fetch(`/api/note-agent?sessionId=risk-block&caseId=${encodeURIComponent(open)}`)
      .then(async (response) => { const text = await response.text(); /* the body is always read: an unread 404 body keeps the page from going idle */ if (!response.ok) return null; try { return JSON.parse(text); } catch { return null; } })
      .then((body: { saved?: boolean; state?: { lines?: { slot: string; text: string; value?: string; source?: string }[]; picks?: Record<string, number>; signed?: boolean } } | null) => {
        if (!active) return;
        setSaved({ forCase: open, note: body?.saved && body.state?.lines ? { lines: body.state.lines, picks: body.state.picks, signed: body.state.signed === true } : null });
      })
      .catch(() => { if (active) setSaved({ forCase: open, note: null }); });
    return () => { active = false; };
  }, [open, hasNote, role]); // read again when the role changes: the note may have been written meanwhile
  return saved && saved.forCase === open ? saved.note : null;
}

/** True when the open case has a CVP wave channel (a central line), read from the wave index. */
function useCvp(pack: CasePack | null): boolean {
  const [seen, setSeen] = useState<{ forCase: string; cvp: boolean } | null>(null);
  const open = pack?.manifest.flag === "real" && pack.hasWaves ? pack.manifest.case_id : null; // the risk figures are drawn for recorded cases only; a pack with no waves has no index to ask for (a 404 in the console)
  useEffect(() => {
    if (!open) return;
    let active = true;
    fetch(`/api/cases/${encodeURIComponent(open)}/waves/index`)
      .then(async (response) => { const text = await response.text(); /* the body is always read: an unread 404 body keeps the page from going idle */ if (!response.ok) return null; try { return JSON.parse(text); } catch { return null; } })
      .then((body: { channels?: { id: string }[] } | null) => { if (active) setSeen({ forCase: open, cvp: Boolean(body?.channels?.some((channel) => channel.id === "cvp")) }); })
      .catch(() => { if (active) setSeen({ forCase: open, cvp: false }); });
    return () => { active = false; };
  }, [open]);
  return seen !== null && seen.forCase === open && seen.cvp;
}

/** The blood loss said in the room, as the header words it ("1.2 litres"), for the score. */
const spokenBloodLoss = (pack: CasePack) => saidBloodLoss(pack.manifest, pack.noteSeed, pack.transcript, pack.events, recordFacts(pack.manifest, pack.meta))?.value ?? null;

/** The page address ?film=open keeps the film panel open on the Case history (the film checks use it). Otherwise it opens when a row or a citation is opened. */
const filmByDefault = () => typeof window !== "undefined" && ((window as unknown as { __orboxFilmOpen?: boolean }).__orboxFilmOpen === true || /[?&]film=open\b/.test(window.location.search));

/** Words of the capture process are not shown on any surface: a phase or an event about the capture itself is left out. */
const forScreen = (pack: CasePack): CasePack => ({ ...pack, phases: pack.phases.filter((phase) => !/capture/i.test(phase.label)), events: pack.events.filter((event) => event.kind !== "capture_gap" && !/capture/i.test(event.label)) });

export default function OrBox({ initialPack: held, cases }: { initialPack: CasePack; cases: CaseListItem[] }) {
  const initialPack = useMemo(() => forScreen(held), [held]);
  const [caseId, setCaseId] = useState(initialPack.manifest.case_id);
  const [role, setRole] = useState<Role>("Handover");
  const [pack, setPack] = useState<CasePack | null>(initialPack);
  const savedNote = useSavedNote(pack, role);
  const cvp = useCvp(pack);
  const [loadError, setLoadError] = useState("");
  const [playhead, setPlayhead] = useState(initialPack.clips[0]?.t_start ?? 0);
  const [playing, setPlaying] = useState(false);
  const [spanEnd, setSpanEnd] = useState<number | null>(null);
  // null = default: the player sits beside the surface on desktop and is closed on phones.
  const [openFilm, setOpenFilm] = useState<boolean | null>(null);
  const [speechChoice, setSpeechChoice] = useState<SpeechView | null>(null);
  const [seekToken, setSeekToken] = useState(0);
  const [revealToken, setRevealToken] = useState(0);
  const filmRef = useRef<HTMLDivElement>(null);

  const seek = useCallback((ms: number) => {
    setPlayhead(ms);
    setSpanEnd(null);
    setSeekToken((token) => token + 1);
  }, []);
  const clearSpan = useCallback(() => setSpanEnd(null), []);

  // Below the desktop breakpoint the film sits above the surface, so opening a
  // clip from a card further down the page has to bring the player into view.
  useEffect(() => {
    if (!revealToken) return;
    if (window.matchMedia("(min-width: 1024px)").matches) return;
    filmRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [revealToken]);

  // The first pack is the one the page already holds: loading it again must not move the clock (a slow link would land the
  // seek seconds after the user's first one and throw the clock back to the first clip).
  const heldCase = useRef<string | null>(initialPack.manifest.case_id);
  useEffect(() => {
    let active = true;
    const held = heldCase.current;
    heldCase.current = null;
    const isInitial = held !== null && held === caseId;
    loadCase(caseId).then((next) => {
      if (!active) return;
      setPack(forScreen(next));
      setLoadError("");
      if (!isInitial) seek(next.clips[0]?.t_start ?? 0);
    }).catch((error: unknown) => {
      if (!active) return;
      setPack(null);
      setLoadError(error instanceof Error ? error.message : "This case package could not be loaded.");
    });
    return () => { active = false; };
  }, [caseId, seek, initialPack.manifest.case_id]);

  const cite = useCallback((citation: Citation) => {
    seek(Math.min(citation.t_end, Math.max(citation.t_start, citation.t_start)));
    setSpanEnd(citation.t_end);
    setPlaying(true);
    // A pack with film has its film on the Case history already: the citation only seeks it. A pack with none opens the case timeline.
    if (!(role === "Case history" && pack && hasFilm(pack))) setOpenFilm(true);
    setRevealToken((token) => token + 1);
  }, [seek, role, pack]);
  /** The Handover opens the film at the time of its cursor. */
  const openFilmAt = useCallback((ms: number) => {
    seek(ms);
    setOpenFilm(true);
    setRevealToken((token) => token + 1);
  }, [seek]);
  const changeCase = (id: string) => {
    if (id === caseId) return;
    setPack(null);
    setLoadError("");
    setCaseId(id);
    setSpeechChoice(null);
    setOpenFilm(role === "Handover" ? null : role === "Case history" ? filmByDefault() : true);
    setPlaying(false);
    setSpanEnd(null);
  };
  const changeRole = (nextRole: Role) => {
    setRole(nextRole);
    // The film opens with the Surgeon note. On the Case history it opens only when a row or a citation is opened.
    if (nextRole === "Surgeon note") setOpenFilm(true);
    // The Handover opens the film only when its cursor asks for it.
    if (nextRole === "Handover") { setOpenFilm(false); setPlaying(false); }
    if (nextRole === "Case history") {
      setOpenFilm(filmByDefault());
      setPlaying(false);
      // A pack with film shows its picture at once: the clock goes to the first film when it stands where there is none.
      const segments = pack && hasFilm(pack) ? filmSegments(pack) : [];
      if (segments.length && !segments.some((segment) => playhead >= segment.start && playhead < segment.end)) seek(segments[0].start);
    }
  };

  // What the Case history and the Handover share: the saved note, the blood loss said in the room, the central line.
  const riskContext = useMemo<RiskContext>(() => ({ saved: savedNote, spoken: pack ? spokenBloodLoss(pack) : null, cvp }), [savedNote, pack, cvp]);
  // Case history reads the case after theatre. Only ratified triggers give recommendation lines.
  // The anaesthesia record of the case is joined as the Handover joins it, so a logged figure shows the same range and scores on both pages.
  const anaesRecord = useAnaesRecord(caseId, role === "Case history");
  const historyPack = useMemo(() => (pack && [pack.manifest.case_id].includes(anaesRecord.record.caseId) && role === "Case history" ? withAnaesRecord(pack, anaesRecord.record) : pack), [pack, role, anaesRecord.record]);
  const recommendations = useMemo(
    () => (historyPack && role === "Case history" ? firedTriggers(historyPack, afterTheatreMs(historyPack), riskContext).map((item) => item.line) : []),
    [historyPack, role, riskContext],
  );

  return (
    <ClockContext.Provider value={pack?.manifest.clock.t0 ?? null}>
    <main className="min-h-screen bg-[#e8e9e7] text-zinc-900">
      <TopBar cases={cases} caseId={caseId} role={role} onCase={changeCase} onRole={changeRole} />
      {!pack && !loadError && <LoadingSurface />}
      {loadError && <div className="grid min-h-[80vh] place-items-center px-4"><div className="max-w-md border border-red-200 bg-white p-6"><p className="font-mono text-[10px] font-bold uppercase tracking-widest text-red-700">Case package unavailable</p><p className="mt-2 text-sm text-red-900">{loadError}</p></div></div>}
      {pack && role === "Handover" && (
        <div className="h-[calc(100dvh-57px)] min-h-[600px]">
          <HandoverSurface key={pack.manifest.case_id} pack={pack} onOpenFilm={openFilmAt} />
        </div>
      )}
      {pack && role === "Handover" && openFilm === true && (
        <aside ref={filmRef} data-film-panel className="fixed bottom-0 right-0 top-[57px] z-30 w-[min(660px,100vw)] overflow-y-auto border-l border-zinc-700 bg-[#0e1012] shadow-2xl">
          <FilmPlayer pack={pack} caseId={caseId} playhead={playhead} setPlayhead={setPlayhead} onSeek={seek} seekToken={seekToken} playing={playing} setPlaying={setPlaying} spanEnd={spanEnd} onSpanComplete={clearSpan} speechChoice={speechChoice} onSpeechChoice={setSpeechChoice} close={() => { setOpenFilm(false); setPlaying(false); }} />
        </aside>
      )}
      {pack && role === "Case history" && (
        <div className="mx-auto max-w-[1600px] p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:p-5 md:pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
          <div className="@container min-w-0">
            <CaseHistorySurface
              pack={historyPack as CasePack}
              now={caseStartMs(pack) + afterTheatreMs(pack)}
              onOpenClip={cite}
              recommendations={recommendations}
              riskContext={riskContext}
              film={hasFilm(pack) ? {
                node: openFilm === true
                  ? <div data-film-panel><FilmPlayer pack={pack} caseId={caseId} playhead={playhead} setPlayhead={setPlayhead} onSeek={seek} seekToken={seekToken} playing={playing} setPlaying={setPlaying} spanEnd={spanEnd} onSpanComplete={clearSpan} speechChoice={speechChoice} onSpeechChoice={setSpeechChoice} close={() => setOpenFilm(false)} /></div>
                  : <CaseFilm pack={pack} playhead={playhead} setPlayhead={setPlayhead} onSeek={seek} seekToken={seekToken} playing={playing} setPlaying={setPlaying} spanEnd={spanEnd} onSpanComplete={clearSpan} onMore={() => setOpenFilm(true)} />,
                playhead,
                onSeek: seek,
              } : undefined}
            />
          </div>
          {openFilm === true && !hasFilm(pack) && (
            <aside ref={filmRef} data-film-panel className="fixed bottom-0 right-0 top-[57px] z-30 w-[min(660px,100vw)] overflow-y-auto border-l border-zinc-700 bg-[#0e1012] shadow-2xl">
              <FilmPlayer pack={pack} caseId={caseId} playhead={playhead} setPlayhead={setPlayhead} onSeek={seek} seekToken={seekToken} playing={playing} setPlaying={setPlaying} spanEnd={spanEnd} onSpanComplete={clearSpan} speechChoice={speechChoice} onSpeechChoice={setSpeechChoice} close={() => { setOpenFilm(false); setPlaying(false); }} />
            </aside>
          )}
        </div>
      )}
      {pack && role === "Surgeon note" && (
        <div className="mx-auto max-w-[1600px] p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:p-5 md:pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
          <div className={`grid items-start gap-3 ${openFilm !== false ? "min-[1180px]:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]" : ""}`}>
            {openFilm !== true && (
              <button
                onClick={() => { setOpenFilm(true); setRevealToken((token) => token + 1); }}
                className="order-1 flex min-h-12 w-full items-center justify-center gap-2 border border-zinc-400 bg-white font-mono text-[11px] font-bold uppercase tracking-[0.16em] text-zinc-700 active:bg-zinc-100 min-[1180px]:hidden"
              >
                <Play className="size-4" /> Open case film
              </button>
            )}
            <div className="@container order-2 min-w-0 min-[1180px]:order-1">
              <SurgeonNote pack={pack} onSeek={seek} />
            </div>
            {openFilm !== false && <div ref={filmRef} className={`${openFilm === null ? "hidden min-[1180px]:block " : ""}order-1 min-w-0 scroll-mt-24 min-[1180px]:sticky min-[1180px]:top-[88px] min-[1180px]:order-2`}>
              <FilmPlayer pack={pack} caseId={caseId} playhead={playhead} setPlayhead={setPlayhead} onSeek={seek} seekToken={seekToken} playing={playing} setPlaying={setPlaying} spanEnd={spanEnd} onSpanComplete={clearSpan} speechChoice={speechChoice} onSpeechChoice={setSpeechChoice} close={() => { setOpenFilm(false); setPlaying(false); }} />
            </div>}
          </div>
        </div>
      )}
    </main>
    </ClockContext.Provider>
  );
}
