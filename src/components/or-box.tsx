"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowRight,
  Check,
  ChevronRight,
  CircleAlert,
  FileCheck2,
  LockKeyhole,
  MessageSquareText,
  Pause,
  Pin,
  Play,
  Search,
  ShieldCheck,
  Sparkles,
  Volume2,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type {
  AssistantAnswer,
  CasePack,
  Citation,
  Clip,
  Role,
  TimelineSentence,
} from "@/lib/case-types";
import { extractiveAnswer, retrieveContext } from "@/lib/assistant";
import { loadCase } from "@/lib/load-case";

const CASES = [
  { id: "sim-craniotomy", label: "SIM craniotomy" },
  { id: "sim-lap-chole", label: "SIM lap chole" },
  { id: "track-a", label: "Track A monitor export" },
];
const ROLES: Role[] = ["Surgeon", "PACU", "Night"];

function timecode(ms: number, compact = false) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return compact
    ? `T+${h ? `${h}:` : ""}${String(m).padStart(h ? 2 : 1, "0")}:${String(s).padStart(2, "0")}`
    : `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function Banner({ pack }: { pack: CasePack }) {
  const pseudo = pack.manifest.flag === "pseudonymized";
  return (
    <div className={`flex items-center justify-center gap-2 px-3 py-1.5 text-[10px] font-bold uppercase tracking-[0.24em] ${pseudo ? "bg-sky-950 text-sky-200" : "bg-amber-300 text-amber-950"}`}>
      <ShieldCheck className="size-3" />
      {pack.meta.banner}
    </div>
  );
}

function TopBar({
  caseId,
  role,
  onCase,
  onRole,
}: {
  caseId: string;
  role: Role;
  onCase: (id: string) => void;
  onRole: (role: Role) => void;
}) {
  return (
    <header className="sticky top-0 z-50 border-b border-zinc-800 bg-[#101214] text-zinc-100">
      <div className="mx-auto flex h-14 max-w-[1600px] items-center gap-3 px-3 md:px-6">
        <div className="mr-auto flex items-center gap-2">
          <div className="grid size-7 place-items-center rounded-sm border border-zinc-700 bg-zinc-900 font-mono text-[10px] font-bold text-emerald-300">OR</div>
          <span className="hidden text-xs font-semibold tracking-[0.16em] text-zinc-300 sm:block">EVEN / BOX</span>
        </div>
        <label className="sr-only" htmlFor="case-select">Case</label>
        <select id="case-select" value={caseId} onChange={(event) => onCase(event.target.value)} className="h-8 max-w-48 rounded-sm border border-zinc-700 bg-zinc-900 px-2 text-xs font-medium text-zinc-100 outline-none focus:border-zinc-500">
          {CASES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
        <div className="flex rounded-sm border border-zinc-700 bg-zinc-900 p-0.5" aria-label="Role switcher">
          {ROLES.map((item) => (
            <button key={item} onClick={() => onRole(item)} className={`rounded-[2px] px-2.5 py-1.5 text-[11px] font-semibold transition ${role === item ? "bg-zinc-100 text-zinc-950" : "text-zinc-400 hover:text-white"}`}>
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

function Gap({ label }: { label: string }) {
  return (
    <div className="hatched grid min-h-24 place-items-center border border-zinc-700 text-center">
      <div>
        <CircleAlert className="mx-auto mb-2 size-4 text-zinc-500" />
        <p className="font-mono text-[10px] uppercase tracking-[0.16em] text-zinc-500">{label}</p>
        <p className="mt-1 text-[11px] text-zinc-600">not in this pack</p>
      </div>
    </div>
  );
}

function Trace({
  pack,
  playhead,
  onSeek,
}: {
  pack: CasePack;
  playhead: number;
  onSeek: (ms: number) => void;
}) {
  const width = 900;
  const height = 132;
  const duration = pack.manifest.clock.duration_ms;
  const points = (key: "hr" | "sys" | "spo2", min: number, max: number, bandY: number, bandHeight: number) =>
    pack.physio.map((sample, index) => {
      const x = (sample.t / duration) * width;
      const y = bandY + bandHeight - ((sample[key] - min) / (max - min)) * bandHeight;
      return `${index ? "L" : "M"}${x.toFixed(1)},${Math.max(bandY, Math.min(bandY + bandHeight, y)).toFixed(1)}`;
    }).join(" ");
  const cursorX = (playhead / duration) * width;
  return (
    <div className="relative overflow-hidden border-y border-zinc-800 bg-[#090b0c]">
      <svg viewBox={`0 0 ${width} ${height}`} className="block h-32 w-full" preserveAspectRatio="none" onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        onSeek(((event.clientX - rect.left) / rect.width) * duration);
      }}>
        <defs><pattern id="grid" width="45" height="22" patternUnits="userSpaceOnUse"><path d="M45 0H0V22" fill="none" stroke="#22272a" strokeWidth="0.7" /></pattern></defs>
        <rect width={width} height={height} fill="url(#grid)" />
        <path d={points("sys", 45, 150, 6, 36)} fill="none" stroke="#ef6262" strokeWidth="1.7" vectorEffect="non-scaling-stroke" />
        <path d={points("spo2", 90, 100, 48, 28)} fill="none" stroke="#66d9ef" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
        <path d={points("hr", 45, 110, 84, 35)} fill="none" stroke="#68d391" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
        <line x1={cursorX} x2={cursorX} y1="0" y2={height} stroke="#f4f4f5" strokeWidth="1" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="pointer-events-none absolute left-2 top-2 flex flex-col gap-5 font-mono text-[9px] font-bold tracking-wider">
        <span className="text-red-400">ABP</span><span className="text-cyan-300">SpO₂</span><span className="text-emerald-300">HR</span>
      </div>
    </div>
  );
}

function Scene({ pack, playhead, kind }: { pack: CasePack; playhead: number; kind: "field" | "room" }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const hasMedia = kind === "field" ? pack.availability.mediaField : pack.availability.mediaRoom;
  const mediaUrl = `/cases/${pack.manifest.case_id}/media/${kind}.webm`;
  useEffect(() => {
    if (hasMedia && videoRef.current && Math.abs(videoRef.current.currentTime - playhead / 1000) > 0.35) {
      videoRef.current.currentTime = playhead / 1000;
    }
  }, [hasMedia, playhead]);
  if (!pack.availability[kind]) return <Gap label={kind} />;
  const event = pack.events.find((item) => playhead >= item.t_start && playhead <= item.t_end);
  const critical = event?.kind === "field" || event?.kind === "physio";
  return (
    <div className="relative aspect-video overflow-hidden border border-zinc-700 bg-[#111517]">
      {hasMedia ? (
        <video ref={videoRef} src={mediaUrl} muted playsInline preload="metadata" className="h-full w-full object-cover" aria-label={`${kind} media`} />
      ) : <svg viewBox="0 0 640 360" className="h-full w-full" aria-label={`${kind} schematic`}>
        <defs>
          <radialGradient id={`glow-${kind}`}><stop stopColor={critical ? "#763535" : "#324d48"} /><stop offset="1" stopColor="#111517" /></radialGradient>
        </defs>
        <rect width="640" height="360" fill={`url(#glow-${kind})`} />
        {kind === "field" ? (
          <>
            <ellipse cx="320" cy="184" rx="130" ry="102" fill="#3a2727" stroke="#815b5b" strokeWidth="3" />
            <ellipse cx="320" cy="184" rx="78" ry="58" fill="#66514a" opacity=".78" />
            <path d="M90 300L250 218M550 300L390 218" stroke="#c4c6c7" strokeWidth="11" />
            <circle cx="320" cy="184" r="15" fill={critical ? "#b74949" : "#9e867c"} opacity=".75" />
          </>
        ) : (
          <>
            <rect x="92" y="124" width="456" height="116" rx="34" fill="#293033" stroke="#566064" />
            <ellipse cx="320" cy="185" rx="88" ry="30" fill="#8c9b95" opacity=".55" />
            {[150, 250, 390, 490].map((x, i) => <circle key={x} cx={x} cy={i % 2 ? 104 : 265} r="26" fill="#1d2224" stroke="#74807d" />)}
            <path d="M320 25V118M292 25H348" stroke="#7c8c89" strokeWidth="8" />
          </>
        )}
      </svg>}
      <div className="absolute left-3 top-3 rounded-sm bg-black/70 px-2 py-1 font-mono text-[10px] uppercase tracking-widest text-zinc-300">{kind} {hasMedia ? "media" : "schematic"}</div>
      <div className="absolute bottom-3 left-3 bg-black/80 px-2 py-1 font-mono text-xs font-bold text-white">{timecode(playhead)}</div>
      {event && <div className="absolute bottom-3 right-3 max-w-[55%] bg-black/80 px-2 py-1 text-right text-[10px] font-medium text-zinc-200">{event.label}</div>}
    </div>
  );
}

function FilmPlayer({
  pack,
  playhead,
  setPlayhead,
  close,
}: {
  pack: CasePack;
  playhead: number;
  setPlayhead: (ms: number) => void;
  close?: () => void;
}) {
  const [playing, setPlaying] = useState(false);
  const frame = useRef<number | null>(null);
  const last = useRef<number>(0);
  const duration = pack.manifest.clock.duration_ms;

  useEffect(() => {
    if (!playing) return;
    const tick = (now: number) => {
      const delta = last.current ? now - last.current : 0;
      last.current = now;
      setPlayhead(Math.min(duration, playhead + delta * 12));
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
    return () => {
      if (frame.current) cancelAnimationFrame(frame.current);
      last.current = 0;
    };
  }, [playing, playhead, duration, setPlayhead]);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (["INPUT", "TEXTAREA"].includes((event.target as HTMLElement).tagName)) return;
      if (event.code === "Space") { event.preventDefault(); setPlaying((value) => !value); }
      if (event.key.toLowerCase() === "j") setPlayhead(Math.max(0, playhead - 10000));
      if (event.key.toLowerCase() === "l") setPlayhead(Math.min(duration, playhead + 10000));
      if (event.key === "ArrowLeft") setPlayhead(Math.max(0, playhead - 5000));
      if (event.key === "ArrowRight") setPlayhead(Math.min(duration, playhead + 5000));
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [duration, playhead, setPlayhead]);

  const currentSample = pack.physio.reduce((best, sample) => Math.abs(sample.t - playhead) < Math.abs(best.t - playhead) ? sample : best, pack.physio[0]);
  const transcript = pack.transcript?.filter((line) => Math.abs(line.t_rel_ms - playhead) < 45000).slice(-2);

  return (
    <section className="overflow-hidden bg-[#0c0f10] text-zinc-100 shadow-2xl">
      <div className="flex h-11 items-center border-b border-zinc-800 px-3">
        <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.18em] text-zinc-400">
          <span className="size-1.5 rounded-full bg-emerald-400" /> case film
        </div>
        <div className="ml-auto font-mono text-xs font-semibold text-zinc-200">{timecode(playhead)} <span className="text-zinc-600">/ {timecode(duration)}</span></div>
        {close && <button onClick={close} className="ml-3 rounded p-1 text-zinc-500 hover:bg-zinc-800 hover:text-white" aria-label="Close player"><X className="size-4" /></button>}
      </div>
      <div className="grid grid-cols-2 gap-1 p-1">
        <Scene pack={pack} playhead={playhead} kind="field" />
        <Scene pack={pack} playhead={playhead} kind="room" />
      </div>
      <Trace pack={pack} playhead={playhead} onSeek={setPlayhead} />
      <div className="grid grid-cols-[auto_1fr] items-center gap-3 border-b border-zinc-800 px-3 py-2">
        <Button size="icon-sm" variant="ghost" className="text-zinc-200 hover:bg-zinc-800 hover:text-white" onClick={() => setPlaying(!playing)} aria-label={playing ? "Pause" : "Play"}>
          {playing ? <Pause /> : <Play />}
        </Button>
        <input aria-label="Case time" type="range" min="0" max={duration} step="1000" value={playhead} onChange={(event) => setPlayhead(Number(event.target.value))} className="timeline-range w-full" />
      </div>
      <div className="grid grid-cols-4 divide-x divide-zinc-800 border-b border-zinc-800 bg-[#111416]">
        {[["HR", currentSample?.hr, "text-emerald-300"], ["ABP", `${currentSample?.sys}/${currentSample?.dia}`, "text-red-300"], ["SpO₂", `${currentSample?.spo2}%`, "text-cyan-300"], ["EtCO₂", currentSample?.etco2, "text-zinc-200"]].map(([label, value, color]) => (
          <div key={label} className="px-3 py-2"><p className="font-mono text-[9px] text-zinc-600">{label}</p><p className={`font-mono text-sm font-semibold ${color}`}>{value}</p></div>
        ))}
      </div>
      <div className="min-h-[72px] px-4 py-3">
        {!pack.availability.transcript ? <div className="hatched-dark py-3 text-center font-mono text-[10px] uppercase tracking-widest text-zinc-600">transcript · not in this pack</div> : transcript?.length ? transcript.map((line) => (
          <p key={line.id} className="mb-1 text-xs leading-5 text-zinc-300"><span className="mr-2 font-mono text-[10px] font-semibold uppercase text-zinc-500">{line.role}</span>{line.text}</p>
        )) : <p className="py-2 text-xs text-zinc-600">No utterance at this minute.</p>}
      </div>
      <div className="flex items-center gap-3 border-t border-zinc-800 px-4 py-2 font-mono text-[9px] uppercase tracking-widest text-zinc-600">
        <Volume2 className="size-3" /> Space play/pause <span>J/L ±10s</span> <span>←/→ ±5s</span>
      </div>
    </section>
  );
}

function EncounterHeader({ pack }: { pack: CasePack }) {
  return (
    <section className="border border-zinc-300 bg-white">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-zinc-200 px-5 py-4">
        <div>
          <div className="mb-1 flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.18em] text-zinc-500"><span className="size-1.5 rounded-full bg-emerald-600" /> PACU · T+20</div>
          <h1 className="text-lg font-semibold tracking-tight text-zinc-950">{pack.meta.procedure}</h1>
          <p className="mt-1 font-mono text-xs text-zinc-500">{pack.meta.patient} · {pack.meta.date} · {pack.meta.start}–{pack.meta.end}</p>
        </div>
        <div className="grid grid-cols-3 divide-x divide-zinc-200 border border-zinc-200 text-center">
          <Metric label="EBL" value={pack.meta.ebl} />
          <Metric label="Drain" value={pack.meta.drain} />
          <Metric label="ASA" value={pack.meta.asa} />
        </div>
      </div>
      <div className="grid grid-cols-2 divide-x divide-zinc-200 md:grid-cols-4">
        <Fact label="Neurology" value={pack.meta.neuro} alert={pack.meta.neuro.includes("4/5")} />
        <Fact label="Procedure time" value={`${pack.meta.start}–${pack.meta.end}`} />
        <Fact label="Medication" value={pack.meta.medications.join(", ") || "None in pack"} />
        <Fact label="Capture" value={pack.manifest.sources.includes("transcript") ? "Multi-source" : "Physio only"} />
      </div>
    </section>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div className="min-w-20 px-3 py-2"><p className="font-mono text-[9px] uppercase tracking-wider text-zinc-400">{label}</p><p className="mt-1 text-xs font-semibold text-zinc-800">{value}</p></div>;
}
function Fact({ label, value, alert }: { label: string; value: string; alert?: boolean }) {
  return <div className="px-5 py-3"><p className="font-mono text-[9px] uppercase tracking-wider text-zinc-400">{label}</p><p className={`mt-1 text-xs font-semibold ${alert ? "text-amber-700" : "text-zinc-800"}`}>{value}</p></div>;
}

function WatchList({ pack, onOpen }: { pack: CasePack; onOpen: (clip: Clip) => void }) {
  return (
    <section className="border border-zinc-300 bg-white">
      <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3">
        <div><p className="text-sm font-semibold text-zinc-900">Watch list</p><p className="mt-0.5 text-[11px] text-zinc-500">{pack.manifest.flag === "pseudonymized" ? "Rule-derived from physio only" : "For the next clinical team"}</p></div>
        <Badge variant="outline" className="rounded-sm font-mono text-[9px]">{pack.watchlist.length} items</Badge>
      </div>
      <div className="divide-y divide-zinc-200">
        {pack.watchlist.map((item) => {
          const source = [...pack.clips, ...pack.events].find((entry) => entry.id === item.source || ("id" in entry && pack.clips.find((clip) => clip.id === entry.id)?.id === item.source));
          const linkedClip = pack.clips.find((clip) => clip.id === item.source) ?? pack.clips.find((clip) => clip.note.toLowerCase().includes(item.title.split(" ")[0].toLowerCase())) ?? (source && "t_start" in source ? { id: source.id, title: item.title, t_start: source.t_start, t_end: source.t_end, source: "event", note: item.detail } : undefined);
          return (
            <button key={item.id} onClick={() => linkedClip && onOpen(linkedClip)} className="group grid w-full grid-cols-[30px_1fr_auto] items-start gap-2 px-4 py-3 text-left transition hover:bg-zinc-50">
              <span className={`mt-0.5 grid size-5 place-items-center rounded-full font-mono text-[9px] font-bold ${item.priority === 1 ? "bg-amber-100 text-amber-800" : "bg-zinc-100 text-zinc-600"}`}>{item.priority}</span>
              <span><span className="block text-xs font-semibold text-zinc-900">{item.title}</span><span className="mt-1 block text-[11px] leading-4 text-zinc-600">{item.detail}</span></span>
              <span className="flex items-center gap-1 pt-1 font-mono text-[9px] uppercase tracking-wider text-zinc-400 group-hover:text-zinc-800">{linkedClip ? timecode(linkedClip.t_start, true) : ""}<ChevronRight className="size-3" /></span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

function Timeline({
  role,
  timeline,
  onTimeline,
  onOpen,
}: {
  role: Role;
  timeline: TimelineSentence[];
  onTimeline: (next: TimelineSentence[]) => void;
  onOpen: (clip: Clip) => void;
}) {
  return (
    <section className="border border-zinc-300 bg-white">
      <div className="border-b border-zinc-200 px-4 py-3"><p className="text-sm font-semibold text-zinc-900">Reduced timeline</p><p className="mt-0.5 text-[11px] text-zinc-500">Events with source spans</p></div>
      <div className="divide-y divide-zinc-200">
        {timeline.map((item) => (
          <div key={item.id} className="grid grid-cols-[72px_1fr] gap-3 px-4 py-3">
            <button onClick={() => onOpen({ id: item.id, title: item.text, t_start: item.t_start, t_end: item.t_end, source: "timeline", note: item.text })} className="pt-1 text-left font-mono text-[10px] font-bold text-sky-700 hover:underline">{timecode(item.t_start, true)}</button>
            {role === "Surgeon" ? (
              <Textarea value={item.text} onChange={(event) => onTimeline(timeline.map((entry) => entry.id === item.id ? { ...entry, text: event.target.value } : entry))} className="min-h-16 resize-none rounded-sm border-zinc-200 bg-zinc-50 text-xs leading-5 shadow-none" />
            ) : <p className="text-xs leading-5 text-zinc-700">{item.text}</p>}
          </div>
        ))}
      </div>
    </section>
  );
}

function Clips({
  pack,
  role,
  pins,
  onPin,
  onOpen,
}: {
  pack: CasePack;
  role: Role;
  pins: string[];
  onPin: (id: string) => void;
  onOpen: (clip: Clip) => void;
}) {
  return (
    <section className="border border-zinc-300 bg-white">
      <div className="border-b border-zinc-200 px-4 py-3"><p className="text-sm font-semibold text-zinc-900">Clips</p><p className="mt-0.5 text-[11px] text-zinc-500">Source-bound spans, not exported video</p></div>
      <div className="grid gap-2 p-3 sm:grid-cols-2">
        {pack.clips.map((clip) => (
          <div key={clip.id} className="border border-zinc-200 p-3 hover:border-zinc-400">
            <button onClick={() => onOpen(clip)} className="w-full text-left">
              <div className="mb-2 flex items-center justify-between font-mono text-[9px] uppercase tracking-wider text-zinc-400"><span>{clip.source}</span><span>{timecode(clip.t_start, true)}</span></div>
              <p className="text-xs font-semibold text-zinc-900">{clip.title}</p>
              <p className="mt-1 line-clamp-2 text-[11px] leading-4 text-zinc-500">{clip.note}</p>
            </button>
            {role === "Surgeon" && <Button variant="ghost" size="sm" className="mt-2 h-7 rounded-sm px-2 text-[10px]" onClick={() => onPin(clip.id)}><Pin className={pins.includes(clip.id) ? "fill-current" : ""} />{pins.includes(clip.id) ? "Pinned" : "Pin clip"}</Button>}
          </div>
        ))}
      </div>
    </section>
  );
}

const QUICK_QUESTIONS = [
  "What happened with the blood pressure?",
  "Was the timeout done?",
  "What should PACU watch for?",
  "When was there bleeding / loss of view?",
  "Summarise for the family in plain language.",
  "Did anesthesia tell surgery about the hypotension, and did surgery respond?",
];

function Assistant({
  pack,
  attested,
  onSeek,
}: {
  pack: CasePack;
  attested: boolean;
  onSeek: (citation: Citation) => void;
}) {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<AssistantAnswer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const ask = async (value: string) => {
    if (!value.trim()) return;
    setQuestion(value);
    setError("");
    if (/family|plain language/i.test(value) && !attested) {
      setAnswer({ answer: "Family summary is held until a surgeon attests the case reduction.", citations: [], mode: "extractive" });
      return;
    }
    setBusy(true);
    const { fallback, context } = retrieveContext(value, pack);
    try {
      const response = await fetch("/api/assistant", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question: value, fallback, context }) });
      if (!response.ok) throw new Error("Assistant unavailable");
      setAnswer(await response.json());
    } catch {
      setAnswer(extractiveAnswer(value, pack));
      setError("Provider unavailable. Extractive answer shown.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="flex min-h-[560px] flex-col border border-zinc-700 bg-[#111416] text-zinc-100">
      <div className="flex items-center gap-2 border-b border-zinc-700 px-4 py-3">
        <MessageSquareText className="size-4 text-emerald-300" />
        <div><p className="text-sm font-semibold">Ask this film</p><p className="font-mono text-[9px] uppercase tracking-wider text-zinc-500">Pack-bound · ephemeral</p></div>
        <Badge variant="outline" className={`ml-auto rounded-sm border-zinc-700 font-mono text-[9px] ${answer?.mode === "live" ? "text-emerald-300" : "text-amber-300"}`}>{answer?.mode === "live" ? "Live model" : "Extractive"}</Badge>
      </div>
      <div className="flex-1 p-4">
        {!answer && (
          <div>
            <div className="mb-5 border-l-2 border-emerald-700 pl-3 text-xs leading-5 text-zinc-400">Answers are composed only from this operation pack. Citations seek the case clock.</div>
            <p className="mb-2 font-mono text-[9px] uppercase tracking-widest text-zinc-600">Known questions</p>
            <div className="space-y-1.5">
              {QUICK_QUESTIONS.map((item) => <button key={item} onClick={() => ask(item)} className="flex w-full items-center justify-between border border-zinc-800 px-3 py-2 text-left text-[11px] text-zinc-400 transition hover:border-zinc-600 hover:text-white"><span>{item}</span><ArrowRight className="size-3" /></button>)}
            </div>
          </div>
        )}
        {busy && <div className="flex items-center gap-2 py-12 text-xs text-zinc-500"><Sparkles className="size-4 animate-pulse" /> Retrieving spans…</div>}
        {!busy && answer && (
          <div>
            <p className="mb-2 font-mono text-[9px] uppercase tracking-widest text-zinc-600">Answer</p>
            <p className="text-sm leading-6 text-zinc-200">{answer.answer}</p>
            {!!answer.citations.length && (
              <div className="mt-5 space-y-2">
                <p className="font-mono text-[9px] uppercase tracking-widest text-zinc-600">Source spans</p>
                {answer.citations.map((citation, index) => (
                  <button key={`${citation.artefact_id}-${index}`} onClick={() => onSeek(citation)} className="flex w-full items-start gap-3 border border-zinc-700 bg-zinc-900 px-3 py-2 text-left hover:border-sky-600">
                    <span className="font-mono text-[10px] font-bold text-sky-300">{timecode(citation.t_start, true)}</span>
                    <span className="line-clamp-2 text-[11px] leading-4 text-zinc-400">{citation.label ?? citation.artefact_id}</span>
                    <Play className="ml-auto mt-0.5 size-3 text-zinc-500" />
                  </button>
                ))}
              </div>
            )}
            {error && <p className="mt-4 text-[10px] text-amber-400">{error}</p>}
          </div>
        )}
      </div>
      <form onSubmit={(event) => { event.preventDefault(); ask(question); }} className="border-t border-zinc-700 p-3">
        <div className="flex gap-2">
          <Input value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="Ask about this operation…" className="h-9 rounded-sm border-zinc-700 bg-zinc-900 text-xs text-white placeholder:text-zinc-600" />
          <Button type="submit" size="icon" disabled={busy} className="size-9 rounded-sm bg-zinc-100 text-zinc-950 hover:bg-white"><Search /></Button>
        </div>
        <p className="mt-2 font-mono text-[9px] text-zinc-600">Chat is not part of the chart.</p>
      </form>
    </section>
  );
}

function Attestation({
  status,
  setStatus,
  pins,
  dirty,
}: {
  status: "draft" | "attested" | "amended";
  setStatus: (value: "draft" | "attested" | "amended") => void;
  pins: string[];
  dirty: boolean;
}) {
  const timestamp = useMemo(() => new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" }).format(new Date()), []);
  return (
    <section className="border border-zinc-300 bg-white">
      <div className="flex items-center gap-3 border-b border-zinc-200 px-4 py-3">
        <FileCheck2 className="size-4 text-zinc-600" />
        <div><p className="text-sm font-semibold text-zinc-900">Clinical reduction</p><p className="text-[11px] text-zinc-500">Drafts are not chart</p></div>
        <Badge className={`ml-auto rounded-sm ${status === "draft" ? "bg-amber-100 text-amber-800" : "bg-emerald-100 text-emerald-800"}`}>{status}</Badge>
      </div>
      <div className="p-4">
        {status === "draft" ? (
          <>
            <p className="text-xs leading-5 text-zinc-600">{dirty ? "Timeline edits are held locally. " : ""}{pins.length} clip{pins.length === 1 ? "" : "s"} pinned. Attestation will unlock the family summary.</p>
            <Button className="mt-4 w-full rounded-sm bg-zinc-900 text-xs text-white" onClick={() => setStatus("attested")}><Check />Attest as Surgeon</Button>
          </>
        ) : (
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold text-emerald-800"><ShieldCheck className="size-4" /> Attested · Surgeon</div>
            <p className="mt-1 font-mono text-[9px] text-zinc-500">{timestamp} · local demo state</p>
            {dirty && status === "attested" && <Button variant="outline" className="mt-4 w-full rounded-sm text-xs" onClick={() => setStatus("amended")}>Record amendment</Button>}
            {status === "amended" && <p className="mt-3 text-[11px] text-zinc-500">Version 2 · prior attestation retained</p>}
          </div>
        )}
      </div>
      <div className="border-t border-zinc-200 bg-zinc-50 px-4 py-3 text-[10px] leading-4 text-zinc-500">Role switcher represents access control for this standalone demo.</div>
    </section>
  );
}

function FamilySummary({ pack, attested }: { pack: CasePack; attested: boolean }) {
  return (
    <section className="border border-zinc-300 bg-white p-4">
      <div className="mb-3 flex items-center gap-2"><p className="text-sm font-semibold text-zinc-900">Family summary</p>{!attested && <LockKeyhole className="ml-auto size-4 text-zinc-400" />}</div>
      {attested ? <p className="text-xs leading-5 text-zinc-700">{pack.familySummary}</p> : <div className="hatched-light px-4 py-6 text-center text-[11px] text-zinc-500">Available after surgeon attestation</div>}
    </section>
  );
}

function Handoff({ pack }: { pack: CasePack }) {
  return (
    <section className="border border-zinc-300 bg-[#f7f8f6]">
      <div className="flex items-center gap-2 border-b border-zinc-200 px-4 py-3">
        <ArrowRight className="size-4 text-emerald-700" />
        <div><p className="text-sm font-semibold text-zinc-900">Handoff</p><p className="text-[11px] text-zinc-500">Encounter-bound reduction</p></div>
      </div>
      <div className="p-4">
        <p className="text-xs font-medium leading-5 text-zinc-700">{pack.handoff.summary}</p>
        <ul className="mt-3 space-y-2">
          {pack.handoff.actions.map((action) => (
            <li key={action} className="flex gap-2 text-[11px] leading-4 text-zinc-600"><Check className="mt-0.5 size-3 shrink-0 text-emerald-700" />{action}</li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function Reduction({
  pack,
  role,
  timeline,
  setTimeline,
  pins,
  onPin,
  onOpen,
  status,
  setStatus,
}: {
  pack: CasePack;
  role: Role;
  timeline: TimelineSentence[];
  setTimeline: (items: TimelineSentence[]) => void;
  pins: string[];
  onPin: (id: string) => void;
  onOpen: (clip: Clip) => void;
  status: "draft" | "attested" | "amended";
  setStatus: (value: "draft" | "attested" | "amended") => void;
}) {
  return (
    <div className="space-y-3">
      <EncounterHeader pack={pack} />
      <WatchList pack={pack} onOpen={onOpen} />
      <div className="grid gap-3 xl:grid-cols-[1.45fr_1fr]">
        <Timeline role={role} timeline={timeline} onTimeline={setTimeline} onOpen={onOpen} />
        <div className="space-y-3">
          <Handoff pack={pack} />
          <Clips pack={pack} role={role} pins={pins} onPin={onPin} onOpen={onOpen} />
          {role === "Surgeon" && <Attestation status={status} setStatus={setStatus} pins={pins} dirty={JSON.stringify(timeline) !== JSON.stringify(pack.timeline)} />}
          <FamilySummary pack={pack} attested={status !== "draft"} />
        </div>
      </div>
    </div>
  );
}

export default function OrBox() {
  const [caseId, setCaseId] = useState("sim-craniotomy");
  const [role, setRole] = useState<Role>("PACU");
  const [pack, setPack] = useState<CasePack | null>(null);
  const [loadError, setLoadError] = useState("");
  const [playhead, setPlayhead] = useState(8040000);
  const [openFilm, setOpenFilm] = useState(false);
  const [timeline, setTimeline] = useState<TimelineSentence[]>([]);
  const [pins, setPins] = useState<string[]>([]);
  const [status, setStatus] = useState<"draft" | "attested" | "amended">("draft");
  const [spanDescription, setSpanDescription] = useState("");

  useEffect(() => {
    let active = true;
    loadCase(caseId).then((next) => {
      if (!active) return;
      setPack(next);
      setLoadError("");
      setTimeline(next.timeline);
      setPlayhead(next.clips[0]?.t_start ?? 0);
      try {
        const state = JSON.parse(localStorage.getItem(`orbox:${caseId}`) ?? "{}");
        setPins(Array.isArray(state.pins) ? state.pins : []);
        setStatus(["draft", "attested", "amended"].includes(state.status) ? state.status : "draft");
        if (Array.isArray(state.timeline)) setTimeline(state.timeline);
      } catch { setPins([]); setStatus("draft"); }
    }).catch((error: unknown) => {
      if (!active) return;
      setPack(null);
      setLoadError(error instanceof Error ? error.message : "This case package could not be loaded.");
    });
    return () => { active = false; };
  }, [caseId]);

  useEffect(() => {
    if (!pack) return;
    try { localStorage.setItem(`orbox:${caseId}`, JSON.stringify({ pins, status, timeline })); } catch {}
  }, [caseId, pack, pins, status, timeline]);

  const open = useCallback((clip: Clip) => {
    setPlayhead(clip.t_start);
    setOpenFilm(true);
  }, []);
  const cite = useCallback((citation: Citation) => {
    setPlayhead(Math.min(citation.t_end, Math.max(citation.t_start, citation.t_start)));
    setOpenFilm(true);
  }, []);
  const pin = (id: string) => setPins((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  const changeCase = (id: string) => {
    setPack(null);
    setLoadError("");
    setCaseId(id);
    setOpenFilm(role === "Night");
    setSpanDescription("");
  };
  const changeRole = (nextRole: Role) => {
    setRole(nextRole);
    if (nextRole === "Night") setOpenFilm(true);
  };

  return (
    <main className="min-h-screen bg-[#e8e9e7] text-zinc-900">
      <TopBar caseId={caseId} role={role} onCase={changeCase} onRole={changeRole} />
      {pack && <Banner pack={pack} />}
      {!pack && !loadError && <LoadingSurface />}
      {loadError && <div className="grid min-h-[80vh] place-items-center px-4"><div className="max-w-md border border-red-200 bg-white p-6"><p className="font-mono text-[10px] font-bold uppercase tracking-widest text-red-700">Case package unavailable</p><p className="mt-2 text-sm text-red-900">{loadError}</p></div></div>}
      {pack && (
        <div className="mx-auto max-w-[1600px] p-3 md:p-5">
          {role === "Night" ? (
            <>
              <div className="mb-3 hidden items-end justify-between md:flex"><div><p className="font-mono text-[10px] font-bold uppercase tracking-[0.2em] text-zinc-500">Night review · 02:00</p><h1 className="mt-1 text-xl font-semibold tracking-tight">Operation film and grounded assistant</h1></div><p className="max-w-sm text-right text-xs leading-5 text-zinc-500">The reduction stays available below. Citations seek the same case clock.</p></div>
              <div className="hidden gap-3 md:grid md:grid-cols-[minmax(0,1.5fr)_minmax(340px,0.75fr)]">
                <FilmPlayer pack={pack} playhead={playhead} setPlayhead={setPlayhead} />
                <Assistant pack={pack} attested={status !== "draft"} onSeek={cite} />
              </div>
              <div className="space-y-3 md:hidden">
                <WatchList pack={pack} onOpen={open} />
                <Assistant pack={pack} attested={status !== "draft"} onSeek={cite} />
              </div>
              <div className="mt-3 hidden md:block"><Reduction pack={pack} role={role} timeline={timeline} setTimeline={setTimeline} pins={pins} onPin={pin} onOpen={open} status={status} setStatus={setStatus} /></div>
            </>
          ) : (
            <div className={`grid items-start gap-3 ${openFilm ? "xl:grid-cols-[minmax(520px,0.9fr)_minmax(620px,1.1fr)]" : ""}`}>
              <Reduction pack={pack} role={role} timeline={timeline} setTimeline={setTimeline} pins={pins} onPin={pin} onOpen={open} status={status} setStatus={setStatus} />
              {openFilm && <div className="sticky top-[88px]">
                <FilmPlayer pack={pack} playhead={playhead} setPlayhead={setPlayhead} close={() => setOpenFilm(false)} />
                {role === "Surgeon" && pins.length > 0 && (
                  <div className="border-x border-b border-zinc-700 bg-[#111416] p-3 text-xs text-zinc-400">
                    <div className="flex items-center gap-2">
                      <Pin className="size-3" />
                      <span>{pins.length} pinned clip{pins.length === 1 ? "" : "s"}</span>
                      <Button variant="outline" size="sm" className="ml-auto h-7 rounded-sm border-zinc-700 bg-transparent text-[10px] text-zinc-300 hover:bg-zinc-800 hover:text-white" onClick={() => {
                        const selected = pack.clips.find((clip) => pins.includes(clip.id) && playhead >= clip.t_start - 1000 && playhead <= clip.t_end + 1000) ?? pack.clips.find((clip) => pins.includes(clip.id));
                        setSpanDescription(selected ? `${selected.note} Description is composed from events and transcript in this span; no visual model was used.` : "");
                      }}>Describe this span</Button>
                    </div>
                    {spanDescription && <p className="mt-3 border-l border-zinc-700 pl-3 text-[11px] leading-5 text-zinc-400">{spanDescription}</p>}
                  </div>
                )}
              </div>}
            </div>
          )}
        </div>
      )}
    </main>
  );
}
