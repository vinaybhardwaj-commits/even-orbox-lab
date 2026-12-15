"""Events only: JSONL per camera per day under <root>/events/<cam>/<YYYY-MM-DD>.jsonl. Never frames."""
from __future__ import annotations

import json
import threading
import time
from datetime import datetime, timezone, timedelta
from pathlib import Path
from typing import Optional

IST = timezone(timedelta(hours=5, minutes=30))


class EventSink:
    def __init__(self, root: Path, cam: str, now=None):
        self.dir = Path(root) / "events" / cam
        self.cam = cam
        self._now = now or (lambda: datetime.now(IST))
        self._lock = threading.Lock()
        self.last: dict = {}
        self.count = 0
        self.last_ts: Optional[str] = None

    def emit(self, kind: str, **fields) -> dict:
        t = self._now()
        ev = {"ts": t.isoformat(timespec="milliseconds"), "cam": self.cam, "kind": kind, **fields}
        line = json.dumps(ev, separators=(",", ":"), sort_keys=False) + "\n"
        with self._lock:
            self.dir.mkdir(parents=True, exist_ok=True)
            with open(self.dir / f"{t.strftime('%Y-%m-%d')}.jsonl", "a", encoding="utf-8") as f:
                f.write(line)
            self.last[kind] = ev
            self.count += 1
            self.last_ts = ev["ts"]
        return ev


def latest_events(root: Path, cam: str, kinds=("light", "motion", "people"), tail_bytes: int = 65536) -> dict:
    """Newest event per kind from the most recent day file(s) (reads only the tail)."""
    d = Path(root) / "events" / cam
    out: dict = {}
    if not d.is_dir():
        return out
    for fp in sorted(d.glob("*.jsonl"), reverse=True)[:2]:
        try:
            size = fp.stat().st_size
            with open(fp, "rb") as f:
                f.seek(max(0, size - tail_bytes))
                lines = f.read().splitlines()
        except OSError:
            continue
        for raw in reversed(lines):
            try:
                ev = json.loads(raw)
            except ValueError:
                continue
            k = ev.get("kind")
            if k in kinds and k not in out:
                out[k] = ev
        if len(out) == len(kinds):
            break
    return out
