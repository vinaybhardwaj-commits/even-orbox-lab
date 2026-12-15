"""Cut one OT3 speech block from all six mics, aligned to the roof, into <out>/<seg_id>/<mic>.flac (+ <mic>.cut.json sidecar). numpy venv.

Alignment: labcap file-name times are not exact, so every part of a block is located in each labcap mic by GCC-PHAT against the roof.
The search is always narrow (+-3 s around the last good lag + calibrated drift; pi-cond +-4 s around 1.5 s). A mic whose best part stays below Z_MIN is recorded as unaligned and not cut."""
import datetime as dt
import json
import os

import numpy as np

import mm_align
import mm_audio as A

SEARCH_S = 3.0
COND_SEARCH_S = 4.0     # pi-cond: file-name clock steps/drifts (observed lag 0..2.6 s, brief ~1.75 s), centred on COND_CENTER_S
COND_CENTER_S = 1.5
TRACK_MAX_AGE_S = {"pi-cond": 600.0}   # tracker fallback only if the last good lock is this recent (default: no limit)
Z_MIN = 6.0
Z_MIN_SHORT = 9.0       # refs under 2 s: a z of 6-7 happens by chance (seen 8 Nov on 1 s blocks)
SHORT_REF_S = 2.0
MIN_ALIGN_S = 0.5       # parts shorter than this borrow the block's anchor lag (or the tracker's prediction)
# Calibration 7 Nov (~/eta-data/ot3-cal/20261107-0716/cal-20261107.json): drift in ppm of each stream's clock.
DRIFT_PPM = {"roof": 2.9, "o3-mic2": 0.6, "o3-cam": -9.8, "pi-diag": -13.8, "pi-down": -16.1, "pi-cond": 2426.6}


def rel_drift(mic):
    """seconds of lag growth per second of roof time (other file-name clock vs roof)."""
    return (DRIFT_PPM.get(mic, 0.0) - DRIFT_PPM["roof"]) * 1e-6


class Tracker:
    """Per-mic running lag estimate, processed in time order."""

    def __init__(self, mic):
        self.mic, self.t, self.lag = mic, None, 0.0

    def predict(self, T):
        """(centre_s, search_s). A +-150 s wide search was tried on 8 Nov and gave false locks (z up to 130 at -206 s), so the search is
        always narrow: +-3 s around the last good lag (0 before the first lock); pi-cond is +-4 s around 1.5 s."""
        if self.mic == "pi-cond":
            return COND_CENTER_S, COND_SEARCH_S
        if self.t is None:
            return 0.0, SEARCH_S
        return self.lag + rel_drift(self.mic) * (T - self.t), SEARCH_S

    def usable(self, T):
        return self.t is not None and (T - self.t) <= TRACK_MAX_AGE_S.get(self.mic, float("inf"))

    def update(self, T, lag):
        self.t, self.lag = T, lag


def locate(ref, index, T, center, search):
    """lag (s, other = roof + lag), z, coverage, files used. T = roof epoch of ref start."""
    pre = search
    a = T + center - pre
    b = T + center + len(ref) / A.SR + pre
    x, cov = A.load_window(index, a, b)
    lag, z = mm_align.find_lag(ref, x, search)
    return (None if lag is None else lag + center), z, cov


def sources(index, a, b):
    return [os.path.relpath(p, os.path.dirname(os.path.dirname(os.path.dirname(p)))) for t, d, p in index if t < b and t + d > a]


def cut_mic(mic, roof, blk, index, tracker):
    """-> (audio float32 or None, sidecar dict). roof = decoded roof chunk samples."""
    T0 = blk["chunk_epoch"]
    parts = blk["offsets"]
    side = {"mic": mic, "seg_id": blk["seg_id"], "chunk_id": blk["chunk_id"], "block_s": blk["block_s"], "offsets": parts,
            "parts": []}
    if mic == A.ROOF:
        outs = []
        for bs, be, cs in parts:
            x = roof[int(round(cs * A.SR)): int(round((cs + be - bs) * A.SR))]
            want = int(round((be - bs) * A.SR))
            outs.append(np.concatenate([x, np.zeros(want - len(x), np.float32)]) if len(x) < want else x)
            side["parts"].append({"roof_start_utc": iso(T0 + cs), "lag_s": 0.0, "z": None, "src": "roof_tape"})
        side.update(status="ok", lag_s=0.0, z=None)
        audio = np.concatenate(outs)
        side["snr_db"] = round(A.snr_db(audio), 2)
        return audio, side
    # anchor: longest part of the block
    order = sorted(range(len(parts)), key=lambda i: -(parts[i][1] - parts[i][0]))
    est = {}
    for i in order:
        bs, be, cs = parts[i]
        if be - bs < MIN_ALIGN_S:
            continue
        ref = roof[int(round(cs * A.SR)): int(round((cs + be - bs) * A.SR))]
        T = T0 + cs
        c, s = tracker.predict(T)
        lag, z, cov = locate(ref, index, T, c, s)
        est[i] = (lag, z, cov, Z_MIN if (be - bs) >= SHORT_REF_S else Z_MIN_SHORT)
    good = {i: v[:3] for i, v in est.items() if v[0] is not None and v[1] >= v[3]}
    tracked = False
    if not good and tracker.usable(T0 + parts[0][2]):
        # nothing long/clear enough to lock on (typical for 1-2 s roof-empty blocks): use the tracker's drift-corrected lag
        tracked = True
        Ta = T0 + parts[0][2]
        lag0 = tracker.lag + rel_drift(mic) * (Ta - tracker.t)
        good = {0: (lag0, None, 0.0)}
        ia = 0
    elif not good:
        side.update(status="unaligned", lag_s=None, z=max([v[1] for v in est.values()] or [0.0]), reason="z_below_%g" % Z_MIN)
        for i, (bs, be, cs) in enumerate(parts):
            v = est.get(i)
            side["parts"].append({"roof_start_utc": iso(T0 + cs), "lag_s": None if not v else v[0], "z": None if not v else round(v[1], 2)})
        return None, side
    else:
        ia = max(good, key=lambda i: good[i][1])
        Ta = T0 + parts[ia][2]
        tracker.update(Ta, good[ia][0])
    outs = []
    for i, (bs, be, cs) in enumerate(parts):
        T = T0 + cs
        if i in good and not tracked:
            lag, z, src = good[i][0], good[i][1], "own"
        else:  # short or weak part: anchor lag moved by the calibrated drift
            lag, z, src = good[ia][0] + rel_drift(mic) * (T - Ta), None, "tracker" if tracked else "anchor"
        n = int(round((be - bs) * A.SR))
        x, cov = A.load_window(index, T + lag, T + lag + (be - bs))
        outs.append(x[:n])
        side["parts"].append({"roof_start_utc": iso(T), "lag_s": round(lag, 4), "z": None if z is None else round(z, 2), "src": src,
                              "coverage_s": round(cov, 2), "files": sources(index, T + lag, T + lag + (be - bs))})
    audio = np.concatenate(outs)
    zs = [p["z"] for p in side["parts"] if p["z"] is not None]
    side.update(status="ok", lag_s=round(good[ia][0], 4), z=None if tracked else round(good[ia][1], 2),
                lag_source="tracker" if tracked else "xcorr", min_part_z=min(zs) if zs else None,
                coverage_s=round(sum(p["coverage_s"] for p in side["parts"]), 2), snr_db=round(A.snr_db(audio), 2))
    return audio, side


def iso(epoch):
    return dt.datetime.fromtimestamp(epoch, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def cut_block(blk, out_root, roof_cache, indexes, trackers, mics=None, supersede=False):
    """Writes every missing <mic>.flac + <mic>.cut.json for the block. Idempotent: a mic with a sidecar is skipped (cut once, final).
    -> {mic: status}. roof_cache: {"path": str, "x": array} reused across blocks of the same chunk."""
    seg_dir = os.path.join(out_root, blk["seg_id"])
    status = {}
    for mic in (mics or A.MICS):
        sc = os.path.join(seg_dir, mic + ".cut.json")
        if os.path.exists(sc) and not supersede:
            status[mic] = "skip_existing"
            continue
        if roof_cache.get("path") != blk["path"]:
            roof_cache["path"], roof_cache["x"] = blk["path"], A.decode(blk["path"])
        audio, side = cut_mic(mic, roof_cache["x"], blk, indexes.get(mic), trackers.setdefault(mic, Tracker(mic)))
        os.makedirs(seg_dir, mode=0o700, exist_ok=True)
        if os.path.exists(sc):  # supersede mode: keep the old cut if the new alignment agrees, else move the old files aside (never delete)
            old = json.load(open(sc))
            if old.get("status") == side["status"] and (side["status"] != "ok" or abs((old.get("lag_s") or 0) - side["lag_s"]) < 0.1):
                status[mic] = "unchanged"
                continue
            n = 1
            while os.path.exists(os.path.join(seg_dir, "superseded-%d" % n)):
                n += 1
            sd = os.path.join(seg_dir, "superseded-%d" % n)
            os.makedirs(sd, mode=0o700)
            for fn in os.listdir(seg_dir):
                if fn.startswith(mic + ".") and os.path.isfile(os.path.join(seg_dir, fn)):
                    os.rename(os.path.join(seg_dir, fn), os.path.join(sd, fn))
            status[mic] = "superseded"
        if audio is not None:
            A.write_flac(os.path.join(seg_dir, mic + ".flac"), audio)
            side["audio"] = mic + ".flac"
        side["day_ist"] = blk.get("day_ist")
        side["chunk_started_at"] = blk["started_at"]
        write_json(sc, side)
        status[mic] = status.get(mic) or side["status"]
    return status


def write_json(path, obj):
    tmp = path + ".part"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(obj, f, indent=1)
    os.rename(tmp, path)
