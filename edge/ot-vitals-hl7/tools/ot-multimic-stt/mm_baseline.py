"""Part C: the old (Sep) single-side-TONOR OT3 baseline. Gate summary per day, v3 track join, 3-busiest-day selection, v4 cross-check.
Stdlib only except cut_baseline (numpy, via mm_cut)."""
import collections
import datetime as dt
import glob
import json
import os

import mm_plan as P

BASE = os.path.expanduser(os.environ.get("MM_BASELINE", P.H + "/eta-data/ot3-6mic/baseline-sep"))
REB = os.path.expanduser(os.environ.get("MM_REB", P.H + "/eta-data/reb"))
ROOM = "room_jwyrr4dc"
SEP_DAYS = ("2026-09-19", "2026-10-05")  # IST dates, inclusive; 2026-10-12 (1 chunk) ignored


def gate_rows(gate_dir=None):
    """latest decision per chunk from <gate_dir>/gate-decisions.jsonl plus shard-*/ (rescue supersedes skip)."""
    g = gate_dir or os.path.join(BASE, "gate")
    latest = {}
    for p in [os.path.join(g, "gate-decisions.jsonl")] + sorted(glob.glob(os.path.join(g, "shard-*", "gate-decisions.jsonl"))):
        for r in P.read_jsonl(p):
            if r.get("room_id") != ROOM:
                continue
            c = r["chunk_id"]
            if c not in latest or latest[c].get("decision") == "skip":
                latest[c] = r
    return latest


def in_sep(day):
    return SEP_DAYS[0] <= day <= SEP_DAYS[1]


def per_day(latest):
    """{ist_day: {chunks, recorded_s, speech_s, rescue_speech_s, empty...}}. speech_s = the main-threshold (0.5) Silero speech seconds;
    rescue_speech_s = what the 0.2 second look found in chunks the main gate skipped (reported separately, not in speech_s)."""
    days = collections.defaultdict(lambda: {"chunks": 0, "recorded_s": 0.0, "speech_s": 0.0, "rescue_extra_s": 0.0, "gate_errors": 0})
    for r in latest.values():
        d = P.ist_day(P.parse_utc(r["started_at"]))
        if not in_sep(d):
            continue
        x = days[d]
        x["chunks"] += 1
        x["recorded_s"] += float(r.get("raw_s") or 0)
        if r.get("error"):
            x["gate_errors"] += 1
        if r.get("decision") == "send_rescue":
            x["rescue_extra_s"] += sum(e - s for s, e in r.get("segments") or [])
        else:
            x["speech_s"] += float(r.get("speech_s") or 0)
    for x in days.values():
        x["speech_min"] = round(x["speech_s"] / 60, 2)
        x["recorded_min"] = round(x["recorded_s"] / 60, 1)
        x["speech_share"] = round(x["speech_s"] / x["recorded_s"], 4) if x["recorded_s"] else 0.0
    return dict(sorted(days.items()))


def v3_windows(reb=None):
    """[{window, day, t0, t1, words, n_seg, status, track}] one per 900 s window that has a sarvam-saaras-v3 track (epoch seconds)."""
    out = []
    for man in sorted(glob.glob(os.path.join(reb or REB, "*", ROOM, "*", "manifest.json"))):
        wd = os.path.dirname(man)
        tr = glob.glob(os.path.join(wd, "tracks", "stt.sarvam-saaras-v3*.json"))
        if not tr:
            continue
        try:
            m = json.load(open(man))
        except (OSError, ValueError):
            continue
        for t in tr:
            try:
                d = json.load(open(t))
            except (OSError, ValueError):
                continue
            segs = d.get("segments") or []
            out.append({"window": m.get("window_id"), "ist_date": m.get("ist_date"), "t0": m["t0_ms"] / 1000.0, "t1": m["t1_ms"] / 1000.0,
                        "status": d.get("status"), "n_seg": len(segs), "track": t,
                        "words": sum(len((s.get("text") or "").split()) for s in segs),
                        "segs": [(s["t0_ms"] / 1000.0, s["t1_ms"] / 1000.0, s.get("text") or "") for s in segs if s.get("t0_ms") is not None]})
    return out


def v3_join(latest, windows):
    """Join v3 windows to the gate output by time: a gated chunk belongs to a window when its 300 s interval lies inside [t0, t1]
    (+-1 s). -> (per_day_rows, unmatched_windows). speech seconds are the SAME window's gated speech, never the recorded minutes."""
    chunks = [(P.parse_utc(r["started_at"]).timestamp(), r) for r in latest.values()]
    rows = collections.defaultdict(lambda: {"windows": 0, "words": 0, "speech_s": 0.0, "recorded_s": 0.0, "empty_windows": 0,
                                           "matched_windows": 0})
    unmatched = []
    for w in windows:
        inside = [r for t, r in chunks if t >= w["t0"] - 1 and t + float(r.get("raw_s") or 300) <= w["t1"] + 1]
        day = P.ist_day(dt.datetime.fromtimestamp(w["t0"], dt.timezone.utc))
        x = rows[day]
        x["windows"] += 1
        if not inside:
            unmatched.append(w["window"])
            continue
        x["matched_windows"] += 1
        x["words"] += w["words"]
        x["speech_s"] += sum(float(r.get("speech_s") or 0) for r in inside if r.get("decision") != "send_rescue")
        x["recorded_s"] += sum(float(r.get("raw_s") or 0) for r in inside)
        x["empty_windows"] += 1 if w["words"] == 0 else 0
    for x in rows.values():
        x["words_per_speech_min"] = round(x["words"] / (x["speech_s"] / 60), 1) if x["speech_s"] > 0 else None
    return dict(sorted(rows.items())), unmatched


def gate_intervals(dec, chunk_epoch=None):
    """absolute (epoch) UNPADDED gate speech intervals of one decision."""
    t = P.parse_utc(dec["started_at"]).timestamp() if chunk_epoch is None else chunk_epoch
    return [(t + float(a), t + float(b)) for a, b in dec.get("segments") or [] if float(b) > float(a)]


def speech_intervals(blk, segments):
    """unpadded speech intervals (epoch) of a block: gate segments intersected with the block parts (whole parts when no segments)."""
    out = []
    for bs, be, cs in blk["offsets"]:
        lo, hi = cs, cs + (be - bs)
        if not segments:
            out.append((blk["chunk_epoch"] + lo, blk["chunk_epoch"] + hi))
            continue
        for a, b in segments:
            x, y = max(lo, float(a)), min(hi, float(b))
            if y > x:
                out.append((blk["chunk_epoch"] + x, blk["chunk_epoch"] + y))
    return sorted(out)


def v3_word_count_in(windows, intervals):
    n = 0
    for w in windows:
        for a, b, txt in w["segs"]:
            if txt and any(p0 <= (a + b) / 2 <= p1 for p0, p1 in intervals):
                n += len(txt.split())
    return n


def v3_in_gate(latest, windows):
    """v3 words whose segment midpoint lies inside a gate (Silero) speech segment, per IST day, matched windows only:
    -> {day: {words, speech_s (UNPADDED), windows, empty_windows}}. Like-for-like with v4 (v4 only ever saw the gated blocks)."""
    out = collections.defaultdict(lambda: {"words": 0, "speech_s": 0.0, "windows": 0, "empty_windows": 0})
    for w in windows:
        iv, n_chunks = [], 0
        for r in latest.values():
            t = P.parse_utc(r["started_at"]).timestamp()
            if t >= w["t0"] - 1 and t + float(r.get("raw_s") or 300) <= w["t1"] + 1:
                n_chunks += 1
                if r.get("decision") == "send_segments":
                    iv += gate_intervals(r, t)
        if not n_chunks:
            continue
        day = P.ist_day(dt.datetime.fromtimestamp(w["t0"], dt.timezone.utc))
        x = out[day]
        words = v3_word_count_in([w], iv)
        x["words"] += words
        x["speech_s"] += sum(b - a for a, b in iv)
        x["windows"] += 1
        x["empty_windows"] += 1 if words == 0 else 0
    return dict(out)


def pick_days(per_day_rows, n=3):
    return [d for d, _ in sorted(per_day_rows.items(), key=lambda kv: -kv[1]["speech_s"])[:n]]


def select_day_blocks(blocks, target_s=1200.0):
    """Up to target_s of speech from a day's blocks, spread across the day: every k-th block (time ordered, k = ceil(total / target)),
    starting at the middle of the first stride, then stopping before target_s would be exceeded. Deterministic."""
    blocks = sorted(blocks, key=lambda b: (b["chunk_epoch"], b["block_idx"]))
    tot = sum(b["block_s"] for b in blocks)
    if tot <= target_s:
        return blocks
    k = max(1, int(-(-tot // target_s)))
    out, acc = [], 0.0
    for b in blocks[k // 2::k]:
        if acc + b["block_s"] > target_s + 1e-9:
            continue
        out.append(b)
        acc += b["block_s"]
    return out


# ---- numpy side: cutting the old single mic ("side") ------------------------------------------------------------------
def cut_baseline(blocks, root):
    """Cut each block of the old tape into <root>/<seg_id>/side.flac + side.cut.json (same layout and parts logic as Part A; no alignment
    needed, there is one mic). Idempotent; -> count cut."""
    import mm_audio as A
    import mm_cut
    cache, n = {}, 0
    for b in sorted(blocks, key=lambda x: (x["chunk_epoch"], x["block_idx"])):
        sd = os.path.join(root, b["seg_id"])
        if os.path.exists(os.path.join(sd, "side.cut.json")):
            continue
        if cache.get("path") != b["path"]:
            cache["path"], cache["x"] = b["path"], A.decode(b["path"])
        audio, side = mm_cut.cut_mic(A.ROOF, cache["x"], b, None, None)
        side.update(mic="side", day_ist=b["day_ist"], chunk_started_at=b["started_at"], note="old Sep single side TONOR (ORB3), no alignment")
        os.makedirs(sd, mode=0o700, exist_ok=True)
        A.write_flac(os.path.join(sd, "side.flac"), audio)
        side["audio"] = "side.flac"
        mm_cut.write_json(os.path.join(sd, "side.cut.json"), side)
        n += 1
    return n


def v3_words_in(windows, t0, t1):
    """text of v3 segments whose midpoint lies in [t0, t1]."""
    out = []
    for w in windows:
        if w["t1"] < t0 or w["t0"] > t1:
            continue
        for a, b, txt in w["segs"]:
            if t0 <= (a + b) / 2 <= t1 and txt:
                out.append(txt)
    return " ".join(out)
