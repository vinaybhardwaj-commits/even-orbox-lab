"""Synthetic camera for tests and CPU estimates. Frames are numpy arrays built in memory."""
from __future__ import annotations

import time
from typing import Callable, Optional

import numpy as np

from .frames import Frame

# A minimal valid 1x1 JPEG, as bytes in source (not read from disk).
TINY_JPEG = bytes.fromhex(
    "ffd8ffe000104a46494600010100000100010000ffdb004300080606070605080707070909080a0c140d0c0b0b0c1912130f141d1a1f1e1d1a1c1c"
    "20242e2720222c231c1c2837292c30313434341f27393d38323c2e333432ffc0000b080001000101011100ffc4001f0000010501010101010100000000"
    "00000000010203040506070809 0a0bffc400b5100002010303020403050504040000017d01020300041105122131410613516107227114328191a1"
    "082342b1c11552d1f02433627282090a161718191a25262728292a3435363738393a434445464748494a535455565758595a636465666768696a7374"
    "75767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2"
    "e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9faffda0008010100003f00fbfcffd9".replace(" ", ""))


def synth(kind: str, w: int = 640, h: int = 360, t: int = 0) -> "np.ndarray":
    f = np.zeros((h, w, 3), dtype=np.uint8)
    if kind == "dark":
        f[:] = 5
    elif kind == "bright":
        f[:] = 200
    elif kind == "moving":
        f[:] = 40
        x = (t * 40) % (w - 80)
        f[100:180, x:x + 80] = 230
    elif kind == "mid":
        f[:] = 40
    return f


class FakeSource:
    """Emits `n` frames (None = endless) with a virtual clock advancing 1/fps per frame; no sleeping unless realtime."""

    def __init__(self, kind: str = "moving", n: Optional[int] = None, fps: float = 5.0, w: int = 640, h: int = 360,
                 realtime: bool = False, kinds: Optional[Callable[[int], str]] = None, t0: float = 0.0):
        self.kind, self.n, self.fps, self.w, self.h = kind, n, fps, w, h
        self.realtime, self.kinds = realtime, kinds
        self.i = 0
        self.t0 = t0
        self.closed = False

    def read(self) -> Optional[Frame]:
        if self.closed or (self.n is not None and self.i >= self.n):
            return None
        i = self.i
        self.i += 1
        if self.realtime:
            time.sleep(1.0 / self.fps)
        k = self.kinds(i) if self.kinds else self.kind
        return Frame(i + 1, self.t0 + i / self.fps, synth(k, self.w, self.h, i), TINY_JPEG, i + 1)

    def close(self) -> None:
        self.closed = True
