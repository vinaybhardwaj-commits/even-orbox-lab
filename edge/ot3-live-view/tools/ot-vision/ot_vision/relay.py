"""Pi -> ORB3 camera relay. Memory only, latest-frame-wins, ~5 fps, TCP bound ONLY to the Pi's tailnet IP.

Wire protocol (all integers big-endian):
  server -> client : 16-byte random nonce
  client -> server : u8 len(role) | role | 32-byte HMAC-SHA256(token, b"OTR1" + nonce + role)
  then, for a camera role : endless  u32 length | JPEG        (length 0 = "no signal", the receiver drops its frame)
       for role "@health" : one       u32 length | JSON bytes, then the server closes
A wrong or missing MAC closes the connection at once with no reply; the token never crosses the wire.
Nothing here writes a file: frames are held in one variable per role and sent from there.
"""
from __future__ import annotations

import hmac
import hashlib
import json
import os
import secrets
import socket
import struct
import threading
import time
from typing import Callable, Optional

from .jpegsock import JpegClient, JpegServer
from .viewer import check_bind

MAGIC = b"OTR1"
HEALTH_ROLE = "@health"
NONCE_LEN = 16
MAC_LEN = 32
MAX_JPEG = 8_000_000
MAX_HEALTH = 65_536
MIN_TOKEN = 16
RELAY_PORT = 8481
FRESH_S = 5.0            # a local socket frame older than this is not sent as live (no-signal instead)


def mac(token: bytes, nonce: bytes, role: bytes) -> bytes:
    return hmac.new(token, MAGIC + nonce + role, hashlib.sha256).digest()


def load_token(path: str, require_root: bool = True) -> bytes:
    """Token file: one secret of >= 16 chars. Must be root-owned with no group/other bits (unless a systemd credential)."""
    st = os.stat(path)
    if require_root and (st.st_uid != 0 or st.st_mode & 0o077):
        raise PermissionError("relay token file must be owned by root with no group/other access")
    with open(path, "rb") as f:
        tok = f.read().strip()
    if len(tok) < MIN_TOKEN:
        raise ValueError(f"relay token must be at least {MIN_TOKEN} characters")
    return tok


def _recv(s: socket.socket, n: int) -> bytes:
    b = b""
    while len(b) < n:
        c = s.recv(n - len(b))
        if not c:
            raise OSError("eof")
        b += c
    return b


class RelayServer:
    """Serves the Pi's role sockets (and a tiny health JSON) to authenticated clients."""

    def __init__(self, host: str, port: int, token: bytes, roles: dict, health_path: Optional[str] = None,
                 fps: float = 5.0, allow_loopback: bool = False, max_conns: int = 6, hs_timeout: float = 5.0,
                 send_timeout: float = 3.0, client_factory: Callable = JpegClient):
        check_bind(host, allow_loopback)          # tailscale address only; never a wildcard
        if len(token) < MIN_TOKEN:
            raise ValueError(f"relay token must be at least {MIN_TOKEN} characters")
        self.token, self.health_path = token, health_path
        self.dt, self.hs_timeout, self.send_timeout = 1.0 / fps, hs_timeout, send_timeout
        self._slots = threading.BoundedSemaphore(max_conns)
        self._stop = threading.Event()
        self.rejected = 0
        self.sources = {r: client_factory(p) for r, p in roles.items()}
        self._srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self._srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self._srv.bind((host, port))
        self.port = self._srv.getsockname()[1]
        self._srv.listen(8)
        self._srv.settimeout(0.5)
        self._t = threading.Thread(target=self._accept, daemon=True, name="ot-relay-accept")

    def start(self) -> "RelayServer":
        self._t.start()
        return self

    def _accept(self) -> None:
        while not self._stop.is_set():
            try:
                c, _ = self._srv.accept()
            except socket.timeout:
                continue
            except OSError:
                return
            if not self._slots.acquire(blocking=False):
                c.close()
                continue
            threading.Thread(target=self._handle, args=(c,), daemon=True, name="ot-relay-conn").start()

    def _handshake(self, c: socket.socket) -> Optional[str]:
        try:
            c.settimeout(self.hs_timeout)
            nonce = secrets.token_bytes(NONCE_LEN)
            c.sendall(nonce)
            (n,) = _recv(c, 1)
            role = _recv(c, n) if 0 < n <= 32 else b""
            got = _recv(c, MAC_LEN)
        except OSError:
            return None
        if not role or not hmac.compare_digest(got, mac(self.token, nonce, role)):
            self.rejected += 1
            return None
        return role.decode("ascii", "replace")

    def _handle(self, c: socket.socket) -> None:
        try:
            role = self._handshake(c)
            if role is None:
                return
            c.settimeout(self.send_timeout)
            try:
                c.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 131072)    # small: back-pressure shows quickly
            except OSError:
                pass
            if role == HEALTH_ROLE:
                body = b"{}"
                if self.health_path:
                    try:
                        with open(self.health_path, "rb") as f:
                            body = f.read(MAX_HEALTH + 1)
                        if len(body) > MAX_HEALTH:
                            body = b"{}"
                    except OSError:
                        body = b"{}"
                c.sendall(struct.pack(">I", len(body)) + body)
                return
            src = self.sources.get(role)
            if src is None:
                return
            last = None
            while not self._stop.is_set():
                seq, jpeg = src.latest()
                live = jpeg is not None and src.connected and time.monotonic() - src.stamp < FRESH_S
                key = (seq, live)
                if key != last:
                    last = key
                    j = jpeg if live else b""
                    # a send that cannot finish within send_timeout (slow link) ends the connection: nothing is queued
                    c.sendall(struct.pack(">I", len(j)) + j)
                time.sleep(self.dt)
        except OSError:
            pass
        finally:
            try:
                c.close()
            finally:
                self._slots.release()

    def close(self) -> None:
        self._stop.set()
        if self._t.is_alive():
            self._t.join(timeout=2)         # accept() wakes every 0.5 s; the listening socket is released before we return
        try:
            self._srv.close()
        except OSError:
            pass
        for s in self.sources.values():
            s.close()


def fetch_health(host: str, port: int, token: bytes, timeout: float = 4.0) -> dict:
    """One short authenticated request for the Pi's guard health JSON. {} on any failure."""
    try:
        with socket.create_connection((host, port), timeout=timeout) as s:
            s.settimeout(timeout)
            nonce = _recv(s, NONCE_LEN)
            role = HEALTH_ROLE.encode()
            s.sendall(bytes([len(role)]) + role + mac(token, nonce, role))
            (n,) = struct.unpack(">I", _recv(s, 4))
            if n > MAX_HEALTH:
                return {}
            d = json.loads(_recv(s, n))
            return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


class RelayPuller:
    """ORB3 side: pulls one role from the Pi relay and republishes it on a local unix socket (JpegServer)."""

    def __init__(self, host: str, port: int, token: bytes, role: str, sock_path: str, fps: float = 5.0,
                 stale_s: float = 5.0, connect_timeout: float = 5.0, serve: bool = True):
        self.host, self.port, self.token, self.role = host, port, token, role
        self.stale_s, self.connect_timeout = stale_s, connect_timeout
        self._latest: tuple = (0, None)
        self._rx = 0.0
        self.connected = False
        self.frames = 0
        self._stop = threading.Event()
        self.server = JpegServer(sock_path, lambda: self._latest, fps) if serve else None
        self._threads = [threading.Thread(target=self._run, daemon=True, name=f"ot-pull-{role}"),
                         threading.Thread(target=self._watch, daemon=True, name=f"ot-pull-watch-{role}")]

    def latest(self) -> tuple:
        return self._latest

    def _set(self, jpeg: Optional[bytes]) -> None:
        self._latest = (self._latest[0] + 1, jpeg)

    def start(self) -> "RelayPuller":
        for t in self._threads:
            t.start()
        return self

    def _watch(self) -> None:
        """No frame for stale_s (relay or Pi camera stalled): publish no-signal so viewers never see an old frame as live."""
        while not self._stop.wait(0.5):
            if self._latest[1] is not None and time.monotonic() - self._rx > self.stale_s:
                self._set(None)

    def _run(self) -> None:
        delay = 1.0
        while not self._stop.is_set():
            s = None
            try:
                s = socket.create_connection((self.host, self.port), timeout=self.connect_timeout)
                s.settimeout(10)
                nonce = _recv(s, NONCE_LEN)
                r = self.role.encode()
                s.sendall(bytes([len(r)]) + r + mac(self.token, nonce, r))
                self.connected = True
                while not self._stop.is_set():
                    (n,) = struct.unpack(">I", _recv(s, 4))
                    if n > MAX_JPEG:
                        raise OSError("frame too large")
                    j = _recv(s, n) if n else None
                    self._rx = time.monotonic()
                    self.frames += 1
                    delay = 1.0
                    self._set(j)
            except OSError:
                pass
            finally:
                self.connected = False
                if s is not None:
                    s.close()
            if self._latest[1] is not None:
                self._set(None)
            self._stop.wait(delay)
            delay = min(delay * 2, 15.0)

    def close(self) -> None:
        self._stop.set()
        if self.server:
            self.server.close()
