"""health.json per camera every 30 s: <root>/health/<cam>/health.json, written atomically (small JSON, no frames)."""
from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path


class HealthWriter:
    def __init__(self, root: Path, cam: str, snapshot, interval: float = 30.0):
        self.path = Path(root) / "health" / cam / "health.json"
        self._snapshot, self._interval = snapshot, interval
        self._stop = threading.Event()
        self._t = None

    def write_once(self) -> dict:
        d = self._snapshot()
        d["written_at"] = time.time()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_name("health.json.tmp")
        tmp.write_text(json.dumps(d, separators=(",", ":")))
        os.replace(tmp, self.path)
        return d

    def start(self) -> None:
        def run():
            while not self._stop.wait(self._interval):
                try:
                    self.write_once()
                except Exception:
                    pass
        self._t = threading.Thread(target=run, daemon=True, name="ot-health")
        self._t.start()

    def stop(self) -> None:
        self._stop.set()
        if self._t is not None and self._t is not threading.current_thread():
            self._t.join(timeout=5)
