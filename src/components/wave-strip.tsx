"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { defaultChannels, orderChannels, validIndex, type WaveChannel, type WaveIndex } from "@/lib/wave-types";

/* Monitor strip: one canvas row per recorded waveform channel, a window of the real samples ending at the case cursor.
   Sample k of a channel is at k * 1000 / rate_hz ms from the pack start and lives in minute chunk floor(k / (rate_hz * chunk_s)).
   A window (start, end] holds the samples with start < time <= end. A sample equal to the index's missing value breaks the line. */

const COLOUR: Record<string, string> = { ecg: "#4ade80", pleth: "#22d3ee", abp: "#f87171", co2: "#facc15", resp: "#f4f4f5", other: "#a1a1aa" };
const ROW_H: Record<string, number> = { ecg: 64, pleth: 36, abp: 52, co2: 40, resp: 32, other: 36 };
const LABEL_W = 52;
/** Gutter between the labels and the plot that holds the 1 mV mark, so the trace never covers it. */
const MARK_W = 28;
const SCALE_W = 36;
const MM = 3; // CSS px per mm of ECG paper: 10 mm/mV is 30 px per mV
const WINDOWS = [5, 10, 30];

const indexCache = new Map<string, Promise<WaveIndex | null>>();
function loadIndex(caseId: string): Promise<WaveIndex | null> {
  let held = indexCache.get(caseId);
  if (!held) {
    held = fetch(`/api/cases/${encodeURIComponent(caseId)}/waves/index`)
      .then((response) => (response.ok ? response.json() : response.arrayBuffer().then(() => null))) // an unread body keeps the request open, and the page never goes idle
      .then((value: unknown) => (validIndex(value) && value.channels.length ? value : null))
      .catch(() => null);
    indexCache.set(caseId, held);
  }
  return held;
}

type Chunk = Int16Array | null;
type RowInfo = { id: string; n: number; present: boolean; first: number | null; last: number | null; gain?: number };

/** ECG paper speeds the monitor steps through: 10 mm/mV, then 5, 2.5 and 1.25 when a lead's R or S wave would leave the row. */
const ECG_GAINS = [10, 5, 2.5, 1.25];
/** A rail value (lead off, 32767) or the missing value is a gap, not a sample. */
const isRail = (raw: number, missing: number) => raw === missing || raw >= 32767 || raw <= -32767;
/** Gain label beside the lead name, as a monitor shows it: 10 mm/mV is x1. */
const gainLabel = (gain: number) => `x${gain / 10}`;

function niceStep(span: number, parts: number) {
  const raw = span / parts;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / pow;
  return (unit >= 5 ? 10 : unit >= 2 ? 5 : unit >= 1 ? 2 : 1) * pow;
}

export function WaveStrip({ caseId, playhead, playing }: { caseId: string; playhead: number; playing: boolean }) {
  const [loaded, setLoaded] = useState<{ id: string; index: WaveIndex | null } | null>(null);
  const index = loaded?.id === caseId ? loaded.index : null;
  const [windowS, setWindowS] = useState(10);
  const [allLeads, setAllLeads] = useState(false);
  const [width, setWidth] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cache = useRef(new Map<string, Chunk>());
  const range = useRef(new Map<string, [number, number] | null>());
  const medians = useRef(new Map<string, number>());
  const inflight = useRef(new Map<string, AbortController>());
  const timings = useRef<number[]>([]);

  useEffect(() => {
    let live = true;
    cache.current = new Map();
    range.current = new Map();
    medians.current = new Map();
    inflight.current.forEach((controller) => controller.abort());
    inflight.current = new Map();
    loadIndex(caseId).then((value) => { if (live) setLoaded({ id: caseId, index: value }); });
    return () => { live = false; inflight.current.forEach((controller) => controller.abort()); };
  }, [caseId]);

  // The venous pressure row is there only while the window touches its data.
  const spanMsNow = windowS * 1000;
  const cvpOn = Boolean(index?.channels.some((c) => c.id === "cvp" && c.t1_rel_ms > playhead - spanMsNow && c.t0_rel_ms <= playhead));
  const rows = useMemo(() => {
    if (!index) return [] as WaveChannel[];
    const base = defaultChannels(index.channels);
    return (allLeads ? orderChannels(index.channels) : base).filter((channel) => channel.id !== "cvp" || cvpOn);
  }, [index, allLeads, cvpOn]);
  const hasExtraLeads = Boolean(index && index.channels.length > defaultChannels(index.channels).length);
  const height = rows.reduce((sum, channel) => sum + (ROW_H[channel.group] ?? 36), 0);

  const live = useRef({ index, rows, windowS, width, end: playhead, height });
  useLayoutEffect(() => { live.current = { index, rows, windowS, width, end: playhead, height }; });

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const box = boxRef.current;
    const { index: idx, rows: list, windowS: seconds, width: w, end, height: h } = live.current;
    if (!canvas || !box || !idx || w <= 0 || h <= 0) return;
    const began = performance.now();
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#05090a";
    ctx.fillRect(0, 0, w, h);
    const x0 = LABEL_W + MARK_W;
    const plotW = Math.max(10, w - LABEL_W - MARK_W - SCALE_W);
    const spanMs = seconds * 1000;
    const start = end - spanMs;
    const chunkS = idx.chunk_s;
    const info: RowInfo[] = [];
    let top = 0;
    for (const channel of list) {
      const rh = ROW_H[channel.group] ?? 36;
      const colour = COLOUR[channel.group] ?? COLOUR.other;
      const rate = channel.rate_hz;
      const per = Math.round(rate * chunkS);
      const kEnd = Math.floor((end * rate) / 1000 + 1e-9);
      const kStart = Math.floor((start * rate) / 1000 + 1e-9) + 1;
      // Row frame: a faint line each second, the row divider.
      ctx.strokeStyle = "rgba(74,222,128,0.10)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let s = Math.ceil(start / 1000); s * 1000 <= end; s += 1) {
        const x = Math.round(x0 + ((s * 1000 - start) / spanMs) * plotW) + 0.5;
        ctx.moveTo(x, top);
        ctx.lineTo(x, top + rh);
      }
      ctx.stroke();
      ctx.strokeStyle = "#1c2326";
      ctx.beginPath();
      ctx.moveTo(0, top + rh - 0.5);
      ctx.lineTo(w, top + rh - 0.5);
      ctx.stroke();

      // Samples of the window, read through the chunk cache.
      const values: number[] = [];
      let present = false;
      let first: number | null = null;
      let last: number | null = null;
      let count = 0;
      let lo = Infinity;
      let hi = -Infinity;
      let current: Chunk = null;
      let currentMinute = Number.NaN;
      for (let k = kStart; k <= kEnd; k += 1) {
        if (k < 0) { values.push(Number.NaN); continue; }
        const minute = Math.floor(k / per);
        if (minute !== currentMinute) { currentMinute = minute; current = cache.current.get(`${channel.id}/${minute}`) ?? null; }
        const at = k - minute * per;
        if (!current || at >= current.length) { values.push(Number.NaN); continue; }
        present = true;
        count += 1;
        const raw = current[at];
        if (first === null) first = raw;
        last = raw;
        const tk = (k * 1000) / rate;
        if (isRail(raw, idx.missing) || tk < channel.t0_rel_ms || tk >= channel.t1_rel_ms) { values.push(Number.NaN); continue; }
        const v = raw * channel.scale + channel.offset;
        values.push(v);
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      

      // Vertical mapping.
      const isMv = channel.group === "ecg" && /mv/i.test(channel.unit);
      let toY: (v: number) => number;
      let ticks: number[] = [];
      let valued = false;
      let gain = ECG_GAINS[0];
      if (isMv) {
        const mid = top + rh / 2;
        const mKey = `${channel.id}/${Math.floor(Math.max(0, kEnd) / per)}`;
        let centre = medians.current.get(mKey);
        if (centre === undefined) {
          const chunk = cache.current.get(mKey);
          if (chunk) {
            const picked: number[] = [];
            for (let i = 0; i < chunk.length; i += 8) if (!isRail(chunk[i], idx.missing)) picked.push(chunk[i]);
            picked.sort((p, q) => p - q);
            centre = picked.length ? picked[picked.length >> 1] * channel.scale + channel.offset : 0;
            medians.current.set(mKey, centre);
          }
        }
        const base = centre ?? 0;
        // The row scales to its data in the window: the first gain at which the R wave and the S wave both stay inside the row.
        const reach = Math.max(Number.isFinite(hi) ? hi - base : 0, Number.isFinite(lo) ? base - lo : 0, 0);
        gain = ECG_GAINS.find((g) => reach * g * MM <= rh / 2 - 3) ?? ECG_GAINS[ECG_GAINS.length - 1];
        toY = (v) => mid - (v - base) * gain * MM;
      } else {
        let vmin = channel.display_min;
        let vmax = channel.display_max;
        if (vmin === null || vmax === null || !(vmax > vmin)) {
          // The visible data: from every loaded chunk the window touches, so the scale holds while the trace scrolls.
          let a = Infinity;
          let b = -Infinity;
          for (let m = Math.floor(Math.max(0, kStart) / per); m <= Math.floor(Math.max(0, kEnd) / per); m += 1) {
            const key = `${channel.id}/${m}`;
            const chunk = cache.current.get(key);
            if (!chunk) continue;
            let r = range.current.get(key);
            if (r === undefined) {
              let mn = Infinity; let mx = -Infinity;
              for (let i = 0; i < chunk.length; i += 1) { const raw = chunk[i]; if (isRail(raw, idx.missing)) continue; if (raw < mn) mn = raw; if (raw > mx) mx = raw; }
              r = mx >= mn ? [mn * channel.scale + channel.offset, mx * channel.scale + channel.offset] : null;
              if (channel.scale < 0) r = r ? [r[1], r[0]] : null;
              range.current.set(key, r);
            }
            if (r) { a = Math.min(a, r[0]); b = Math.max(b, r[1]); }
          }
          const fixed = channel.group === "abp" ? [0, 200] : channel.group === "co2" ? [0, 50] : null;
          if (fixed) {
            // The monitor's own range is not carried: a fixed axis, widened when the data leaves it.
            vmin = Math.min(fixed[0], Number.isFinite(a) ? a : fixed[0]);
            vmax = Math.max(fixed[1], Number.isFinite(b) ? b : fixed[1]);
          } else if (b >= a && Number.isFinite(a)) {
            const pad = (b - a || Math.abs(a) || 1) * 0.08;
            vmin = a - pad; vmax = b + pad;
          } else if (hi >= lo) { vmin = lo; vmax = hi + 1e-6; }
        }
        if (vmin !== null && vmax !== null && vmax > vmin) {
          const a = vmin; const b = vmax;
          const pad = 6;
          toY = (v) => top + rh - pad - ((v - a) / (b - a)) * (rh - 2 * pad);
          if (channel.group === "abp" || channel.group === "co2") {
            const step = niceStep(b - a, 3);
            for (let t = Math.ceil(a / step) * step; t <= b; t += step) ticks.push(Math.round(t * 1e6) / 1e6);
            valued = true;
          }
        } else {
          toY = (v) => top + rh / 2 - v;
          ticks = [];
        }
      }

      // Calibration mark: 1 mV, 5 mm wide, in the gutter left of the plot (outside the clip the trace is drawn in).
      if (isMv) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(LABEL_W, top, MARK_W, rh);
        ctx.clip();
        const mid = top + rh / 2;
        ctx.strokeStyle = "rgba(244,244,245,0.55)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        const my = Math.round(mid) + 0.5;
        const mx = LABEL_W;
        ctx.moveTo(mx + 2, my);
        ctx.lineTo(mx + 5.5, my);
        ctx.lineTo(mx + 5.5, my - gain * MM);
        ctx.lineTo(mx + 5.5 + 5 * MM, my - gain * MM);
        ctx.lineTo(mx + 5.5 + 5 * MM, my);
        ctx.lineTo(mx + 8 + 5 * MM, my);
        ctx.stroke();
        ctx.restore();
      }
      ctx.save();
      ctx.beginPath();
      ctx.rect(x0, top, plotW, rh);
      ctx.clip();
      if (valued) {
        ctx.strokeStyle = "rgba(161,161,170,0.16)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (const t of ticks) { const y = Math.round(toY(t)) + 0.5; ctx.moveTo(x0, y); ctx.lineTo(x0 + plotW, y); }
        ctx.stroke();
      }

      // The trace.
      const n = values.length;
      if (n > 0 && present) {
        ctx.strokeStyle = colour;
        ctx.lineWidth = 1.5;
        ctx.lineJoin = "bevel";
        ctx.beginPath();
        const dtMs = 1000 / rate;
        const xOf = (k: number) => x0 + (((k * dtMs) - start) / spanMs) * plotW;
        const clampY = (y: number) => Math.min(top + rh - 1, Math.max(top + 1, y));
        if (n <= plotW * 1.5) {
          let pen = false;
          for (let i = 0; i < n; i += 1) {
            const v = values[i];
            if (Number.isNaN(v)) { pen = false; continue; }
            const x = xOf(kStart + i);
            const y = clampY(toY(v));
            if (pen) ctx.lineTo(x, y); else { ctx.moveTo(x, y); pen = true; }
          }
        } else {
          const cols = Math.max(1, Math.floor(plotW));
          let prev = false;
          let i = 0;
          for (let c = 0; c < cols; c += 1) {
            const limit = x0 + c + 1;
            let a = Infinity; let b = -Infinity; let f = Number.NaN;
            while (i < n && xOf(kStart + i) < limit) {
              const v = values[i];
              if (!Number.isNaN(v)) { if (Number.isNaN(f)) f = v; if (v < a) a = v; if (v > b) b = v; }
              i += 1;
            }
            if (Number.isNaN(f)) { prev = false; continue; }
            const x = limit - 0.5;
            // Two points per pixel column, ordered so the line stays joined to the column before.
            const yMin = clampY(toY(a));
            const yMax = clampY(toY(b));
            const yf = clampY(toY(f));
            const upFirst = Math.abs(yf - yMin) <= Math.abs(yf - yMax);
            if (!prev) ctx.moveTo(x, yf);
            ctx.lineTo(x, upFirst ? yMin : yMax);
            ctx.lineTo(x, upFirst ? yMax : yMin);
            prev = true;
          }
        }
        ctx.stroke();
      }
      ctx.restore();

      // Row label (lead or name, unit) and value scale.
      ctx.textBaseline = "alphabetic";
      ctx.fillStyle = colour;
      ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillText(channel.label, 6, top + 16);
      if (isMv) {
        const labelW = ctx.measureText(channel.label).width;
        ctx.fillStyle = "rgba(161,161,170,0.9)";
        ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillText(gainLabel(gain), 6 + Math.ceil(labelW) + 4, top + 16);
        ctx.fillStyle = colour;
        ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";
      }
      info.push({ id: channel.id, n: count, present, first, last, ...(isMv ? { gain } : {}) });
      if (channel.unit) {
        ctx.fillStyle = "rgba(161,161,170,0.8)";
        ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.fillText(channel.unit, 6, top + 28);
      }
      if (valued) {
        ctx.fillStyle = "rgba(161,161,170,0.9)";
        ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
        ctx.textAlign = "left";
        for (const t of ticks) { const y = toY(t); if (y > top + 4 && y < top + rh - 2) ctx.fillText(String(Math.round(t * 10) / 10), x0 + plotW + 4, y + 3); }
      }
      top += rh;
    }
    box.dataset.waveEnd = String(Math.round(end));
    box.dataset.waveWindow = String(seconds);
    box.dataset.waveRows = JSON.stringify(info);
    const took = performance.now() - began;
    timings.current.push(took);
    if (timings.current.length > 600) timings.current.shift();
    (box as HTMLDivElement & { __drawMs?: number[] }).__drawMs = timings.current;
  }, []);

  // Width follows the box.
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const observer = new ResizeObserver(() => setWidth(Math.floor(box.clientWidth)));
    observer.observe(box);
    setWidth(Math.floor(box.clientWidth));
    return () => observer.disconnect();
  }, [index]);

  // Chunks the window needs now, plus the next minute while playing.
  const need: string[] = [];
  if (index) {
    const spanMs = windowS * 1000;
    const chunkMs = index.chunk_s * 1000;
    for (const channel of rows) {
      const lo = Math.max(Math.floor((playhead - spanMs) / chunkMs), Math.floor(channel.t0_rel_ms / chunkMs), 0);
      const hi = Math.min(Math.floor(playhead / chunkMs) + (playing ? 1 : 0), Math.floor(Math.max(channel.t0_rel_ms, channel.t1_rel_ms - 1) / chunkMs));
      for (let m = lo; m <= hi; m += 1) need.push(`${channel.id}/${m}`);
    }
  }
  const needKey = need.join(",");

  useEffect(() => {
    const wanted = new Set(needKey ? needKey.split(",") : []);
    inflight.current.forEach((controller, key) => { if (!wanted.has(key)) { controller.abort(); inflight.current.delete(key); } });
    for (const key of wanted) {
      if (cache.current.has(key) || inflight.current.has(key)) continue;
      const [id, minute] = key.split("/");
      const controller = new AbortController();
      inflight.current.set(key, controller);
      fetch(`/api/cases/${encodeURIComponent(caseId)}/waves/${id}/${String(Number(minute)).padStart(5, "0")}`, { signal: controller.signal })
        .then(async (response) => {
          const buffer = await response.arrayBuffer(); // read every body, also a 404's: an unread one keeps the page from going idle
          if (response.status === 404) return null;
          if (!response.ok) throw new Error("wave chunk");
          return buffer.byteLength % 2 === 0 ? new Int16Array(buffer) : null;
        })
        .then((chunk) => { inflight.current.delete(key); cache.current.set(key, chunk); draw(); })
        .catch((error: unknown) => { if ((error as { name?: string })?.name !== "AbortError") inflight.current.delete(key); });
    }
  }, [needKey, caseId, draw]);

  useEffect(() => { draw(); }, [draw, playhead, windowS, rows, width, height]);

  if (!index) return null;
  return (
    <div data-wave-strip className="min-w-0 border-b border-zinc-800 bg-[#05090a]">
      <div className="flex h-8 items-center gap-1 px-2">
        {WINDOWS.map((s) => (
          <button key={s} type="button" aria-pressed={windowS === s} data-wave-window-option={s} onClick={() => setWindowS(s)} className={`h-6 min-w-9 rounded-sm px-1.5 font-mono text-[10px] font-bold ${windowS === s ? "bg-zinc-200 text-zinc-950" : "text-zinc-400 hover:bg-zinc-800"}`}>{s} s</button>
        ))}
        {hasExtraLeads && <button type="button" aria-pressed={allLeads} data-wave-leads onClick={() => setAllLeads((on) => !on)} className={`ml-auto h-6 rounded-sm px-2 font-mono text-[10px] font-bold ${allLeads ? "bg-zinc-200 text-zinc-950" : "text-zinc-400 hover:bg-zinc-800"}`}>Leads</button>}
      </div>
      <div ref={boxRef} data-wave-box className="max-h-[260px] overflow-y-auto overflow-x-hidden sm:max-h-[460px]">
        <canvas ref={canvasRef} className="block" style={{ width: "100%", height }} aria-hidden="true" />
      </div>
    </div>
  );
}
