"""Per-role retention: byte cap only by default (age limit is optional, off in the shipped configs), oldest first. Segment names sort chronologically (UTC ISO)."""
from __future__ import annotations

import calendar
import os
import re
import time

NAME = re.compile(r"^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$")


def start_of(stem):
    """UTC epoch from a segment stem like 20261107T081500Z, else None."""
    m = NAME.match(stem)
    return calendar.timegm(tuple(int(g) for g in m.groups()) + (0, 0, 0)) if m else None


def segments(role_dir):
    """[(start_epoch, [paths])] oldest first. Only complete files (.flac/.json); .part files are never listed."""
    by = {}
    for dp, _, fns in os.walk(role_dir):
        for fn in fns:
            stem, ext = os.path.splitext(fn)
            if ext not in (".flac", ".json"):
                continue
            t = start_of(stem)
            if t is not None:
                by.setdefault((t, stem), []).append(os.path.join(dp, fn))
    return [(k[0], v) for k, v in sorted(by.items())]


def _size(paths):
    n = 0
    for p in paths:
        try:
            n += os.stat(p).st_size
        except OSError:
            pass
    return n


def enforce(role_dir, cap_bytes, max_age_days, now=None):
    """Delete segments older than max_age_days, then oldest until the role dir is <= cap_bytes. Returns (deleted, bytes_left)."""
    now = time.time() if now is None else now
    segs = segments(role_dir)
    deleted = 0

    def drop(paths):
        for p in paths:
            try:
                os.unlink(p)
            except OSError:
                pass

    keep = []
    for t, paths in segs:
        if max_age_days is not None and now - t > max_age_days * 86400:
            drop(paths)
            deleted += 1
        else:
            keep.append((t, paths))
    total = sum(_size(p) for _, p in keep) + _part_bytes(role_dir)
    while keep and total > cap_bytes:
        t, paths = keep.pop(0)
        total -= _size(paths)
        drop(paths)
        deleted += 1
    _prune_empty(role_dir)
    return deleted, max(total, 0)


def _part_bytes(role_dir):
    n = 0
    for dp, _, fns in os.walk(role_dir):
        for fn in fns:
            if fn.endswith(".part") or fn.endswith(".tmp"):
                try:
                    n += os.stat(os.path.join(dp, fn)).st_size
                except OSError:
                    pass
    return n


def _prune_empty(role_dir):
    for dp, dns, fns in os.walk(role_dir, topdown=False):
        if dp != role_dir and not os.listdir(dp):
            try:
                os.rmdir(dp)
            except OSError:
                pass
