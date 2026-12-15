"""t4 side: people-at-table detector over archived frames, timeline merge and a speech-ranking hook."""
from __future__ import annotations

import datetime as dt
import json
import os

PERSON = 0  # COCO class id
INPUT = 640


def point_in_poly(x, y, poly):
    """Ray casting; poly = [(x, y), ...] in normalised 0..1 image coordinates."""
    inside = False
    n = len(poly)
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % n]
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside


def at_table(box, poly, mode="foot"):
    """box = (x1, y1, x2, y2) normalised. A person is 'at the table' when the bottom-centre of the box (feet/base) falls in the
    table zone polygon; mode 'center' uses the box centre (for cameras that see only upper bodies)."""
    x1, y1, x2, y2 = box
    px = (x1 + x2) / 2
    py = y2 if mode == "foot" else (y1 + y2) / 2
    return point_in_poly(px, py, poly)


class Detector:
    """YOLOv8n (ONNX, 1x84x8400) on CPU via OpenCV DNN. Returns [(box_norm, conf)] for persons."""

    def __init__(self, weights, conf=0.35, nms=0.45):
        import cv2
        self.cv2, self.conf, self.nms = cv2, conf, nms
        self.net = cv2.dnn.readNetFromONNX(weights)

    def detect(self, bgr):
        import numpy as np
        cv2 = self.cv2
        h, w = bgr.shape[:2]
        s = INPUT / max(h, w)
        nh, nw = round(h * s), round(w * s)
        canvas = np.full((INPUT, INPUT, 3), 114, np.uint8)
        canvas[:nh, :nw] = cv2.resize(bgr, (nw, nh))
        self.net.setInput(cv2.dnn.blobFromImage(canvas, 1 / 255.0, (INPUT, INPUT), swapRB=True))
        out = self.net.forward()[0].T  # 8400 x 84
        scores = out[:, 4 + PERSON]
        keep = scores >= self.conf
        out, scores = out[keep], scores[keep]
        if not len(out):
            return []
        boxes = [[float(cx - bw / 2), float(cy - bh / 2), float(bw), float(bh)] for cx, cy, bw, bh in out[:, :4]]
        idx = cv2.dnn.NMSBoxes(boxes, scores.tolist(), self.conf, self.nms)
        res = []
        for i in np.array(idx).flatten():
            x, y, bw, bh = boxes[i]
            res.append(((max(0.0, x / s / w), max(0.0, y / s / h), min(1.0, (x + bw) / s / w), min(1.0, (y + bh) / s / h)), float(scores[i])))
        return res


def summarize(dets, poly, mode="foot"):
    """-> (n_people, n_at_table, mean_conf)."""
    n_at = sum(1 for b, _ in dets if at_table(b, poly, mode))
    mc = round(sum(c for _, c in dets) / len(dets), 3) if dets else 0.0
    return len(dets), n_at, mc


def ts_of(name):
    return dt.datetime.strptime(name[:15], "%Y%m%dT%H%M%S").replace(tzinfo=dt.timezone.utc)


def run_day(frames_root, out_path, cfg, detector, roles=("side", "head-diag"), day=None):
    """Detect over the not-yet-done frames of the roles for the IST date `day` (YYYY-MM-DD; None = every day dir) (idempotent: rows already in out_path are skipped). cfg =
    {role: {"zone": [[x,y],...], "mode": "foot"}}. Returns rows added."""
    import cv2
    done = set()
    if os.path.exists(out_path):
        with open(out_path) as f:
            done = {(r["ts"], r["role"]) for r in map(json.loads, f)}
    added = 0
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with open(out_path, "a") as out:
        for role in roles:
            if role not in cfg:
                continue
            rd = os.path.join(frames_root, role)
            for d in sorted(os.listdir(rd)) if os.path.isdir(rd) else []:
                dd = os.path.join(rd, d)
                if d.startswith((".", "_")) or not os.path.isdir(dd) or (day and d != day):
                    continue
                for name in sorted(os.listdir(dd)):
                    if not name.endswith(".jpg"):
                        continue
                    ts = ts_of(name).strftime("%Y-%m-%dT%H:%M:%SZ")
                    if (ts, role) in done:
                        continue
                    img = cv2.imread(os.path.join(dd, name))
                    if img is None:
                        continue
                    n, na, mc = summarize(detector.detect(img), cfg[role]["zone"], cfg[role].get("mode", "foot"))
                    out.write(json.dumps({"ts": ts, "role": role, "n_people": n, "n_at_table": na, "mean_conf": mc}) + "\n")
                    added += 1
    return added


def load_rows(path):
    with open(path) as f:
        return [json.loads(ln) for ln in f if ln.strip()]


def timeline(rows, window_s=10, case_min_people=2, case_min_s=300):
    """Per window: people_at_table = max over cameras; case_on when >= case_min_people for >= case_min_s continuously
    (the whole run, from its first window, is marked). -> [{"t": epoch, "ts", "people_at_table", "case_on"}]."""
    wins = {}
    for r in rows:
        t = int(dt.datetime.strptime(r["ts"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=dt.timezone.utc).timestamp())
        k = t - t % window_s
        wins[k] = max(wins.get(k, 0), r["n_at_table"])
    out = [{"t": k, "ts": dt.datetime.fromtimestamp(k, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "people_at_table": v, "case_on": False}
           for k, v in sorted(wins.items())]
    i = 0
    while i < len(out):
        if out[i]["people_at_table"] < case_min_people:
            i += 1
            continue
        j = i
        while j + 1 < len(out) and out[j + 1]["people_at_table"] >= case_min_people and out[j + 1]["t"] - out[j]["t"] <= 2 * window_s:
            j += 1
        if out[j]["t"] + window_s - out[i]["t"] >= case_min_s:
            for k in range(i, j + 1):
                out[k]["case_on"] = True
        i = j + 1
    return out


def rank_segments(segments, tl, window_s=10, prefer_case=True):
    """segments: [{"start": epoch, "end": epoch, ...}] gate speech. Adds mean `people_at_table` over the windows the segment
    overlaps (unknown windows count as None -> ranked last) and `case_on_frac`; returns them best-first (case-on fraction, then
    people, then longer). Segments with no camera coverage are kept at the end, not dropped."""
    by = {w["t"]: w for w in tl}
    out = []
    for s in segments:
        ks = range(int(s["start"]) - int(s["start"]) % window_s, int(s["end"]) + 1, window_s)
        ws = [by[k] for k in ks if k in by]
        r = dict(s)
        r["people_at_table"] = round(sum(w["people_at_table"] for w in ws) / len(ws), 2) if ws else None
        r["case_on_frac"] = round(sum(w["case_on"] for w in ws) / len(ws), 2) if ws else None
        out.append(r)
    def key(r):
        known = r["people_at_table"] is not None
        return (known, r["case_on_frac"] if known and prefer_case else 0, r["people_at_table"] or 0, r["end"] - r["start"])
    return sorted(out, key=key, reverse=True)


def preferred_windows(segments, tl, min_people=2, **kw):
    """The ranked segments with >= min_people at the table on average."""
    return [r for r in rank_segments(segments, tl, **kw) if (r["people_at_table"] or 0) >= min_people]
