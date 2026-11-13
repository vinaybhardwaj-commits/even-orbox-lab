"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, MessageSquareText, Play, Search } from "lucide-react";
import type { CasePack, Citation } from "@/lib/case-types";
import type { RiskContext } from "@/lib/risk";
import { GENERIC_QUESTIONS } from "@/lib/assistant";
import { buildHistory, defaultRiskContext, stampOf, TIMELINE_GROUPS, type Entry, type NowValue, type Recommendation } from "@/lib/case-history/facts";
import { askHistory, type HistoryReply, type Post } from "@/lib/case-history/chat";
import { numbered, validateSummary } from "@/lib/case-history/grounding";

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
};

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
const written = new Map<string, string | null>();

export function CaseHistorySurface({ pack, now, onOpenClip, recommendations, riskContext }: CaseHistorySurfaceProps) {
  const cvp = useCvp(pack, Boolean(riskContext));
  const context = useMemo(() => riskContext ?? { ...defaultRiskContext(pack), cvp }, [pack, riskContext, cvp]);
  const nowMs = typeof now === "number" ? now : now instanceof Date ? now.getTime() : Date.parse(now);
  const history = useMemo(() => buildHistory(pack, nowMs, context, recommendations), [pack, nowMs, context, recommendations]);
  const when = (entry: Entry) => (entry.at !== null ? stampOf(pack, entry.at) : "");
  const clock = (ms: number) => stampOf(pack, Date.parse(pack.manifest.clock.t0) + ms, true);

  // ---- Summary: the model writes it from the facts; with no model text the facts show ---------------------------------
  const facts = useMemo(() => history.entries.filter((entry) => entry.group !== "speech").sort((a, b) => ({ before: 0, theatre: 1, after: 2, risk: 3, now: 4, speech: 5 })[a.group] - ({ before: 0, theatre: 1, after: 2, risk: 3, now: 4, speech: 5 })[b.group] || a.sort - b.sort), [history]);
  const factList = useMemo(() => numbered(facts), [facts]);
  const factKey = `${pack.manifest.case_id}|${nowMs}|${factList.map((item) => item.text).join("|")}`;
  const [done, setDone] = useState<{ key: string; text: string | null } | null>(null);
  const summary = written.has(factKey) ? (written.get(factKey) ?? null) : done?.key === factKey ? done.text : null;
  useEffect(() => {
    if (written.has(factKey)) return;
    let live = true;
    void (async () => {
      const reply = (await defaultPost({ kind: "history_summary", facts: factList })) as { summary?: string | null } | null;
      const checked = reply?.summary ? validateSummary(reply.summary, factList) : null;
      const text = checked?.ok ? checked.text : null;
      if (text) written.set(factKey, text);
      if (live) setDone({ key: factKey, text });
    })();
    return () => { live = false; };
  }, [factKey, factList]);
  const fallback = useMemo(() => {
    const ids = ["pac-asa", "ot-note", "ebl", "rbc", "risk-sas", "risk-icu", "risk-icu-planned", "risk-child", "now-place", "now-discharged", "now-left"];
    const key = facts.filter((entry) => ids.includes(entry.id) || entry.label === "PAC");
    return key.slice(0, 6);
  }, [facts]);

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
  const ask = async (value: string) => {
    if (!value.trim()) return;
    const mine = ++run.current;
    setQuestion(value);
    setAsked(value);
    setBusy(true);
    setOpenSource(null);
    const result = await askHistory(value, pack, history, context, defaultPost);
    if (mine !== run.current) return;
    setReply(result);
    setBusy(false);
  };
  const quick = pack.role?.quick_questions?.length ? pack.role.quick_questions : GENERIC_QUESTIONS;

  const marks = (text: string) => text.split(/(\[\d+(?:\s*,\s*\d+)*\])/g).map((part, index) => {
    const found = /^\[(\d+(?:\s*,\s*\d+)*)\]$/.exec(part);
    return found ? <sup key={index} className="mx-0.5 font-mono text-[10px] text-sky-300">{found[1]}</sup> : <span key={index}>{part}</span>;
  });

  return (
    <div className="grid gap-4 bg-zinc-50 p-4 text-zinc-900 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]" data-case-history>
      <div className="min-w-0 space-y-4">
        <section className="border border-zinc-300 bg-white px-5 py-4" data-history-summary>
          <h1 className="font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-zinc-500">Case history</h1>
          {summary ? <p className="mt-2 text-sm leading-6 text-zinc-900" data-summary-model>{summary}</p> : (
            <ul className="mt-2 space-y-1 text-sm leading-6 text-zinc-900" data-summary-facts>{fallback.map((entry) => <li key={entry.id}>{entry.text}</li>)}</ul>
          )}
          {history.todo.length > 0 && (
            <div className="mt-4 border-t border-zinc-200 pt-3" data-history-todo>
              <h2 className="font-mono text-[10px] font-bold uppercase tracking-[0.16em] text-zinc-500">Do at this check-in</h2>
              <ul className="mt-1.5 list-disc space-y-1 pl-5 text-sm leading-6">{history.todo.map((item, index) => <li key={`${index}-${item.text}`}>{item.text}</li>)}</ul>
            </div>
          )}
        </section>

        {TIMELINE_GROUPS.map(({ group, title }) => {
          const rows = history.timeline.filter((entry) => entry.group === group);
          if (!rows.length) return null;
          return (
            <section key={group} className="border border-zinc-300 bg-white" data-history-group={group}>
              <h2 className="border-b border-zinc-200 px-5 py-2 font-mono text-[10px] font-bold uppercase tracking-[0.16em] text-zinc-500">{title}</h2>
              <ol>
                {rows.map((entry) => (
                  <li key={entry.id} className="border-b border-zinc-100 last:border-b-0" data-history-row={entry.id} data-at={entry.at ?? ""}>
                    <button onClick={() => pick(entry)} className="grid w-full grid-cols-[4.5rem_minmax(0,1fr)_1rem] items-start gap-3 px-5 py-2 text-left hover:bg-zinc-50">
                      <span className="font-mono text-[11px] text-zinc-500">{when(entry)}</span>
                      <span className="text-xs leading-5">{entry.label && <span className="font-semibold">{entry.label} </span>}{entry.text}</span>
                      {entry.cite ? <Play className="mt-1 size-3 text-zinc-400" /> : <span />}
                    </button>
                    {open === entry.id && !entry.cite && <p className="border-t border-zinc-100 bg-zinc-50 px-5 py-2 pl-[6.5rem] text-xs leading-5 text-zinc-700" data-history-detail>{entry.detail ?? entry.text}</p>}
                  </li>
                ))}
              </ol>
            </section>
          );
        })}
      </div>

      <section className="flex min-h-[420px] min-w-0 flex-col self-start border border-zinc-700 bg-[#111416] text-zinc-100 lg:sticky lg:top-4" data-history-chat>
        <div className="flex items-center gap-2 border-b border-zinc-700 px-4 py-3"><MessageSquareText className="size-4 text-emerald-300" /><p className="text-sm font-semibold">Ask the case record</p></div>
        <form onSubmit={(event) => { event.preventDefault(); void ask(question); }} className="flex gap-2 border-b border-zinc-700 p-3">
          <input value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="Ask the case record…" aria-label="Question" className="h-9 min-w-0 flex-1 rounded-sm border border-zinc-700 bg-zinc-900 px-3 text-xs text-white placeholder:text-zinc-600" />
          <button type="submit" aria-label="Ask case record" className="grid size-9 shrink-0 place-items-center rounded-sm bg-zinc-100 text-zinc-950 hover:bg-white"><Search className="size-4" /></button>
        </form>
        <div className="flex-1 p-4">
          <div className="space-y-1.5">
            {quick.map((item) => <button key={item} onClick={() => void ask(item)} className="flex w-full items-center justify-between gap-3 border border-zinc-800 px-3 py-2 text-left text-[11px] text-zinc-400 hover:border-zinc-600 hover:text-white"><span>{item}</span><ArrowRight className="size-3 shrink-0" /></button>)}
          </div>
          {asked && (
            <div className="mt-5 border-t border-zinc-800 pt-4" data-history-answer data-answer-mode={reply?.mode} data-asked={asked} data-busy={busy ? "true" : "false"}>
              <p className="mb-3 text-xs text-zinc-500">{asked}</p>
              {busy ? <p className="text-sm text-zinc-500">Reading the record…</p> : reply && (
                <>
                  <p className="text-sm leading-6 text-zinc-200" data-answer-raw={reply.text}>{reply.mode === "model" ? marks(reply.text) : reply.text}</p>
                  {reply.citations.length > 0 && (
                    <div className="mt-4 space-y-2">
                      {reply.citations.map((citation, index) => (
                        <button key={`${citation.artefact_id}-${index}`} onClick={() => onOpenClip(citation)} className="flex w-full items-start gap-3 border border-zinc-700 bg-zinc-900 px-3 py-2 text-left hover:border-sky-600">
                          <span className="font-mono text-[10px] font-bold text-sky-300">{clock(citation.t_start)}</span>
                          <span className="line-clamp-2 text-[11px] leading-4 text-zinc-400">{citation.label ?? citation.artefact_id}</span>
                          <Play className="ml-auto mt-0.5 size-3 text-zinc-500" />
                        </button>
                      ))}
                    </div>
                  )}
                  {reply.sources.length > 0 && (
                    <div className="mt-4 space-y-2" data-history-sources>
                      {reply.sources.map(({ n, entry }) => (
                        <div key={n} data-source-n={n} data-source-text={`${entry.text} ${entry.detail ?? ""}`}>
                          <button onClick={() => (entry.cite ? onOpenClip(entry.cite) : setOpenSource(openSource === n ? null : n))} className="flex w-full items-start gap-3 border border-zinc-700 bg-zinc-900 px-3 py-2 text-left hover:border-sky-600">
                            <span className="font-mono text-[10px] font-bold text-sky-300">{n}</span>
                            <span className="line-clamp-2 text-[11px] leading-4 text-zinc-400">{entry.label ? `${entry.label}: ` : ""}{entry.text}</span>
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
  );
}

export default CaseHistorySurface;
