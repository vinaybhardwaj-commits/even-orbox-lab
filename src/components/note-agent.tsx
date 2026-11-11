"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Check, FileCheck2, LoaderCircle, Mic, MicOff, Send, Volume2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { beatSheet, emptyState, type NoteAgentState } from "@/lib/note-agent";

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

function getSessionId() {
  const key = "ot-note-agent:session";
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

export default function NoteAgent({ onSigned }: { onSigned?: () => void }) {
  const [state, setState] = useState<NoteAgentState>(() => emptyState("370124"));
  const [input, setInput] = useState("");
  const [liveText, setLiveText] = useState("");
  const [gap, setGap] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [speechAvailable, setSpeechAvailable] = useState(false);
  const [mode, setMode] = useState<"gateway" | "keyword" | null>(null);
  const sessionIdRef = useRef("");
  const realtimeRef = useRef<{ close: () => void } | null>(null);
  const browserRef = useRef<BrowserRecognition | null>(null);
  const lastTranscriptRef = useRef("");
  const stateRef = useRef(state);
  const queueRef = useRef<string[]>([]);
  const drainingRef = useRef(false);

  useEffect(() => {
    const sessionId = getSessionId();
    sessionIdRef.current = sessionId;
    fetch(`/api/note-agent?sessionId=${encodeURIComponent(sessionId)}`)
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
  }, []);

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
          text: clean,
          currentState: stateRef.current,
        }),
      });
      const data = await response.json() as {
        state?: NoteAgentState;
        say?: string | null;
        mode?: "gateway" | "keyword";
        error?: string;
      };
      if (!response.ok || !data.state) throw new Error(data.error ?? "This pause could not be committed.");
      stateRef.current = data.state;
      setState(data.state);
      setInput("");
      setLiveText("");
      setMode(data.mode ?? "keyword");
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
  }, [speakGap]);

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
        keyterms: beatSheet.stt_keyterms,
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
  }, [speechAvailable, startBrowserSpeech, submitTranscript]);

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
        body: JSON.stringify({ action: "sign", sessionId: sessionIdRef.current, currentState: state }),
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

  const filled = Object.values(state.slots).filter((status) => status !== "empty").length;
  return (
    <section className="@container overflow-hidden border border-zinc-300 bg-white">
      <div className="border-b border-zinc-200 bg-zinc-950 px-4 py-4 text-white sm:px-5">
        <div className="flex flex-wrap items-start gap-3 sm:gap-4">
          <div>
            <p className="font-mono text-[9px] font-bold uppercase tracking-[0.2em] text-emerald-300">OT Note Agent · live collector</p>
            <h2 className="mt-1 text-base font-semibold sm:text-lg">Case 370124 · 73M</h2>
            <p className="mt-1 text-[11px] text-zinc-400">Laparoscopic cholecystectomy · PAC document: none</p>
          </div>
          <div className="ml-auto text-right">
            <p className="font-mono text-[10px] text-zinc-400">{filled}/{beatSheet.slots.length} beats heard</p>
            <p className="mt-1 font-mono text-[9px] uppercase tracking-wider text-zinc-600">
              {mode === "gateway" ? "Gateway-assisted" : "Local listen matching"}
            </p>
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
        <div className="flex flex-wrap gap-1.5" aria-label="Operative note beats">
          {beatSheet.slots.map((slot) => {
            const status = state.slots[slot.id];
            return (
              <span
                key={slot.id}
                title={`${SLOT_LABELS[slot.id]}: ${status}`}
                className={`inline-flex min-h-8 items-center gap-1 rounded-full border px-2.5 py-1.5 text-[11px] font-semibold ${
                  status === "empty"
                    ? "border-zinc-200 bg-zinc-50 text-zinc-400"
                    : status === "denied"
                      ? "border-amber-300 bg-amber-50 text-amber-800"
                      : "border-emerald-300 bg-emerald-50 text-emerald-800"
                }`}
              >
                {status !== "empty" ? <Check className="size-3" /> : null}
                {SLOT_LABELS[slot.id]}
              </span>
            );
          })}
        </div>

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
            <label htmlFor="note-pause" className="font-mono text-[9px] font-bold uppercase tracking-wider text-zinc-500">
              Type fallback · commit one pause
            </label>
            <div className="mt-1.5 flex items-end gap-2">
              <Textarea
                id="note-pause"
                value={input}
                onChange={(event) => setInput(event.target.value)}
                placeholder="e.g. Dense adhesions to an inflamed gallbladder…"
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
              <Badge className={`ml-auto rounded-sm ${state.signed ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}`}>
                {state.signed ? "signed" : "draft"}
              </Badge>
            </div>
            <pre className="whitespace-pre-wrap font-sans text-xs leading-5 text-zinc-700">{state.draftNote}</pre>
          </div>
          <Button
            onClick={() => void sign()}
            disabled={busy || state.signed || filled === 0}
            className="h-auto min-h-12 w-full rounded-sm bg-zinc-950 px-6 text-white hover:bg-zinc-800 @lg:h-full @lg:min-h-14 @lg:w-auto @lg:min-w-32"
          >
            <FileCheck2 />
            {state.signed ? "Signed" : "Sign"}
          </Button>
        </div>

        {state.signed ? (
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
