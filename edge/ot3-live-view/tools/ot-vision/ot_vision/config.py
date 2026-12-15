"""Zones, thresholds and paths. Zones are normalised polygons in [0,1] x [0,1]."""
from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional


DEFAULT_ZONES = {"room": [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]}


def data_root() -> Path:
    return Path(os.environ.get("OT_VISION_HOME") or (Path.home() / "ot-vision"))


def load_zones(path: Optional[str]) -> dict:
    if not path:
        return dict(DEFAULT_ZONES)
    z = json.loads(Path(path).read_text())
    z = z.get("zones", z)
    for name, poly in z.items():
        if len(poly) < 3 or any(len(p) != 2 or not all(0 <= c <= 1 for c in p) for p in poly):
            raise ValueError(f"zone {name!r}: need >=3 normalised [x,y] points")
    return z


def zone_masks(zones: dict, h: int, w: int) -> dict:
    import numpy as np      # lazy: ot-view and the relay run without numpy
    """Boolean (h, w) mask per zone via even-odd ray casting on pixel centres."""
    ys, xs = np.mgrid[0:h, 0:w]
    px = (xs + 0.5) / w
    py = (ys + 0.5) / h
    out = {}
    for name, poly in zones.items():
        inside = np.zeros((h, w), dtype=bool)
        n = len(poly)
        for i in range(n):
            x1, y1 = poly[i]
            x2, y2 = poly[(i + 1) % n]
            if y1 == y2:
                continue
            cond = (y1 > py) != (y2 > py)
            xint = x1 + (py - y1) * (x2 - x1) / (y2 - y1)
            inside ^= cond & (px < xint)
        out[name] = inside
    return out


def zone_of_point(zones: dict, x: float, y: float) -> list:
    res = []
    for name, poly in zones.items():
        inside = False
        n = len(poly)
        for i in range(n):
            x1, y1 = poly[i]
            x2, y2 = poly[(i + 1) % n]
            if (y1 > y) != (y2 > y) and x < x1 + (y - y1) * (x2 - x1) / (y2 - y1):
                inside = not inside
        if inside:
            res.append(name)
    return res
