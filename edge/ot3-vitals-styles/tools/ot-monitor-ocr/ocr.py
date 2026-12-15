#!/usr/bin/env python3
"""OT monitor OCR pipeline: frame -> screen quad -> canonical 1280x720 -> ROI digits -> event row.

Privacy: the header region (patient name) is blacked out in the canonical image straight after the
warp, before any ROI is cut; read_roi() refuses ROIs that touch it. Frames are never written (--stdin-mjpeg decodes in memory).

Digit reader trade-offs (see README.md): a Tesseract `--psm 7 -c tessedit_char_whitelist=0123456789`
reader is available as an optional backend (`--reader tesseract`) when the binary exists; the default
is a nearest-neighbour glyph classifier over font-rendered templates (no binary, ~ms per field).
"""
import argparse
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import time
from collections import deque

import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
CANON_W, CANON_H = 1280, 720
GW, GH = 20, 30  # glyph raster
FIELDS = ["hr", "spo2", "nibp_sys", "nibp_dia", "nibp_map", "etco2", "rr", "temp"]
# Plausibility ranges from the spec (L5). Inclusive: a value outside is dropped to None (conf 0).
RANGES = {"hr": (20, 250), "spo2": (50, 100), "nibp_sys": (40, 260), "nibp_dia": (20, 160),
          "nibp_map": (20, 250), "etco2": (0, 100), "rr": (0, 60), "temp": (30.0, 43.0)}
ALARM_FRAC = 0.5  # share of the border band that must be saturated red/yellow
MAX_STALE = 3     # consecutive frames the last good screen quad may be reused when the bezel is lost
HELD_CONF = 0.1   # conf stamped on a value re-emitted from smoothing (rows list such fields in "held")
FONT_CANDIDATES = [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf",
    "/usr/share/fonts/truetype/lato/Lato-Bold.ttf",
    "/usr/share/fonts/truetype/lato/Lato-Heavy.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
]
THR_BIAS = 0.35
TEMPLATE_NPZ = os.path.join(HERE, "layouts", "templates.npz")


# ---------------------------------------------------------------- layout
def load_layout(path_or_id):
    p = str(path_or_id)
    if not os.path.exists(p):
        p = os.path.join(HERE, "layouts", "layout_%s.json" % p)
    with open(p) as f:
        return json.load(f)


def px(rect, w=CANON_W, h=CANON_H):
    x, y, rw, rh = rect
    return int(round(x * w)), int(round(y * h)), int(round(rw * w)), int(round(rh * h))


def _hits(a, b):
    ax, ay, aw, ah = a
    bx, by, bw, bh = b
    return ax < bx + bw and bx < ax + aw and ay < by + bh and by < ay + ah


# ---------------------------------------------------------------- screen localisation
def order_quad(pts):
    pts = np.asarray(pts, np.float32).reshape(4, 2)
    s, d = pts.sum(1), pts[:, 0] - pts[:, 1]
    return np.array([pts[np.argmin(s)], pts[np.argmax(d)], pts[np.argmax(s)], pts[np.argmin(d)]], np.float32)


def _quad_from_mask(m):
    m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    cs, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    if not cs:
        return None, 0.0
    c = max(cs, key=cv2.contourArea)
    hull = cv2.convexHull(c)
    per = cv2.arcLength(hull, True)
    quad = None
    for eps in (0.01, 0.02, 0.03, 0.05):
        ap = cv2.approxPolyDP(hull, eps * per, True)
        if len(ap) == 4:
            quad = order_quad(ap)
            break
    if quad is None:
        quad = order_quad(cv2.boxPoints(cv2.minAreaRect(hull)))
    return quad, cv2.contourArea(quad)


def _edge_score(grad, quad):
    """Min over the 4 edges of the mean gradient magnitude along the edge (a glare halo gives a weak edge)."""
    h, w = grad.shape
    sc = []
    for i in range(4):
        p, q = quad[i], quad[(i + 1) % 4]
        ts = np.linspace(0.05, 0.95, 60)
        xs = np.clip(np.round(p[0] + (q[0] - p[0]) * ts).astype(int), 1, w - 2)
        ys = np.clip(np.round(p[1] + (q[1] - p[1]) * ts).astype(int), 1, h - 2)
        # max over a +-3 px band to tolerate quad rounding
        v = np.max([grad[np.clip(ys + dy, 0, h - 1), np.clip(xs + dx, 0, w - 1)]
                    for dy in (-3, 0, 3) for dx in (-3, 0, 3)], axis=0)
        sc.append(float(v.mean()))
    return min(sc)


def locate_screen(img):
    """Bright 16:9-ish quadrilateral (the monitor bezel) -> (quad TL,TR,BR,BL, ok).
    Several brightness thresholds are tried (Otsu is pulled up by bright digits, glare halos pull a fixed
    threshold outward); the candidate whose four edges have the strongest image gradient wins."""
    h, w = img.shape[:2]
    g = cv2.GaussianBlur(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY), (5, 5), 0)
    grad = cv2.magnitude(cv2.Sobel(g, cv2.CV_32F, 1, 0), cv2.Sobel(g, cv2.CV_32F, 0, 1))
    best, best_s = None, 0.0
    for t in (40, 55, 70, 85, 100, 115, 130, 145):
        quad, area = _quad_from_mask((g > t).astype(np.uint8) * 255)
        if quad is None or area < 0.12 * w * h or area > 0.97 * w * h:
            continue
        tw = (np.linalg.norm(quad[1] - quad[0]) + np.linalg.norm(quad[2] - quad[3])) / 2
        th = (np.linalg.norm(quad[3] - quad[0]) + np.linalg.norm(quad[2] - quad[1])) / 2
        if abs(np.log((tw / th) / (16 / 9.0))) > 0.3:
            continue
        sc = _edge_score(grad, quad)
        if sc > best_s * 1.02:
            best, best_s = quad, sc
    return best, best is not None


def to_canonical(img, quad):
    if quad is None:
        return cv2.resize(img, (CANON_W, CANON_H), interpolation=cv2.INTER_AREA)
    dst = np.array([[0, 0], [CANON_W - 1, 0], [CANON_W - 1, CANON_H - 1], [0, CANON_H - 1]], np.float32)
    H = cv2.getPerspectiveTransform(quad, dst)
    return cv2.warpPerspective(img, H, (CANON_W, CANON_H), flags=cv2.INTER_LINEAR)


def mask_header(canon, layout):
    x, y, w, h = px(layout["header"])
    canon[y:y + h, x:x + w] = 0
    return canon


# ---------------------------------------------------------------- glyph classifier
def _norm_glyph(binimg):
    """binary glyph (0/255) tight crop -> (vector, aspect). Aspect-preserving fit into GWxGH."""
    ys, xs = np.nonzero(binimg)
    if len(xs) == 0:
        return None
    c = binimg[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    h, w = c.shape
    sc = min((GW - 2) / w, (GH - 2) / h)
    nw, nh = max(1, int(round(w * sc))), max(1, int(round(h * sc)))
    r = cv2.resize(c, (nw, nh), interpolation=cv2.INTER_AREA)
    canvas = np.zeros((GH, GW), np.float32)
    ox, oy = (GW - nw) // 2, (GH - nh) // 2
    canvas[oy:oy + nh, ox:ox + nw] = r / 255.0
    canvas = cv2.GaussianBlur(canvas, (3, 3), 0)
    return canvas.ravel(), w / float(h)


def build_templates(path=TEMPLATE_NPZ):
    from PIL import Image, ImageDraw, ImageFont
    vecs, asp, lab = [], [], []
    for fp in FONT_CANDIDATES:
        if not os.path.exists(fp):
            continue
        font = ImageFont.truetype(fp, 160)
        for d in "0123456789":
            im = Image.new("L", (240, 240), 0)
            ImageDraw.Draw(im).text((40, 20), d, fill=255, font=font)
            base = (np.array(im) > 127).astype(np.uint8) * 255
            ys, xs = np.nonzero(base)
            base = base[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
            for ero in (-2, 0, 2):  # stroke weight variants
                k = np.ones((abs(ero) * 3 + 1,) * 2, np.uint8)
                b = cv2.dilate(base, k) if ero < 0 else cv2.erode(base, k) if ero > 0 else base
                for blur in (0, 3, 7):  # blur / low-res variants
                    g = b if not blur else cv2.GaussianBlur(b, (0, 0), blur)
                    g = (g > 110).astype(np.uint8) * 255 if blur else g
                    # downsample-upsample roundtrip emulating camera resolution loss
                    for lowres in (1.0, 0.3, 0.2):
                        gg = g if lowres == 1.0 else cv2.resize(cv2.resize(
                            g, None, fx=lowres, fy=lowres, interpolation=cv2.INTER_AREA),
                            (g.shape[1], g.shape[0]), interpolation=cv2.INTER_LINEAR)
                        gg = (gg > 110).astype(np.uint8) * 255
                        r = _norm_glyph(gg)
                        if r is not None:
                            vecs.append(r[0]); asp.append(r[1]); lab.append(int(d))
    np.savez_compressed(path, v=np.round(np.array(vecs) * 255).astype(np.uint8), a=np.array(asp, np.float32), l=np.array(lab, np.int8))
    return path


class GlyphClassifier:
    ASPECT_W = 6.0

    def __init__(self, path=None):
        path = path or TEMPLATE_NPZ
        if path == TEMPLATE_NPZ and not os.path.exists(path):
            build_templates()
        z = np.load(path)
        self.v, self.a, self.l = z["v"].astype(np.float32) / 255.0, z["a"], z["l"]

    def classify(self, binimg):
        r = _norm_glyph(binimg)
        if r is None:
            return None, 0.0
        v, a = r
        d = ((self.v - v) ** 2).sum(1) + self.ASPECT_W * (self.a - a) ** 2
        i = int(np.argmin(d))
        lab = int(self.l[i])
        other = d[self.l != lab].min()
        conf = float(np.clip(1.0 - d[i] / max(other, 1e-6), 0.0, 1.0))
        return lab, conf


# ---------------------------------------------------------------- digit reading
def segment_digits(roi_bgr, up=3):
    """ROI -> list of binary glyph images (left to right), plus decimal-dot flag.
    The ROI is upscaled (cubic) first so small digits binarise with smoother edges."""
    v = roi_bgr.max(axis=2) if roi_bgr.ndim == 3 else roi_bgr
    if v.max() - v.min() < 40:  # no contrast: blank
        return [], False
    v = cv2.resize(v, None, fx=up, fy=up, interpolation=cv2.INTER_CUBIC)
    v = cv2.GaussianBlur(v, (0, 0), 0.25 * up)
    t, b = cv2.threshold(v, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    if (b > 0).mean() > 0.5:
        b = 255 - b
    # blur fills small counters (8, 0, 6, 9): threshold nearer the stroke core than Otsu's midpoint
    if (v[b > 0].mean() > v[b == 0].mean()):
        t2 = t + THR_BIAS * (np.percentile(v, 99.5) - t)
        b = (v > t2).astype(np.uint8) * 255
    n, lab, st, _ = cv2.connectedComponentsWithStats(b, connectivity=8)
    comps = [[st[i, 0], st[i, 1], st[i, 2], st[i, 3], {i}] for i in range(1, n) if st[i, 4] >= 6 * up * up]
    if not comps:
        return [], False
    # merge pieces of one glyph (e.g. a '4' split by blur): large x-overlap
    merged = True
    while merged:
        merged = False
        for i in range(len(comps)):
            for j in range(i + 1, len(comps)):
                a_, b_ = comps[i], comps[j]
                ov = min(a_[0] + a_[2], b_[0] + b_[2]) - max(a_[0], b_[0])
                if ov > 0.4 * min(a_[2], b_[2]) and max(a_[3], b_[3]) > 0.5 * b.shape[0] * 0.5:
                    x0, y0 = min(a_[0], b_[0]), min(a_[1], b_[1])
                    x1, y1 = max(a_[0] + a_[2], b_[0] + b_[2]), max(a_[1] + a_[3], b_[1] + b_[3])
                    comps[i] = [x0, y0, x1 - x0, y1 - y0, a_[4] | b_[4]]
                    del comps[j]
                    merged = True
                    break
            if merged:
                break
    H = max(c[3] for c in comps)
    big = [c for c in comps if c[3] >= 0.55 * H and c[3] > 0.2 * b.shape[0] and c[2] < 4 * c[3]]
    if not big:
        return [], False
    H = max(c[3] for c in big)
    big = [c for c in big if c[3] >= 0.6 * H]
    big.sort(key=lambda c: c[0])
    dot = any(c[3] < 0.3 * H and c[1] > b.shape[0] * 0.5 for c in comps if c not in big)
    glyphs = []
    for x, y, w, h, ids in big:
        g = np.isin(lab[y:y + h, x:x + w], list(ids)).astype(np.uint8) * 255
        if w > 1.05 * h:  # merged digits (blur): split on equal widths of a ~0.66*h glyph
            k = max(2, int(round(w / (0.66 * h))))
            for j in range(k):
                glyphs.append(g[:, j * w // k:(j + 1) * w // k])
        else:
            glyphs.append(g)
    return glyphs, dot


class TesseractReader:
    """Optional backend: needs the tesseract binary (not installed on t4)."""

    def __init__(self):
        if not shutil.which("tesseract"):
            raise RuntimeError("tesseract binary not found")

    def read(self, roi_bgr):
        v = roi_bgr.max(axis=2)
        t, b = cv2.threshold(v, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
        if (b > 0).mean() > 0.5:
            b = 255 - b
        b = cv2.copyMakeBorder(255 - b, 10, 10, 10, 10, cv2.BORDER_CONSTANT, value=255)
        ok, png = cv2.imencode(".png", b)  # in memory, piped on stdin: no image ever touches the disk
        out = subprocess.run(["tesseract", "stdin", "-", "--psm", "7", "-c",
                              "tessedit_char_whitelist=0123456789."], input=png.tobytes(),
                             capture_output=True).stdout.decode("ascii", "ignore")
        s = re.sub(r"[^0-9.]", "", out)
        return s, (0.6 if s else 0.0)


SEG7_GATE = 0.6  # worst per-digit 7-segment mismatch (0..7) under which a ROI is read as seven-segment style
SEG7_CONF = 0.5  # AND the weakest digit's confidence (1 - best/second-best cost) must reach this. Cost alone at 0.9 let 5.1% of
#                  ordinary-font crops through; 0.6 + 0.5 lets 0.67% through (synth set, 10,819 non-seg7 crops) and keeps 74% of seg7 crops.


def seg7_read(roi_bgr):
    """-> (text, conf) when the ROI fits a seven-segment display (seg7.py), else None."""
    import seg7
    text, conf, cost = seg7.read(roi_bgr)
    return (text, conf) if text and cost <= SEG7_GATE and conf >= SEG7_CONF else None


class Reader:
    def __init__(self, backend="glyph", templates=None, seg7=True):
        self.seg7 = seg7
        self.backend = backend
        self.clf = GlyphClassifier(templates) if backend == "glyph" else None
        self.tess = TesseractReader() if backend == "tesseract" else None

    def read_roi(self, roi_bgr):
        """-> (text, conf). text is digits (and '.' for tesseract backend)."""
        if self.tess:
            return self.tess.read(roi_bgr)
        if self.seg7:
            r = seg7_read(roi_bgr)
            if r:
                return r
        glyphs, _ = segment_digits(roi_bgr)
        if not glyphs:
            return "", 0.0
        out, confs = "", []
        for g in glyphs:
            d, c = self.clf.classify(g)
            if d is None:
                continue
            out += str(d)
            confs.append(c)
        return out, (min(confs) if confs else 0.0)


# ---------------------------------------------------------------- alarm colour
def alarm_state(canon, box, w=CANON_W, h=CANON_H):
    """Look at a thin band just inside the box edge: saturated red/yellow = alarm."""
    x, y, bw, bh = px(box, w, h)
    hsv = cv2.cvtColor(canon[y:y + bh, x:x + bw], cv2.COLOR_BGR2HSV)
    a, b = 3, 9
    bands = [hsv[a:b, :], hsv[bh - b:bh - a, :], hsv[:, a:b].transpose(1, 0, 2), hsv[:, bw - b:bw - a].transpose(1, 0, 2)]
    res = {"red": 0.0, "yellow": 0.0}
    for band in bands:
        H_, S, V = band[..., 0].astype(int), band[..., 1], band[..., 2]
        strong = (S > 140) & (V > 140)
        res["red"] += float((strong & ((H_ <= 8) | (H_ >= 172))).mean()) / 4
        res["yellow"] += float((strong & (H_ >= 15) & (H_ <= 35)).mean()) / 4
    for k in ("red", "yellow"):
        if res[k] > ALARM_FRAC:
            return k
    return "none"


# ---------------------------------------------------------------- pipeline
def parse_value(field, text):
    """Digits text -> number, or None when it is not one (empty, no digits, more than one '.', stray characters).
    A malformed read must never raise: one bad frame would end a multi-hour capture or the live reader."""
    if not text or not isinstance(text, str) or text.count(".") > 1:
        return None
    d = text.replace(".", "")
    if not d.isdigit():
        return None
    try:
        if field == "temp":
            if len(d) < 2:
                return None
            return float(text) if "." in text else int(d[:-1]) + int(d[-1]) / 10.0
        return int(d)
    except ValueError:
        return None


class Pipeline:
    def __init__(self, layout, backend="glyph", smooth=True, conf_min=0.12, templates=None, seg7=True):
        self.layout = load_layout(layout) if not isinstance(layout, dict) else layout
        self.reader = Reader(backend, templates, seg7)
        self.smooth, self.conf_min = smooth, conf_min
        self.hist = {f: deque(maxlen=5) for f in FIELDS}
        self.last_quad, self.misses = None, 0

    def canonical(self, img):
        """-> (masked canonical image or None, screen_ok). None = no trusted screen geometry: the caller emits
        nulls instead of reading a whole-frame resize (the header mask would sit in the wrong place)."""
        quad, ok = locate_screen(img)
        if ok:
            self.last_quad, self.misses = quad, 0
        else:
            self.misses += 1
            if self.last_quad is None or self.misses > MAX_STALE:
                self.last_quad = None  # camera may have moved: stop trusting the old quad
                return None, False
            quad = self.last_quad
        return mask_header(to_canonical(img, quad), self.layout), ok

    def null_row(self, ts):
        for h in self.hist.values():
            h.clear()
        return {"ts": ts, **{f: None for f in FIELDS}, "alarm": "none", "held": [],
                "conf_per_field": {k: 0.0 for k in FIELDS}, "low_conf": [], "map_implausible": False,
                "layout_id": self.layout["layout_id"], "screen_ok": False}

    def process(self, img, ts):
        canon, ok = self.canonical(img)
        if canon is None:
            return self.null_row(ts)
        return self.process_canonical(canon, ts, ok)

    def process_canonical(self, canon, ts, screen_ok=True):
        L = self.layout
        raw, conf = {}, {}
        for f in FIELDS:
            spec = L["fields"].get(f)
            if not spec:
                raw[f], conf[f] = None, 0.0
                continue
            if _hits(px(spec["roi"]), px(L["header"])):
                raise ValueError("ROI %s overlaps the masked header" % f)
            raw[f], conf[f] = self._read_field(canon, f, spec)
        held = []
        # per-field confidence flag: a value read below the template-score threshold (conf_min). Taken BEFORE smoothing, which
        # may re-emit a held median in its place. MAP is the small, low-resolution glyph on the v layouts (not enlarged on purpose).
        low_conf = [f for f in FIELDS if raw[f] is not None and conf[f] < self.conf_min]
        map_implausible = self._map_implausible(raw)
        vals = self._smooth(ts, raw, conf, held)
        self._consistency(vals, conf)
        held = [f for f in held if vals[f] is not None]
        alarm, abox = "none", None
        for name, box in L.get("alarm_boxes", {}).items():
            s = alarm_state(canon, box)
            if s == "red" or (s == "yellow" and alarm == "none"):
                alarm, abox = s, name
        row = {"ts": ts, **vals, "alarm": alarm, "held": held, "conf_per_field": {k: round(conf[k], 3) for k in FIELDS},
               "low_conf": low_conf, "map_implausible": map_implausible, "layout_id": L["layout_id"], "screen_ok": bool(screen_ok)}
        return row

    def _read_field(self, canon, f, spec):
        x, y, w, h = px(spec["roi"])
        text, c = self.reader.read_roi(canon[y:y + h, x:x + w].copy())
        v = parse_value(f, text)
        lo, hi = RANGES[f]
        if v is None or not (lo <= v <= hi):
            return None, 0.0
        return v, c

    def _smooth(self, ts, raw, conf, held=None):
        out = {}
        for f in FIELDS:
            v = raw[f]
            if v is not None:
                self.hist[f].append((ts, v, conf[f]))
            recent = [(t, x, c) for t, x, c in self.hist[f] if ts - t <= 5][-3:]
            if v is not None and conf[f] >= self.conf_min:
                out[f] = v
            elif self.smooth and recent:
                vs = sorted(x for _, x, _ in recent)
                out[f] = vs[len(vs) // 2]
                conf[f] = min(conf[f], HELD_CONF)
                if held is not None:
                    held.append(f)
            else:
                out[f] = None
        return out

    @staticmethod
    def _map_implausible(v):
        """True if MAP, sys and dia were all read and dia <= MAP <= sys does not hold. A check only: it never supplies a value."""
        s, d, m = v["nibp_sys"], v["nibp_dia"], v["nibp_map"]
        return m is not None and s is not None and d is not None and not (d <= m <= s)

    @staticmethod
    def _consistency(vals, conf):
        s, d, m = vals["nibp_sys"], vals["nibp_dia"], vals["nibp_map"]
        if s is not None and d is not None and d >= s:
            vals["nibp_sys"] = vals["nibp_dia"] = vals["nibp_map"] = None
            conf["nibp_sys"] = conf["nibp_dia"] = conf["nibp_map"] = 0.0
        elif m is not None and s is not None and d is not None and not (d <= m <= s):
            vals["nibp_map"] = None
            conf["nibp_map"] = 0.0


# ---------------------------------------------------------------- CLI
def ts_from_name(p):
    m = re.search(r"(\d{10,13})(?:\.(\d+))?", os.path.basename(p))
    if m:
        v = float(m.group(1))
        return v / 1000.0 if v > 1e11 else v
    return os.path.getmtime(p)


def iter_mjpeg(stream, max_buf=1 << 24, chunk=1 << 16):
    """Yield complete JPEG byte strings (SOI FFD8FF .. EOI FFD9) from a binary MJPEG stream, as they arrive.
    Entropy-coded data never contains a bare FFD9 (FF is stuffed with 00), so the first EOI after an SOI ends a frame."""
    buf = b""
    read = getattr(stream, "read1", stream.read)
    while True:
        data = read(chunk)
        if not data:
            return
        buf += data
        while True:
            a = buf.find(b"\xff\xd8\xff")
            if a < 0:
                buf = buf[-2:]
                break
            b = buf.find(b"\xff\xd9", a + 2)
            if b < 0:
                buf = buf[a:] if len(buf) - a < max_buf else b""
                break
            yield buf[a:b + 2]
            buf = buf[b + 2:]


def run_mjpeg(stream, pipe, out, clock=time.time):
    """Live mode: decode each frame in memory, stamp it on arrival, write one JSONL row. Returns the row count."""
    n = 0
    for jpg in iter_mjpeg(stream):
        img = cv2.imdecode(np.frombuffer(jpg, np.uint8), cv2.IMREAD_COLOR)
        if img is None:
            continue
        out.write(json.dumps(pipe.process(img, clock())) + "\n")
        out.flush()
        n += 1
    return n


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    src = ap.add_mutually_exclusive_group(required=True)
    src.add_argument("--glob", help="frame files (jpg/png), sorted by name")
    src.add_argument("--stdin-mjpeg", action="store_true",
                     help="live: MJPEG byte stream on stdin (ffmpeg ... -f mjpeg pipe:1); frames stay in memory")
    ap.add_argument("--layout", default="1", help="layout id or JSON path")
    ap.add_argument("--out", default="-", help="JSONL output (default stdout)")
    ap.add_argument("--reader", default="glyph", choices=["glyph", "tesseract"])
    ap.add_argument("--no-smooth", action="store_true")
    ap.add_argument("--no-seg7", action="store_true", help="do not try the seven-segment reader first")
    ap.add_argument("--templates", help="template .npz (e.g. from train_templates.py) instead of layouts/templates.npz")
    a = ap.parse_args(argv)
    pipe = Pipeline(a.layout, a.reader, smooth=not a.no_smooth, templates=a.templates, seg7=not a.no_seg7)
    out = sys.stdout if a.out == "-" else open(a.out, "w")
    if a.stdin_mjpeg:
        run_mjpeg(sys.stdin.buffer, pipe, out)
    else:
        for p in sorted(glob.glob(a.glob)):
            img = cv2.imread(p)
            if img is None:
                continue
            out.write(json.dumps(pipe.process(img, ts_from_name(p))) + "\n")
    if out is not sys.stdout:
        out.close()


if __name__ == "__main__":
    main()
