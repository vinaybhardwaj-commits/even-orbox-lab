"""Persistence: tracker state, events JSONL (IST day), health.json. Numbers and states only, never images/audio."""
from __future__ import annotations

import json
import os
import re
import time
from datetime import datetime

from .notify import IST

KEEP_DAYS = 14
_ROLE = re.compile(r"^[A-Za-z0-9._-]{1,32}$")


def _atomic(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        f.write(text)
    os.replace(tmp, path)


def load_state(home):
    try:
        with open(os.path.join(home, "state.json")) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def save_state(home, state):
    _atomic(os.path.join(home, "state.json"), json.dumps(state, separators=(",", ":")))


def write_health(home, health):
    _atomic(os.path.join(home, "health.json"), json.dumps(health, indent=1, sort_keys=True))


def write_public_health(path, health):
    """Numbers/states only (same dict as health.json), world-readable, for ot-view / the Pi relay. Never raises."""
    if not path:
        return
    try:
        tmp = path + ".tmp"
        with open(tmp, "w") as f:
            f.write(json.dumps(health, sort_keys=True))
        os.chmod(tmp, 0o644)
        os.replace(tmp, path)
    except OSError:
        pass


def ist_day(ts):
    return datetime.fromtimestamp(ts, IST).strftime("%Y-%m-%d")


def append_event(home, role, ts, record):
    if not _ROLE.match(role):
        raise ValueError("bad role")
    d = os.path.join(home, "events", role)
    os.makedirs(d, exist_ok=True)
    rec = {"ts": round(ts, 1), "ist": datetime.fromtimestamp(ts, IST).strftime("%H:%M:%S"), **record}
    with open(os.path.join(d, ist_day(ts) + ".jsonl"), "a") as f:
        f.write(json.dumps(rec, separators=(",", ":")) + "\n")


def prune(home, now=None, keep_days=KEEP_DAYS):
    now = now or time.time()
    cutoff = ist_day(now - keep_days * 86400)
    root = os.path.join(home, "events")
    n = 0
    for role in (os.listdir(root) if os.path.isdir(root) else []):
        d = os.path.join(root, role)
        for fn in os.listdir(d):
            if re.match(r"^\d{4}-\d\d-\d\d\.jsonl$", fn) and fn[:10] < cutoff:
                os.remove(os.path.join(d, fn))
                n += 1
    return n
