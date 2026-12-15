"""L1 light (1 Hz) and L2 motion (2 Hz). Pure functions of frames; rate-limited on frame timestamps."""
from __future__ import annotations

from typing import Optional

import numpy as np

from .config import zone_masks
from .frames import Frame

W = np.array([0.299, 0.587, 0.114], dtype=np.float32)


def luma(rgb) -> "np.ndarray":
    return (rgb[::2, ::2].astype(np.float32) @ W)   # 2x subsample, float luma 0..255


class _Gate:
    def __init__(self, hz: float):
        self.dt = 1.0 / hz
        self.next: Optional[float] = None

    def ready(self, ts: float) -> bool:
        if self.next is None or ts >= self.next:
            self.next = ts + self.dt
            return True
        return False

    def reset(self) -> None:
        self.next = None


class LightAnalyzer:
    kind = "light"

    def __init__(self, zones: dict, hz: float = 1.0, dark_below: float = 20.0, lamp_above: float = 60.0):
        self.zones, self.gate = zones, _Gate(hz)
        self.dark_below, self.lamp_above = dark_below, lamp_above
        self._masks = None
        self.frames = 0
        self.dark_frames = 0

    def update(self, f: Frame) -> Optional[dict]:
        if not self.gate.ready(f.ts):
            return None
        y = luma(f.rgb)
        if self._masks is None or next(iter(self._masks.values())).shape != y.shape:
            self._masks = zone_masks(self.zones, *y.shape)
        mean = float(y.mean())
        zl = {n: round(float(y[m].mean()) if m.any() else 0.0, 1) for n, m in self._masks.items()}
        dark = mean < self.dark_below
        self.frames += 1
        self.dark_frames += dark
        return {"kind": "light", "luma": round(mean, 1), "zones": zl, "lamp_on": mean >= self.lamp_above, "dark": dark}

    @property
    def dark_pct(self) -> float:
        return round(100.0 * self.dark_frames / self.frames, 1) if self.frames else 0.0


class MotionAnalyzer:
    kind = "motion"

    def __init__(self, zones: dict, hz: float = 2.0, diff_thresh: int = 25, moving_frac: float = 0.01, use_cv2: bool = True):
        self.zones, self.gate = zones, _Gate(hz)
        self.diff_thresh, self.moving_frac = diff_thresh, moving_frac
        self._prev = None
        self._masks = None
        self._mog = None
        self.method = "framediff"
        if use_cv2:
            try:
                import cv2  # type: ignore
                self._cv2 = cv2
                self._mog = cv2.createBackgroundSubtractorMOG2(history=120, varThreshold=32, detectShadows=False)
                self.method = "mog2"
            except Exception:
                self._mog = None

    def update(self, f: Frame) -> Optional[dict]:
        if not self.gate.ready(f.ts):
            return None
        y = luma(f.rgb)
        if self._masks is None or next(iter(self._masks.values())).shape != y.shape:
            self._masks = zone_masks(self.zones, *y.shape)
        if self._mog is not None:
            fg = self._mog.apply(y.astype(np.uint8)) > 0
            if self._prev is None:
                self._prev = True
                return None
        else:
            prev, self._prev = self._prev, y
            if prev is None:
                return None
            fg = np.abs(y - prev) > self.diff_thresh
        frac = float(fg.mean())
        zf = {n: round(float(fg[m].mean()) if m.any() else 0.0, 4) for n, m in self._masks.items()}
        return {"kind": "motion", "fraction": round(frac, 4), "zones": zf, "moving": frac >= self.moving_frac,
                "method": self.method}

    def reset(self) -> None:
        """Call after a reopen: the previous frame is from another exposure."""
        self._prev = None
        self.gate.reset()
