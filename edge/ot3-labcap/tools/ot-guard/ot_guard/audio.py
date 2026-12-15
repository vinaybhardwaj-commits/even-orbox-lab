"""Roof-mic watchdog. Audio is read into memory, reduced to numbers, and dropped. Nothing is written."""
from __future__ import annotations

import os
import statistics
import subprocess

import numpy as np

RATE, BPS = 16000, 32000
WIN = RATE // 4  # 0.25 s

DEFAULTS = {
    "tail_s": 60, "min_tail_s": 10, "impact_db": -1.0, "shift_db": 8.0, "ratio_db": 6.0, "ref_db": 3.0,
    "level_streak": 10, "baseline_n": 30, "ref_base_min": 10, "missing_streak": 2, "stale_streak": 3,
    "recover_streak": 3, "recover_db": 4.0, "repeat_s": 3600, "vent_split_db": -35.0, "pre_s": 60, "pre_min_s": 20,
    "ref_wait_s": 280, "after_s": 30, "pending_s": 300, "error_streak": 10,
}


def analyze(samples, end_ts, cfg=None):
    """samples: int16 array (mono 16 kHz) ending at end_ts. -> metrics dict or None if too short."""
    c = {**DEFAULTS, **(cfg or {})}
    n = len(samples) // WIN
    if n < 4:
        return None
    x = samples[len(samples) - n * WIN:].astype(np.float32).reshape(n, WIN) / 32768.0
    rms = np.sqrt((x * x).mean(axis=1))
    db = 20 * np.log10(np.maximum(rms, 1e-6))
    pk = 20 * np.log10(np.maximum(np.abs(x).max(axis=1), 1e-6))
    spec = (np.abs(np.fft.rfft(x * np.hanning(WIN), axis=1)) ** 2).mean(axis=0)
    f = np.fft.rfftfreq(WIN, 1 / RATE)
    low, high = spec[f < 300].sum(), spec[(f >= 300) & (f <= 4000)].sum()
    out = {"floor_db": float(np.percentile(db, 10)), "p90_db": float(np.percentile(db, 90)),
           "peak_db": float(pk.max()), "ratio_db": float(10 * np.log10(max(low, 1e-12) / max(high, 1e-12))),
           "windows": int(n), "end_ts": end_ts, "impact_ts": None,
           "windows_db": [round(float(v), 2) for v in db]}
    hits = np.nonzero(pk >= c["impact_db"])[0]
    if len(hits):
        j = int(hits[-1])
        out["impact_ts"] = end_ts - (n - j) * 0.25
    return out


def floor_of(samples):
    m = analyze(samples, 0, {"impact_db": 99})
    return None if m is None else m["floor_db"]


def tape_size(path, sudo=True):
    try:
        return os.stat(path).st_size
    except PermissionError:
        pass
    except OSError:
        return None
    if not sudo:
        return None
    try:
        r = subprocess.run(["sudo", "-n", "stat", "-c", "%s", path], capture_output=True, timeout=10)
        return int(r.stdout) if r.returncode == 0 else None
    except (OSError, ValueError, subprocess.SubprocessError):
        return None


def read_tail(path, seconds=60, sudo=True):
    """Last `seconds` of the tape as int16, in memory (read-only). None if unreadable."""
    size = tape_size(path, sudo)
    if size is None:
        return None
    start = max(0, size - int(seconds * BPS))
    start += start % 2
    try:
        with open(path, "rb") as f:
            f.seek(start)
            raw = f.read(size - start)
    except PermissionError:
        if not sudo:
            return None
        try:
            r = subprocess.run(["sudo", "-n", "tail", "-c", str(size - start), path], capture_output=True, timeout=20)
        except (OSError, subprocess.SubprocessError):
            return None
        if r.returncode != 0:
            return None
        raw = r.stdout
    except OSError:
        return None
    return np.frombuffer(raw[:len(raw) // 2 * 2], dtype="<i2")


def usb_audio_present(port, sysroot="/sys/bus/usb/devices"):
    """True when USB port `port` has an interface (port:1.x) that exposes a sound card."""
    try:
        return any(n.startswith(port + ":") and os.path.isdir(os.path.join(sysroot, n, "sound"))
                   for n in os.listdir(sysroot))
    except OSError:
        return False


def record_ref(card, seconds=5, runner=subprocess.run):
    """5 s from the reference mic into memory. None if busy / absent."""
    try:
        r = runner(["arecord", "-q", "-D", f"plughw:CARD={card}", "-f", "S16_LE", "-r", str(RATE), "-c", "1",
                    "-d", str(seconds), "-t", "raw"], capture_output=True, timeout=seconds + 10)
    except (OSError, subprocess.SubprocessError):
        return None
    if r.returncode != 0 or len(r.stdout) < RATE * 2:
        return None
    return np.frombuffer(r.stdout[:len(r.stdout) // 2 * 2], dtype="<i2")


def decode_flac(path, runner=subprocess.run):
    """Decode a closed labcap segment to int16 in memory (flac, else sox). None on failure."""
    for cmd in (["flac", "-d", "-s", "-c", "--force-raw-format", "--endian=little", "--sign=signed", path],
                ["sox", path, "-t", "raw", "-e", "signed-integer", "-b", "16", "-c", "1", "-r", str(RATE), "-"]):
        try:
            r = runner(cmd, capture_output=True, timeout=30)
        except (OSError, subprocess.SubprocessError):
            continue
        if r.returncode == 0 and len(r.stdout) >= 2:
            return np.frombuffer(r.stdout[:len(r.stdout) // 2 * 2], dtype="<i2")
    return None


def newest_labcap_segment(root, now, max_age_s=180):
    """Path of the newest CLOSED labcap segment (flac with its .json sidecar) whose sidecar is <= max_age_s old, else None."""
    try:
        days = sorted((d for d in os.listdir(root) if os.path.isdir(os.path.join(root, d))), reverse=True)
    except OSError:
        return None
    for d in days[:2]:
        dp = os.path.join(root, d)
        try:
            names = sorted((n for n in os.listdir(dp) if n.endswith(".json")), reverse=True)
        except OSError:
            continue
        for n in names:
            side, flac = os.path.join(dp, n), os.path.join(dp, n[:-5] + ".flac")
            try:
                age = now - os.stat(side).st_mtime
            except OSError:
                continue
            if age > max_age_s:
                return None  # names sort chronologically: nothing newer than this exists
            if os.path.exists(flac):
                return flac
    return None


def read_labcap_ref_ts(source, now, max_age_s=180, runner=subprocess.run):
    """ref_source "labcap:<role dir>": (samples, start_ts, end_ts) of the newest closed segment, or None -> live fallback."""
    if not source.startswith("labcap:"):
        return None
    path = newest_labcap_segment(source[len("labcap:"):], now, max_age_s)
    x = None if path is None else decode_flac(path, runner)
    if x is None:
        return None
    start = None
    try:
        import calendar
        import time as _t
        start = float(calendar.timegm(_t.strptime(os.path.basename(path)[:-5], "%Y%m%dT%H%M%SZ")))
    except ValueError:
        pass
    if start is None:
        start = now - len(x) / RATE
    return x, start, start + len(x) / RATE


def read_labcap_ref(source, now, max_age_s=180, runner=subprocess.run):
    """Samples only (see read_labcap_ref_ts)."""
    r = read_labcap_ref_ts(source, now, max_age_s, runner)
    return None if r is None else r[0]


# ---------------------------------------------------------------- alarm logic (pure)

def new_mic_state():
    return {"missing": 0, "stale": 0, "last_size": None, "base": None, "base_floor": [], "base_ratio": [],
            "base_ref": [], "ref_base": None, "level": 0, "ok": 0, "pending_impact": None,
            "active": [], "last_alert": {}, "error": 0,
            "off": new_baseline(), "regime": "on", "hist": [], "ref_hist": []}


def new_baseline():
    """Ventilation-off baseline container (the ventilation-on one lives at the top level of the mic state)."""
    return {"base": None, "base_floor": [], "base_ratio": [], "base_ref": [], "ref_base": None}


def _emit(st, out, kind, now, nums, cfg, force=False):
    la = st["last_alert"]
    if not force and kind in la and now - la[kind] < cfg["repeat_s"]:
        return
    la[kind] = now
    if kind != "recovered" and kind not in st["active"]:
        st["active"].append(kind)
    out.append((kind, nums))



def _impact_track(st, m, now, c, z, out, nums):
    """IMPACT: floor 10th percentile over >= after_s AFTER the impact vs the floor in the pre_s BEFORE it (not the baseline).
    Not a fall when the reference mic shows the same change (within ref_db): a room-wide change is never a roof-mic fall."""
    wdb, end_ts = m.get("windows_db"), m.get("end_ts", now)
    pend = st["pending_impact"]
    if not isinstance(pend, dict):  # older state format
        pend = st["pending_impact"] = None
    if pend is not None and now - pend["ts"] > c["pending_s"]:
        pend = st["pending_impact"] = None
    if m.get("impact_ts") is not None and (pend is None or m["impact_ts"] > pend["ts"] + 0.5):
        it = m["impact_ts"]
        pre = [d for t, d in st["hist"] if it - c["pre_s"] <= t < it - 1.0]
        pre_fl = float(np.percentile(pre, 10)) if len(pre) >= 4 * c["pre_min_s"] else None
        pend = st["pending_impact"] = {"ts": it, "until": it, "post": [], "pre": pre_fl}
    if pend is None or not wdb:
        return
    n = len(wdb)
    for j, d in enumerate(wdb):
        tj = end_ts - (n - j) * 0.25
        if tj > pend["until"] + 0.125:
            pend["post"].append(d)
            pend["until"] = tj
    if len(pend["post"]) < c["after_s"] * 4:
        return
    fl = float(np.percentile(pend["post"], 10))
    pre = pend.get("pre")
    if pre is None:  # not enough history before the impact: fall back to the regime baseline (none yet: cannot judge)
        if z["base"] is None:
            st["pending_impact"] = None
            return
        pre = z["base"]["floor_db"]
    dfl = fl - pre
    if abs(dfl) < c["shift_db"]:
        st["pending_impact"] = None
        return
    rh = st.get("ref_hist") or []
    if rh:
        post = [r for r in rh if r[0] >= pend["ts"] - 2.0]
        if not post and now - pend["ts"] < c["ref_wait_s"]:
            return  # the reference mic has not yet recorded the time after the impact: wait (pending_s bounds it)
        before = [r for r in rh if r[1] <= pend["ts"] + 0.5]
        rpre = before[-1][2] if before else z.get("ref_base")
        if post and rpre is not None and abs((post[-1][2] - rpre) - dfl) <= c["ref_db"]:
            st["pending_impact"] = None
            return  # same change on the reference mic: room-wide, not a fall
    st["pending_impact"] = None
    _emit(st, out, "mic_fall", now, {**nums, "floor_db": fl, "pre_floor_db": round(pre, 2)}, c)


def update_mic(st, obs, now, cfg=None):
    """obs: present(bool) size(int|None) metrics(dict|None) ref_floor(float|None). Returns [(kind, numbers)]."""
    c = {**DEFAULTS, **(cfg or {})}
    out = []
    if not obs.get("present", True):
        st["missing"] += 1
        st["ok"] = 0
        if st["missing"] >= c["missing_streak"]:
            _emit(st, out, "mic_disconnected", now, {"count": st["missing"]}, c)
        return out
    st["missing"] = 0
    size = obs.get("size")
    if size is None or (st["last_size"] is not None and size <= st["last_size"]):
        st["stale"] += 1
    else:
        st["stale"] = 0
    if size is not None:
        st["last_size"] = size
    if st["stale"] > 0:
        st["ok"] = 0
        if st["stale"] >= c["stale_streak"]:
            _emit(st, out, "mic_stopped", now, {"count": st["stale"]}, c)
        return out
    m = obs.get("metrics")
    if m is None:
        return out
    ref = obs.get("ref_floor")
    wdb, end_ts = m.get("windows_db"), m.get("end_ts", now)
    # rolling per-window history (for the floor in the 60 s BEFORE an impact) and reference-mic history
    hist = st.setdefault("hist", [])
    st.setdefault("ref_hist", [])
    if wdb:
        last = hist[-1][0] if hist else -1e18
        n = len(wdb)
        for j, d in enumerate(wdb):
            tj = end_ts - (n - j) * 0.25
            if tj > last + 0.125:
                hist.append([round(tj, 2), round(float(d), 2)])
        del hist[:max(0, len(hist) - 4 * (c["pre_s"] + 180))]
    if ref is not None:
        rs, re_ = obs.get("ref_start_ts", now - 5), obs.get("ref_end_ts", now)
        rh = st["ref_hist"]
        if not rh or rh[-1][0] != rs:
            rh.append([rs, re_, float(ref)])
        else:
            rh[-1] = [rs, re_, float(ref)]
        del rh[:max(0, len(rh) - 30)]
    # two baselines, ventilation on / off, picked by the reference-mic floor (no reference: keep the last regime)
    if ref is not None:
        st["regime"] = "off" if ref < c["vent_split_db"] else "on"
    z = st if st.get("regime", "on") == "on" else st.setdefault("off", new_baseline())
    if z["base"] is None:  # building this regime's baseline: numbers only, no level alarms yet
        z["base_floor"].append(m["floor_db"])
        z["base_ratio"].append(m["ratio_db"])
        if ref is not None:
            z["base_ref"].append(ref)
        if len(z["base_floor"]) >= c["baseline_n"]:
            z["base"] = {"floor_db": statistics.median(z["base_floor"]),
                         "ratio_db": statistics.median(z["base_ratio"])}
            if len(z["base_ref"]) >= c["ref_base_min"]:
                z["ref_base"] = statistics.median(z["base_ref"])
            z["base_floor"], z["base_ratio"], z["base_ref"] = [], [], []
        # IMPACT needs no baseline when the 60 s before it are known: judge it while the regime baseline builds
        _impact_track(st, m, now, c, z, out, {"floor_db": m["floor_db"], "peak_db": m["peak_db"],
                                              "regime": st.get("regime", "on")})
        return out
    b = z["base"]
    dfloor = m["floor_db"] - b["floor_db"]
    dratio = m["ratio_db"] - b["ratio_db"]
    nums = {"floor_db": m["floor_db"], "base_floor_db": b["floor_db"], "ratio_db": m["ratio_db"],
            "base_ratio_db": b["ratio_db"], "peak_db": m["peak_db"], "regime": st.get("regime", "on")}
    if ref is not None:
        nums["ref_floor_db"] = ref
    _impact_track(st, m, now, c, z, out, nums)
    # LEVEL SHIFT, sustained, and the reference mic did NOT show the same change (within ref_db)
    dref = None if ref is None or z["ref_base"] is None else ref - z["ref_base"]
    ref_ok = dref is None or abs(dref - dfloor) > c["ref_db"]
    cond = abs(dfloor) >= c["shift_db"] and abs(dratio) >= c["ratio_db"] and ref_ok
    st["level"] = st["level"] + 1 if cond else 0
    if st["level"] >= c["level_streak"]:
        _emit(st, out, "mic_changed", now, nums, c)
    st["ok"] = st["ok"] + 1 if abs(dfloor) < c["recover_db"] else 0
    if st["active"] and st["ok"] >= c["recover_streak"]:
        _emit(st, out, "recovered", now, {"count": st["ok"]}, c, force=True)
        st["active"], st["last_alert"] = [], {}
    return out
