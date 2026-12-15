"""Summary markdown for an ot_noise run. Numbers only."""
import datetime as dt
import numpy as np

IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
GRID = 0.1
ORDER = ["speech", "speech_low", "monitor_beep", "monitor_alarm", "floor", "floor_step", "floor_flap", "ventilation_onoff", "test_signal", "mains_hum", "suction", "esu", "clatter",
         "impact", "thump", "steady_tone", "music", "unknown"]


def _ep(s):
    return dt.datetime.strptime(s, "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=dt.timezone.utc).timestamp()


def union_min(events):
    """exact union minutes of the events' [start, end] intervals (the 0.1 s raster pads short events, R5)."""
    iv = sorted((_ep(e["start_utc"]), _ep(e["end_utc"])) for e in events)
    tot, cur = 0.0, None
    for a, b in iv:
        if cur is None or a > cur[1]:
            if cur:
                tot += cur[1] - cur[0]
            cur = [a, b]
        else:
            cur[1] = max(cur[1], b)
    return (tot + (cur[1] - cur[0] if cur else 0.0)) / 60.0


def raster(events, t_lo, n, cls, pad=0.0):
    m = np.zeros(n, bool)
    for e in events:
        if e["class"] in cls:
            a = int((_ep(e["start_utc"]) - pad - t_lo) / GRID); b = int(np.ceil((_ep(e["end_utc"]) + pad - t_lo) / GRID))
            m[max(a, 0):min(b, n)] = True
    return m


def status_block(mic, measure):
    """fix4 T1: what is measured and what is not, from measure-<mic>.json (measure.py) plus the oref4 reviewer's proxy where we have none."""
    if not measure:
        return []
    P, V = measure.get("proxy", {}), measure.get("vitals")
    L = ["## Measurement status (read before using any number)", "",
         "Precision < 0.8 means NOT MEASURED: the class is listed as a candidate only and was not tuned on the sample. Proxy = listening proxy recomputed from the tape; nobody has listened.", ""]
    for c in ("esu", "clatter"):
        if c in P:
            L.append("- **%s: %s (precision < 0.8)** - proxy %d/%d = %s." % (c, "not measured" if P[c]["precision"] is None or P[c]["precision"] < 0.8 else "measured", P[c]["ok"], P[c]["n"], P[c]["precision"]))
    if V:
        L.append("- **monitor_alarm (including the low single-tone 0.3-0.6 s alarms at 200-450 Hz): not measured (precision < 0.8)** - vs ot-vitals 11-04 precision %s, recall %s. Alarm minutes in the table below must not be used." % (V["alarm_precision"], V["alarm_recall"]))
        L.append("- monitor_beep: precision %s, recall %s vs ot-vitals 11-04: borderline." % (V["beep_precision"], V["beep_recall"]))
    else:
        L.append("- **monitor_alarm (including low single-tone alarms): not measured (precision < 0.8)** - no ot-vitals data for this mic; oref4 reviewer proxy 1/25 on OT3.")
    if "impact" in P:
        L.append("- **impact: borderline (0.74-0.76)** per the oref4 reviewer on both mics; own proxy %d/%d = %s." % (P["impact"]["ok"], P["impact"]["n"], P["impact"]["precision"]))
    L += ["- Everything else not listed as usable in NOISE-SUMMARY (music, suction, unknown, steps) is also unmeasured.", ""]
    return L


def summarize(events, metas, mic, measure=None):
    metas = [m for m in metas if "dur_s" in m]
    if not events and not metas:
        return "# OT noise summary (%s)\n\nno data\n" % mic
    t_lo = min(_ep(m["t0"]) for m in metas) if metas else min(_ep(e["start_utc"]) for e in events)
    t_hi = max(_ep(m["t0"]) + m["dur_s"] for m in metas) if metas else max(_ep(e["end_utc"]) for e in events)
    n = int((t_hi - t_lo) / GRID) + 2
    classes = [c for c in ORDER if any(e["class"] == c for e in events)] + sorted({e["class"] for e in events} - set(ORDER))
    speech = raster(events, t_lo, n, {"speech"})
    tones = raster(events, t_lo, n, {"monitor_beep", "monitor_alarm"}, pad=0.1)
    tests = [e for e in events if e["class"] == "test_signal"]
    cover_min = sum(m["dur_s"] for m in metas) / 60.0 - sum(_ep(e["end_utc"]) - _ep(e["start_utc"]) for e in tests) / 60.0
    err = sum(1 for m in metas if m.get("error"))
    L = ["# OT noise summary - mic %s" % mic, "",
         "Analysed %.1f h of audio in %d pieces (%d failed), %s to %s UTC. %d events. Catalogue is numbers; per-event clips (if exported) live under the snippets dir."
         % (cover_min / 60, len(metas), err, dt.datetime.fromtimestamp(t_lo, dt.timezone.utc).strftime("%Y-%m-%d %H:%M"),
            dt.datetime.fromtimestamp(t_hi, dt.timezone.utc).strftime("%Y-%m-%d %H:%M"), len(events)),
         ("Known test windows cut out and labelled test_signal: %d (%.1f min); not in the audio total or any class." % (len(tests), sum(_ep(e["end_utc"]) - _ep(e["start_utc"]) for e in tests) / 60.0)) if tests else "No test windows cut.", "Speech source: " + ", ".join("%s %d pieces" % (k, sum(1 for m in metas if m.get("speech_source") == k))
                                        for k in sorted({m.get("speech_source") for m in metas if m.get("speech_source")})), ""]

    sp5 = sum(m.get("speech_s", 0) for m in metas) / 60
    sp3 = sum(m.get("speech_s_03", m.get("speech_s", 0)) for m in metas) / 60
    L += ["Speech (Silero), as a range (S5): **%.1f to %.1f min** of %.1f h (%.1f%% to %.1f%%); low end = threshold 0.5, high end = 0.3 (the 0.5 segments plus the "
          "0.3-only segments that do not overlap them, so itself a lower bound of the 0.3 figure). Silero is threshold-sensitive in this room and the proxy "
          "check on both mics gave only 0.30-0.65 agreement: speech minutes are a range at best and 'speech is rare' is unproven." % (
              sp5, sp3, cover_min / 60, 100 * sp5 / max(cover_min, 1e-9), 100 * sp3 / max(cover_min, 1e-9)), ""]
    L += status_block(mic, measure)
    # class table
    L += ["## Per class: minutes, level, band shape, overlap with speech and tones", "",
          "`min` = union minutes. `lvl` = median level dBFS. `bands` = median dB per 1 kHz band (0-1 ... 7-8 kHz). "
          "`spch` = share of the class time that sits inside speech; `tone` = share of class events within 0.1 s of a monitor beep/alarm.", "",
          "| class | events | min | lvl dBFS | bands dB (0-8 kHz) | spch % | tone % |", "|---|---|---|---|---|---|---|"]
    per_cls = {}
    for c in classes:
        ev = [e for e in events if e["class"] == c]
        m = raster(ev, t_lo, n, {c})
        mins = union_min(ev)
        per_cls[c] = (m, mins)
        lv = np.median([e["level_dbfs"] for e in ev])
        bd = np.median([e["band_db"] for e in ev], axis=0)
        sp = (m & speech).sum() / max(m.sum(), 1) * 100
        hit = 0
        for e in ev:
            a = int((_ep(e["start_utc"]) - t_lo) / GRID); b = int(np.ceil((_ep(e["end_utc"]) - t_lo) / GRID)) + 1
            hit += bool(tones[max(a, 0):b].any())
        L.append("| %s | %d | %.1f | %.1f | %s | %.0f | %.0f |" % (c, len(ev), mins, lv, " ".join("%.0f" % v for v in bd), sp,
                                                                   100.0 * hit / len(ev)))
    L.append("")

    # per hour of day (IST), summed over days
    L += ["## Class minutes per hour of day (IST), summed over all analysed days", ""]
    cov = np.zeros(24)
    for m in metas:
        t = _ep(m["t0"]); d = m["dur_s"]
        while d > 0:
            h = dt.datetime.fromtimestamp(t, IST)
            nxt = (h.replace(minute=0, second=0, microsecond=0) + dt.timedelta(hours=1)).timestamp()
            seg = min(d, nxt - t)
            cov[h.hour] += seg / 60
            t += seg; d -= seg
    for e in tests:
        t, d = _ep(e["start_utc"]), _ep(e["end_utc"]) - _ep(e["start_utc"])
        while d > 0:
            h = dt.datetime.fromtimestamp(t, IST)
            nxt = (h.replace(minute=0, second=0, microsecond=0) + dt.timedelta(hours=1)).timestamp()
            seg = min(d, nxt - t)
            cov[h.hour] = max(0.0, cov[h.hour] - seg / 60)
            t += seg; d -= seg
    hrs = [h for h in range(24) if cov[h] > 0.5]
    cols = [c for c in classes if per_cls[c][1] > 0]
    L += ["| hour IST | audio min | " + " | ".join(cols) + " |", "|---|---|" + "---|" * len(cols)]
    ist_h = np.zeros(n, np.int8)
    ts = t_lo + np.arange(n) * GRID
    ist_h = (((ts + 5.5 * 3600) // 3600) % 24).astype(np.int8)
    for h in hrs:
        sel = ist_h == h
        L.append("| %02d | %.0f | " % (h, cov[h]) + " | ".join("%.1f" % ((per_cls[c][0] & sel).sum() * GRID / 60) for c in cols) + " |")
    L.append("")

    L += ["### Mean minutes per hour (IST), per day", "",
          "Sum above divided by the audio hours seen in that clock hour (`audio min` / 60), so 60 would be a class present all hour.", "",
          "| hour IST | audio h | " + " | ".join(cols) + " |", "|---|---|" + "---|" * len(cols)]
    for h in hrs:
        sel = ist_h == h
        hrs_seen = cov[h] / 60.0
        L.append("| %02d | %.1f | " % (h, hrs_seen) +
                 " | ".join("%.1f" % ((per_cls[c][0] & sel).sum() * GRID / 60 / max(hrs_seen, 1e-9)) for c in cols) + " |")
    L.append("")

    # per day: audio minutes per IST day from the pieces (R6: a day without audio says so instead of printing zeros)
    dcov = {}
    for m in metas:
        t, d = _ep(m["t0"]), m["dur_s"]
        while d > 0:
            h = dt.datetime.fromtimestamp(t, IST)
            nxt = (h.replace(hour=0, minute=0, second=0, microsecond=0) + dt.timedelta(days=1)).timestamp()
            seg = min(d, nxt - t)
            dcov[h.date()] = dcov.get(h.date(), 0.0) + seg / 60
            t += seg; d -= seg
    for e in tests:
        k_ = dt.datetime.fromtimestamp(_ep(e["start_utc"]), IST).date()
        dcov[k_] = dcov.get(k_, 0.0) - (_ep(e["end_utc"]) - _ep(e["start_utc"])) / 60
    L += ["## Class minutes per day (IST)", "", "| day | audio min | " + " | ".join(cols) + " |", "|---|---|" + "---|" * len(cols)]
    dayidx = ((ts + 5.5 * 3600) // 86400).astype(np.int64)
    d0, d1 = min(dcov), max(dcov)
    for k in range((d1 - d0).days + 1):
        day_ = d0 + dt.timedelta(days=k)
        if dcov.get(day_, 0.0) < 1.0:
            L.append("| %s | 0 | no audio |" % day_)
            continue
        sel = dayidx == int(dt.datetime(day_.year, day_.month, day_.day, tzinfo=dt.timezone.utc).timestamp() // 86400)
        L.append("| %s | %.0f | " % (day_, dcov[day_]) + " | ".join("%.1f" % ((per_cls[c][0] & sel).sum() * GRID / 60) for c in cols) + " |")
    L.append("")

    # floor and steps
    vf = [e for e in events if e["class"] == "floor"]
    st = [e for e in events if e["class"] in ("floor_step", "ventilation_onoff")]
    fl_ = [e for e in events if e["class"] == "floor_flap"]
    if vf:
        lv = np.array([e["level_dbfs"] for e in vf])
        on = [e for e in st if e["class"] == "ventilation_onoff"]
        L += ["## Floor and steps", "", "`floor` is the piece floor (it exists in every piece by construction: its level is information, its presence is not a ventilation claim). "
              "Level percentiles over %d segments (dBFS): p5 %.1f, p25 %.1f, p50 %.1f, p75 %.1f, p95 %.1f." % (len(vf), *np.percentile(lv, [5, 25, 50, 75, 95])), "",
              "%d floor_flap groups (>= 4 small steps within 10 min, counted once). %d floor steps >= 6 dB (tone-dominated steps refused): %d broadband `ventilation_onoff`, %d other; %d down, %d up; median |step| %.1f dB." % (
                  len(fl_), len(st), len(on), len(st) - len(on), sum(1 for e in st if e.get("delta_db", 0) < 0), sum(1 for e in st if e.get("delta_db", 0) > 0),
                  np.median([abs(e.get("delta_db", 0)) for e in st]) if st else 0), ""]
        big = sorted(st, key=lambda e: -abs(e.get("delta_db", 0)))[:12]
        if big:
            L += ["Largest steps (UTC): " + "; ".join("%s %+.0f dB (%s)" % (e["start_utc"][:19], e["delta_db"], "onoff" if e["class"] == "ventilation_onoff" else "other") for e in big), ""]

    # unknown clusters
    unk = [e for e in events if e["class"] == "unknown"]
    if unk:
        L += ["## Unknown clusters (by band shape)", "", "| cluster | events | min | median lvl | shape dB (mean removed) |", "|---|---|---|---|---|"]
        for c in sorted({e.get("cluster", "?") for e in unk}):
            ev = [e for e in unk if e.get("cluster") == c]
            mins = sum((_ep(e["end_utc"]) - _ep(e["start_utc"])) for e in ev) / 60
            sh = np.median([np.array(e["band_db"]) - np.mean(e["band_db"]) for e in ev], axis=0)
            L.append("| %s | %d | %.1f | %.1f | %s |" % (c, len(ev), mins, np.median([e["level_dbfs"] for e in ev]), " ".join("%+.0f" % v for v in sh)))
        L.append("")

    # monitor pitch
    bp = [e["f0_hz"] for e in events if e["class"] == "monitor_beep" and "f0_hz" in e]
    if bp:
        L += ["## Monitor beeps", "", "%d beeps; pitch percentiles Hz p5 %.0f / p50 %.0f / p95 %.0f." % (len(bp), *np.percentile(bp, [5, 50, 95])), ""]
        near1k = sum(1 for f in bp if 970 <= f <= 1030)
        if near1k >= 0.2 * len(bp):
            L += ["**Caveat (S3): %d of %d beeps (%.0f %%) sit at 1000 +-30 Hz, mostly in night bursts. Those bursts are unvalidated: they do not look like a pulse-ox monitor (on/off depth p50 8.5 dB, irregular interval) and nobody has listened. The pitch percentiles above are dominated by them.**" % (near1k, len(bp), 100.0 * near1k / len(bp)), ""]
    L += ["## Limits", "",
          "- Detectors are heuristic and unlabelled on real audio: classes are candidates, not ground truth; confidence is a score, not a probability.",
          "- Suction longer than ~30 s is absorbed into the ventilation floor (floor = rolling p20 of block p10 over ~30 s).",
          "- Music is a low-confidence rule (changing sets of stable peaks); expect misses and false hits.",
          "- Steps are refused where the louder side is a tone. Cross-piece steps are only found between contiguous pieces; clatter/impact hits inside speech are plosive-prone.", ""]
    return "\n".join(L)


if __name__ == "__main__":
    import json, os, sys
    out, mic = sys.argv[1], sys.argv[2]
    ev = [json.loads(l) for l in open(os.path.join(out, "events-%s.final.jsonl" % mic))]
    me = [json.loads(l) for l in open(os.path.join(out, "pieces-%s.jsonl" % mic))]
    mp = os.path.join(out, "measure-%s.json" % mic)
    print(summarize(ev, me, mic, json.load(open(mp)) if os.path.exists(mp) else None))
