"""Cheap local gate: tiny grayscale thumbnails + mean abs difference decide when the model is worth asking."""
import cv2
import numpy as np

THUMB = (32, 18)
CHANGE_THR = 4.0      # mean abs diff on 0..255 over the thumbnail
MIN_GAP_S = 60        # at most one model look per 60 s when changed
MAX_GAP_S = 300       # at least one every 5 min otherwise


def thumb(jpeg_bytes):
    if not jpeg_bytes:
        return None
    try:
        img = cv2.imdecode(np.frombuffer(jpeg_bytes, np.uint8), cv2.IMREAD_GRAYSCALE)
        if img is None or img.size == 0:
            return None
        return cv2.resize(img, THUMB, interpolation=cv2.INTER_AREA).astype(np.float32)
    except cv2.error:
        return None


def diff(a, b):
    if a is None or b is None:
        return 255.0
    return float(np.mean(np.abs(a - b)))


class Gate:
    """Holds the thumbnails of the frames at the last model look. should_ask(now_s, thumbs{cam: arr}) -> (bool, reason)."""

    def __init__(self, thr=CHANGE_THR, min_gap=MIN_GAP_S, max_gap=MAX_GAP_S):
        self.thr, self.min_gap, self.max_gap = thr, min_gap, max_gap
        self.last_t = None
        self.last = {}

    def changed(self, thumbs):
        if not self.last:
            return True
        return any(diff(self.last.get(c), t) > self.thr for c, t in thumbs.items())

    def should_ask(self, now_s, thumbs):
        if self.last_t is None:
            return True, "first"
        gap = now_s - self.last_t
        if gap >= self.max_gap:
            return True, "max_gap"
        if gap >= self.min_gap and self.changed(thumbs):
            return True, "changed"
        return False, "quiet"

    def asked(self, now_s, thumbs):
        self.last_t, self.last = now_s, dict(thumbs)
