"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { FileCheck2, LoaderCircle, Mic, MicOff, Send, Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { CasePack } from "@/lib/case-types";
import { bySlot, type BeatSheet, type NoteAgentState } from "@/lib/note-agent";
import { buildCandidates, recordFacts, resolveSheet, startState } from "@/lib/note-agent/extras";
import { plainCaseLabel } from "@/lib/case-label";
import { preload, recordCandidates, resolveSurgeonSheet, surgeonFacts } from "@/lib/note-agent/surgeon";
import { OPENING_LINE } from "@/lib/note-agent/sort";
import { WorkingNoteView, type WorkingActions } from "@/components/note-sections";
import type { WorkingNote } from "@/lib/op-note/working";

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
type Props = {
  pack: CasePack;
  onSigned?: () => void;
  onSeek?: (ms: number) => void;
  onForm?: (found: FormSwitch) => void;
  surgeon?: SurgeonMode;
  /** The model is down: the note is typed section by section and the agent bar says so. */
  form?: boolean;
  /** What the server refused when it turned the session into a form: shown in the agent bar. */
  carried?: FormSwitch | null;
  /** The Talk / Type switch, drawn in the header card. */
  modeSwitch?: ReactNode;
};
/** The model does not answer: the note can still be edited, commands still work, and what is said is kept whole under Not placed. */
const MODEL_DOWN_LINE = "The assistant is offline. Use Add on each section.";
type Turn = { who: "agent" | "you"; text: string; /** The sections an answer was read from. */ cites?: string[] };

/** The agent block for the sheet the manifest names; nothing at all when there is none. */
export default function NoteAgent(props: Props) {
  const resolved = props.surgeon ? resolveSurgeonSheet(props.pack.manifest) : resolveSheet(props.pack.manifest);
  if (!resolved) return null;
  return <Agent key={`${props.pack.manifest.case_id}:${resolved.sheet.id}`} {...props} sheet={resolved.sheet} noteCase={resolved.noteCase} />;
}

function Agent({ pack, sheet, noteCase, onSigned, onSeek, onForm, surgeon, form, modeSwitch }: Props & { sheet: BeatSheet; noteCase: string }) {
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
  const [showAll, setShowAll] = useState(false);
  const [working, setWorking] = useState<WorkingNote | null>(null);
  const openedRef = useRef(false);
  const say = useCallback((text: string | null | undefined, cites?: string[]) => { if (text) setTurns((all) => (all.at(-1)?.who === "agent" && all.at(-1)?.text === text ? all : [...all, { who: "agent", text, ...(cites?.length ? { cites } : {}) }])); }, []);
  /** The ids of the lines the last reply placed: they flash in the note for a moment. */
  const [flash, setFlash] = useState<string[]>([]);
  const openingSpokenRef = useRef(false);
  const rootRef = useRef<HTMLElement | null>(null);
  const speakingRef = useRef(false);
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
  const gap = state.signed || surgeon ? null : (sheet.slots.find((slot) => slot.id === state.pendingQuestionSlot)?.mouth.say ?? null);
  const stateRef = useRef(state);
  const stopListeningRef = useRef<() => void>(() => undefined);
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

  /** The surgeon session opens loaded: the record is in the note and the agent says the draft is ready. It asks nothing at open (P3). */
  const openSession = useCallback(async () => {
    if (!surgeon || openedRef.current) return;
    openedRef.current = true;
    // A signed note is not asked anything more, and the bar is not shown: the header already says the patient and the operation.
    if (stateRef.current.signed) return;
    try {
      const response = await fetch("/api/note-agent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...exRef.current, action: "open", sessionId: sessionIdRef.current, caseId, currentState: stateRef.current }),
      });
      const data = await response.json() as { state?: NoteAgentState; say?: string | null };
      if (!response.ok || !data.state) return;
      stateRef.current = data.state;
      setState(data.state);
      setTurns((all) => (all.length ? all : [{ who: "agent", text: data.say ?? OPENING_LINE }]));
    } catch {
      openedRef.current = false;
    }
  }, [surgeon, caseId]);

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
        mode?: string;
        words?: string;
        slot?: string;
        command?: string;
        answer?: { text: string; cites: string[] };
        placed?: { ids: string[] };
        speak?: boolean;
      } | null;
      if (!data) throw new Error(PLAIN_FAILURE);
      if (response.status === 409 && data.mode === "form" && onForm) {
        onForm({ say: data.say ?? null, words: data.words ?? clean, slot: data.slot ?? null });
        return false;
      }
      if (!response.ok || !data.state) throw new Error(PLAIN_FAILURE);
      if (surgeon) setTurns((all) => [...all, { who: "you", text: clean }]);
      say(data.say, data.answer?.cites);
      stateRef.current = data.state;
      setState(data.state);
      setInput("");
      setLiveText("");
      if (data.placed?.ids?.length) {
        setFlash(data.placed.ids);
        setTimeout(() => setFlash((now) => (now === data.placed!.ids ? [] : now)), 4000);
      }
      if (data.command === "stop") stopListeningRef.current();
      if (data.state.signed) {
        stopListeningRef.current();
        queueRef.current = [];
        onSigned?.();
      }
      if (data.say && data.speak !== false) void speakGap(data.say);
      return true;
    } catch {
      setError(PLAIN_FAILURE);
      return false;
    }
  }, [speakGap, caseId, surgeon, say, onForm, onSigned]);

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
      await speakGap(OPENING_LINE);
    }
    // The Surgeon note asks nothing when Talk is pressed (P3): the agent speaks its opening line and listens.
    if (!surgeon) await askQuestion();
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
  }, [speechAvailable, startBrowserSpeech, submitTranscript, sheet, askQuestion, surgeon, speakGap]);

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
  useEffect(() => { stopListeningRef.current = stopListening; });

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

  const sign = async () => {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/note-agent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...exRef.current, action: "sign", sessionId: sessionIdRef.current, caseId, currentState: stateRef.current }),
      });
      const data = (await response.json().catch(() => ({}))) as { state?: NoteAgentState; error?: string; emptyLine?: string };
      if (!response.ok || !data.state) throw new Error(data.error ?? "The note could not be signed.");
      stopListening();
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

  // The working note is the server's: it is read again after every change of the note this session holds.
  const workingSeq = useRef(0);
  const overlayOn = Boolean(surgeon?.overlay);
  useEffect(() => {
    if (!surgeon || !sessionIdRef.current) return;
    const mine = ++workingSeq.current;
    fetch(`/api/note-agent?sessionId=${encodeURIComponent(sessionIdRef.current)}&caseId=${encodeURIComponent(caseId)}&surgeon=1${overlayOn ? "&overlay=1" : ""}`, { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { working?: WorkingNote } | null) => { if (data?.working && mine === workingSeq.current) setWorking(data.working); })
      .catch(() => undefined);
  }, [state, surgeon, caseId, overlayOn]);

  const actions: WorkingActions = {
    busy,
    // A line of the store is edited by its id (against the words the store holds); a line the case holds is saved as a copy in the store, under the section's slot.
    onEdit: (section, line, text) => {
      const stored = line.id ? stateRef.current.lines.find((item) => item.id === line.id) : undefined;
      if (line.origin === "case" || !line.id || !stored) return act({ action: "add", section: section.key, text });
      // Identical lines shown as one are edited together, each against its own words.
      const ids = [line.id, ...(line.dups ?? [])];
      return ids.reduce<Promise<boolean>>((done, id) => done.then(async (ok) => {
        const item = stateRef.current.lines.find((entry) => entry.id === id);
        return ok && item ? act({ action: "edit", lineId: id, text, expectedText: item.text }) : ok;
      }), Promise.resolve(true));
    },
    onRemove: (line) => {
      const ids = [line.id, ...(line.dups ?? [])].filter((id): id is string => Boolean(id));
      void ids.reduce<Promise<boolean>>((done, id) => done.then((ok) => (ok ? act({ action: "remove", lineId: id }) : false)), Promise.resolve(true));
    },
    onAdd: (section, text) => act({ action: "add", section: section.key, text }),
    onInsert: (candidateId, slot) => void act({ action: "insert", candidateId, ...(slot ? { slot } : {}) }),
    onPick: (slot, lineId) => void pick(slot, lineId),
  };

  const locked = state.signed || working?.state === "signed";
  const header = working?.header;
  const sub = header ? [header.age != null ? `${header.age} y` : null, header.sex, header.date].filter(Boolean).join(" · ") : "";
  const shownTurns = showAll ? turns : turns.slice(-2);
  return (
    <section ref={rootRef} data-note-agent={sheet.id} data-surgeon-working className="@container min-w-0">
      <div data-note-header className="border border-zinc-300 bg-white px-5 py-3">
        <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1 basis-64">
            <p className="font-mono text-[9px] font-bold uppercase tracking-[0.2em] text-emerald-700">Surgeon note</p>
            <h2 data-note-procedure className="mt-0.5 text-lg font-semibold leading-6 text-zinc-950">{header?.procedure ?? plainCaseLabel(pack.meta.case_label)}</h2>
            <p data-note-patient className="text-xs text-zinc-600">{sub}</p>
            <p data-note-state-line className={`mt-1 text-xs font-semibold ${locked ? "text-emerald-800" : "text-amber-800"}`}>{working?.stateLine ?? (locked ? "Signed" : "Draft, not signed")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {modeSwitch}
            <Button
              data-sign
              onClick={() => (working?.canSign ? void sign() : void commit("Sign the note"))}
              disabled={busy || locked || !working}
              className="h-9 rounded-sm bg-zinc-950 px-5 text-white hover:bg-zinc-800"
            >
              <FileCheck2 />
              {locked ? "Signed" : "Sign"}
            </Button>
          </div>
        </div>
        {!locked && working && !working.canSign ? <p data-sign-blocked className="mt-2 text-xs text-amber-800">{working.blocked}</p> : null}
        {error ? <p role="alert" className="mt-2 text-xs text-red-700">{error}</p> : null}
      </div>

      {locked ? null : (
        <div data-agent-bar className="mt-2 border border-zinc-300 bg-white px-5 py-3">
          {form ? <p data-voice-line className="mb-2 text-xs text-zinc-700">{MODEL_DOWN_LINE}</p> : null}
          <>
          {typed || form ? null : (
            <div className="flex flex-wrap items-center gap-3">
              <Button
                data-talk
                onClick={listening ? () => void stopAndWithdraw() : startListening}
                disabled={busy || starting || (!listening && secureAt !== "")}
                className={`h-9 rounded-sm text-xs font-semibold ${listening ? "bg-red-500 text-white hover:bg-red-400" : "bg-emerald-300 text-zinc-950 hover:bg-emerald-200"}`}
              >
                {listening ? <MicOff /> : <Mic />}
                {listening ? "Stop listening" : starting ? "Starting…" : "Talk operative note"}
              </Button>
              {liveText ? <p data-live className="min-w-0 flex-1 border-l border-emerald-400 pl-3 text-sm leading-5 text-zinc-700">{liveText}</p> : null}
            </div>
          )}
          {!typed && !listening && secureAt ? <p data-voice-insecure className="mt-2 text-xs text-zinc-600">Voice needs the secure address. <a href={secureAt} className="font-semibold text-emerald-800 underline">{secureAt}</a></p> : null}
          {gap && !typed ? (
            <p data-question-line className="mt-2 flex items-start gap-2 text-sm text-sky-950">
              {speechAvailable ? <Volume2 className="mt-0.5 size-4 shrink-0 text-sky-700" /> : <Mic className="mt-0.5 size-4 shrink-0 text-sky-700" />}
              <span><span className="mr-1.5 font-mono text-[9px] font-bold uppercase tracking-wider text-sky-700">Question</span><span data-question>{gap}</span></span>
            </p>
          ) : null}
          {surgeon && !form ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <button type="button" data-missing-button disabled={busy} onClick={() => void commit("What's missing?")} className="inline-flex min-h-8 items-center rounded-sm border border-zinc-300 bg-white px-2.5 text-xs font-semibold text-zinc-900 hover:bg-zinc-50 disabled:opacity-50">What&apos;s missing?</button>
            </div>
          ) : null}
          {surgeon && busy && !form ? <p data-working role="status" className="mt-2 text-sm text-zinc-600">Working…</p> : null}
          {turns.length && !form ? (
            <div className="mt-2">
              <ol data-chat aria-label="Conversation" className="space-y-1">
                {shownTurns.map((turn, at) => (gap && !typed && turn.who === "agent" && turn.text === gap && turn === turns.at(-1) ? null : (
                  <li key={`${turns.length - shownTurns.length + at}`} data-turn={turn.who} className={`max-w-[92%] border px-3 py-1.5 text-sm ${turn.who === "agent" ? "border-sky-200 bg-sky-50 text-sky-950" : "ml-auto border-zinc-300 bg-white text-zinc-900"}`}>{turn.text}{turn.cites?.length ? <span data-turn-cites className="mt-0.5 block text-[11px] text-sky-800">From: {turn.cites.join(", ")}</span> : null}</li>
                )))}
              </ol>
              {turns.length > 2 ? <button type="button" data-chat-toggle onClick={() => setShowAll((all) => !all)} className="mt-1 text-xs font-semibold text-sky-800 hover:underline">{showAll ? "Hide conversation" : "Show conversation"}</button> : null}
            </div>
          ) : null}
          {form && surgeon ? null : <form
            className="mt-2"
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
                placeholder="Type your answer, or dictate the note…"
                className="min-h-12 rounded-sm border-zinc-300 text-sm"
              />
              <Button type="submit" size="icon-lg" disabled={!input.trim() || busy} aria-label="Commit pause" className="size-9 shrink-0 rounded-sm">
                {busy ? <LoaderCircle className="animate-spin" /> : <Send />}
              </Button>
            </div>
          </form>}
          </>
        </div>
      )}

      {working ? <WorkingNoteView pack={pack} working={working} actions={actions} onSeek={onSeek} flash={flash} /> : <p data-note-loading className="mt-2 border border-zinc-300 bg-white px-5 py-4 text-sm text-zinc-500">Opening the note…</p>}
    </section>
  );
}
