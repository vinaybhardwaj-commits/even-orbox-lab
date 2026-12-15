"""ntfy notifier. Alert text is built ONLY from allow-listed fields: host, role, kind, numbers, IST time."""
from __future__ import annotations

import math
import re
import time
import urllib.request
from datetime import datetime, timedelta, timezone

IST = timezone(timedelta(hours=5, minutes=30))

# kind -> (title text, priority, ntfy tag). ASCII only (HTTP headers).
KINDS = {
    "moved": ("moved/fallen", "high", "rotating_light"),
    "lost": ("view lost (blocked, face-down or fallen)", "high", "warning"),
    "drift": ("slow drift (mount sagging)", "default", "warning"),
    "disconnected": ("camera disconnected", "high", "rotating_light"),
    "unavailable": ("camera unavailable", "default", "warning"),
    "feed_stalled": ("camera feed stalled", "default", "warning"),
    "recovered": ("recovered", "default", "white_check_mark"),
    "mic_fall": ("possible roof-mic fall (impact + level change)", "high", "rotating_light"),
    "mic_changed": ("roof mic sound changed - check mount", "high", "warning"),
    "mic_disconnected": ("roof mic disconnected", "high", "rotating_light"),
    "mic_stopped": ("roof recorder stopped", "high", "rotating_light"),
    "dark": ("view dark (lens covered or fallen face-down)", "high", "rotating_light"),
    "dark_long": ("view dark for 12 h", "default", "warning"),
    "dark_lost": ("view lost/dark (blocked, covered or fallen)", "high", "warning"),
    "nobaseline": ("no baseline - camera not watched", "default", "warning"),
    "error": ("guard check failing", "default", "warning"),
    "baseline_failed": ("baseline request failed", "default", "warning"),
    "test": ("notify test", "default", "bell"),
}
NUMBER_KEYS = (
    "matched", "shift_px", "rot_deg", "scale", "luma", "inliers", "count",
    "floor_db", "base_floor_db", "ratio_db", "base_ratio_db", "peak_db", "ref_floor_db", "minutes",
)
_SAFE = re.compile(r"^[A-Za-z0-9._-]{1,32}$")


def ist_str(ts: float) -> str:
    return datetime.fromtimestamp(ts, IST).strftime("%Y-%m-%d %H:%M:%S")


def _safe(s) -> str:
    s = str(s)
    return s if _SAFE.match(s) else "?"


def format_alert(alert: dict) -> tuple[str, str, str, str]:
    """-> (title, body, priority, tags). Reads only host, role, kind, numbers, ts from the alert."""
    kind = alert.get("kind")
    text, prio, tag = KINDS.get(kind, ("alert", "default", "warning"))
    host, role = _safe(alert.get("host")), _safe(alert.get("role"))
    nums = alert.get("numbers") or {}
    parts = [f"host={host}", f"role={role}", f"state={_safe(kind)}"]
    for k in NUMBER_KEYS:
        v = nums.get(k)
        if isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v):
            parts.append(f"{k}={v:.2f}" if isinstance(v, float) else f"{k}={v}")
    parts.append(f"at {ist_str(float(alert.get('ts', 0)))} IST")
    return f"OT3 {role}: {text}", " ".join(parts), prio, tag


class Notifier:
    def __init__(self, url, opener=None, sleep=time.sleep, retries=3, backoff=(1.0, 3.0, 9.0), timeout=10):
        self.url, self.sleep, self.retries, self.backoff, self.timeout = url, sleep, retries, backoff, timeout
        self.opener = opener or urllib.request.urlopen

    def send(self, alert: dict) -> bool:
        if not self.url:
            return False
        title, body, prio, tag = format_alert(alert)
        for i in range(self.retries):
            try:
                req = urllib.request.Request(
                    self.url, data=body.encode("utf-8"), method="POST",
                    headers={"Title": title, "Priority": prio, "Tags": tag})
                with self.opener(req, timeout=self.timeout) as r:
                    if 200 <= getattr(r, "status", 200) < 300:
                        return True
            except Exception:  # never log the URL / exception text (the topic is in the URL)
                pass
            if i < self.retries - 1:
                self.sleep(self.backoff[min(i, len(self.backoff) - 1)])
        return False


def flush(queue: list, notifier: Notifier) -> list:
    """Send queued alerts in order; stop at the first failure. Returns what is still queued."""
    queue = list(queue)
    while queue:
        if not notifier.send(queue[0]):
            break
        queue.pop(0)
    return queue


def load_url(path: str):
    try:
        with open(path) as f:
            for line in f:
                line = line.strip()
                if line.startswith("NTFY_URL="):
                    return line.split("=", 1)[1].strip().strip("'\"") or None
    except OSError:
        pass
    return None
