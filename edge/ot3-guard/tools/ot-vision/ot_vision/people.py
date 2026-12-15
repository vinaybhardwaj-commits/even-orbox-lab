"""L3 people: person detector behind an interface. ONNX Runtime CPU, YOLOv8-style single-class-0 output; else a stub.

The model file is never downloaded by this code (OrbOrch installs it; see README). Frames stay in memory.
"""
from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Optional, Protocol

import numpy as np

from .config import zone_of_point
from .frames import Frame

MODEL_ENV = "OT_VISION_PERSON_MODEL"
DEFAULT_MODEL = "/usr/local/share/ot-vision/models/person.onnx"


@dataclass
class Detection:
    conf: float
    cx: float   # normalised centre
    cy: float
    w: float
    h: float


class Detector(Protocol):
    state: str   # "ok" | "unavailable: <reason>"
    def detect(self, rgb) -> list: ...


class UnavailableDetector:
    def __init__(self, reason: str = "no model"):
        self.state = f"unavailable: {reason}"

    def detect(self, rgb) -> list:
        return []


def _iou(a, b) -> float:
    ax1, ay1, ax2, ay2 = a[0] - a[2] / 2, a[1] - a[3] / 2, a[0] + a[2] / 2, a[1] + a[3] / 2
    bx1, by1, bx2, by2 = b[0] - b[2] / 2, b[1] - b[3] / 2, b[0] + b[2] / 2, b[1] + b[3] / 2
    iw, ih = max(0.0, min(ax2, bx2) - max(ax1, bx1)), max(0.0, min(ay2, by2) - max(ay1, by1))
    inter = iw * ih
    u = a[2] * a[3] + b[2] * b[3] - inter
    return inter / u if u > 0 else 0.0


def decode_yolo(out: "np.ndarray", size: int, conf_thresh: float = 0.35, iou_thresh: float = 0.5) -> list:
    """out: (1, 4+nc, N) or (1, N, 4+nc); boxes cx,cy,w,h in input pixels; class 0 = person. Returns NMS'd Detections."""
    o = np.asarray(out)[0]
    if o.shape[0] > o.shape[1]:
        o = o.T                       # -> (4+nc, N)
    conf = o[4]                       # class 0 score
    keep = np.where(conf >= conf_thresh)[0]
    cand = sorted(((float(conf[i]), o[0, i] / size, o[1, i] / size, o[2, i] / size, o[3, i] / size) for i in keep), reverse=True)
    sel: list = []
    for c in cand:
        if all(_iou(c[1:], s[1:]) < iou_thresh for s in sel):
            sel.append(c)
    return [Detection(*s) for s in sel]


class OnnxPersonDetector:
    def __init__(self, model_path: str, size: int = 640, conf: float = 0.35):
        import onnxruntime as ort   # ImportError -> caller falls back to the stub
        self.size, self.conf = size, conf
        self._sess = ort.InferenceSession(model_path, providers=["CPUExecutionProvider"])
        self._in = self._sess.get_inputs()[0].name
        self.state = "ok"

    def detect(self, rgb) -> list:
        h, w = rgb.shape[:2]
        yi = (np.arange(self.size) * h // self.size)
        xi = (np.arange(self.size) * w // self.size)
        x = rgb[yi][:, xi].astype(np.float32).transpose(2, 0, 1)[None] / 255.0
        out = self._sess.run(None, {self._in: x})[0]
        return decode_yolo(out, self.size, self.conf)


def make_detector(model_path: Optional[str] = None) -> Detector:
    path = model_path or os.environ.get(MODEL_ENV) or DEFAULT_MODEL
    if not os.path.isfile(path):
        return UnavailableDetector(f"model file missing")
    try:
        return OnnxPersonDetector(path)
    except ImportError:
        return UnavailableDetector("onnxruntime not installed")
    except Exception as e:
        return UnavailableDetector(f"load failed: {type(e).__name__}")


class PeopleAnalyzer:
    kind = "people"

    def __init__(self, zones: dict, detector: Detector, hz: float = 2.0):
        from .analysis import _Gate
        self.zones, self.detector, self.gate = zones, detector, _Gate(hz)
        self._announced_unavailable = False

    def update(self, f: Frame) -> Optional[dict]:
        if not self.gate.ready(f.ts):
            return None
        if self.detector.state != "ok":
            if self._announced_unavailable:
                return None
            self._announced_unavailable = True
            return {"kind": "people", "detector": self.detector.state, "count": None, "zones": {}, "conf": None}
        dets = self.detector.detect(f.rgb)
        per = {n: 0 for n in self.zones}
        for d in dets:
            for z in zone_of_point(self.zones, d.cx, d.cy):
                per[z] += 1
        return {"kind": "people", "detector": "ok", "count": len(dets), "zones": per,
                "conf": round(max((d.conf for d in dets), default=0.0), 2)}
