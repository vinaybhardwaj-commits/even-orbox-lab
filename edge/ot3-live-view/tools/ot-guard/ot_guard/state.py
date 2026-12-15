"""Alarm persistence logic. Pure: dicts in, dicts out, no clock, no IO."""
from __future__ import annotations

import statistics

DEFAULTS = {
    "moved_streak": 3, "moved_window": 6, "lost_streak": 15, "drift_window": 30, "drift_median": 6.0,
    "missing_streak": 2, "busy_streak": 10, "recover_streak": 3, "repeat_s": 3600,
    "error_streak": 10, "dark_lit_streak": 5, "dark_single": 720,  # 720 samples = 12 h at 60 s
    "dark_luma": 25.0, "nobaseline_streak": 10, "stalled_streak": 10,
}


def new_cam_state():
    return {"moved": 0, "lost": 0, "missing": 0, "busy": 0, "ok": 0, "shifts": [], "active": [], "last_alert": {},
            "recent": [], "dark": 0, "dark_lit": 0, "dark_slow": 0, "last_ok": False, "error": 0, "nobase": 0, "stalled": 0}


def _emit(st, out, kind, now, numbers, cfg, force=False):
    la = st["last_alert"]
    if not force and kind in la and now - la[kind] < cfg["repeat_s"]:
        return
    la[kind] = now
    if kind != "recovered" and kind not in st["active"]:
        st["active"].append(kind)
    out.append((kind, numbers))


def _recovery(st, out, now, cfg, ok_now):
    if st["active"] and ok_now >= cfg["recover_streak"]:
        _emit(st, out, "recovered", now, {"count": ok_now}, cfg, force=True)
        st["active"], st["last_alert"], st["shifts"] = [], {}, []


def note_error(st, failed, now, cfg=None, key="error", kind="error", streak="error_streak"):
    """Per-role fault isolation: an exception while checking a role counts here. -> [(kind, numbers)]."""
    cfg = {**DEFAULTS, **(cfg or {})}
    st.setdefault(key, 0)
    st.setdefault("active", [])
    st.setdefault("last_alert", {})
    out = []
    if not failed:
        st[key] = 0
        return out
    st[key] += 1
    if st[key] >= cfg[streak]:
        _emit(st, out, kind, now, {"count": st[key]}, cfg)
    return out


def update_camera(st, sample, m, now, cfg=None, others_lit=None):
    """sample: OK MOVED LOST DRIFT PARTIAL DARK BUSY STALLED MISSING ERROR. m: metrics dict.
    others_lit: None on a single-camera host, else True when every OTHER camera on the host is lit.
    Returns [(kind, numbers)]."""
    cfg = {**DEFAULTS, **(cfg or {})}
    for k, v in new_cam_state().items():  # states persisted by older versions
        st.setdefault(k, v)
    if sample == "ERROR":
        st["nobase"] = 0
        return note_error(st, True, now, cfg)
    st["error"] = 0
    if sample == "NOBASELINE":  # no reference file: unwatched, so say so after 10 in a row
        return note_error(st, True, now, cfg, "nobase", "nobaseline", "nobaseline_streak")
    st["nobase"] = 0
    out = []
    if sample == "DARK":
        # Streaks of the visual states are untouched. Only the dark streak moves.
        st["dark"] += 1
        nums = {k: m[k] for k in ("luma",) if m.get(k) is not None}
        if others_lit is None:  # single camera: cannot tell lights-off from lens-covered, so wait 12 h, once per streak
            if st["dark"] == cfg["dark_single"]:
                _emit(st, out, "dark_long", now, {**nums, "count": st["dark"]}, cfg, force=True)
        elif others_lit:  # the others still see the room
            # lens on the floor (luma < dark_luma, absolute) right after a lit OK view: 5 samples
            if m.get("luma", 255.0) < cfg["dark_luma"] and st["last_ok"]:
                st["dark_lit"] += 1
                if st["dark_lit"] >= cfg["dark_lit_streak"]:
                    _emit(st, out, "dark", now, {**nums, "count": st["dark_lit"]}, cfg)
            else:
                st["dark_lit"] = 0
            # any other dark view (dim gown shadow, or last view was blocked): like a blocked view, 15 samples
            st["dark_slow"] += 1
            if st["dark_slow"] >= cfg["lost_streak"] and "dark" not in st["active"]:
                _emit(st, out, "dark_lost", now, {**nums, "count": st["dark_slow"]}, cfg)
        else:  # all cameras dark together = room lights
            st["dark_lit"] = st["dark_slow"] = 0
        return out
    st["dark"] = st["dark_lit"] = st["dark_slow"] = 0
    if sample == "MISSING":
        st["stalled"] = 0
        st["missing"] += 1
        st["ok"] = 0
        if st["missing"] >= cfg["missing_streak"]:
            _emit(st, out, "disconnected", now, {"count": st["missing"]}, cfg)
        return out
    st["missing"] = 0
    if sample == "STALLED":  # shared camera feed stale: neutral like BUSY; 10 in a row = one "feed stalled" alert
        st["busy"] = 0
        st["stalled"] += 1
        if st["stalled"] >= cfg["stalled_streak"]:
            _emit(st, out, "feed_stalled", now, {"count": st["stalled"]}, cfg)
        return out
    st["stalled"] = 0
    if sample == "BUSY":
        st["busy"] += 1
        if st["busy"] >= cfg["busy_streak"]:
            _emit(st, out, "unavailable", now, {"count": st["busy"]}, cfg)
        return out
    st["busy"] = 0
    st["last_ok"] = sample == "OK"
    nums = {k: m[k] for k in ("matched", "shift_px", "rot_deg", "scale", "luma", "inliers")
            if m.get(k) is not None}
    if sample in ("MOVED", "LOST", "PARTIAL"):
        # MOVED needs >= 3 MOVED among the last 6 non-OK samples; LOST/PARTIAL in between do not reset it.
        st["recent"] = (st["recent"] + [sample])[-cfg["moved_window"]:]
        st["ok"] = 0
        st["moved"] = st["recent"].count("MOVED")
        st["lost"] = st["lost"] + 1 if sample == "LOST" else 0
        if sample == "MOVED" and st["moved"] >= cfg["moved_streak"]:
            _emit(st, out, "moved", now, nums, cfg)
        if st["lost"] >= cfg["lost_streak"]:
            _emit(st, out, "lost", now, nums, cfg)
    else:  # OK, DRIFT
        st["recent"], st["moved"], st["lost"] = [], 0, 0
        st["ok"] = st["ok"] + 1 if sample == "OK" else 0
        if m.get("shift_px") is not None:
            st["shifts"] = (st["shifts"] + [m["shift_px"]])[-cfg["drift_window"]:]
        if len(st["shifts"]) >= cfg["drift_window"]:
            med = statistics.median(st["shifts"])
            if med >= cfg["drift_median"]:
                _emit(st, out, "drift", now, {**nums, "shift_px": med}, cfg)
    _recovery(st, out, now, cfg, st["ok"])
    return out
