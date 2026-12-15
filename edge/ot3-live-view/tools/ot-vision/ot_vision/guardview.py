"""ot-guard state per camera for the viewer: the local public health file plus the Pi's, pulled over the relay token channel.
Numbers and states only (state, shift_px); held in memory, never written."""
from __future__ import annotations

import json
import threading
import time
from typing import Optional

from .relay import fetch_health

STALE_S = 180.0          # a guard health older than this is shown as "(old)": the guard runs every 60 s


def summarize(health: dict, now: Optional[float] = None) -> dict:
    now = time.time() if now is None else now
    ts = health.get("ts")
    stale = not isinstance(ts, (int, float)) or now - ts > STALE_S
    out = {}
    for role, v in (health.get("roles") or {}).items():
        if not isinstance(v, dict) or not isinstance(v.get("state"), str):
            continue
        sp = v.get("shift_px")
        out[str(role)] = {"state": v["state"][:20], "shift_px": round(sp, 1) if isinstance(sp, (int, float)) else None, "stale": stale}
    return out


class GuardHealth:
    def __init__(self, local_path: Optional[str] = None, relay: Optional[tuple] = None, poll_s: float = 10.0):
        self.local_path, self.relay, self.poll_s = local_path, relay, poll_s     # relay = (host, port, token_bytes)
        self._remote: dict = {}
        self._local: dict = {}
        self._local_at = 0.0
        self._stop = threading.Event()
        if relay:
            threading.Thread(target=self._poll, daemon=True, name="ot-guard-health").start()

    def _poll(self) -> None:
        while True:
            h = fetch_health(*self.relay)
            self._remote = summarize(h) if h else {}
            if self._stop.wait(self.poll_s):
                return

    def __call__(self) -> dict:
        if self.local_path and time.monotonic() - self._local_at > 2.0:
            self._local_at = time.monotonic()
            try:
                with open(self.local_path, "rb") as f:
                    self._local = summarize(json.loads(f.read(65536)))
            except (OSError, ValueError):
                self._local = {}
        return {**self._remote, **self._local}

    def close(self) -> None:
        self._stop.set()
