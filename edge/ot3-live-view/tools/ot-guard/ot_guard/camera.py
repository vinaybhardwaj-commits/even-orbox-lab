"""Camera access by USB port path. Open, grab, release; frames live in memory only."""
from __future__ import annotations

import glob
import socket
import struct
import threading
import time
from collections import deque

W, H = 640, 360


class CameraMissing(Exception):
    """port path not present (camera unplugged)."""


class CameraBusy(Exception):
    """device present but cannot be opened / streamed (held by another process)."""


class FeedStalled(CameraBusy):
    """the camera is present but its shared ot-cam feed is stale, empty or undecodable (counts as BUSY, not a fault)."""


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


SOCK_DIR = "/run/ot-vision"
STALE_S = 10.0           # a socket frame older than this is not a live view
ABSENT_FALLBACK_S = 300.0   # socket absent this long AND the device opens -> watch the device directly


class _SockClient:
    """Keeps only the newest JPEG from an ot-cam unix socket (u32 length + JPEG; zero length = no signal). Memory only."""

    def __init__(self, path, clock=time.monotonic):
        self.path, self._clock = path, clock
        self.jpeg = None
        self.stamp = None          # clock() when the newest message arrived
        self.connected = False
        self.last_up = clock()     # last time the socket was connected (or when we started looking)
        self._stop = threading.Event()
        threading.Thread(target=self._run, daemon=True, name="ot-guard-sock").start()

    @staticmethod
    def _recv(s, n):
        b = b""
        while len(b) < n:
            c = s.recv(n - len(b))
            if not c:
                raise OSError("eof")
            b += c
        return b

    def _run(self):
        while not self._stop.is_set():
            s = None
            try:
                s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                s.settimeout(15)
                s.connect(self.path)
                self.connected = True
                self.last_up = self._clock()
                while not self._stop.is_set():
                    (n,) = struct.unpack(">I", self._recv(s, 4))
                    if n > 8_000_000:
                        raise OSError("frame too large")
                    self.jpeg = self._recv(s, n) if n else None
                    self.stamp = self._clock()
                    self.last_up = self.stamp
            except OSError:
                pass
            finally:
                if self.connected:
                    self.last_up = self._clock()
                self.connected = False
                if s is not None:
                    s.close()
            self._stop.wait(1.0)

    def close(self):
        self._stop.set()


def decode_gray(jpeg):
    """JPEG bytes -> gray uint8 360x640, or None if it does not decode."""
    import cv2
    import numpy as np
    fr = cv2.imdecode(np.frombuffer(jpeg, dtype=np.uint8), cv2.IMREAD_GRAYSCALE)
    if fr is None:
        return None
    if fr.shape != (H, W):
        fr = cv2.resize(fr, (W, H), interpolation=cv2.INTER_AREA)
    return fr


class SockSource(Source):
    """Reads the newest frame from the single ot-cam owner of this camera (/run/ot-vision/<role>.sock) so the camera is
    never opened a second time. The device is opened directly (`fallback`) only if the socket has been absent for more
    than `absent_fallback_s` AND the device opens, so a dead ot-cam still gets watched.
    Raises CameraMissing (USB port gone), FeedStalled (socket frame stale/empty/undecodable: BUSY-like) or CameraBusy."""

    def __init__(self, port, path, fallback=None, stale_s=STALE_S, absent_fallback_s=ABSENT_FALLBACK_S, gap_s=0.5,
                 clock=time.monotonic, sleep=time.sleep, decode=decode_gray, resolve=resolve_path):
        self.port, self.path, self.fallback = port, path, fallback
        self.stale_s, self.absent_s, self.gap_s = stale_s, absent_fallback_s, gap_s
        self.clock, self.sleep, self.decode, self.resolve = clock, sleep, decode, resolve
        self._c = None
        self.used_fallback = False

    def _client(self):
        if self._c is None:
            self._c = _SockClient(self.path, self.clock)
        return self._c

    def _fresh(self, c):
        """-> jpeg bytes if the newest message is a real frame younger than stale_s, else raise FeedStalled."""
        if c.jpeg is None or c.stamp is None or self.clock() - c.stamp > self.stale_s:
            raise FeedStalled()
        return c.jpeg

    def grab(self):
        if self.resolve(self.port) is None:
            raise CameraMissing()
        c = self._client()
        for _ in range(60):                       # first call: give the new connection a moment to deliver a frame
            if c.stamp is not None or not c.connected and self.clock() - c.last_up > 1:
                break
            self.sleep(0.05)
        if not c.connected and self.clock() - c.last_up > self.absent_s:
            if self.fallback is not None:
                self.used_fallback = True
                return self.fallback.grab()       # raises CameraBusy/CameraMissing itself if the device does not open
            raise CameraBusy()
        if not c.connected and c.stamp is None:
            raise CameraBusy()                    # ot-cam not up yet: BUSY while we wait for it
        self.used_fallback = False
        first = self._fresh(c)
        self.sleep(self.gap_s)
        second = self._fresh(c)
        frames = [self.decode(first), self.decode(second)]
        if any(f is None for f in frames):
            raise FeedStalled()
        return frames
