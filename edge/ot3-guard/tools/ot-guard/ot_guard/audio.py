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
    "recover_streak": 3, "recover_db": 4.0, "repeat_s": 3600, "after_s": 30, "pending_s": 300, "error_streak": 10,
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


# ---------------------------------------------------------------- alarm logic (pure)

def new_mic_state():
    return {"missing": 0, "stale": 0, "last_size": None, "base": None, "base_floor": [], "base_ratio": [],
            "base_ref": [], "ref_base": None, "level": 0, "ok": 0, "pending_impact": None,
            "active": [], "last_alert": {}, "error": 0}


def _emit(st, out, kind, now, nums, cfg, force=False):
    la = st["last_alert"]
    if not force and kind in la and now - la[kind] < cfg["repeat_s"]:
        return
    la[kind] = now
    if kind != "recovered" and kind not in st["active"]:
        st["active"].append(kind)
    out.append((kind, nums))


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
    if st["base"] is None:  # building baseline: numbers only, no level alarms yet
        st["base_floor"].append(m["floor_db"])
        st["base_ratio"].append(m["ratio_db"])
        if ref is not None:
            st["base_ref"].append(ref)
        if len(st["base_floor"]) >= c["baseline_n"]:
            st["base"] = {"floor_db": statistics.median(st["base_floor"]),
                          "ratio_db": statistics.median(st["base_ratio"])}
            if len(st["base_ref"]) >= c["ref_base_min"]:
                st["ref_base"] = statistics.median(st["base_ref"])
            st["base_floor"], st["base_ratio"], st["base_ref"] = [], [], []
        return out
    b = st["base"]
    dfloor = m["floor_db"] - b["floor_db"]
    dratio = m["ratio_db"] - b["ratio_db"]
    nums = {"floor_db": m["floor_db"], "base_floor_db": b["floor_db"], "ratio_db": m["ratio_db"],
            "base_ratio_db": b["ratio_db"], "peak_db": m["peak_db"]}
    if ref is not None:
        nums["ref_floor_db"] = ref
    # IMPACT: judged over >= after_s of tail AFTER the impact, carried across cycles; floor = 10th percentile.
    wdb, end_ts = m.get("windows_db"), m.get("end_ts", now)
    pend = st["pending_impact"]
    if not isinstance(pend, dict):  # older state format
        pend = st["pending_impact"] = None
    if pend is not None and now - pend["ts"] > c["pending_s"]:
        pend = st["pending_impact"] = None
    if m.get("impact_ts") is not None and (pend is None or m["impact_ts"] > pend["ts"] + 0.5):
        pend = st["pending_impact"] = {"ts": m["impact_ts"], "until": m["impact_ts"], "post": []}
    if pend is not None and wdb:
        n = len(wdb)
        for j, d in enumerate(wdb):
            tj = end_ts - (n - j) * 0.25
            if tj > pend["until"] + 0.125:
                pend["post"].append(d)
                pend["until"] = tj
        if len(pend["post"]) >= c["after_s"] * 4:
            fl = float(np.percentile(pend["post"], 10))
            st["pending_impact"] = None
            if abs(fl - b["floor_db"]) >= c["shift_db"]:
                _emit(st, out, "mic_fall", now, {**nums, "floor_db": fl}, c)
    # LEVEL SHIFT, sustained, and the reference mic did not move
    ref_ok = ref is None or st["ref_base"] is None or abs(ref - st["ref_base"]) < c["ref_db"]
    cond = abs(dfloor) >= c["shift_db"] and abs(dratio) >= c["ratio_db"] and ref_ok
    st["level"] = st["level"] + 1 if cond else 0
    if st["level"] >= c["level_streak"]:
        _emit(st, out, "mic_changed", now, nums, c)
    st["ok"] = st["ok"] + 1 if abs(dfloor) < c["recover_db"] else 0
    if st["active"] and st["ok"] >= c["recover_streak"]:
        _emit(st, out, "recovered", now, {"count": st["ok"]}, c, force=True)
        st["active"], st["last_alert"] = [], {}
    return out
