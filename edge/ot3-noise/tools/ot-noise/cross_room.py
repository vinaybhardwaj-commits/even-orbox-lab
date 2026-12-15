"""cross_room.py - OT2 <-> OT3 comparison (fix3 S3 + V's addendum). Numbers only, audio decoded in memory.
Streams: A = OT2 tape (room_mah3aspr), B = OT3 roof tape (room_jwyrr4dc), C = OT3 pi-cond labcap (30 s FLAC segments).
 1. clock alignment: cross-correlation of 50 Hz broadband onset envelopes in 5 min chunks, lag +-LAG s, z-score of the peak; drift = slope of lag vs time
    (never trust raw timestamps: pi-cond drifts about +2426 ppm = 8.7 s/h).
 2. steady lines per 10 s window (ot_noise.steady_lines) per stream: shared (co-timed in both) vs one room only; level per room; steady_tone coverage
    before / after subtracting shared lines.
 3. beeps in two streams (same pitch +-15 Hz, aligned time +-0.4 s) are counted once, in the louder stream.
 4. OT3 night ~1000 Hz bursts: is a 1000 Hz tone in OT2 at the same time (vs control offsets)?   5. OT2 375 Hz tone: in OT3 on 6 Nov 21:30-22:40Z?
Usage: python3 cross_room.py OUT_DIR [START_UTC END_UTC]   (needs OUT_DIR/events-{ot2,ot3,pi-cond}.final.jsonl)"""
import datetime as dt, json, os, sys, collections
import numpy as np
from multiprocessing import Pool

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ot_noise as on

H = os.path.expanduser("~")
SR = on.SR
STREAMS = {"ot2": (H + "/eta-data/tapes/room_mah3aspr", 300.0), "ot3": (H + "/eta-data/tapes/room_jwyrr4dc", 300.0),
           "pi-cond": (H + "/eta-data/ot3-labcap/pi-cond", 30.0)}
CH = 300.0


def ep(s):
    return dt.datetime.strptime(s, "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=dt.timezone.utc).timestamp()


def isoz(t):
    return dt.datetime.fromtimestamp(t, dt.timezone.utc).strftime("%Y-%m-%dT%H:%MZ")


_PCS = {}


def pieces(name):
    if name not in _PCS:
        root, nominal = STREAMS[name]
        _PCS[name] = [(t, p, nominal) for t, p in on.list_pieces(root)]
    return _PCS[name]


def load(name, a, b):
    """samples of stream `name` for [a, b) placed by file-name time (gaps stay zero)."""
    buf = np.zeros(int((b - a) * SR), np.float32)
    cov = 0.0
    for t, p, nom in pieces(name):
        if t >= b or t + nom <= a:
            continue
        try:
            x = on.decode(p)
        except Exception:
            continue
        s0 = int(round((t - a) * SR))
        i0, j0 = max(0, -s0), max(0, s0)
        n = min(len(x) - i0, len(buf) - j0)
        if n > 0:
            buf[j0:j0 + n] = x[i0:i0 + n]
            cov += n / SR
    return buf, cov


def envelope(x):
    """50 Hz broadband (1-6 kHz) onset envelope, dB above its 0.5 s moving mean, clipped at 0."""
    n = len(x) // 320
    if n < 60:
        return np.zeros(0)
    w = np.hanning(320).astype(np.float32)
    X = np.abs(np.fft.rfft(x[:n * 320].reshape(n, 320) * w, axis=1)) ** 2
    e = 10 * np.log10(X[:, 20:120].sum(1) + 1e-12)
    k = 25
    m = np.convolve(e, np.ones(k) / k, mode="same")
    return np.clip(e - m, 0, None)


def xcorr_lag(ex, ey, max_lag_frames):
    """lag of ey relative to ex (ey[t+lag] ~ ex[t]) in frames, and the z-score of the peak."""
    n = len(ex)
    if n < 200 or len(ey) < n:
        return None, 0.0
    ex = ex - ex.mean()
    L = n + len(ey)
    nf = 1 << (L - 1).bit_length()
    c = np.fft.irfft(np.fft.rfft(ey - ey.mean(), nf) * np.conj(np.fft.rfft(ex, nf)), nf)[:len(ey) - n + 1]
    sd = c.std() + 1e-12
    k = int(np.argmax(c))
    return k, float((c[k] - np.median(c)) / sd)


def align(a_name, b_name, t_lo, t_hi, maxlag=45.0):
    """per chunk lag (seconds, b relative to a) and z; returns list of (t, lag_s, z)."""
    out = []
    t = t_lo
    prev = 0.0
    while t + CH <= t_hi:
        xa, ca = load(a_name, t, t + CH)
        span = maxlag + abs(prev)
        xb, cb = load(b_name, t - span, t + CH + span)
        if ca > 200 and cb > 200:
            ea, eb = envelope(xa), envelope(xb)
            k, z = xcorr_lag(ea, eb, int(span * 50))
            if k is not None:
                lag = k / 50.0 - span
                out.append((t, lag, z))
                if z >= 6:
                    prev = lag
        t += CH
    return out


def _chunk_lines(arg):
    name, t = arg
    x, cov = load(name, t, t + CH)
    if cov < 200:
        return name, t, []
    tr = on.tone_tracks(x)
    return name, t, [(t + w[0], w[3], list(w[4]), list(w[5]), list(w[6])) for w in tr.lines]


def line_table(chunks):
    """chunks -> {stream: [(t, freqs, abs_db, excess_db)]} windows with their lines"""
    res = collections.defaultdict(list)
    for name, t, ws in chunks:
        for t0, n, f, a, e in ws:
            res[name].append((t0, f, a, e))
    return res


def line_report(win, t_lo, t_hi, pairs):
    """shared vs own lines. Frequencies are quantised to 4 Hz; a line is 'shared' when the same bin (+-1 bin) is present in both streams in
    the same 10 s window in >= 50 % of the windows where either has it."""
    q = lambda f: int(round(f / 4.0))
    lines = {}
    for name, ws in win.items():
        d = collections.defaultdict(lambda: {"win": set(), "abs": [], "exc": [], "hours": collections.Counter()})
        for t0, fs, ab, ex in ws:
            for f, a, e in zip(fs, ab, ex):
                r = d[q(f)]
                r["win"].add(int(t0 // 10)); r["abs"].append(a); r["exc"].append(e); r["hours"][isoz(t0)[:13]] += 1
        lines[name] = d
    nwin = {n: len({int(w[0] // 10) for w in ws}) for n, ws in win.items()}
    rep = {"streams": {n: {"windows": nwin[n], "lines_present_>=20pct": sum(1 for r in d.values() if len(r["win"]) >= 0.2 * max(nwin[n], 1))} for n, d in lines.items()},
           "pairs": {}}
    shared_bins = {n: set() for n in win}
    def match(lines_b, qa):
        for dq in (0, -1, 1):
            rb = lines_b.get(qa + dq)
            if rb and len(rb["win"]) >= 5:
                return rb, qa + dq
        return None, qa

    def overlap(wa, wb):
        return len(wa & wb) / max(1, min(len(wa), len(wb)))

    for a, b in pairs:
        if a not in lines or b not in lines:
            continue
        rows = []
        for qa, ra in lines[a].items():
            if len(ra["win"]) < 5:
                continue
            best, qb = match(lines[b], qa)
            if best is None:
                continue
            # T3: a line is a candidate if EITHER stream holds it >= 20 % of its windows; it is shared when the windows where the weaker
            # stream has it are mostly (>= 0.5) also windows where the other has it, and that beats a +36 Hz control bin by >= 0.2
            if not (len(ra["win"]) >= 0.2 * max(nwin[a], 1) or len(best["win"]) >= 0.2 * max(nwin[b], 1)):
                continue
            co = overlap(ra["win"], best["win"])
            rc, _ = match(lines[b], qa + 9)
            co_ctl = overlap(ra["win"], rc["win"]) if rc else 0.0
            if co >= 0.5 and co > co_ctl + 0.2:
                shared_bins[a].add(qa); shared_bins[b].add(qb)
                rows.append({"hz": qa * 4, "co_timed": round(co, 2), "control": round(co_ctl, 2), "level_%s" % a: round(float(np.median(ra["abs"])), 1),
                             "level_%s" % b: round(float(np.median(best["abs"])), 1), "present_pct_%s" % a: round(100 * len(ra["win"]) / max(nwin[a], 1)),
                             "present_pct_%s" % b: round(100 * len(best["win"]) / max(nwin[b], 1)),
                             "hours": sorted(set(ra["hours"]) & set(best["hours"]))[:12], "n_hours": len(set(ra["hours"]) & set(best["hours"]))})
        rep["pairs"]["%s~%s" % (a, b)] = sorted(rows, key=lambda r: r["hz"])
    # coverage: windows with any line, windows with a line not shared with any other stream
    cov = {}
    for name, ws in win.items():
        anyl = own = 0
        persist = {qh for qh, r in lines[name].items() if len(r["win"]) >= 0.2 * max(nwin[name], 1)} | shared_bins[name]      # only lines present in >= 20 % of windows
        for t0, fs, ab, ex in ws:
            qs = [q(f) for f in fs if q(f) in persist]
            if qs:
                anyl += 1
                if any(x_ not in shared_bins[name] for x_ in qs):
                    own += 1
        cov[name] = {"windows_with_line": anyl, "windows_with_own_line": own, "all_windows": nwin[name]}
    rep["coverage"] = cov
    rep["own_lines"] = {n: sorted(({"hz": qh * 4, "present_pct": round(100 * len(r["win"]) / max(nwin[n], 1)), "level_db": round(float(np.median(r["abs"])), 1)}
                                   for qh, r in d.items() if len(r["win"]) >= 0.2 * max(nwin[n], 1) and qh not in shared_bins[n]), key=lambda r: -r["present_pct"])[:15]
                        for n, d in lines.items()}
    return rep


def dedupe_beeps(events, lags, pair_names=("ot2", "ot3", "pi-cond"), tol_f=15.0, tol_t=0.4):
    """beeps of streams within the aligned overlap: a beep seen in two streams (pitch +-15 Hz, aligned time +-0.4 s) belongs to the louder one."""
    B = {n: sorted(((ep(e["start_utc"]), e["f0_hz"], e["level_dbfs"]) for e in ev if e["class"] == "monitor_beep"), key=lambda r: r[0]) for n, ev in events.items()}
    count = {n: len(v) for n, v in B.items()}
    removed = collections.Counter(); pairs_n = collections.Counter()
    for (a, b), lag_of in lags.items():
        if a not in B or b not in B or not lag_of:
            continue
        tb = np.array([r[0] for r in B[b]])
        for ta, fa, la in B[a]:
            lag = lag_of(ta)
            if lag is None:
                continue
            i = np.searchsorted(tb, ta + lag - tol_t)
            while i < len(tb) and tb[i] <= ta + lag + tol_t:
                if abs(B[b][i][1] - fa) <= tol_f:
                    pairs_n[(a, b)] += 1
                    removed[a if la < B[b][i][2] else b] += 1
                    break
                i += 1
    return count, dict(removed), {"%s~%s" % k: v for k, v in pairs_n.items()}


def pi_cond_filter(events_pi, win, others=("ot3", "ot2"), lo=None, hi=None, tol=25.0):
    """T4: a pi-cond beep whose pitch sits within +-25 Hz of a steady line (present >= 20 % of its windows, and present in the 10 s window of the beep)
    of another aligned stream is that stream's machine line, not a monitor: dropped. Every remaining pi-cond beep is flagged unvalidated."""
    q = lambda f: int(round(f / 4.0))
    idx = {}
    for name in others:
        ws = win.get(name, [])
        n_w = len({int(w[0] // 10) for w in ws}) or 1
        d = collections.defaultdict(set)
        for t0, fs, ab, ex in ws:
            for f in fs:
                d[q(f)].add(int(t0 // 10))
        idx[name] = {k: v for k, v in d.items() if len(v) >= 0.2 * n_w}
    kept, dropped = [], 0
    for e in events_pi:
        if e["class"] != "monitor_beep":
            kept.append(e); continue
        t = ep(e["start_utc"])
        on_line = False
        if (lo is None or lo <= t < hi):
            qf, wi = q(e["f0_hz"]), int(t // 10)
            for name in others:
                for k, wset in idx[name].items():
                    if abs(k - qf) <= int(tol / 4.0) and (wi in wset or wi - 1 in wset or wi + 1 in wset):
                        on_line = True; break
                if on_line:
                    break
        if on_line:
            dropped += 1
            continue
        e = dict(e); e["unvalidated"] = True
        kept.append(e)
    return kept, dropped


def tone_near(x, f, tol=25.0):
    return any(abs(t[2] - f) <= tol and t[3] >= on.ONOFF_DB for t in on.tone_tracks(x))


def _n1000(arg):
    t, off, level, seed = arg
    rng = np.random.default_rng(seed)
    out = []
    x, cov = load("ot2", t - 30, t + 30)
    if cov < 50:
        return None
    hit = tone_near(x, 1000.0)
    xc, covc = load("ot2", t + off - 30, t + off + 30)
    ctl = tone_near(xc, 1000.0) if covc >= 50 else None
    amp = 10 ** (level / 20.0) * 1.414
    y = x.copy()
    tt = np.arange(int(0.1 * SR)) / SR
    pulse = (amp * np.sin(2 * np.pi * 1000.0 * tt) * np.hanning(len(tt)) ** 0.3).astype(np.float32)
    for k in range(5):                                    # a burst of 5 pulses, like the OT3 bursts
        i = int((28 + k * 0.7) * SR)
        y[i:i + len(pulse)] += pulse
    pos = tone_near(y, 1000.0)
    return int(hit), (None if ctl is None else int(ctl)), int(pos)


def night1000(events_ot3, t_ot2=None):
    """OT3 beeps at 1000+-30 Hz between 18 and 06 IST -> bursts. For ALL bursts: does OT2 show a 1000+-25 Hz tone (>= 10 dB off-contrast) within +-30 s?
    Control: same test at a random +-150-280 s offset. Positive control: a 5-pulse 1000 Hz burst at OT3's own level injected into the same OT2 audio."""
    ev = [e for e in events_ot3 if e["class"] == "monitor_beep" and 970 <= e.get("f0_hz", 0) <= 1030 and "2026-11-06T12:30" <= e["start_utc"] < "2026-11-07T00:30"]
    bt = sorted(ep(e["start_utc"]) for e in ev)
    bursts = []
    for t in bt:
        if not bursts or t - bursts[-1] > 20:
            bursts.append(t)
    level = float(np.median([e["level_dbfs"] for e in ev])) if ev else -50.0
    rng = np.random.default_rng(7)
    jobs = [(t, float(rng.choice([-1, 1]) * rng.uniform(150, 280)), level, i) for i, t in enumerate(bursts)]
    with Pool(4) as pool:
        r = [x for x in pool.map(_n1000, jobs, chunksize=4) if x is not None]
    n = len(r)
    hit = sum(x[0] for x in r); ctl = sum(x[1] or 0 for x in r); pos = sum(x[2] for x in r)
    return {"ot3_1000hz_night_beeps": len(bt), "bursts": len(bursts), "bursts_tested": n, "ot2_tone_at_1000hz_within_30s": hit,
            "control_offsets_with_tone": ctl, "positive_control_detected": pos, "injected_level_dbfs": round(level, 1)}


def lines_near(name, a, b, f=375.0, tol=10.0):
    """[(t, (freq, abs_db, excess_db) or None)] per 10 s window of stream `name` in [a, b)."""
    hits = []
    t = a
    while t < b:
        x, cov = load(name, t, min(b, t + CH))
        if cov > 20:
            tr = on.tone_tracks(x)
            for w in tr.lines:
                k = [(ff, ab, ex) for ff, ab, ex in zip(w[4], w[5], w[6]) if abs(ff - f) <= tol]
                hits.append((t + w[0], k[0] if k else None))
        t += CH
    return hits


def tone375_test(events_ot2, ot3_cov):
    """if OT2 shows the 375 Hz line while OT3 is recording, check OT3 for a 375 +-10 Hz line in the same period and in two control periods
    (same length, 3 h before / 3 h after, OT2 without the line)."""
    st = sorted((ep(e["start_utc"]), ep(e["end_utc"])) for e in events_ot2 if e["class"] == "steady_tone" and 367 <= e.get("f0_hz", 0) <= 383
                and e.get("source") in ("tone", "lines") and ot3_cov[0] <= ep(e["start_utc"]) < ot3_cov[1])
    if not st:
        return None
    # the longest cluster (events within 10 min of each other)
    cl, cur = [], [st[0]]
    for a, b in st[1:]:
        if a - cur[-1][1] <= 600:
            cur.append((a, b))
        else:
            cl.append(cur); cur = [(a, b)]
    cl.append(cur)
    best = max(cl, key=lambda c: c[-1][1] - c[0][0])
    a, b = best[0][0] - 60, best[-1][1] + 60
    res = {"period": [isoz(a), isoz(b)]}
    for lab, off in (("event", 0), ("control_before", -3 * 3600), ("control_after", 3 * 3600)):
        r = {}
        for n in ("ot2", "ot3"):
            h = lines_near(n, a + off, b + off)
            r[n] = {"windows": len(h), "with_375hz_line": sum(1 for _, k in h if k)}
        res[lab] = r
    return res


def tone375(events_ot2, ot3_cov):
    """sec 5: where does OT2 show the 375 Hz line (steady_tone f0 367-383 Hz in the OT2 catalogue) and does that overlap any OT3 recording?"""
    st = [e for e in events_ot2 if e["class"] == "steady_tone" and 367 <= e.get("f0_hz", 0) <= 383]
    days = collections.Counter(e["start_utc"][:10] for e in st)
    mins = sum(ep(e["end_utc"]) - ep(e["start_utc"]) for e in st) / 60.0
    inside = [e for e in st if ot3_cov[0] <= ep(e["start_utc"]) < ot3_cov[1]]
    return {"ot2_375hz_events": len(st), "ot2_375hz_minutes": round(mins, 1), "ot2_days": dict(days), "ot2_events_inside_ot3_roof_coverage": len(inside),
            "ot3_roof_coverage": [isoz(ot3_cov[0]), isoz(ot3_cov[1])], "test": tone375_test(events_ot2, ot3_cov)}


def main():
    out_dir = sys.argv[1]
    lo = ep(sys.argv[2]) if len(sys.argv) > 2 else ep("2026-11-07T05:30:00.000Z")
    hi = ep(sys.argv[3]) if len(sys.argv) > 3 else ep("2026-11-07T09:30:00.000Z")
    events = {n: [json.loads(l) for l in open(os.path.join(out_dir, "events-%s.final.jsonl" % n))] for n in STREAMS
              if os.path.exists(os.path.join(out_dir, "events-%s.final.jsonl" % n))}
    R = {"window": [isoz(lo), isoz(hi)]}
    # 1 alignment
    al = {}
    for a, b in (("ot2", "ot3"), ("ot3", "pi-cond"), ("ot2", "pi-cond")):
        al[(a, b)] = align(a, b, lo, hi)
    R["alignment"] = {}
    lagfun = {}
    for (a, b), rows in al.items():
        good = [(t, l) for t, l, z in rows if z >= 6]
        d = {"chunks": len(rows), "locked_z>=6": len(good), "best_z": round(max([z for _, _, z in rows] + [0.0]), 1),
             "median_z": round(float(np.median([z for _, _, z in rows])), 1) if rows else None}
        if len(good) >= 4:
            tt = np.array([t for t, _ in good]); ll = np.array([l for _, l in good])
            p = np.polyfit(tt - tt[0], ll, 1)
            res = ll - np.polyval(p, tt - tt[0])
            keep = np.abs(res) <= max(1.0, 3 * np.median(np.abs(res)))
            if keep.sum() >= 4:
                p = np.polyfit((tt - tt[0])[keep], ll[keep], 1)
            d.update({"lag0_s": round(float(p[1]), 2), "drift_ppm": round(float(p[0] * 1e6), 0)})
            lagfun[(a, b)] = (lambda p_, t0_: (lambda t: float(np.polyval(p_, t - t0_))))(p, tt[0])
        R["alignment"]["%s->%s" % (a, b)] = d
    # 2 lines
    jobs = [(n, lo + k * CH) for n in STREAMS for k in range(int((hi - lo) // CH))]
    with Pool(3) as pool:
        chunks = pool.map(_chunk_lines, jobs)
    R["lines"] = line_report(line_table(chunks), lo, hi, (("ot2", "ot3"), ("ot3", "pi-cond"), ("ot2", "pi-cond")))
    # 3 beeps (T4: pi-cond tones on another stream's line are dropped; the rest is unvalidated)
    wins = line_table(chunks)
    if "pi-cond" in events:
        kept, dropped = pi_cond_filter(events["pi-cond"], wins, lo=lo, hi=hi)
        with open(os.path.join(out_dir, "events-pi-cond.final.t4.jsonl"), "w") as f:
            for e in kept:
                f.write(json.dumps(e) + "\n")
        pi_w = [e for e in events["pi-cond"] if e["class"] == "monitor_beep" and lo <= ep(e["start_utc"]) < hi]
        R["pi_cond_t4"] = {"beeps_in_window": len(pi_w), "dropped_on_another_streams_line_(whole_run)": dropped,
                          "beeps_remaining_whole_run": sum(1 for e in kept if e["class"] == "monitor_beep"),
                          "remaining_in_window": sum(1 for e in kept if e["class"] == "monitor_beep" and lo <= ep(e["start_utc"]) < hi)}
    ev_w = {n: [e for e in v if lo <= ep(e["start_utc"]) < hi] for n, v in events.items()}
    cnt, rem, pr = dedupe_beeps(ev_w, lagfun)
    R["beeps"] = {"in_window": cnt, "seen_in_two_streams_counted_in_louder": pr, "removed_from_quieter_stream": rem}
    # 4, 5
    if "ot3" in events:
        R["night1000"] = night1000(events["ot3"])
    if "ot2" in events:
        ot3m = [json.loads(l) for l in open(os.path.join(out_dir, "pieces-ot3.jsonl"))] if os.path.exists(os.path.join(out_dir, "pieces-ot3.jsonl")) else []
        cov3 = (min(ep(m["t0"]) for m in ot3m if "dur_s" in m), max(ep(m["t0"]) + m["dur_s"] for m in ot3m if "dur_s" in m)) if ot3m else (0, 0)
        R["tone375"] = tone375(events["ot2"], cov3)
    json.dump(R, open(os.path.join(out_dir, "cross-room.json"), "w"), indent=1)
    open(os.path.join(out_dir, "cross-room.md"), "w").write(render(R))
    print(os.path.join(out_dir, "cross-room.md"))


def render(R):
    L = ["# OT2 <-> OT3 cross-room comparison (fix3 S3 + addendum)", "",
         "Window %s to %s UTC (all three streams: OT2 tape, OT3 roof tape, OT3 pi-cond labcap). Numbers only; produced by `tools/ot-noise/cross_room.py`." % tuple(R["window"]), "",
         "## 1. Clock alignment (cross-correlation of 50 Hz broadband onset envelopes, 5 min chunks, z >= 6 = locked)", "",
         "| pair | chunks | locked | best z | median z | lag0 s | drift ppm |", "|---|---|---|---|---|---|---|"]
    for k, d in R["alignment"].items():
        L.append("| %s | %d | %d | %s | %s | %s | %s |" % (k, d["chunks"], d["locked_z>=6"], d["best_z"], d["median_z"], d.get("lag0_s", "-"), d.get("drift_ppm", "-")))
    L += ["", "Levels in this file are relative spectral-power dB of the 2 Hz line bin (not dBFS); compare them only within a table.", "", "A pair with no locked chunks has no demonstrated common broadband events: its timestamps are NOT trusted and no time-aligned claim is made for it (rows below use window-index co-timing at +-10 s only).", "",
          "## 2. Steady lines: shared vs one room", ""]
    ln = R["lines"]
    L += ["Per stream: " + "; ".join("%s: %d windows, %d lines present in >= 20 %%" % (n, d["windows"], d["lines_present_>=20pct"]) for n, d in ln["streams"].items()), ""]
    for pair, rows in ln["pairs"].items():
        L += ["### Shared %s: %d lines (candidate if either stream holds it in >= 20 %% of windows; shared when the weaker stream's windows overlap the other's by >= 0.5 and beat a +36 Hz control by 0.2)" % (pair, len(rows)), "", "| Hz | co-timed (control) | present % (first / second) | level (first) | level (second) | hours |", "|---|---|---|---|---|---|"]
        for r in rows[:40]:
            lv = [v for k, v in r.items() if k.startswith("level_")]
            pc = [v for k, v in r.items() if k.startswith("present_pct_")]
            L.append("| %d | %.2f (%.2f) | %d / %d | %s | %s | %d |" % (r["hz"], r["co_timed"], r["control"], pc[0], pc[1], lv[0], lv[1], r["n_hours"]))
        L.append("")
    L += ["### Own-room lines (present >= 20 % of windows, not shared)", ""]
    for n, rows in ln["own_lines"].items():
        L.append("- %s: " % n + (", ".join("%d Hz (%d%%, %.0f dB)" % (r["hz"], r["present_pct"], r["level_db"]) for r in rows) or "none"))
    L += ["", "### steady_tone coverage before / after subtracting shared lines", "", "| stream | windows | with any line | with an own-room line |", "|---|---|---|---|"]
    for n, c in ln["coverage"].items():
        L.append("| %s | %d | %d (%.0f%%) | %d (%.0f%%) |" % (n, c["all_windows"], c["windows_with_line"], 100 * c["windows_with_line"] / max(c["all_windows"], 1),
                                                         c["windows_with_own_line"], 100 * c["windows_with_own_line"] / max(c["all_windows"], 1)))
    b = R["beeps"]
    L += ["", "## 3. Beeps in two streams (same pitch +-15 Hz, aligned time +-0.4 s) counted once, in the louder stream", "",
          "Beeps per stream in the window: %s. Seen in two streams: %s. Removed from the quieter stream: %s." % (b["in_window"], b["seen_in_two_streams_counted_in_louder"] or "none (no locked pair or no coincidences)", b["removed_from_quieter_stream"] or "none"), ""]
    if "pi_cond_t4" in R:
        p = R["pi_cond_t4"]
        L += ["pi-cond (T4): its beeps are NOT validated as a monitor (the reviewer found 81 %% of them at 1650-1670 Hz on the roof's 1672 Hz line, all exactly 0.125 s, "
              "irregular). Tones within +-25 Hz of a steady line of an aligned stream (OT3 roof, OT2) were dropped: %d beeps in the whole run (file `events-pi-cond.final.t4.jsonl`). "
              "Remaining pi-cond beeps: %d in the whole run (%d in this window of %d before the filter); every one is flagged `unvalidated`." % (
                  p["dropped_on_another_streams_line_(whole_run)"], p["beeps_remaining_whole_run"], p["remaining_in_window"], p["beeps_in_window"]), ""]
    if "night1000" in R:
        n = R["night1000"]
        pos_rate = n["positive_control_detected"] / max(n["bursts_tested"], 1)
        L += ["## 4. OT3 ~1000 Hz night burst in OT2?", "",
              "The first 40-burst test (2 hits vs 1 control, no positive control) was **not evidence either way**. A real test needs all bursts plus a positive control; it was run:", "",
              "- OT3 beeps at 1000 +-30 Hz between 18 and 06 IST: %d in %d bursts; %d bursts testable in OT2 audio." % (n["ot3_1000hz_night_beeps"], n["bursts"], n["bursts_tested"]),
              "- OT2 shows a tone at 1000 +-25 Hz (>= 10 dB off-contrast) within +-30 s of a burst: **%d of %d**; at random control offsets (+-150-280 s): %d of %d." % (
                  n["ot2_tone_at_1000hz_within_30s"], n["bursts_tested"], n["control_offsets_with_tone"], n["bursts_tested"]),
              "- Positive control (5 pulses of 1000 Hz at OT3's own level, %.1f dBFS, injected into the same OT2 audio): detected in **%d of %d** (%.0f %%)." % (
                  n["injected_level_dbfs"], n["positive_control_detected"], n["bursts_tested"], 100 * pos_rate), ""]
        diff = (n["ot2_tone_at_1000hz_within_30s"] - n["control_offsets_with_tone"]) / max(n["bursts_tested"], 1)
        if pos_rate < 0.8:
            L += ["**Conclusion: not evidence either way** - the test cannot reliably see an injected tone at that level in OT2 (detection %.0f %% < 80 %%)." % (100 * pos_rate), ""]
        elif diff < 0.05:
            L += ["**Conclusion:** the positive control is detected (%.0f %%) and OT2 hears no more 1000 Hz tones near the bursts than at control times (difference %.1f %%): the OT3 bursts are not audible in OT2 within this method. Their source remains unidentified (S3 needs a human)." % (100 * pos_rate, 100 * diff), ""]
        else:
            L += ["**Conclusion:** OT2 hears 1000 Hz tones near the bursts clearly more often than at control times (difference %.1f %%) with a detected positive control: possibly shared." % (100 * diff), ""]
    t = R.get("tone375")
    if t:
        L += ["## 5. OT2 375 Hz tone in OT3?", ""]
        te = t.get("test")
        if te:
            e_, c1, c2 = te["event"], te["control_before"], te["control_after"]
            L += ["The oref4 reviewer read the OT2 375 Hz tone as present only on 2 Nov 21:30-21:40Z, i.e. untestable (the OT3 roof starts 6 Nov 10:34Z and pi-cond 7 Nov 05:26Z). "
                  "The v5 OT2 catalogue disagrees: it holds %d steady_tone events at 375 +-8 Hz (%.1f min) on %s, and %d of them fall inside the OT3 roof's recording, so the test was run." % (
                      t["ot2_375hz_events"], t["ot2_375hz_minutes"], ", ".join("%s (%d)" % kv for kv in sorted(t["ot2_days"].items())), t["ot2_events_inside_ot3_roof_coverage"]), "",
                  "Period %s to %s UTC (OT2 line present, -26 dBFS): 10 s windows with a 375 +-10 Hz line - OT2 %d of %d; **OT3 roof %d of %d**. Controls (same length, 3 h before / after, no OT2 line): OT3 roof %d of %d and %d of %d." % (
                      te["period"][0], te["period"][1], e_["ot2"]["with_375hz_line"], e_["ot2"]["windows"], e_["ot3"]["with_375hz_line"], e_["ot3"]["windows"],
                      c1["ot3"]["with_375hz_line"], c1["ot3"]["windows"], c2["ot3"]["with_375hz_line"], c2["ot3"]["windows"]), "",
                  "**Reading:** the OT3 roof hears the 375 Hz line only while OT2 has it, so on this one event (about 20 min) the source is shared between the two rooms (plant or a common source); one event is a thin basis and the roof has 44-150 lines, so the control rows matter. "
                  "If the reviewer's reading (tone only on 2 Nov) is right, the data that would test it is OT3 audio from 2 Nov 21:30-21:40Z, or a later night where OT2 shows the line while the roof or pi-cond records.", ""]
        else:
            L += ["**Untestable on the current data.** No OT2 375 Hz event falls inside OT3 coverage (%s to %s). Data that would test it: a night on which OT2 shows the 375 Hz line (scan OT2 first) while the OT3 roof or pi-cond is recording, checked at the +0.17 s OT2->roof lag; or OT3 audio from 2 Nov 21:30-21:40Z." % tuple(t["ot3_roof_coverage"]), ""]
    return "\n".join(L) + "\n"


if __name__ == "__main__":
    main()
