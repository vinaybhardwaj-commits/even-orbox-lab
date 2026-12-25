"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { HOLD_MS, initial, screen, step, type Effect, type Input, type State } from "@/lib/knob/nav";
import { buildMenu } from "@/lib/knob/menu";
import { emptyRecord } from "@/lib/anaes-record/model";
import { directTransport, type KnobTransport } from "@/lib/knob/transport";
import { cursorOf } from "./cursor";
import { AlertTriangle, Bed, ClipboardList, Droplet, FlaskConical, Flag, GlassWater, Pill, Waves, type LucideIcon } from "lucide-react";

const SEQ_KEY = "knob-sim-seq";
const SWIPE_PX = 40;
const RING = { green: "#22c55e", amber: "#f59e0b", red: "#ef4444" } as const;
type Log = { at: string; text: string };
/** The Tabler icon names of the menu (menu.ts), drawn here with the nearest lucide icon; the firmware draws its own bitmaps. */
const ICONS: Record<string, LucideIcon> = { "pill": Pill, "clipboard-list": ClipboardList, "droplet": Droplet, "alert-triangle": AlertTriangle, "bed": Bed, "bottle": GlassWater, "flask": FlaskConical, "ripple": Waves, "flag": Flag };

export default function KnobSim({ caseId, ot, transport, now, refreshMs }: { caseId: string; ot: string; transport: string; now: string; refreshMs: string }) {
  const direct = transport === "direct";
  const [size, setSize] = useState<240 | 360>(240);
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");
  const [log, setLog] = useState<Log[]>([]);
  const stateRef = useRef<State | null>(null);
  const tp = useMemo<KnobTransport | null>(() => (direct ? directTransport("sim", ot) : null), [direct, ot]);
  // The clock of the simulated device: the wall clock, or the clock that starts at ?now= (for a replayed case).
  const origin = useRef<{ wall: number; sim: number } | null>(null);
  const clock = useCallback(() => {
    if (!origin.current) { const wall = Date.now(); const sim = now && Number.isFinite(Date.parse(now)) ? Date.parse(now) : wall; origin.current = { wall, sim }; }
    return origin.current.sim + (Date.now() - origin.current.wall);
  }, [now]);
  const note = useCallback((text: string) => setLog((held) => [{ at: new Date().toLocaleTimeString("en-GB"), text }, ...held].slice(0, 12)), []);

  const dispatchRef = useRef<(input: Input) => void>(() => undefined);
  // Firmware rule 1 (nav.ts): the menu is fetched again after every store ack and undo ack, and every 30 s while idle. The reply is used only for the case on screen.
  const refreshRef = useRef<() => void>(() => undefined);
  const reqId = useRef(0);
  const run = useCallback((effect: Effect) => {
    if (!tp) return;
    if ("store" in effect) {
      const s = effect.store;
      window.localStorage.setItem(SEQ_KEY, String(s.seq));
      const t = new Date(clock() - s.t_offset_min * 60000).toISOString();
      note(`store #${s.seq} ${s.line} (${s.t_offset_min} min ago)`);
      void tp.entry({ seq: s.seq, caseId: s.caseId, t, off: s.t_offset_min, made: new Date().toISOString(), body: s.body }).then((ack) => {
        note(ack.ok ? `ack #${s.seq} ok${ack.dup ? " (duplicate)" : ""} ${ack.ids.length} id` : `ack #${s.seq} refused: ${ack.error}`);
        dispatchRef.current(ack.ok ? { type: "ack", seq: s.seq, ok: true, ids: ack.ids } : { type: "ack", seq: s.seq, ok: false, error: ack.error });
        refreshRef.current();
      });
    } else if ("undo" in effect) { // the effect `seen` needs nothing here: the simulator keeps no refused cancel
      void tp.undo(effect.undo).then((ack) => {
        note(`undo #${effect.undo} ${ack.ok ? "ok" : `refused: ${ack.error}`}`);
        dispatchRef.current({ type: "undo_ack", seq: effect.undo, ok: ack.ok, ...(ack.error ? { error: ack.error } : {}) });
        refreshRef.current();
      });
    }
  }, [tp, clock, note]);

  const dispatch = useCallback((input: Input) => {
    const held = stateRef.current;
    if (!held) return;
    const out = step(held, input, clock());
    stateRef.current = out.state;
    setState(out.state);
    if (out.effect) run(out.effect);
  }, [clock, run]);
  useEffect(() => { dispatchRef.current = dispatch; }, [dispatch]);
  useEffect(() => {
    refreshRef.current = () => {
      const held = stateRef.current;
      if (!tp || !held) return;
      const id = held.menu.caseId;
      const rid = ++reqId.current;
      // A reply that is not the newest request's, or is for another case than the one on screen, is dropped (nav.ts firmware rule 1).
      void tp.menu(id).then((menu) => { if (rid === reqId.current && stateRef.current?.menu.caseId === id) dispatchRef.current({ type: "menu", menu }); }).catch(() => undefined);
    };
  }, [tp]);
  useEffect(() => { const id = window.setInterval(() => refreshRef.current(), Number(refreshMs) >= 200 ? Number(refreshMs) : 30000); return () => window.clearInterval(id); }, [refreshMs]);

  // Load the menu: the active case of ?ot= (followed every 5 s: a menu for the case, or "no active case"), or the fixed ?caseId=.
  useEffect(() => {
    if (!tp) return;
    let alive = true;
    const seqStart = () => { const held = Number(window.localStorage.getItem(SEQ_KEY)); return Number.isFinite(held) && held > 0 ? held : Math.floor(Date.now() / 1000); };
    const follow = async () => {
      const a = await tp.active(ot);
      if (!alive) return;
      const held = stateRef.current;
      if (!a.caseId) { if (held) dispatchRef.current({ type: "no_case" }); return; }
      if (held && !held.noCase && held.menu.caseId === a.caseId) return;
      const menu = await tp.menu(a.caseId);
      if (!alive) return;
      if (!held) { const first = initial(menu, { seq: seqStart() }); stateRef.current = first; setState(first); } else dispatchRef.current({ type: "menu", menu });
    };
    (async () => {
      try {
        if (ot) {
          const a = await tp.active(ot);
          if (!alive) return;
          // No active case at the start: a placeholder menu (the demo fixture, never storable) with "No active case" on top.
          const menu = a.caseId ? await tp.menu(a.caseId) : buildMenu("none", "No active case", emptyRecord("none"), { demo: true });
          if (!alive) return;
          let first = initial(menu, { seq: seqStart() });
          if (!a.caseId) first = step(first, { type: "no_case" }, clock()).state;
          stateRef.current = first;
          setState(first);
        } else if (caseId) {
          const menu = await tp.menu(caseId);
          if (!alive) return;
          const first = initial(menu, { seq: seqStart() });
          stateRef.current = first;
          setState(first);
        } else setError("Give ?ot= or ?caseId=.");
      } catch (e) { if (alive) setError((e as Error).message); }
    })();
    const id = ot ? window.setInterval(() => { follow().catch(() => undefined); }, 5000) : 0;
    return () => { alive = false; if (id) window.clearInterval(id); };
  }, [tp, caseId, ot, clock]);

  // The mirror (A4): one cursor message per change of the knob's place, at most one per 100 ms (the newest only, never queued), as the gateway will post it (K1, K2).
  const cursorPost = useRef<{ key: string; last: number; timer: number; seq: number; device: string | null; send: (() => Promise<void>) | null }>({ key: "", last: 0, timer: 0, seq: 0, device: null, send: null });
  useEffect(() => {
    if (!direct || !state || !ot) return;
    const body = cursorOf(state);
    const caseId = state.noCase ? null : state.menu.caseId;
    const key = JSON.stringify([caseId, body]);
    const held = cursorPost.current;
    const send = async () => {
      held.timer = 0;
      held.last = Date.now();
      try {
        // The device bound to this OT (the app setting), read once.
        if (!held.device) { const a = await fetch(`/api/anaes-record/active?ot=${encodeURIComponent(ot)}`, { cache: "no-store" }); const data = (await a.json()) as { knob?: string | null }; held.device = data.knob ?? null; }
        if (!held.device) return;
        held.seq = Math.max(held.seq + 1, Date.now());
        const [newestCase, newestBody] = JSON.parse(held.key) as [string | null, object];
        await fetch("/api/anaes-record/knob-cursor", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ot, device: held.device, caseId: newestCase, cursor: { seq: held.seq, ...newestBody }, at: new Date().toISOString() }) });
      } catch { /* a lost message changes nothing: the next change sends the newest */ }
    };
    held.send = send;
    if (key === held.key) return;
    held.key = key;
    if (held.timer) return; // a send is already waiting: it takes the newest key
    const wait = 100 - (Date.now() - held.last);
    if (wait <= 0) void send(); else held.timer = window.setTimeout(() => void send(), wait);
  }, [state, direct, ot]);
  // Keep-alive (K1): the mirror clears 15 s after the last message, so while the knob rests on a list, Confirm or the time screen, the latest cursor is sent again every 5 s with a new seq. Nothing is sent from Home.
  useEffect(() => {
    if (!direct || !ot) return;
    const id = window.setInterval(() => {
      const held = cursorPost.current;
      if (!held.key || !held.send || held.timer) return;
      const screen = (JSON.parse(held.key) as [string | null, { screen: string }])[1].screen;
      if (screen === "list" || screen === "confirm" || screen === "offset") void held.send();
    }, 5000);
    return () => window.clearInterval(id);
  }, [direct, ot]);

  // Tick: the result screen times out.
  useEffect(() => { const id = window.setInterval(() => dispatchRef.current({ type: "tick" }), 250); return () => window.clearInterval(id); }, []);

  // Keyboard and wheel.
  const down = useRef<{ at: number; timer: number; held: boolean } | null>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "ArrowRight" || event.key === "ArrowDown") { event.preventDefault(); dispatchRef.current({ type: "turn", dir: 1 }); }
      else if (event.key === "ArrowLeft" || event.key === "ArrowUp") { event.preventDefault(); dispatchRef.current({ type: "turn", dir: -1 }); }
      else if (event.key === "Enter" && !event.repeat) {
        event.preventDefault();
        const timer = window.setTimeout(() => { if (down.current) { down.current.held = true; dispatchRef.current({ type: "hold" }); } }, HOLD_MS);
        down.current = { at: Date.now(), timer, held: false };
      }
    };
    const onUp = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || !down.current) return;
      window.clearTimeout(down.current.timer);
      if (!down.current.held) dispatchRef.current({ type: "press" });
      down.current = null;
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onUp);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("keyup", onUp); };
  }, []);

  const lastWheel = useRef(0);
  const onWheel = (event: React.WheelEvent) => {
    const at = Date.now();
    if (at - lastWheel.current < 90 || event.deltaY === 0) return;
    lastWheel.current = at;
    dispatch({ type: "turn", dir: event.deltaY > 0 ? 1 : -1 });
  };
  // The "knob press" control: the knob's own push button (the only pointer way to give press and hold). A tap presses; 1 s still holds.
  const knobBtn = useRef<{ timer: number; held: boolean } | null>(null);
  const onKnobDown = () => { const timer = window.setTimeout(() => { if (knobBtn.current) { knobBtn.current.held = true; dispatch({ type: "hold" }); } }, HOLD_MS); knobBtn.current = { timer, held: false }; };
  const onKnobUp = () => { const k = knobBtn.current; if (!k) return; window.clearTimeout(k.timer); knobBtn.current = null; if (!k.held) dispatch({ type: "press" }); };
  // Pointer (mouse or touch): a drag of 40 px or more is a swipe; a click is a tap on an item or on a button; a still long press is a hold.
  const pointer = useRef<{ x: number; y: number; timer: number; held: boolean; moved: boolean; index: number | null; button: string | null } | null>(null);
  const onDown = (event: React.PointerEvent) => {
    const el = event.target as HTMLElement;
    const item = el.closest("[data-index]") as HTMLElement | null;
    const btn = el.closest("[data-button]") as HTMLElement | null;
    const timer = window.setTimeout(() => { if (pointer.current && !pointer.current.moved) { pointer.current.held = true; dispatch({ type: "touchHold" }); } }, HOLD_MS);
    pointer.current = { x: event.clientX, y: event.clientY, timer, held: false, moved: false, index: item ? Number(item.dataset.index) : null, button: btn ? (btn.dataset.button ?? null) : null };
  };
  const onMove = (event: React.PointerEvent) => {
    const p = pointer.current;
    if (p && Math.hypot(event.clientX - p.x, event.clientY - p.y) > 12) p.moved = true;
  };
  const onUp = (event: React.PointerEvent) => {
    const p = pointer.current;
    if (!p) return;
    window.clearTimeout(p.timer);
    pointer.current = null;
    if (p.held) return;
    const dx = event.clientX - p.x, dy = event.clientY - p.y;
    if (Math.max(Math.abs(dx), Math.abs(dy)) >= SWIPE_PX) { dispatch({ type: "swipe", dir: Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? "right" : "left") : dy > 0 ? "down" : "up" }); return; }
    if (p.button) dispatch({ type: "button", id: p.button as never });
    else if (p.index !== null) dispatch({ type: "tap", index: p.index });
  };

  const view = state ? screen(state) : null;
  const ring = view?.ring ? RING[view.ring] : "#334155";
  const k = size / 240;
  return (
    <main className="flex min-h-screen flex-col items-center gap-4 bg-zinc-100 p-6 text-zinc-900">
      <h1 className="text-sm font-semibold">OR Box Knob simulator</h1>
      {!direct && <p data-sim-note className="max-w-md text-center text-sm">The gateway transport is not built yet. Add <code>&amp;transport=direct</code> to the address to use the in-page direct transport, which writes to this app&apos;s record route.</p>}
      {error && <p role="alert" className="text-sm font-semibold text-rose-800">{error}</p>}
      <div className="flex gap-2">
        {([240, 360] as const).map((n) => <button key={n} type="button" onClick={() => setSize(n)} className={`rounded border px-3 py-1 text-sm ${size === n ? "border-zinc-900 bg-zinc-900 text-white" : "border-zinc-400 bg-white"}`}>{n} px</button>)}
      </div>
      <div
        data-knob-screen data-ring={view?.ring ?? "none"}
        onWheel={onWheel} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={() => { if (pointer.current) { window.clearTimeout(pointer.current.timer); pointer.current = null; } }}
        style={{ width: size, height: size, borderRadius: "50%", background: "#0b0f14", boxShadow: `0 0 0 ${Math.round(size * 0.035)}px ${ring}`, transition: "box-shadow 150ms", color: "#e5e7eb", userSelect: "none", touchAction: "none", overflow: "hidden", position: "relative", fontFamily: "system-ui, sans-serif" }}
      >
        {view?.sections && (
          <div data-knob-ring style={{ position: "absolute", inset: 0 }}>
            {view.sections.map((s, n) => {
              const angle = -Math.PI / 2 + (2 * Math.PI * n) / view.sections!.length;
              const r = size * 0.36, d = 34 * k;
              const Icon = ICONS[s.icon];
              return (
                <div key={s.index} data-index={s.index} data-icon={s.icon} data-selected={s.selected} title={s.label}
                  style={{ position: "absolute", left: size / 2 + r * Math.cos(angle) - d / 2, top: size / 2 + r * Math.sin(angle) - d / 2, width: d, height: d, borderRadius: "50%", display: "flex", alignItems: "center", justifyContent: "center", background: s.selected ? "#2563eb" : "#1e293b", color: s.selected ? "#fff" : "#94a3b8", cursor: "pointer" }}>
                  {Icon ? <Icon size={18 * k} /> : <span style={{ fontSize: 9 * k }}>{s.label.slice(0, 2)}</span>}
                </div>
              );
            })}
            <div data-knob-centre style={{ position: "absolute", left: "50%", top: "50%", transform: "translate(-50%, -50%)", width: size * 0.5, textAlign: "center", pointerEvents: "none" }}>
              <div data-knob-title style={{ fontSize: 14 * k, fontWeight: 700, color: "#f8fafc" }}>{view.sections.find((s) => s.selected)?.label ?? view.title}</div>
              {view.value !== undefined && <div data-knob-value style={{ fontSize: 11 * k, fontWeight: 700, color: "#fde68a", marginTop: 2 * k }}>{view.value}</div>}
              <div data-knob-header style={{ fontSize: 8 * k, lineHeight: 1.15, color: "#94a3b8", marginTop: 4 * k, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{view.header}</div>
              <div data-knob-hint style={{ fontSize: 8 * k, color: "#94a3b8", marginTop: 2 * k }}>{view.hint}</div>
            </div>
          </div>
        )}
        {view && !view.sections && (
          <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", alignItems: "center", padding: `${24 * k}px ${22 * k}px ${16 * k}px` }}>
            <div data-knob-header style={{ fontSize: 9 * k, lineHeight: 1.15, color: "#94a3b8", maxWidth: "64%", textAlign: "center", display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{view.header}</div>
            <div data-knob-title style={{ fontSize: 13 * k, fontWeight: 700, color: "#f8fafc", marginTop: 2 * k }}>{view.title}</div>
            {view.value !== undefined && <div data-knob-value style={{ fontSize: (view.items.length ? 12 : 17) * k, fontWeight: 700, textAlign: "center", margin: `${(view.items.length ? 4 : 18) * k}px 0`, padding: `0 ${10 * k}px`, color: "#fde68a", whiteSpace: "pre-line" }}>{view.value}</div>}
            <div style={{ display: "flex", flexDirection: "column", gap: 2 * k, width: "100%", marginTop: 4 * k }}>
              {view.items.map((item) => (
                <div key={item.index} data-index={item.index} data-selected={item.selected} style={{ fontSize: 12 * k, padding: `${3 * k}px ${10 * k}px`, borderRadius: 999, background: item.selected ? (item.held ? "#92400e" : "#2563eb") : "transparent", color: item.held ? "#fbbf24" : item.selected ? "#fff" : "#cbd5e1", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", textAlign: "center", cursor: "pointer" }}>{item.text}</div>
              ))}
            </div>
            {view.buttons.length > 0 && (
              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 4 * k, marginTop: 4 * k }}>
                {view.buttons.map((b) => <div key={b.id} data-button={b.id} style={{ fontSize: 11 * k, fontWeight: 700, padding: `${4 * k}px ${10 * k}px`, borderRadius: 999, background: b.id === "save" ? "#16a34a" : b.id === "undo" || b.id === "cancel" ? "#b91c1c" : "#475569", color: "#fff", cursor: "pointer", whiteSpace: "nowrap" }}>{b.label}</div>)}
              </div>
            )}
            <div data-knob-hint style={{ marginTop: "auto", fontSize: 9 * k, lineHeight: 1.15, color: "#94a3b8", textAlign: "center", maxWidth: "58%", paddingBottom: 6 * k }}>{view.hint}</div>
          </div>
        )}
      </div>
      <div data-knob-press onPointerDown={onKnobDown} onPointerUp={onKnobUp} onPointerLeave={() => { if (knobBtn.current) { window.clearTimeout(knobBtn.current.timer); knobBtn.current = null; } }} style={{ userSelect: "none", touchAction: "none", cursor: "pointer" }} className="rounded-full border border-zinc-500 bg-white px-5 py-2 text-xs font-semibold">Knob press (tap: press, hold 1 s: hold)</div>
      <p data-gesture-hint className="max-w-md text-center text-xs text-zinc-600">Knob: wheel or arrow keys turn, Enter presses, hold Enter 1 s to hold. Touch: click an item or button to tap, drag 40 px or more to swipe (right: back, left or right on Menu: previous or next section, up or down: page or step), press still 1 s on the screen to open the time (never undoes). Undo, hold and press of the knob come only from Enter or the Knob press control. A swipe never saves or undoes. The knob never switches case: the OR Box sets the active case of the OT.</p>
      <ul data-knob-log className="w-full max-w-md text-xs text-zinc-700">{log.map((row, i) => <li key={i}><span className="font-mono">{row.at}</span> {row.text}</li>)}</ul>
    </main>
  );
}
