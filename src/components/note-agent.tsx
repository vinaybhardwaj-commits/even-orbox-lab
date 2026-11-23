"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Check, FileCheck2, LoaderCircle, Mic, MicOff, Pencil, Send, Volume2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { CasePack } from "@/lib/case-types";
import { speakerLabel } from "@/lib/transcript";
import {
  bySlot,
  conflicts,
  shownLines,
  slotLabel,
  unresolvedConflicts,
  type BeatSheet,
  type NoteAgentState,
} from "@/lib/note-agent";
import { buildCandidates, recordFacts, resolveSheet, startState, withUnplaced, type NoteLineEx } from "@/lib/note-agent/extras";
import { plainCaseLabel } from "@/lib/case-label";
import { openingLine, preload, recordCandidates, resolveSurgeonSheet, surgeonFacts } from "@/lib/note-agent/surgeon";
import { NoteNabh } from "@/components/note-nabh";
import { NoteProposals } from "@/components/note-proposals";
import { SourceMark } from "@/components/note-source-mark";
import { roomClock } from "@/lib/milestones";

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

/** The one line a failed reply shows: never the text of an exception. */
const PLAIN_FAILURE = "The note agent could not take that. Please say it again.";
const SECURE_ADDRESS = "https://eta-lab-t4.taild457f9.ts.net:8443";
const never = () => () => undefined;
/** Empty when this page can use the microphone; else the same path on the secure address. */
function secureLink(): string {
  const ok = window.isSecureContext && Boolean(navigator.mediaDevices);
  return ok ? "" : `${SECURE_ADDRESS}${window.location.pathname}${window.location.search}`;
}

function fingerprint(text: string) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}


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

/** The surgeon note: the same agent by voice or by typing. `mode` can change at any point; the session goes on. */
export type SurgeonMode = { mode: "voice" | "type"; overlay?: boolean };
/** The server turned this session into a form (the model is down or gave no verdict): the reply is not stored; its words and field come back for the field's box. */
export type FormSwitch = { say: string | null; words: string; slot: string | null };
type Props = { pack: CasePack; onSigned?: () => void; onSeek?: (ms: number) => void; onForm?: (found: FormSwitch) => void; surgeon?: SurgeonMode };
type Turn = { who: "agent" | "you"; text: string };
const ALL_DONE = "Every field has a value. Save the note when you are ready.";
type FieldView = { id: string; status: "note" | "proposal" | "open" }[];

/** The agent block for the sheet the manifest names; nothing at all when there is none. */
export default function NoteAgent(props: Props) {
  const resolved = props.surgeon ? resolveSurgeonSheet(props.pack.manifest) : resolveSheet(props.pack.manifest);
  if (!resolved) return null;
  return <Agent key={`${props.pack.manifest.case_id}:${resolved.sheet.id}`} {...props} sheet={resolved.sheet} noteCase={resolved.noteCase} />;
}

function Agent({ pack, sheet, noteCase, onSigned, onSeek, onForm, surgeon }: Props & { sheet: BeatSheet; noteCase: string }) {
  const caseId = pack.manifest.case_id;
  const layout = bySlot(sheet);
  const facts = useMemo(() => surgeonFacts(pack.manifest, pack.meta), [pack.manifest, pack.meta]);
  const records = useMemo(() => (surgeon ? recordCandidates(sheet, facts) : []), [surgeon, sheet, facts]);
  const candidates = useMemo(() => {
    if (!layout) return [];
    const base = buildCandidates(sheet, pack.noteSeed, pack.transcript, pack.events, recordFacts(pack.manifest, pack.meta));
    return surgeon ? [...base.filter((item) => item.id !== "mprocedure" && item.id !== "mteam"), ...records] : base;
  }, [layout, sheet, pack.noteSeed, pack.transcript, pack.events, pack.manifest, pack.meta, surgeon, records]);
  const [state, setState] = useState<NoteAgentState>(() => {
    const start = startState(noteCase, sheet, pack.noteSeed, candidates);
    return surgeon ? preload(sheet, start, records) : start;
  });
  // What the server needs to know about a surgeon session; nothing for the plain agent.
  const mode = surgeon?.mode ?? "voice";
  const typed = Boolean(surgeon) && mode === "type";
  const ex = useMemo(() => (surgeon ? { surgeon: true, mode, ...(surgeon.overlay ? { overlay: true } : {}) } : {}), [surgeon, mode]);
  const exRef = useRef(ex);
  useEffect(() => { exRef.current = ex; }, [ex]);
  const [turns, setTurns] = useState<Turn[]>([]);
  const openedRef = useRef(false);
  const say = useCallback((text: string | null | undefined) => { if (text) setTurns((all) => (all.at(-1)?.who === "agent" && all.at(-1)?.text === text ? all : [...all, { who: "agent", text }])); }, []);
  const openingSpokenRef = useRef(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [editText, setEditText] = useState("");
  const rootRef = useRef<HTMLElement | null>(null);
  const speakingRef = useRef(false);
  // Role of the transcript line a sentence cites, as the transcript labels it. Empty when there is none.
  const who = (cite?: string) => speakerLabel(cite ? pack.transcript?.find((entry) => entry.id === cite)?.role : undefined);
  const [input, setInput] = useState("");
  const [liveText, setLiveText] = useState("");
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [starting, setStarting] = useState(false);
  const startingRef = useRef(false);
  const secureAt = useSyncExternalStore(never, secureLink, () => "");
  const [error, setError] = useState("");
  const [speechAvailable, setSpeechAvailable] = useState(false);
  const sessionIdRef = useRef("");
  const realtimeRef = useRef<{ close: () => void } | null>(null);
  const browserRef = useRef<BrowserRecognition | null>(null);
  const lastTranscriptRef = useRef("");
  // The question on screen is the one the server is waiting on: it comes back after a reload and goes when the question is withdrawn.
  const gap = state.signed ? null : (sheet.slots.find((slot) => slot.id === state.pendingQuestionSlot)?.mouth.say ?? null);
  const stateRef = useRef(state);
  const queueRef = useRef<string[]>([]);
  const drainingRef = useRef(false);

  /** The server's copy of the note. A refusal for an out-of-date view ends here too, so the next tap hits what is really there. */
  const reload = useCallback(() => {
    return fetch(`/api/note-agent?sessionId=${encodeURIComponent(sessionIdRef.current)}&caseId=${encodeURIComponent(caseId)}${surgeon ? "&surgeon=1" : ""}${surgeon?.overlay ? "&overlay=1" : ""}`)
      .then(async (response) => {
        if (!response.ok) {
          const failure = await response.json().catch(() => null) as { error?: string } | null;
          throw new Error(failure?.error ?? "The note session could not be loaded.");
        }
        return response.json();
      })
      .then((data: { state: NoteAgentState; speech: { realtime: boolean } }) => {
        stateRef.current = data.state;
        setState(data.state);
        setSpeechAvailable(data.speech.realtime);
      });
  }, [caseId, surgeon]);

  /** The surgeon session opens loaded: the record is in the note, the first line states the patient and the operation, then the first question. */
  const openSession = useCallback(async () => {
    if (!surgeon || openedRef.current) return;
    openedRef.current = true;
    // A saved note is not asked anything more: the first line still states the patient and the operation.
    if (stateRef.current.signed) {
      setTurns([{ who: "agent", text: openingLine(facts) }]);
      return;
    }
    try {
      const response = await fetch("/api/note-agent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...exRef.current, action: "open", sessionId: sessionIdRef.current, caseId, currentState: stateRef.current }),
      });
      const data = await response.json() as { state?: NoteAgentState; say?: string | null; opening?: string; fields?: FieldView };
      if (!response.ok || !data.state) return;
      stateRef.current = data.state;
      setState(data.state);
      setTurns((all) => (all.length ? all : [{ who: "agent", text: data.opening ?? openingLine(facts) }]));
      say(data.say);
      if (!data.say && data.fields?.every((field) => field.status !== "open")) say(ALL_DONE);
    } catch {
      openedRef.current = false;
    }
  }, [surgeon, caseId, facts, say]);

  useEffect(() => {
    sessionIdRef.current = getSessionId(caseId);
    reload().then(() => openSession()).catch((reason: Error) => setError(reason.message));
    return () => {
      realtimeRef.current?.close();
      browserRef.current?.stop();
    };
  }, [caseId, reload, openSession]);

  // Switching to typing stops the microphone; the session, the note and the question carry on.
  useEffect(() => {
    if (!typed) return;
    realtimeRef.current?.close();
    realtimeRef.current = null;
    browserRef.current?.stop();
    browserRef.current = null;
    // The microphone is off, so the screen says so: a state set from outside React (the recogniser) is mirrored here.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setListening(false);
    setLiveText("");
  }, [typed]);

  // Resolves when the question has been played (or could not be), so listening starts after it, not over it.
  const speakGap = useCallback(async (text: string) => {
    if (!speechAvailable || typed) return;
    speakingRef.current = true;
    try {
      const response = await fetch("/api/note-agent/speech", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, ...(surgeon ? { caseId, ...(surgeon.overlay ? { overlay: true } : {}) } : {}) }),
      });
      if (!response.ok) return;
      const url = URL.createObjectURL(await response.blob());
      const audio = new Audio(url);
      await new Promise<void>((resolve) => {
        const done = () => { URL.revokeObjectURL(url); resolve(); };
        audio.onended = done;
        audio.onerror = done;
        setTimeout(done, 20000);
        audio.play().catch(done);
      });
    } catch {
      // The visible question remains the non-audio fallback.
    } finally {
      speakingRef.current = false;
    }
  }, [speechAvailable, typed, surgeon, caseId]);

  const sendPause = useCallback(async (clean: string) => {
    setError("");
    try {
      const response = await fetch("/api/note-agent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...exRef.current,
          action: "commit",
          sessionId: sessionIdRef.current,
          caseId,
          text: clean,
          currentState: stateRef.current,
        }),
      });
      const data = await response.json().catch(() => null) as {
        state?: NoteAgentState;
        say?: string | null;
        error?: string;
        fields?: FieldView;
        mode?: string;
        words?: string;
        slot?: string;
      } | null;
      if (!data) throw new Error(PLAIN_FAILURE);
      if (response.status === 409 && data.mode === "form" && onForm) {
        onForm({ say: data.say ?? null, words: data.words ?? clean, slot: data.slot ?? null });
        return false;
      }
      if (!response.ok || !data.state) throw new Error(PLAIN_FAILURE);
      if (surgeon) setTurns((all) => [...all, { who: "you", text: clean }]);
      say(data.say);
      if (surgeon && !data.say && data.fields && !data.state.pendingQuestionSlot && data.fields.every((field) => field.status !== "open")) say(ALL_DONE);
      stateRef.current = data.state;
      setState(data.state);
      setInput("");
      setLiveText("");
      if (data.say) void speakGap(data.say);
      return true;
    } catch {
      setError(PLAIN_FAILURE);
      return false;
    }
  }, [speakGap, caseId, surgeon, say, onForm]);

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
    if (!mark || mark === lastTranscriptRef.current || speakingRef.current) return;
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
      if (final.trim() && !speakingRef.current) void commit(final);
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

  // The first question the record cannot answer, spoken when a key is present, shown either way.
  const askQuestion = useCallback(async () => {
    if (!layout) return;
    try {
      const response = await fetch("/api/note-agent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...exRef.current, action: "ask", sessionId: sessionIdRef.current, caseId, currentState: stateRef.current }),
      });
      const data = await response.json() as { state?: NoteAgentState; say?: string | null };
      if (!response.ok || !data.state) return;
      stateRef.current = data.state;
      setState(data.state);
      say(data.say);
      if (data.say) await speakGap(data.say);
    } catch {
      // Listening goes on without a question.
    }
  }, [layout, caseId, speakGap, say]);

  const beginListening = useCallback(async () => {
    setError("");
    lastTranscriptRef.current = "";
    if (surgeon && !openingSpokenRef.current) {
      openingSpokenRef.current = true;
      await speakGap(openingLine(facts));
    }
    await askQuestion();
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
  }, [speechAvailable, startBrowserSpeech, submitTranscript, sheet, askQuestion, surgeon, facts, speakGap]);

  /** From the press until the microphone is live the button reads "Starting…" and a second press does nothing. */
  const startListening = useCallback(async () => {
    if (startingRef.current) return;
    startingRef.current = true;
    setStarting(true);
    try {
      await beginListening();
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  }, [beginListening]);

  const stopListening = () => {
    realtimeRef.current?.close();
    realtimeRef.current = null;
    browserRef.current?.stop();
    browserRef.current = null;
    lastTranscriptRef.current = "";
    setListening(false);
  };

  /** Stop: a question nobody can answer any more is withdrawn on the server, so no later sentence is filed under it. */
  const stopAndWithdraw = async () => {
    stopListening();
    if (!layout || !stateRef.current.pendingQuestionSlot) return;
    try {
      const response = await fetch("/api/note-agent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...exRef.current, action: "dismiss", sessionId: sessionIdRef.current, caseId, currentState: stateRef.current }),
      });
      const data = await response.json() as { state?: NoteAgentState };
      if (response.ok && data.state) { stateRef.current = data.state; setState(data.state); }
    } catch {
      // The question stays on screen and can still be answered.
    }
  };

  /** One edit of the note on the server (insert, edit, remove). The server's copy comes back and replaces ours. */
  const act = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/note-agent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...exRef.current, sessionId: sessionIdRef.current, caseId, currentState: stateRef.current, ...body }),
      });
      const data = (await response.json().catch(() => ({}))) as { state?: NoteAgentState; error?: string };
      if (!response.ok || !data.state) {
        if (response.status === 409) {
          // The note on the server is not what this view showed: show the note as it is, and close an edit made on the old wording.
          await reload().catch(() => undefined);
          setEditing(null);
        }
        throw new Error(data.error ?? "That change could not be made.");
      }
      stateRef.current = data.state;
      setState(data.state);
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That change could not be made.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const jump = (slot: string) => {
    const root = rootRef.current;
    const target = root?.querySelector(`[data-note-slot="${slot}"]`) ?? root?.querySelector(`[data-proposal-slot="${slot}"]`) ?? root?.querySelector(`[data-open-question="${slot}"]`) ?? root?.querySelector("#note-pause");
    if (target instanceof HTMLElement) {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      if (target.id === "note-pause") target.focus();
    }
  };

  const sign = async () => {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/note-agent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...exRef.current, action: surgeon ? "finish" : "sign", sessionId: sessionIdRef.current, caseId, currentState: stateRef.current }),
      });
      const data = (await response.json().catch(() => ({}))) as { state?: NoteAgentState; error?: string; emptyLine?: string };
      if (!response.ok || !data.state) throw new Error(data.error ?? "The note could not be signed.");
      stopListening();
      if (surgeon && data.emptyLine) say(data.emptyLine);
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

  const pick = async (slot: string, lineId: string) => {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/note-agent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...exRef.current, action: "pick", sessionId: sessionIdRef.current, caseId, slot, lineId, currentState: stateRef.current }),
      });
      const data = await response.json() as { state?: NoteAgentState; error?: string };
      if (!response.ok || !data.state) {
        if (response.status === 409) {
          // The note on the server is not what this view showed: show the note as it is, and close an edit made on the old wording.
          await reload().catch(() => undefined);
          setEditing(null);
        }
        throw new Error(data.error ?? "That value could not be picked.");
      }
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
  const title = layout ? plainCaseLabel(pack.meta.case_label) : `Case ${noteCase} · 73M`;
  return (
    <section ref={rootRef} data-note-agent={sheet.id} className="@container overflow-hidden border border-zinc-300 bg-white">
      <div className="border-b border-zinc-200 bg-zinc-950 px-4 py-4 text-white sm:px-5">
        <div className="flex flex-wrap items-start gap-3 sm:gap-4">
          <div>
            <p className="font-mono text-[9px] font-bold uppercase tracking-[0.2em] text-emerald-300">Surgeon note</p>
            <h2 className="mt-1 text-base font-semibold sm:text-lg">{title}</h2>
            <p className="mt-1 text-[11px] text-zinc-400">{subtitle}</p>
          </div>
          <div className="ml-auto text-right">
            <p className="font-mono text-[10px] text-zinc-400">{layout ? `${filled}/${sheet.slots.length} sections` : `${filled}/${sheet.slots.length} beats heard`}</p>
          </div>
        </div>
        {typed ? null : <Button
          onClick={listening ? () => void stopAndWithdraw() : startListening}
          disabled={busy || state.signed || starting || (!listening && secureAt !== "")}
          className={`mt-4 h-12 w-full rounded-sm text-sm font-semibold ${listening ? "bg-red-500 text-white hover:bg-red-400" : "bg-emerald-300 text-zinc-950 hover:bg-emerald-200"}`}
        >
          {listening ? <MicOff /> : <Mic />}
          {listening ? "Stop listening" : starting ? "Starting…" : "Talk operative note"}
        </Button>}
        {!typed && !listening && secureAt ? <p data-voice-insecure className="mt-2 text-xs text-zinc-300">Voice needs the secure address. <a href={secureAt} className="font-semibold text-emerald-300 underline">{secureAt}</a></p> : null}
        {liveText && !typed ? <p className="mt-3 border-l border-emerald-400 pl-3 text-sm leading-5 text-zinc-200">{liveText}</p> : null}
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
                  status === "empty" || status === "left"
                    ? "border-zinc-200 bg-zinc-50 text-zinc-400"
                    : status === "denied"
                      ? "border-amber-300 bg-amber-50 text-amber-800"
                      : "border-emerald-300 bg-emerald-50 text-emerald-800"
                }`}
              >
                {status !== "empty" && status !== "left" ? <Check className="size-3" /> : null}
                {SLOT_LABELS[slot.id] ?? slotLabel(slot)}
              </span>
            );
          })}
        </div>}

        {gap && !typed ? (
          <div className="mt-4 flex items-start gap-2 border border-sky-200 bg-sky-50 px-3 py-2.5 text-sm text-sky-950">
            {speechAvailable ? <Volume2 className="mt-0.5 size-4 shrink-0 text-sky-700" /> : <Mic className="mt-0.5 size-4 shrink-0 text-sky-700" />}
            <div>
              <p className="font-mono text-[9px] font-bold uppercase tracking-wider text-sky-700">{layout ? "Question" : "One gap"}</p>
              <p data-question className="mt-0.5">{gap}</p>
            </div>
            {layout ? null : <Badge className="ml-auto rounded-full bg-white text-sky-800">{state.questionsAsked}/3</Badge>}
          </div>
        ) : null}

        {surgeon && turns.length ? (
          <ol data-chat aria-label="Conversation" className="mt-4 space-y-1.5">
            {/* B2: in voice the open question is in the Question box; its chat line is not drawn a second time. */}
            {turns.map((turn, at) => (gap && !typed && turn.who === "agent" && turn.text === gap && at === turns.length - 1 ? null : (

              <li key={at} data-turn={turn.who} className={`max-w-[92%] border px-3 py-2 text-sm ${turn.who === "agent" ? "border-sky-200 bg-sky-50 text-sky-950" : "ml-auto border-zinc-300 bg-white text-zinc-900"}`}>{turn.text}</li>
            )))}
          </ol>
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
                placeholder={surgeon ? "Type your answer, or dictate the note…" : layout ? (openQuestions[0]?.open_q ?? "Type what was done…") : "e.g. Dense adhesions to an inflamed gallbladder…"}
                className="min-h-20 rounded-sm border-zinc-300 text-sm"
              />
              <Button type="submit" size="icon-lg" disabled={!input.trim() || busy} aria-label="Commit pause" className="size-11 shrink-0 rounded-sm sm:size-9">
                {busy ? <LoaderCircle className="animate-spin" /> : <Send />}
              </Button>
            </div>
          </form>
        ) : null}

        {error ? <p role="alert" className="mt-3 text-xs text-red-700">{error}</p> : null}

        {layout && !state.signed ? (
          <NoteProposals pack={pack} sheet={sheet} state={state} candidates={withUnplaced(candidates, state)} disabled={busy} onSeek={onSeek} onInsert={(candidateId, slot) => void act({ action: "insert", candidateId, ...(slot ? { slot } : {}) })} />
        ) : null}

        {layout ? <NoteNabh sheet={sheet} state={state} onJump={jump} /> : null}

        <div className="mt-5 grid gap-3 @lg:grid-cols-[1fr_auto]">
          <div className="border border-zinc-200 bg-zinc-50 p-4">
            <div className="mb-3 flex items-center gap-2">
              <FileCheck2 className="size-4 text-zinc-500" />
              <p className="text-sm font-semibold text-zinc-900">KX OT Note</p>
              {state.signed ? <p data-signed className="ml-auto text-xs text-zinc-600">{signedLine(state)}</p> : null}
            </div>
            {layout ? (
              <div data-note-body className="space-y-3">
                <p data-note-when className="text-[11px] text-zinc-500">{[pack.meta.date, pack.meta.start && pack.meta.end ? `${pack.meta.start}–${pack.meta.end}` : ""].filter(Boolean).join(" · ")}</p>
                {sheet.slots.map((slot) => {
                  const row = conflicts(state).find((entry) => entry.slot === slot.id);
                  const picked = row ? row.options.some((option) => option.index === state.picks[slot.id]) : true;
                  const shown = shownLines(state, slot.id);
                  if (!shown.length && !row) return null;
                  return (
                    <div key={slot.id} data-note-slot={slot.id}>
                      <p className="font-mono text-[9px] font-bold uppercase tracking-wider text-zinc-500">{slotLabel(slot)}</p>
                      {shown.filter((entry) => picked || !entry.line.value).map(({ line }) => {
                        const lineId = line.id ?? "";
                        const seekable = line.t_rel_ms !== null && line.source !== "ot_note" && line.source !== "none";
                        const cites = (line as NoteLineEx).cites;
                        const body = <>{line.text}<SourceMark source={line.source} who={who(line.cite)} /></>;
                        const buttonBody = <span className="text-xs leading-5">{body}</span>;
                        const at = seekable ? roomClock(pack, line.t_rel_ms as number) : null;
                        const citeAttr = cites?.length ? { "data-cites": cites.join(" ") } : {};
                        return (
                          <div key={lineId} data-note-line-row className="mt-0.5 flex items-start gap-1">
                            {editing === lineId ? (
                              <form
                                className="flex w-full flex-wrap items-end gap-2"
                                onSubmit={(event) => {
                                  event.preventDefault();
                                  void act({ action: "edit", lineId, text: editText, expectedText: line.text }).then((ok) => { if (ok) setEditing(null); });
                                }}
                              >
                                <Textarea aria-label="Edit sentence" data-note-edit value={editText} onChange={(event) => setEditText(event.target.value)} className="min-h-16 flex-1 basis-56 rounded-sm border-zinc-300 text-xs" />
                                <Button type="submit" size="sm" disabled={busy || !editText.trim()} className="min-h-11 rounded-sm @lg:min-h-8">Save</Button>
                                <Button type="button" size="sm" variant="outline" onClick={() => setEditing(null)} className="min-h-11 rounded-sm @lg:min-h-8">Cancel</Button>
                              </form>
                            ) : seekable ? (
                              <button type="button" data-note-line={slot.id} data-source={line.source} data-seek={line.t_rel_ms} {...citeAttr} onClick={() => onSeek?.(line.t_rel_ms as number)} className="block min-h-6 min-w-0 flex-1 text-left text-xs leading-5 text-zinc-800 hover:text-zinc-950 hover:underline" title={at ? `Go to ${at}` : undefined}>
                                {buttonBody}
                              </button>
                            ) : (
                              <p data-note-line={slot.id} data-source={line.source} {...citeAttr} className="min-w-0 flex-1 text-xs leading-5 text-zinc-800">{body}</p>
                            )}
                            {layout && !state.signed && editing !== lineId ? (
                              <span className="flex shrink-0 items-center">
                                <button type="button" data-note-edit-open={lineId} aria-label="Edit sentence" disabled={busy} onClick={() => { setEditing(lineId); setEditText(line.text); }} className="inline-flex size-11 items-center justify-center text-zinc-500 hover:text-zinc-900 disabled:opacity-50 @lg:size-7"><Pencil className="size-3.5" aria-hidden /></button>
                                <button type="button" data-note-remove={lineId} aria-label="Remove sentence" disabled={busy} onClick={() => void act({ action: "remove", lineId })} className="inline-flex size-11 items-center justify-center text-zinc-500 hover:text-zinc-900 disabled:opacity-50 @lg:size-7"><X className="size-3.5" aria-hidden /></button>
                              </span>
                            ) : null}
                          </div>
                        );
                      })}
                      {row && !picked ? (
                        <div data-reconcile={slot.id} className="mt-1 grid gap-1.5 @lg:grid-cols-2">
                          {row.options.map(({ line, index }) => (
                            <button key={index} type="button" data-pick={index} disabled={busy || state.signed} onClick={() => void pick(slot.id, line.id ?? "")} className="min-h-11 border border-amber-300 bg-amber-50 px-3 py-2 text-left text-xs leading-5 text-amber-950 hover:bg-amber-100 disabled:opacity-60">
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
            {state.signed ? (surgeon ? "Saved" : "Signed") : (surgeon ? "Save note" : "Sign")}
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

/** The surgeon's name as the note holds it: the sentence of the Surgeon field, without its full stop. */
function signedLine(state: { signedClock?: string; lines: { slot: string; text: string }[] }): string {
  const name = signerName(state);
  return `Signed${state.signedClock ? ` ${state.signedClock}` : ""}${name ? `, ${name}` : ""}`;
}
function signerName(state: { lines: { slot: string; text: string }[] }): string | null {
  const line = state.lines.find((item) => item.slot === "surgeon")?.text.trim().replace(/[.!?]+$/, "");
  return line || null;
}
