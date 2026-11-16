"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowRight, MessageSquareText, Play, Search, X } from "lucide-react";
import { filmAt } from "@/components/film/film-at";
import { useStamp } from "@/components/timeline/clock";
import type { CasePack, Citation } from "@/lib/case-types";
import type { RiskContext } from "@/lib/risk";
import { buildHistory, defaultRiskContext, stampOf, TIMELINE_GROUPS, type Entry, type NowValue, type Recommendation } from "@/lib/case-history/facts";
import { askHistory, MENTION_LABEL, type HistoryReply, type Post } from "@/lib/case-history/chat";
import { isSummaryText, sentencesOf } from "@/lib/summary-rules";
import { PART_LABELS, partsText, validateParts, type Numbered, type SummaryParts } from "@/lib/case-history/grounding";
import { factText, ruleParts, summaryFacts } from "@/lib/case-history/summary";
import { noteAsSources } from "@/lib/op-note/compose";
import { OpNoteCard, useOperativeNote } from "./op-note-card";

/** What a covering doctor asks first. */
export const QUESTIONS = ["What was done?", "How much blood was lost and given?", "What should I watch for?", "Where is the patient now?", "What are the post-operative orders?", "What happened to the blood pressure?"];

export type CaseHistorySurfaceProps = {
  pack: CasePack;
  /** The time of this check-in: epoch ms, an ISO string or a Date. Rows after it are not shown. */
  now: NowValue;
  /** A theatre moment was picked: seek the film to it. */
  onOpenClip: (moment: Citation) => void;
  /** Lines to add to "Do at this check-in", after the orders and the pending results. */
  recommendations?: Recommendation[];
  /** The risk context the header uses (saved OT note, spoken blood loss, CVP). The default holds the spoken blood loss only. */
  riskContext?: RiskContext;
  /** The film of a pack that holds film, always on screen beside the chat: the player, the case clock it stands at, and a way to seek it. */
  film?: { node: ReactNode; playhead: number; onSeek: (ms: number) => void };
};

/** What the film question says when the model is down. */
export const FILM_DOWN_LINE = "Questions about the film need the model.";
type FilmAnswer = { mode: "film" | "down"; text: string; shows: boolean; at: number };

const defaultPost: Post = async (body) => {
  try {
    const response = await fetch("/api/assistant", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
};

/** True when the case has a CVP wave channel (a central line), read from the wave index as the header does. */
function useCvp(pack: CasePack, skip: boolean): boolean {
  const [seen, setSeen] = useState<{ forCase: string; cvp: boolean } | null>(null);
  const open = !skip && pack.manifest.flag === "real" ? pack.manifest.case_id : null;
  useEffect(() => {
    if (!open) return;
    let active = true;
    fetch(`/api/cases/${encodeURIComponent(open)}/waves/index`)
      .then(async (response) => { const text = await response.text(); if (!response.ok) return null; try { return JSON.parse(text); } catch { return null; } })
      .then((body: { channels?: { id: string }[] } | null) => { if (active) setSeen({ forCase: open, cvp: Boolean(body?.channels?.some((channel) => channel.id === "cvp")) }); })
      .catch(() => { if (active) setSeen({ forCase: open, cvp: false }); });
    return () => { active = false; };
  }, [open]);
  return seen !== null && seen.forCase === open && seen.cvp;
}

/** Summaries already written, by the facts they were written from. */
const written = new Map<string, SummaryParts | null>();

export function CaseHistorySurface({ pack, now, onOpenClip, recommendations, riskContext, film }: CaseHistorySurfaceProps) {
  const cvp = useCvp(pack, Boolean(riskContext));
  const context = useMemo(() => riskContext ?? { ...defaultRiskContext(pack), cvp }, [pack, riskContext, cvp]);
  const nowMs = typeof now === "number" ? now : now instanceof Date ? now.getTime() : Date.parse(now);
  const history = useMemo(() => buildHistory(pack, nowMs, context, recommendations), [pack, nowMs, context, recommendations]);
  const when = (entry: Entry) => (entry.at !== null ? stampOf(pack, entry.at, false, history.multiDay) : "");
  const clock = (ms: number) => stampOf(pack, Date.parse(pack.manifest.clock.t0) + ms, true, history.multiDay);

  // ---- Summary: the model writes three parts from the facts; with no model text the same three parts are built by rule -------------
  const factList = useMemo<Numbered[]>(() => summaryFacts(history.entries).map((entry, index) => ({ n: index + 1, text: factText(entry) })), [history]);
  const factKey = `${pack.manifest.case_id}|${nowMs}|${factList.map((item) => item.text).join("|")}`;
  const [done, setDone] = useState<{ key: string; parts: SummaryParts | null } | null>(null);
  const modelParts = written.has(factKey) ? (written.get(factKey) ?? null) : done?.key === factKey ? done.parts : null;
  useEffect(() => {
    if (written.has(factKey)) return;
    let live = true;
    void (async () => {
      const reply = (await defaultPost({ kind: "history_summary", facts: factList })) as { parts?: SummaryParts | null } | null;
      const checked = reply?.parts ? validateParts(reply.parts, factList) : null;
      const parts = checked?.ok ? checked.parts : null;
      if (parts) written.set(factKey, parts);
      if (live) setDone({ key: factKey, parts });
    })();
    return () => { live = false; };
  }, [factKey, factList]);
  const byRule = useMemo(() => ruleParts(history.entries), [history]);
  // A summary shows only when it is one to six sentences of words: never a code, null or an empty answer.
  const candidate = modelParts ?? byRule;
  const parts: SummaryParts = isSummaryText(sentencesOf(partsText(candidate))) ? candidate : {};

  // ---- Operative note: the card, and what the page does not say twice ---------------------------------------------------------------
  const opNote = useOperativeNote(pack);
  const orderLines = useMemo(() => history.orders.map((set) => set.lines), [history]);
  // The timeline rows the card already says: the operation and the findings of the hospital's note when the card shows that note, blood loss, red cells and drain when the card holds them.
  const sayInNote = useMemo(() => {
    const hidden = new Set<string>();
    // Only the AI draft is composed from the record, so only it can say twice what the time line says: a surgeon's note hides no row.
    if (!opNote || opNote.state !== "ai") return hidden;
    const has = (key: string, word: RegExp) => opNote.sections.some((section) => section.key === key && section.lines.some((line) => word.test(line.text)));
    if (has("blood", /^Blood loss/)) hidden.add("ebl");
    if (has("blood", /^Red cells/)) hidden.add("rbc");
    if (has("drains", /^Drain/)) hidden.add("drain");
    // Any other row that is a line of the card word for word.
    const plain = (text: string) => text.toLowerCase().replace(/[.;!?\s]+$/g, "").replace(/\s+/g, " ").trim();
    const said = new Set(opNote.sections.flatMap((section) => section.lines.map((line) => plain(line.text))));
    for (const entry of history.timeline) if (said.has(plain(entry.text))) hidden.add(entry.id);
    return hidden;
  }, [opNote, history]);
  // The chat reads the note with its state: an AI draft says so in the label of each source.
  const chatHistory = useMemo(() => {
    if (!opNote || opNote.origin === "record") return history;
    const rows = noteAsSources(opNote).map((row, index) => ({ id: `op-note-${index + 1}`, kind: "record" as const, group: "fields" as const, label: row.label, text: row.text, sort: history.end + 20, at: null, verbatim: true }));
    return { ...history, entries: [...history.entries, ...rows] };
  }, [history, opNote]);

  // ---- Timeline ---------------------------------------------------------------------------------------------------
  const [open, setOpen] = useState<string | null>(null);
  const pick = (entry: Entry) => {
    if (entry.cite) onOpenClip(entry.cite);
    else setOpen((current) => (current === entry.id ? null : entry.id));
  };

  // ---- Chat -------------------------------------------------------------------------------------------------------
  const [question, setQuestion] = useState("");
  const [asked, setAsked] = useState("");
  const [reply, setReply] = useState<HistoryReply | null>(null);
  const [busy, setBusy] = useState(false);
  const [openSource, setOpenSource] = useState<number | null>(null);
  const run = useRef(0);
  // The film time a typed question will use: the frame the film stands at, while the film has a picture there. The chip can switch it off.
  const [aboutFilm, setAboutFilm] = useState(true);
  const [filmAnswer, setFilmAnswer] = useState<FilmAnswer | null>(null);
  const [askingFilm, setAskingFilm] = useState(false);
  const frameAt = film && filmAt(pack, film.playhead) ? Math.round(film.playhead) : null;
  const filmClock = useStamp(true);
  const askFilm = async (value: string, at: number) => {
    const mine = ++run.current;
    setAsked(value);
    setBusy(true);
    setOpenSource(null);
    setReply(null);
    setFilmAnswer(null);
    setAskingFilm(true);
    let result: FilmAnswer = { mode: "down", text: FILM_DOWN_LINE, shows: false, at };
    try {
      const response = await fetch("/api/film/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ caseId: pack.manifest.case_id, t: at, question: value }) });
      const body = response.ok ? ((await response.json()) as { mode?: string; text?: string; shows?: boolean }) : null;
      if (body?.mode === "film" && typeof body.text === "string") result = { mode: "film", text: body.text, shows: body.shows !== false, at };
    } catch { /* the plain line stands */ }
    if (mine !== run.current) return;
    setAskingFilm(false);
    setFilmAnswer(result);
    setBusy(false);
  };
  const ask = async (value: string, asFilm = false) => {
    if (!value.trim()) return;
    if (asFilm && aboutFilm && frameAt !== null) { setQuestion(value); await askFilm(value, frameAt); return; }
    setFilmAnswer(null);
    setAskingFilm(false);
    const mine = ++run.current;
    setQuestion(value);
    setAsked(value);
    setBusy(true);
    setOpenSource(null);
    const result = await askHistory(value, pack, chatHistory, context, defaultPost);
    if (mine !== run.current) return;
    setReply(result);
    setBusy(false);
  };

  const marks = (text: string) => text.split(/(\[\d+(?:\s*,\s*\d+)*\])/g).map((part, index) => {
    const found = /^\[(\d+(?:\s*,\s*\d+)*)\]$/.exec(part);
    return found ? <sup key={index} className="mx-0.5 font-mono text-[10px] text-sky-300">{found[1]}</sup> : <span key={index}>{part}</span>;
  });

  const summary = (
  <section className="border border-zinc-300 bg-white px-5 py-4" data-history-summary>
    <h1 className="font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-zinc-500">Case history</h1>
    <div className="mt-2 space-y-1.5 text-sm leading-6 text-zinc-900" {...(modelParts ? { "data-summary-model": "" } : { "data-summary-facts": "" })}>
      {PART_LABELS.map(({ key, label }) => parts[key] ? <p key={key} data-summary-part={key}><span className="font-semibold">{label}</span> <span data-part-text>{parts[key]}</span></p> : null)}
    </div>
    {(history.orders.length > 0 || history.todo.length > 0) && (
      <div className="mt-3 border-t border-zinc-200 pt-3" data-history-todo>
        <h2 className="font-mono text-[10px] font-bold uppercase tracking-[0.16em] text-zinc-500">Do at this check-in</h2>
        {history.orders.map((set, index) => (
          <div key={`${set.at ?? "none"}-${index}`} className="mt-1.5" data-history-orders>
            <p className="text-sm font-semibold leading-6">{set.written ? `Orders written ${set.written}` : "Orders"} <span className="font-normal text-zinc-500">({set.source})</span></p>
            <ul className="list-disc space-y-0.5 pl-5 text-sm leading-6" data-orders-block>{set.lines.map((line, i) => <li key={`${i}-${line}`} className="whitespace-pre-line break-words">{line}</li>)}</ul>
          </div>
        ))}
        {history.todo.length > 0 && <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm leading-6">{history.todo.map((item, index) => <li key={`${index}-${item.text}`}>{item.text}</li>)}</ul>}
      </div>
    )}
  </section>
  );

  const noteCard = opNote ? <OpNoteCard pack={pack} note={opNote} orders={orderLines} onSeek={film?.onSeek} /> : null;

  return (
    <div className="space-y-3 bg-zinc-50 p-4 text-zinc-900" data-case-history>
      {!film && noteCard}
      {!film && summary}

      <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
      <div className="min-w-0 space-y-3">
      {film && <div data-history-film className="border border-zinc-700 bg-[#0c0f10]">{film.node}</div>}
      {film && noteCard}
      {film && summary}
      <div className="min-w-0 space-y-3" data-history-timeline>
        {TIMELINE_GROUPS.map(({ group, title }) => {
          const rows = history.timeline.filter((entry) => entry.group === group && !sayInNote.has(entry.id));
          if (!rows.length) return null;
          return (
            <section key={group} className="border border-zinc-300 bg-white" data-history-group={group}>
              <h2 className="border-b border-zinc-200 px-4 py-2 font-mono text-[10px] font-bold uppercase tracking-[0.16em] text-zinc-500">{title}</h2>
              <ol>
                {rows.map((entry) => (
                  <li key={entry.id} className="border-b border-zinc-100 last:border-b-0" data-history-row={entry.id} data-at={entry.at ?? ""}>
                    <button onClick={() => pick(entry)} className="grid w-full grid-cols-[6.5rem_minmax(0,1fr)_1rem] items-start gap-3 px-4 py-2 text-left hover:bg-zinc-50">
                      <span className="font-mono text-[11px] leading-5 text-zinc-500">{when(entry)}</span>
                      <span className="break-words text-xs leading-5">{entry.label && <span className="font-semibold">{entry.label}{entry.verbatim ? ": " : " "}</span>}<span data-row-text={entry.verbatim ? "written" : "own"} className="whitespace-pre-line">{entry.text}</span></span>
                      {entry.cite ? <Play className="mt-1 size-3 text-zinc-400" /> : <span />}
                    </button>
                    {open === entry.id && !entry.cite && <p className="border-t border-zinc-100 bg-zinc-50 px-4 py-2 pl-[8.5rem] text-xs leading-5 text-zinc-700 whitespace-pre-line" data-history-detail>{entry.detail ?? entry.text}</p>}
                  </li>
                ))}
              </ol>
            </section>
          );
        })}
      </div>
      </div>

      <section className="flex min-h-[420px] min-w-0 flex-col self-start border border-zinc-700 bg-[#111416] text-zinc-100 lg:sticky lg:top-[68px]" data-history-chat>
        <div className="flex items-center gap-2 border-b border-zinc-700 px-4 py-3"><MessageSquareText className="size-4 text-emerald-300" /><p className="text-sm font-semibold">Ask the case record</p></div>
        {film && frameAt !== null && (
          <div className="flex items-center gap-2 border-b border-zinc-700 px-3 py-2" data-film-chip-row>
            <button type="button" onClick={() => setAboutFilm((current) => !current)} aria-pressed={aboutFilm} data-film-chip className={`flex min-h-8 items-center gap-2 rounded-sm border px-2.5 font-mono text-[11px] font-semibold ${aboutFilm ? "border-sky-500 bg-sky-950 text-sky-200" : "border-zinc-700 text-zinc-400 hover:text-white"}`}>
              {aboutFilm ? <>About the film at {filmClock(frameAt)} <X className="size-3" aria-label="Ask about the whole case" /></> : "About the whole case"}
            </button>
          </div>
        )}
        <form onSubmit={(event) => { event.preventDefault(); void ask(question, true); }} className="flex gap-2 border-b border-zinc-700 p-3">
          <input value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="Ask the case record" aria-label="Question" className="h-9 min-w-0 flex-1 rounded-sm border border-zinc-700 bg-zinc-900 px-3 text-xs text-white placeholder:text-zinc-600" />
          <button type="submit" aria-label="Ask case record" className="grid size-9 shrink-0 place-items-center rounded-sm bg-zinc-100 text-zinc-950 hover:bg-white"><Search className="size-4" /></button>
        </form>
        <div className="flex-1 p-4">
          <div className="space-y-1.5">
            {QUESTIONS.map((item) => <button key={item} onClick={() => void ask(item)} className="flex w-full items-center justify-between gap-3 border border-zinc-800 px-3 py-2 text-left text-[11px] text-zinc-400 hover:border-zinc-600 hover:text-white"><span>{item}</span><ArrowRight className="size-3 shrink-0" /></button>)}
          </div>
          {asked && (
            <div className="mt-5 border-t border-zinc-800 pt-4" data-history-answer data-answer-mode={filmAnswer ? filmAnswer.mode === "film" ? "film" : "film-down" : reply?.mode} data-asked={asked} data-busy={busy ? "true" : "false"}>
              <p className="mb-3 text-xs text-zinc-500">{asked}</p>
              {busy ? <p className="text-sm text-zinc-500">{askingFilm ? <>Looking at the film</> : <>Reading the record</>}</p> : filmAnswer ? (
                filmAnswer.mode === "down" ? <p className="text-sm leading-6 text-zinc-200" data-film-down>{filmAnswer.text}</p> : (
                  <p className="text-sm leading-6 text-zinc-200" data-film-answer data-film-shows={filmAnswer.shows ? "true" : "false"} data-film-at={filmAnswer.at}>
                    {filmAnswer.text.split(/(\{t=\d+\})/g).map((part, index) => {
                      const cite = /^\{t=(\d+)\}$/.exec(part);
                      return cite ? <button key={index} type="button" data-film-cite={cite[1]} onClick={() => film?.onSeek(Number(cite[1]))} className="mx-0.5 inline-flex items-center gap-1 rounded-sm border border-sky-700 px-1.5 font-mono text-[11px] font-semibold text-sky-300 hover:border-sky-400"><Play className="size-2.5" />{filmClock(Number(cite[1]))}</button> : <span key={index}>{part}</span>;
                    })}
                  </p>
                )
              ) : reply && (
                <>
                  <p className="text-sm leading-6 text-zinc-200" data-answer-raw={reply.text}>{reply.mode === "model" || reply.mode === "record" ? marks(reply.text) : reply.text}</p>
                  {reply.citations.length > 0 && (
                    <div className="mt-4 space-y-2">
                      {reply.citations.map((citation, index) => (
                        <button key={`${citation.artefact_id}-${index}`} onClick={() => onOpenClip(citation)} className="flex w-full items-start gap-3 border border-zinc-700 bg-zinc-900 px-3 py-2 text-left hover:border-sky-600">
                          <span className="font-mono text-[10px] font-bold text-sky-300">{clock(citation.t_start)}</span>
                          <span className="text-[11px] leading-4 text-zinc-400">{citation.label ?? citation.artefact_id}</span>
                          <Play className="ml-auto mt-0.5 size-3 text-zinc-500" />
                        </button>
                      ))}
                    </div>
                  )}
                  {reply.sources.length > 0 && (
                    <div className="mt-4 space-y-2" data-history-sources>
                      {reply.mode === "nomodel" && <p className="text-[10px] font-bold uppercase tracking-wider text-zinc-500" data-mention-label>{MENTION_LABEL}</p>}
                      {reply.sources.map(({ n, entry }) => (
                        <div key={n} data-source-n={n} data-source-text={`${entry.label} ${entry.text} ${entry.detail ?? ""}`}>
                          <button onClick={() => (entry.cite ? onOpenClip(entry.cite) : setOpenSource(openSource === n ? null : n))} className="flex w-full items-start gap-3 border border-zinc-700 bg-zinc-900 px-3 py-2 text-left hover:border-sky-600">
                            <span className="font-mono text-[10px] font-bold text-sky-300">{n}</span>
                            <span className="text-[11px] leading-4 text-zinc-400">{opNote?.state === "ai" && entry.id.startsWith("op-note-") && <span data-source-ai-draft className="mr-1.5 rounded-sm border border-amber-500 px-1 font-mono text-[9px] font-bold uppercase text-amber-300">AI draft</span>}{reply.mode === "record" ? (entry.label || entry.text) : `${entry.label ? `${entry.label}: ` : ""}${entry.text}`}</span>
                            {entry.cite ? <Play className="ml-auto mt-0.5 size-3 text-zinc-500" /> : <span />}
                          </button>
                          {openSource === n && !entry.cite && <p className="border border-t-0 border-zinc-700 px-3 py-2 text-[11px] leading-4 text-zinc-300">{entry.detail ?? entry.text}</p>}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </section>
      </div>
    </div>
  );
}

export default CaseHistorySurface;
