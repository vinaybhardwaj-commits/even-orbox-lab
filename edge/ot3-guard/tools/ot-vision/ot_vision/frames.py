"""In-memory frame type and a latest-frame-wins fan-out. Nothing here touches disk."""
from __future__ import annotations

import threading
import time
from dataclasses import dataclass, field
from typing import Optional


@dataclass
class Frame:
    seq: int
    ts: float                 # monotonic seconds (source clock)
    rgb: "object"             # numpy uint8 (h, w, 3), analysis size
    jpeg: Optional[bytes] = None   # viewer-size JPEG if the source has one (memory only)
    jpeg_seq: int = 0


class Subscription:
    """One-slot mailbox: publishing overwrites an unread frame (counted as a drop). Never queues."""

    def __init__(self, name: str):
        self.name = name
        self._cv = threading.Condition()
        self._slot: Optional[Frame] = None
        self._closed = False
        self.delivered = 0
        self.dropped = 0

    def _put(self, f: Frame) -> None:
        with self._cv:
            if self._slot is not None:
                self.dropped += 1
            self._slot = f
            self._cv.notify()

    def get(self, timeout: float = 1.0) -> Optional[Frame]:
        with self._cv:
            if self._slot is None and not self._closed:
                self._cv.wait(timeout)
            f, self._slot = self._slot, None
            if f is not None:
                self.delivered += 1
            return f

    def close(self) -> None:
        with self._cv:
            self._closed = True
            self._cv.notify_all()

    @property
    def closed(self) -> bool:
        return self._closed


class FanOut:
    def __init__(self):
        self._lock = threading.Lock()
        self._subs: list[Subscription] = []

    def subscribe(self, name: str) -> Subscription:
        s = Subscription(name)
        with self._lock:
            self._subs.append(s)
        return s

    def unsubscribe(self, s: Subscription) -> None:
        s.close()
        with self._lock:
            if s in self._subs:
                self._subs.remove(s)

    def publish(self, f: Frame) -> None:
        with self._lock:
            subs = list(self._subs)
        for s in subs:
            s._put(f)

    def count(self) -> int:
        with self._lock:
            return len(self._subs)

    def stats(self) -> dict:
        with self._lock:
            return {s.name: {"delivered": s.delivered, "dropped": s.dropped} for s in self._subs}
