"""Camera access by USB port path. Open, grab, release; frames live in memory only."""
from __future__ import annotations

import glob
import time
from collections import deque

W, H = 640, 360


class CameraMissing(Exception):
    """port path not present (camera unplugged)."""


class CameraBusy(Exception):
    """device present but cannot be opened / streamed (held by another process)."""


class Source:
    def grab(self):
        """-> list of 2 gray uint8 frames (HxW=360x640), 0.5 s apart."""
        raise NotImplementedError


class FakeSource(Source):
    """Test source. `items` is a list; each item is a gray frame | [frame, frame] | 'missing' | 'busy' | Exception.
    The last item repeats forever."""

    def __init__(self, items):
        self.items = deque(items)
        self.calls = 0

    def push(self, item):
        self.items.append(item)

    def grab(self):
        self.calls += 1
        item = self.items[0] if len(self.items) == 1 else self.items.popleft()
        if isinstance(item, str):
            raise CameraMissing() if item == "missing" else CameraBusy()
        if isinstance(item, Exception):
            raise item
        return list(item) if isinstance(item, (list, tuple)) else [item, item]


def resolve_path(port: str) -> str | None:
    # sysfs port path (e.g. "3-8", "1-1.2") -> /dev/videoN of interface 1.0, lowest index (capture node)
    nodes = sorted(glob.glob(f"/sys/bus/usb/devices/{port}:1.0/video4linux/video*"),
                   key=lambda n: int(n.rsplit("video", 1)[1]))
    return "/dev/" + nodes[0].rsplit("/", 1)[1] if nodes else None


class V4LSource(Source):
    def __init__(self, port, warm_frames=40, warm_s=1.5, gap_s=0.5, sleep=time.sleep):
        self.port, self.warm_frames, self.warm_s, self.gap_s, self.sleep = port, warm_frames, warm_s, gap_s, sleep

    def _read_gray(self, cv2, cap):
        ok, fr = cap.read()
        if not ok or fr is None:
            return None
        if fr.ndim == 3:
            fr = cv2.cvtColor(fr, cv2.COLOR_BGR2GRAY)
        if fr.shape != (H, W):
            fr = cv2.resize(fr, (W, H), interpolation=cv2.INTER_AREA)
        return fr

    def grab(self):
        import cv2
        path = resolve_path(self.port)
        if path is None:
            raise CameraMissing()
        cap = cv2.VideoCapture(path, cv2.CAP_V4L2)
        try:
            if not cap.isOpened():
                raise CameraBusy()
            cap.set(cv2.CAP_PROP_FOURCC, cv2.VideoWriter_fourcc(*"MJPG"))
            cap.set(cv2.CAP_PROP_FRAME_WIDTH, W)
            cap.set(cv2.CAP_PROP_FRAME_HEIGHT, H)
            t0, n, good = time.monotonic(), 0, 0
            while n < self.warm_frames or time.monotonic() - t0 < self.warm_s:
                if cap.grab():  # dequeue only: no JPEG decode during warm-up (keeps CPU low)
                    good += 1
                n += 1
                if time.monotonic() - t0 > 6 and good == 0:
                    raise CameraBusy()
            first = self._read_gray(cv2, cap)
            self.sleep(self.gap_s)
            second = self._read_gray(cv2, cap)
            frames = [f for f in (first, second) if f is not None]
            if not frames:
                raise CameraBusy()
            return frames if len(frames) == 2 else [frames[0], frames[0]]
        finally:
            cap.release()
