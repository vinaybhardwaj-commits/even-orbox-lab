"""Memory-only hand-off of viewer JPEGs from ot-cam to ot-view over a unix socket: u32 length + JPEG, latest-wins."""
from __future__ import annotations

import os
import socket
import struct
import threading
import time
from typing import Callable, Optional


class JpegServer:
    """Serves the newest JPEG of a camera to each connected client; slow clients skip frames."""

    def __init__(self, path: str, get_latest: Callable[[], tuple], fps: float = 5.0):
        self.path, self._get, self._dt = path, get_latest, 1.0 / fps
        self._stop = threading.Event()
        try:
            os.unlink(path)
        except FileNotFoundError:
            pass
        self._srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self._srv.bind(path)
        os.chmod(path, 0o660)
        self._srv.listen(4)
        self._srv.settimeout(0.5)
        self.clients = 0
        threading.Thread(target=self._accept, daemon=True, name="ot-jpegsock").start()

    def _accept(self) -> None:
        while not self._stop.is_set():
            try:
                c, _ = self._srv.accept()
            except (socket.timeout, OSError):
                continue
            threading.Thread(target=self._serve, args=(c,), daemon=True).start()

    def _serve(self, c: socket.socket) -> None:
        self.clients += 1
        last = -1
        try:
            c.settimeout(5)
            while not self._stop.is_set():
                seq, jpeg = self._get()
                if seq != last:
                    last = seq
                    # a zero-length frame means "no signal": the client drops its copy (F9)
                    c.sendall(struct.pack(">I", len(jpeg or b"")) + (jpeg or b""))
                time.sleep(self._dt)
        except OSError:
            pass
        finally:
            self.clients -= 1
            c.close()

    def close(self) -> None:
        self._stop.set()
        try:
            self._srv.close()
            os.unlink(self.path)
        except OSError:
            pass


class JpegClient:
    """Keeps only the newest JPEG received. Reconnects forever."""

    def __init__(self, path: str):
        self.path = path
        self.jpeg: Optional[bytes] = None
        self.seq = 0
        self.connected = False
        self.stamp = 0.0
        self._stop = threading.Event()
        threading.Thread(target=self._run, daemon=True, name="ot-jpegclient").start()

    def _recv(self, s, n):
        b = b""
        while len(b) < n:
            c = s.recv(n - len(b))
            if not c:
                raise OSError("eof")
            b += c
        return b

    def _run(self) -> None:
        while not self._stop.is_set():
            try:
                s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
                s.settimeout(10)
                s.connect(self.path)
                self.connected = True
                while not self._stop.is_set():
                    (n,) = struct.unpack(">I", self._recv(s, 4))
                    if n > 8_000_000:
                        raise OSError("frame too large")
                    self.jpeg = self._recv(s, n) if n else None
                    self.seq += 1
                    self.stamp = time.monotonic()
            except OSError:
                pass
            finally:
                self.connected = False
            self._stop.wait(1.0)

    def latest(self) -> tuple:
        return self.seq, self.jpeg

    def close(self) -> None:
        self._stop.set()
