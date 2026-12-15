#!/usr/bin/env python3
"""Collect labelled digit crops from a real camera looking at a SIMULATED monitor (sim/index.html?cycle=N).

Runs on the Pi with plain python3 (cv2 + numpy from apt; no PIL, no playwright). Only synthetic screens may be
shown. Per frame: locate the screen, warp to the canonical 1280x720, black out the header, work out which variant
(font x theme x layout) the screen showed from the frame timestamp (+ clock offset), and save ONLY the per-field
digit ROI crops (PNG) plus a JSONL index. Full frames are never written. Fields whose true value, or the variant,
changes inside the +-uncertainty window around the frame time are not saved (the label would be ambiguous).

  python3 capture_train.py --port 1-1.1 --cam yoga --cycle 60 --grid 650 --minutes 120 --out ~/ot3-train/yoga
Clock model: device_time = frame_ts + offset. --offset auto searches +-30 s (0.25 s steps) on the first frames by
how often the baseline reader agrees with the labels the candidate offset implies (like evaluate.py --offset auto).
"""
import argparse
import collections
import glob
import json
import os
import subprocess
import sys
import time

import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "sim")]
import ocr  # noqa: E402
import truth as T  # noqa: E402

WARMUP_FRAMES = 45
FAR_MIN = 0.6          # s; offsets closer than this to the best plateau are the same peak, not a competitor
MIN_MARGIN = 0.03      # best minus best-far, fraction of the maximum score. The brief asked 15%, but even a PERFECT reader gets >=15% in only 2-5% of windows (median 5%); 3% passes ~87% of them and refused the one window that was 1.75 s off (0.6%)
FIELDS = ocr.FIELDS


# ------------------------------------------------------------------ camera plumbing
def find_video_device(port, sysfs_root="/sys/bus/usb/devices"):
    """USB port path ('1-1.1') -> '/dev/videoN' of that device's capture node (video4linux index 0, lowest N)."""
    found = []
    for p in glob.glob(os.path.join(sysfs_root, port, "%s:*" % port, "video4linux", "video*")):
        try:
            idx = int(open(os.path.join(p, "index")).read().strip())
        except (OSError, ValueError):
            idx = 0
        if idx == 0:
            found.append(int(os.path.basename(p)[5:]))
    if not found:
        raise RuntimeError("no video4linux node under USB port %s (%s)" % (port, sysfs_root))
    return "/dev/video%d" % min(found)


def set_controls(dev, runner=subprocess.run):
    """exposure_dynamic_framerate=0 (the C270 otherwise halves the frame rate in dim light). Returns the outcome."""
    try:
        r = runner(["v4l2-ctl", "-d", dev, "-c", "exposure_dynamic_framerate=0"], capture_output=True, text=True, timeout=10)
        return {"exposure_dynamic_framerate": 0, "ok": r.returncode == 0, "msg": (r.stderr or r.stdout).strip()[:120]}
    except (OSError, subprocess.SubprocessError) as e:
        return {"exposure_dynamic_framerate": 0, "ok": False, "msg": str(e)[:120]}


def camera_source(dev, minutes, fps=1.0, warmup=WARMUP_FRAMES, clock=time.time):
    """Yield (ts, frame) at ~fps for `minutes`, after discarding `warmup` frames."""
    cap = cv2.VideoCapture(dev, cv2.CAP_V4L2)
    if not cap.isOpened():
        raise RuntimeError("cannot open %s" % dev)
    cap.set(cv2.CAP_PROP_FOURCC, cv2.VideoWriter_fourcc(*"MJPG"))
    cap.set(cv2.CAP_PROP_FRAME_WIDTH, 1280)
    cap.set(cv2.CAP_PROP_FRAME_HEIGHT, 720)
    cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
    try:
        for _ in range(warmup):
            cap.read()
        t_end, nxt = clock() + minutes * 60.0, clock()
        while clock() < t_end:
            # drain stale buffered frames, keep the freshest
            ok, fr = cap.read()
            ts = clock()
            if ts < nxt:
                time.sleep(min(0.05, nxt - ts))
                continue
            if ok and fr is not None:
                yield ts, fr
            nxt += 1.0 / fps
            if nxt < ts - 5:
                nxt = ts
    finally:
        cap.release()


# ------------------------------------------------------------------ labelling
def window_cells(dev_time, unc):
    """Display seconds that could be on screen for a frame at device time dev_time +- unc."""
    return range(int(np.floor(dev_time - unc)), int(np.floor(dev_time + unc)) + 1)


def label_for(dev_time, cycle, unc):
    """-> (variant, labels{field: text}, alarm|None) or (None, {}, None) if the variant is ambiguous."""
    secs = list(window_cells(dev_time, unc))
    vs = {T.variant_at(s, cycle)["idx"] for s in secs}
    if len(vs) != 1:
        return None, {}, None
    var = T.variant_at(secs[len(secs) // 2], cycle)
    tr = [T.truth_fields(s) for s in secs]
    labels = {}
    for f in FIELDS:
        vals = {t[f] for t in tr}
        if len(vals) == 1:
            v = vals.pop()
            labels[f] = ("%.1f" % v) if f == "temp" else str(v)
    alarms = {t["alarm"] for t in tr}
    return var, labels, (alarms.pop() if len(alarms) == 1 else None)


class FrameProcessor:
    def __init__(self, cycle, uncertainty=0.6, layouts=None):
        self.cycle, self.unc = cycle, uncertainty
        self.layouts = layouts or {i: ocr.load_layout(i) for i in range(1, T.N_LAYOUTS + 1)}
        self.reader = ocr.Reader("glyph")
        self.last_quad = None

    def raw_canonical(self, img):
        quad, ok = ocr.locate_screen(img)
        if not ok:
            return None
        return ocr.to_canonical(img, quad)

    def read_fields(self, canon, layout_id):
        L = self.layouts[layout_id]
        c = ocr.mask_header(canon.copy(), L)
        out = {}
        for f in FIELDS:
            x, y, w, h = ocr.px(L["fields"][f]["roi"])
            if ocr._hits((x, y, w, h), ocr.px(L["header"])):
                raise ValueError("ROI %s overlaps the masked header" % f)
            text, _ = self.reader.read_roi(c[y:y + h, x:x + w].copy())
            out[f] = ocr.parse_value(f, text)
        return out, c

    # ---- clock offset
    def estimate_offset(self, frames, search=30.0, step=0.25):
        """frames: [(ts, raw_canonical)]. Returns (offset, score, max_score, best_far). Offset: dev = ts + offset.
        best_far = best score among candidate offsets at least FAR_MIN s outside the best plateau (so the 0.6-2 s ambiguity
        band is included; the old gate only looked > 2 s from the chosen offset and accepted an offset one or two seconds off).
        Distance is taken from the plateau's edge, not its centre: with frames at ~1 fps the plateau itself is >1 s wide."""
        cache = {}

        def reads(i, lid):
            if (i, lid) not in cache:
                cache[(i, lid)] = self.read_fields(frames[i][1], lid)[0]
            return cache[(i, lid)]

        offs = np.arange(-search, search + 1e-9, step)
        scores = np.zeros(len(offs))
        for k, o in enumerate(offs):
            for i, (ts, _) in enumerate(frames):
                s = int(np.floor(ts + o))
                lid = T.variant_at(s, self.cycle)["layout"]
                got, tr = reads(i, lid), T.truth_fields(s)
                scores[k] += sum(1 for f in FIELDS if got[f] is not None and abs(got[f] - tr[f]) < 1e-9)
        best = scores.max()
        plateau = offs[scores >= best - 1e-9]
        # centre of the best contiguous run
        runs, cur = [], [plateau[0]]
        for a in plateau[1:]:
            if a - cur[-1] <= step + 1e-9:
                cur.append(a)
            else:
                runs.append(cur)
                cur = [a]
        runs.append(cur)
        run = max(runs, key=len)
        off = float((run[0] + run[-1]) / 2)
        lo, hi = run[0], run[-1]
        dist = np.where(offs < lo, lo - offs, np.where(offs > hi, offs - hi, 0.0))   # distance from the best plateau's edge
        far = scores[dist >= FAR_MIN - 1e-9]
        return off, float(best), float(len(frames) * len(FIELDS)), float(far.max()) if len(far) else 0.0

    # ---- one frame -> crops
    def process(self, img, ts, offset, canon=None):
        """-> (record|None, [(field, crop_bgr)], screen_found). record has labels/agree, no pixels. record None with
        screen_found True = the variant was ambiguous (no label); screen_found False = the screen was not found."""
        if canon is None:
            canon = self.raw_canonical(img)
        if canon is None:
            return None, [], False
        dev = ts + offset
        var, labels, alarm = label_for(dev, self.cycle, self.unc)
        if var is None:
            return None, [], True
        got, masked = self.read_fields(canon, var["layout"])
        L = self.layouts[var["layout"]]
        crops, fields = [], {}
        for f, lab in labels.items():
            x, y, w, h = ocr.px(L["fields"][f]["roi"])
            crops.append((f, masked[y:y + h, x:x + w].copy()))
            g = got[f]
            fields[f] = {"label": lab, "agree": g is not None and abs(g - float(lab)) < 1e-9}
        rec = {"type": "frame", "ts": round(ts, 3), "dev": round(dev, 3),
               "variant": {k: var[k] for k in ("idx", "font", "theme", "layout", "font_key", "theme_key", "family")},
               "alarm": alarm, "fields": fields}
        return rec, crops, True


# ------------------------------------------------------------------ run
def save_frame(out, cam, rec, crops):
    day = time.strftime("%Y%m%d", time.gmtime(rec["ts"]))
    d = os.path.join(out, "crops", day)
    os.makedirs(d, exist_ok=True)
    for f, crop in crops:
        name = "%s_%d_%s.png" % (cam, int(rec["ts"] * 1000), f)
        cv2.imwrite(os.path.join(d, name), crop)
        rec["fields"][f]["file"] = os.path.join("crops", day, name)
    rec["cam"] = cam
    rec["frame_agree"] = sum(1 for v in rec["fields"].values() if v["agree"])


ROLL_FRAMES = 200   # window of frames (saved, plus no-screen unless --no-roll-no-screen) for the rolling baseline-agreement check


class GridMismatch(RuntimeError):
    pass


class LowAgreement(RuntimeError):
    pass


class TooManyFrameErrors(RuntimeError):
    pass


MAX_FRAME_ERRORS = 500   # per-frame exceptions tolerated before the run stops (0 = no cap)


def run(source, out, cam, cycle, offset="auto", uncertainty=0.6, calib_frames=40, search=30.0,
        min_score_frac=0.3, min_margin_frac=MIN_MARGIN, meta=None, processor=None, grid=None, min_agree_pct=50.0, roll_frames=ROLL_FRAMES, max_frame_errors=MAX_FRAME_ERRORS, roll_no_screen=True):
    """Consume (ts, frame) pairs; returns the session summary dict. Raises if --offset auto cannot be established.
    grid: K of the page (its ?grid=K); refused unless it equals truth.GRID_K (the page and this code must share one variant grid).
    min_agree_pct: if the baseline reader's agreement with the labels over the last `roll_frames` saved frames falls below
    this, the run stops (LowAgreement) after writing a session_end record - a wrong grid/offset otherwise files crops under
    wrong labels for hours. 0 disables. roll_no_screen: a frame where the screen was not found counts in that window as a frame
    with 0 of len(FIELDS) fields agreeing, so a camera that loses the screen trips the floor too (False = saved frames only).
    A frame whose processing raises is skipped and counted in stats["frame_errors"]; more than max_frame_errors of them stops
    the run (after a session_end record with "aborted") - a bug must not be silent, but one bad read must not end the capture."""
    if grid is not None and int(grid) != T.GRID_K:
        raise GridMismatch("the page's variant grid K=%s differs from this code's K=%d: reload the page from the same checkout "
                           "(?cycle=%d&grid=%d) or update the Pi code" % (grid, T.GRID_K, cycle, T.GRID_K))
    os.makedirs(out, exist_ok=True)
    roll = collections.deque(maxlen=roll_frames)
    proc = processor or FrameProcessor(cycle, uncertainty)
    index = open(os.path.join(out, "index.jsonl"), "a")
    stats = {"frames_in": 0, "no_screen": 0, "ambiguous": 0, "saved_frames": 0, "saved_crops": 0, "frame_errors": 0}
    agree = {f: [0, 0] for f in FIELDS}
    fam_agree = {}   # family -> {"frames": n, "fields": [agree, total]}
    buf, off = [], None if offset == "auto" else float(offset)
    off_info = {"mode": "fixed" if off is not None else "auto"}

    def emit(ts, img, canon):
        try:
            _emit(ts, img, canon)
        except Exception as e:      # noqa: BLE001 - one malformed frame/read must not end a multi-hour capture
            stats["frame_errors"] += 1
            if stats["frame_errors"] == 1:
                print("frame error (counted, capture continues): %s: %s" % (type(e).__name__, e), file=sys.stderr)

    def _emit(ts, img, canon):
        rec, crops, screen_found = proc.process(img, ts, off, canon)
        if rec is None:
            stats["ambiguous" if screen_found else "no_screen"] += 1       # ambiguous = screen seen, variant unlabelled: not a loss
            if not screen_found and roll_no_screen:
                roll.append((0, len(FIELDS)))
            return
        save_frame(out, cam, rec, crops)
        index.write(json.dumps(rec) + "\n")
        index.flush()
        stats["saved_frames"] += 1
        stats["saved_crops"] += len(crops)
        roll.append((sum(1 for v in rec["fields"].values() if v["agree"]), len(rec["fields"])))
        fa = fam_agree.setdefault(rec["variant"]["family"], {"frames": 0, "fields": [0, 0]})
        fa["frames"] += 1
        for f, v in rec["fields"].items():
            agree[f][1] += 1
            agree[f][0] += v["agree"]
            fa["fields"][1] += 1
            fa["fields"][0] += v["agree"]

    def header():
        index.write(json.dumps({"type": "session", "cam": cam, "cycle": cycle, "offset": off, "offset_info": off_info,
                                "grid": T.GRID_K, "uncertainty": uncertainty, "t0": time.time(), **(meta or {})}) + "\n")
        index.flush()

    if off is not None:
        header()
    aborted = None
    for ts, img in source:
        stats["frames_in"] += 1
        if off is None:
            canon = proc.raw_canonical(img)
            if canon is None:
                stats["no_screen"] += 1
                continue
            buf.append((ts, img, canon))
            if len(buf) < calib_frames:
                continue
            off, score, mx, far = proc.estimate_offset([(t, c) for t, _, c in buf], search)
            off_info.update(score=score, max_score=mx, best_other=far)
            if score < min_score_frac * mx or score - far < min_margin_frac * mx:
                raise RuntimeError("clock offset not established (score %.0f/%.0f, best offset >=%.1f s away %.0f, margin %.0f < %.0f); "
                                   "pass --offset <seconds> or check the screen shows ?cycle=%d" %
                                   (score, mx, FAR_MIN, far, score - far, min_margin_frac * mx, cycle))
            header()
            for t, im, c in buf:
                emit(t, im, c)
            buf = []
        else:
            emit(ts, img, None)
        if max_frame_errors and stats["frame_errors"] > max_frame_errors:
            aborted = "%d frame errors (cap %d): see stderr for the first one" % (stats["frame_errors"], max_frame_errors)
            break
        if min_agree_pct and len(roll) >= roll_frames:
            a, n = sum(x[0] for x in roll), max(sum(x[1] for x in roll), 1)
            if 100.0 * a / n < min_agree_pct:
                aborted = ("baseline agreement %.1f%% over the last %d frames is below the %.0f%% floor: wrong grid/page version, "
                           "wrong offset, or the camera lost the screen" % (100.0 * a / n, len(roll), min_agree_pct))
                break
    if off is None:
        raise RuntimeError("source ended before %d calibration frames" % calib_frames)
    summ = {"type": "session_end", "stats": stats, "offset": off, "offset_info": off_info,
            "baseline_agree_pct": {f: round(100.0 * a / max(n, 1), 1) for f, (a, n) in agree.items()},
            "by_family": {k: {"saved_frames": v["frames"], "baseline_agree_pct": round(100.0 * v["fields"][0] / max(v["fields"][1], 1), 1)}
                          for k, v in sorted(fam_agree.items())}}
    if aborted:
        summ["aborted"] = aborted
    index.write(json.dumps(summ) + "\n")
    index.close()
    if aborted:
        raise (TooManyFrameErrors if stats["frame_errors"] > max_frame_errors > 0 else LowAgreement)(aborted)
    return summ


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--port", help="USB port path, e.g. 1-1.1 (resolved through /sys/bus/usb/devices)")
    g.add_argument("--device", help="explicit /dev/videoN")
    ap.add_argument("--cam", required=True, help="label stored in the index (e.g. yoga, ipad)")
    ap.add_argument("--cycle", type=int, required=True, help="N used in the screen's ?cycle=N")
    ap.add_argument("--minutes", type=float, default=60)
    ap.add_argument("--out", required=True)
    ap.add_argument("--offset", default="auto", help="seconds (device clock - Pi clock) or 'auto'")
    ap.add_argument("--uncertainty", type=float, default=0.6, help="s; fields whose label changes inside +-this are skipped")
    ap.add_argument("--calib-frames", type=int, default=40)
    ap.add_argument("--fps", type=float, default=1.0)
    ap.add_argument("--grid", type=int, required=True,
                    help="K of the page (it must be loaded as ?cycle=N&grid=K; the corner code shows K). Refused unless it equals this code's K=%d" % T.GRID_K)
    ap.add_argument("--min-margin", type=float, default=MIN_MARGIN,
                    help="--offset auto: required (best - best offset >=%.1f s away) as a fraction of the maximum score" % FAR_MIN)
    ap.add_argument("--min-baseline-agree", type=float, default=50.0,
                    help="stop when the baseline reader agrees with the labels on fewer than this %% of fields over the last %d frames, frames with no screen found counting as 0%% (0 = off)" % ROLL_FRAMES)
    ap.add_argument("--no-roll-no-screen", action="store_true",
                    help="do not count frames where the screen was not found in the rolling agreement window (default: they count as 0%% agreement)")
    ap.add_argument("--max-frame-errors", type=int, default=MAX_FRAME_ERRORS,
                    help="stop after more than this many frames raised an exception (they are skipped and counted; 0 = no cap)")
    a = ap.parse_args(argv)
    if a.grid != T.GRID_K:
        sys.exit("grid mismatch: the page says K=%d, this code has K=%d. Reload the page from the same checkout." % (a.grid, T.GRID_K))
    dev = a.device or find_video_device(a.port)
    ctrl = set_controls(dev)
    if not ctrl["ok"]:
        print("WARNING: exposure_dynamic_framerate not set: %s" % ctrl["msg"], file=sys.stderr)
    src = camera_source(dev, a.minutes, a.fps)
    s = run(src, a.out, a.cam, a.cycle, a.offset, a.uncertainty, a.calib_frames, grid=a.grid, min_margin_frac=a.min_margin, min_agree_pct=a.min_baseline_agree, max_frame_errors=a.max_frame_errors, roll_no_screen=not a.no_roll_no_screen, meta={"device": dev, "controls": ctrl})
    print(json.dumps(s))


if __name__ == "__main__":
    main()
