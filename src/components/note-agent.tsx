"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, FileCheck2, LoaderCircle, Mic, MicOff, Send, Volume2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { CasePack, NoteSeedSource } from "@/lib/case-types";
import { speakerLabel } from "@/lib/transcript";
import {
  bySlot,
  conflicts,
  emptyState,
  sheetById,
  shownLines,
  slotLabel,
  unresolvedConflicts,
  type BeatSheet,
  type NoteAgentState,
} from "@/lib/note-agent";

type SpeechRecognitionEventLike = Event & {
  results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }>;
};

type BrowserRecognition = {
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onend: (() => void) | null;
  onerror: (() => void) | null;
};

type RecognitionConstructor = new () => BrowserRecognition;

const SLOT_LABELS: Record<string, string> = {
  ports: "Entry + ports",
  findings: "Findings",
  adhesions: "Adhesions",
  calot: "Calot",
  cvs: "CVS",
  cd_control: "Cystic duct",
  ca_control: "Cystic artery",
  gb_off_bed: "Off liver bed",
  extraction: "Extraction",
  drain: "Drain",
  spill: "Spill",
  bailout: "Bailout",
  extra_procedure: "Extra procedure",
  elective_emergency: "Elective / emergency",
  diagnosis: "Diagnosis",
  ioc: "IOC",
  close: "Closure",
  postop: "Postop",
};

function fingerprint(text: string) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

const SOURCE_WORDS: Record<NoteSeedSource, string> = { ot_note: "OT note", heard: "Heard", film: "Film", monitor: "Monitor", none: "" };

function getSessionId(caseId: string) {
  const key = `ot-note-agent:session:${caseId}`;
  const existing = sessionStorage.getItem(key);
  if (existing) return existing;
  // crypto.randomUUID exists only in secure contexts; the demo is served over plain http on the tailnet.
  const created =
    typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) =>
          (Number(c) ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (Number(c) / 4)))).toString(16),
        );
  sessionStorage.setItem(key, created);
  return created;
}

type Props = { pack: CasePack; onSigned?: () => void; onSeek?: (ms: number) => void };

/** The agent block for the sheet the manifest names; nothing at all when there is none. */
export default function NoteAgent(props: Props) {
  const sheet = sheetById(props.pack.manifest.note_agent?.sheet);
  if (!sheet || !props.pack.manifest.note_agent) return null;
  return <Agent key={`${props.pack.manifest.case_id}:${sheet.id}`} {...props} sheet={sheet} noteCase={props.pack.manifest.note_agent.case} />;
}

function SourceMark({ source, who }: { source: NoteSeedSource; who?: string }) {
  if (!SOURCE_WORDS[source]) return null;
  return (
    <span data-source-mark={source} title={who ? `${SOURCE_WORDS[source]} · ${who}` : undefined} className="ml-1.5 inline-block rounded-sm border border-zinc-300 bg-zinc-100 px-1 py-px align-middle font-mono text-[9px] font-semibold uppercase tracking-wide text-zinc-600">
      {SOURCE_WORDS[source]}
    </span>
  );
}

function Agent({ pack, sheet, noteCase, onSigned, onSeek }: Props & { sheet: BeatSheet; noteCase: string }) {
  const caseId = pack.manifest.case_id;
  const layout = bySlot(sheet);
  const [state, setState] = useState<NoteAgentState>(() => emptyState(noteCase, sheet, pack.noteSeed));
  // Role of the transcript line a sentence cites, as the transcript labels it. Empty when there is none.
  const who = (cite?: string) => speakerLabel(cite ? pack.transcript?.find((entry) => entry.id === cite)?.role : undefined);
  const [input, setInput] = useState("");
  const [liveText, setLiveText] = useState("");
  const [gap, setGap] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [speechAvailable, setSpeechAvailable] = useState(false);
  const sessionIdRef = useRef("");
  const realtimeRef = useRef<{ close: () => void } | null>(null);
  const browserRef = useRef<BrowserRecognition | null>(null);
  const lastTranscriptRef = useRef("");
  const stateRef = useRef(state);
  const queueRef = useRef<string[]>([]);
  const drainingRef = useRef(false);

  useEffect(() => {
    const sessionId = getSessionId(caseId);
    sessionIdRef.current = sessionId;
    fetch(`/api/note-agent?sessionId=${encodeURIComponent(sessionId)}&caseId=${encodeURIComponent(caseId)}`)
      .then(async (response) => {
        if (!response.ok) throw new Error("The note session could not be loaded.");
        return response.json();
      })
      .then((data: { state: NoteAgentState; speech: { realtime: boolean } }) => {
        stateRef.current = data.state;
        setState(data.state);
        setSpeechAvailable(data.speech.realtime);
      })
      .catch((reason: Error) => setError(reason.message));
    return () => {
      realtimeRef.current?.close();
      browserRef.current?.stop();
    };
  }, [caseId]);

  const speakGap = useCallback(async (text: string) => {
    if (!speechAvailable) return;
    try {
      const response = await fetch("/api/note-agent/speech", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!response.ok) return;
      const url = URL.createObjectURL(await response.blob());
      const audio = new Audio(url);
      audio.onended = () => URL.revokeObjectURL(url);
      await audio.play();
    } catch {
      // The visible gap chip remains the non-audio fallback.
    }
  }, [speechAvailable]);

  const sendPause = useCallback(async (clean: string) => {
    setError("");
    try {
      const response = await fetch("/api/note-agent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "commit",
          sessionId: sessionIdRef.current,
          caseId,
          text: clean,
          currentState: stateRef.current,
        }),
      });
      const data = await response.json() as {
        state?: NoteAgentState;
        say?: string | null;
        error?: string;
      };
      if (!response.ok || !data.state) throw new Error(data.error ?? "This pause could not be committed.");
      stateRef.current = data.state;
      setState(data.state);
      setInput("");
      setLiveText("");
      if (data.say) {
        setGap(data.say);
        void speakGap(data.say);
      } else if (!data.state.pendingQuestionSlot) {
        setGap(null);
      }
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "This pause could not be committed.");
      return false;
    }
  }, [speakGap, caseId]);

  // Pauses run one at a time so the server always merges against the state the
  // previous pause returned. A pause spoken while one is still in flight is
  // queued rather than dropped.
  const commit = useCallback(async (text: string) => {
    const clean = text.trim();
    if (!clean || stateRef.current.signed) return false;
    queueRef.current.push(clean);
    if (drainingRef.current) return true;
    drainingRef.current = true;
    setBusy(true);
    try {
      let pending = queueRef.current.shift();
      while (pending !== undefined) {
        const sent = await sendPause(pending);
        if (!sent && fingerprint(pending) === lastTranscriptRef.current) lastTranscriptRef.current = "";
        pending = queueRef.current.shift();
      }
    } finally {
      drainingRef.current = false;
      setBusy(false);
    }
    return true;
  }, [sendPause]);

  // A settled utterance arrives as a final transcript first; the commit that is
  // meant to follow it can be dropped by the realtime session, which leaves the
  // words on screen while the beats never move. Both events are accepted and the
  // second one for the same utterance is discarded here.
  const submitTranscript = useCallback((text: string) => {
    const mark = fingerprint(text);
    if (!mark || mark === lastTranscriptRef.current) return;
    lastTranscriptRef.current = mark;
    void commit(text);
  }, [commit]);

  const startBrowserSpeech = useCallback(() => {
    const speechWindow = window as typeof window & {
      SpeechRecognition?: RecognitionConstructor;
      webkitSpeechRecognition?: RecognitionConstructor;
    };
    const Recognition = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
    if (!Recognition) {
      setError("Live speech is unavailable here. Type the operative note below and commit each pause.");
      return;
    }
    const recognition = new Recognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.onresult = (event) => {
      let interim = "";
      let final = "";
      for (let index = 0; index < event.results.length; index += 1) {
        const result = event.results[index];
        if (result.isFinal) final += result[0].transcript;
        else interim += result[0].transcript;
      }
      setLiveText(interim);
      if (final.trim()) void commit(final);
    };
    recognition.onend = () => setListening(false);
    recognition.onerror = () => {
      setListening(false);
      setError("Microphone capture stopped. You can continue in the text box.");
    };
    browserRef.current = recognition;
    recognition.start();
    setListening(true);
  }, [commit]);

  const startListening = useCallback(async () => {
    setError("");
    lastTranscriptRef.current = "";
    if (!speechAvailable) {
      startBrowserSpeech();
      return;
    }
    try {
      const tokenResponse = await fetch("/api/note-agent/speech-token", { method: "POST" });
      if (!tokenResponse.ok) throw new Error("realtime unavailable");
      const { token } = await tokenResponse.json() as { token: string };
      const { Scribe, RealtimeEvents, CommitStrategy } = await import("@elevenlabs/client");
      const connection = Scribe.connect({
        token,
        modelId: "scribe_v2_realtime",
        commitStrategy: CommitStrategy.VAD,
        vadSilenceThresholdSecs: 0.6,
        minSilenceDurationMs: 150,
        keyterms: sheet.stt_keyterms,
        noVerbatim: true,
        microphone: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      connection.on(RealtimeEvents.PARTIAL_TRANSCRIPT, (data) => setLiveText(data.text));
      connection.on(RealtimeEvents.FINAL_TRANSCRIPT, (data) => {
        setLiveText("");
        submitTranscript(data.text);
      });
      connection.on(RealtimeEvents.COMMITTED_TRANSCRIPT, (data) => {
        setLiveText("");
        submitTranscript(data.text);
      });
      connection.on(RealtimeEvents.ERROR, () => {
        connection.close();
        realtimeRef.current = null;
        setListening(false);
        setSpeechAvailable(false);
        startBrowserSpeech();
      });
      connection.on(RealtimeEvents.CLOSE, () => setListening(false));
      realtimeRef.current = connection;
      setListening(true);
    } catch {
      setSpeechAvailable(false);
      startBrowserSpeech();
    }
  }, [speechAvailable, startBrowserSpeech, submitTranscript, sheet]);

  const stopListening = () => {
    realtimeRef.current?.close();
    realtimeRef.current = null;
    browserRef.current?.stop();
    browserRef.current = null;
    lastTranscriptRef.current = "";
    setListening(false);
  };

  const sign = async () => {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/note-agent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "sign", sessionId: sessionIdRef.current, caseId, currentState: stateRef.current }),
      });
      const data = await response.json() as { state?: NoteAgentState; error?: string };
      if (!response.ok || !data.state) throw new Error(data.error ?? "The note could not be signed.");
      stopListening();
      setGap(null);
      queueRef.current = [];
      stateRef.current = data.state;
      setState(data.state);
      onSigned?.();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The note could not be signed.");
    } finally {
      setBusy(false);
    }
  };

  const pick = async (slot: string, index: number) => {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/note-agent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "pick", sessionId: sessionIdRef.current, caseId, slot, index, currentState: stateRef.current }),
      });
      const data = await response.json() as { state?: NoteAgentState; error?: string };
      if (!response.ok || !data.state) throw new Error(data.error ?? "That value could not be picked.");
      stateRef.current = data.state;
      setState(data.state);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That value could not be picked.");
    } finally {
      setBusy(false);
    }
  };

  const filled = layout
    ? sheet.slots.filter((slot) => shownLines(state, slot.id).length || conflicts(state).some((entry) => entry.slot === slot.id)).length
    : Object.values(state.slots).filter((status) => status !== "empty").length;
  const unresolved = layout ? unresolvedConflicts(state) : [];
  const openQuestions = layout ? sheet.slots.filter((slot) => state.slots[slot.id] === "empty" && slot.open_q) : [];
  const subtitle = layout ? sheet.procedure : "Laparoscopic cholecystectomy · PAC document: none";
  const title = layout ? pack.meta.case_label : `Case ${noteCase} · 73M`;
  return (
    <section data-note-agent={sheet.id} className="@container overflow-hidden border border-zinc-300 bg-white">
      <div className="border-b border-zinc-200 bg-zinc-950 px-4 py-4 text-white sm:px-5">
        <div className="flex flex-wrap items-start gap-3 sm:gap-4">
          <div>
            <p className="font-mono text-[9px] font-bold uppercase tracking-[0.2em] text-emerald-300">OT Note Agent · live collector</p>
            <h2 className="mt-1 text-base font-semibold sm:text-lg">{title}</h2>
            <p className="mt-1 text-[11px] text-zinc-400">{subtitle}</p>
          </div>
          <div className="ml-auto text-right">
            <p className="font-mono text-[10px] text-zinc-400">{layout ? `${filled}/${sheet.slots.length} sections` : `${filled}/${sheet.slots.length} beats heard`}</p>
          </div>
        </div>
        <Button
          onClick={listening ? stopListening : startListening}
          disabled={busy || state.signed}
          className={`mt-4 h-12 w-full rounded-sm text-sm font-semibold ${listening ? "bg-red-500 text-white hover:bg-red-400" : "bg-emerald-300 text-zinc-950 hover:bg-emerald-200"}`}
        >
          {listening ? <MicOff /> : <Mic />}
          {listening ? "Stop listening" : "Talk operative note"}
        </Button>
        {liveText ? <p className="mt-3 border-l border-emerald-400 pl-3 text-sm leading-5 text-zinc-200">{liveText}</p> : null}
      </div>

      <div className="p-4">
        {layout ? null : <div className="flex flex-wrap gap-1.5" aria-label="Operative note beats">
          {sheet.slots.map((slot) => {
            const status = state.slots[slot.id];
            return (
              <span
                key={slot.id}
                title={`${SLOT_LABELS[slot.id] ?? slotLabel(slot)}: ${status}`}
                className={`inline-flex min-h-8 items-center gap-1 rounded-full border px-2.5 py-1.5 text-[11px] font-semibold ${
                  status === "empty"
                    ? "border-zinc-200 bg-zinc-50 text-zinc-400"
                    : status === "denied"
                      ? "border-amber-300 bg-amber-50 text-amber-800"
                      : "border-emerald-300 bg-emerald-50 text-emerald-800"
                }`}
              >
                {status !== "empty" ? <Check className="size-3" /> : null}
                {SLOT_LABELS[slot.id] ?? slotLabel(slot)}
              </span>
            );
          })}
        </div>}

        {gap ? (
          <div className="mt-4 flex items-start gap-2 border border-sky-200 bg-sky-50 px-3 py-2.5 text-sm text-sky-950">
            {speechAvailable ? <Volume2 className="mt-0.5 size-4 shrink-0 text-sky-700" /> : <Mic className="mt-0.5 size-4 shrink-0 text-sky-700" />}
            <div>
              <p className="font-mono text-[9px] font-bold uppercase tracking-wider text-sky-700">One gap</p>
              <p className="mt-0.5">{gap}</p>
            </div>
            <Badge className="ml-auto rounded-full bg-white text-sky-800">{state.questionsAsked}/3</Badge>
          </div>
        ) : null}

        {!state.signed ? (
          <form
            className="mt-4"
            onSubmit={(event) => {
              event.preventDefault();
              void commit(input);
            }}
          >
            <div className="flex items-end gap-2">
              <Textarea
                id="note-pause"
                aria-label="Type an operative note"
                value={input}
                onChange={(event) => setInput(event.target.value)}
                placeholder={layout ? (openQuestions[0]?.open_q ?? "Type what was done…") : "e.g. Dense adhesions to an inflamed gallbladder…"}
                className="min-h-20 rounded-sm border-zinc-300 text-sm"
              />
              <Button type="submit" size="icon-lg" disabled={!input.trim() || busy} aria-label="Commit pause" className="size-11 shrink-0 rounded-sm sm:size-9">
                {busy ? <LoaderCircle className="animate-spin" /> : <Send />}
              </Button>
            </div>
          </form>
        ) : null}

        {error ? <p role="alert" className="mt-3 text-xs text-red-700">{error}</p> : null}

        <div className="mt-5 grid gap-3 @lg:grid-cols-[1fr_auto]">
          <div className="border border-zinc-200 bg-zinc-50 p-4">
            <div className="mb-3 flex items-center gap-2">
              <FileCheck2 className="size-4 text-zinc-500" />
              <p className="text-sm font-semibold text-zinc-900">KX OT Note</p>
              {state.signed ? <Badge className="ml-auto rounded-sm bg-emerald-100 text-emerald-800">signed</Badge> : null}
            </div>
            {layout ? (
              <div data-note-body className="space-y-3">
                {sheet.slots.map((slot) => {
                  const row = conflicts(state).find((entry) => entry.slot === slot.id);
                  const picked = row ? row.options.some((option) => option.index === state.picks[slot.id]) : true;
                  const shown = shownLines(state, slot.id);
                  if (!shown.length && !row) return null;
                  return (
                    <div key={slot.id} data-note-slot={slot.id}>
                      <p className="font-mono text-[9px] font-bold uppercase tracking-wider text-zinc-500">{slotLabel(slot)}</p>
                      {shown.filter((entry) => picked || !entry.line.value).map(({ line, index }) => {
                        const seekable = line.t_rel_ms !== null && line.source !== "ot_note" && line.source !== "none";
                        const body = <>{line.text}<SourceMark source={line.source} who={who(line.cite)} /></>;
                        const buttonBody = <span className="text-xs leading-5">{body}</span>;
                        return seekable ? (
                          <button key={index} type="button" data-note-line={slot.id} data-source={line.source} data-seek={line.t_rel_ms} onClick={() => onSeek?.(line.t_rel_ms as number)} className="mt-0.5 block w-full text-left text-xs leading-5 text-zinc-800 hover:text-zinc-950 hover:underline">
                            {buttonBody}
                          </button>
                        ) : (
                          <p key={index} data-note-line={slot.id} data-source={line.source} className="mt-0.5 text-xs leading-5 text-zinc-800">{body}</p>
                        );
                      })}
                      {row && !picked ? (
                        <div data-reconcile={slot.id} className="mt-1 grid gap-1.5 @lg:grid-cols-2">
                          {row.options.map(({ line, index }) => (
                            <button key={index} type="button" data-pick={index} disabled={busy || state.signed} onClick={() => void pick(slot.id, index)} className="min-h-11 border border-amber-300 bg-amber-50 px-3 py-2 text-left text-xs leading-5 text-amber-950 hover:bg-amber-100 disabled:opacity-60">
                              <span className="text-xs leading-5">{line.text}<SourceMark source={line.source} who={who(line.cite)} /></span>
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : <pre className="whitespace-pre-wrap font-sans text-xs leading-5 text-zinc-700">{state.draftNote}</pre>}
            {layout && openQuestions.length && !state.signed ? (
              <ul data-open-questions className="mt-4 flex flex-wrap gap-1.5 border-t border-zinc-200 pt-3" aria-label="Open questions">
                {openQuestions.map((slot) => (
                  <li key={slot.id} data-open-question={slot.id} className="rounded-full border border-sky-200 bg-sky-50 px-2.5 py-1 text-[11px] font-semibold text-sky-900">{slot.open_q}</li>
                ))}
              </ul>
            ) : null}
          </div>
          <Button
            onClick={() => void sign()}
            disabled={busy || state.signed || filled === 0 || unresolved.length > 0}
            className="h-auto min-h-12 w-full rounded-sm bg-zinc-950 px-6 text-white hover:bg-zinc-800 @lg:h-auto @lg:self-start @lg:min-h-14 @lg:w-auto @lg:min-w-32"
          >
            <FileCheck2 />
            {state.signed ? "Signed" : "Sign"}
          </Button>
        </div>

        {unresolved.length && !state.signed ? (
          <p data-sign-blocked className="mt-2 text-[11px] text-amber-800">Pick one value for {unresolved.map((entry) => slotLabel(sheet.slots.find((slot) => slot.id === entry.slot)!)).join(", ").toLowerCase()} to sign.</p>
        ) : null}

        {state.signed && !layout ? (
          <div className="mt-3 border border-emerald-200 bg-emerald-50 p-4">
            <p className="font-mono text-[9px] font-bold uppercase tracking-[0.16em] text-emerald-800">Compiled visual list</p>
            {state.compiledVisualList.length ? (
              <ul className="mt-2 space-y-1.5">
                {state.compiledVisualList.map((line) => (
                  <li key={line} className="flex gap-2 text-xs leading-5 text-emerald-950"><Check className="mt-1 size-3 shrink-0" />{line}</li>
                ))}
              </ul>
            ) : <p className="mt-2 text-xs text-emerald-900">No visual beats were explicitly stated.</p>}
          </div>
        ) : null}
      </div>
    </section>
  );
}
