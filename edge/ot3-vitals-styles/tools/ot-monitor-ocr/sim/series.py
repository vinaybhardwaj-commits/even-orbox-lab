"""Capture a series of synthetic camera frames from the simulator and run the OCR pipeline over them."""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.dirname(HERE)]
import truth  # noqa: E402
from degrade import camera_frame  # noqa: E402

EPOCH0 = 1_760_000_000


def pick_segments(length=14):
    """Start seconds of 4 segments: plain, red alarm, yellow alarm, HR/SpO2 step events. Deterministic."""
    segs, found = [], {"red": None, "yellow": None}
    s = EPOCH0
    while None in found.values() and s < EPOCH0 + 60000:
        a = truth.truth(s)["alarm"]
        if a in found and found[a] is None and truth.truth(s - 1)["alarm"] == "none":
            found[a] = s - 5
        s += 1
    segs = [EPOCH0 + 11, found["red"], found["yellow"]]
    # a step event: first second where hr jumps by >= 15 in one tick-free window (+20 events)
    for s in range(EPOCH0, EPOCH0 + 60000):
        if truth.truth(s)["alarm"] == "none" and truth.truth(s - 3)["spo2"] - truth.truth(s)["spo2"] >= 4:
            segs.append(s - 6)
            break
    return [x for x in segs if x is not None]


def run_series(renderer, pipeline, level, starts=None, length=14, seed0=0):
    """Frames at 1 fps with sub-second phase varying (so both alarm flash phases occur)."""
    starts = starts or pick_segments()
    rows = []
    for si, st in enumerate(starts):
        for i in range(length):
            sec = st + i
            ms = sec * 1000 + (i * 337 + si * 111) % 1000
            fr = camera_frame(renderer.shot(ms), seed=seed0 + sec, level=level)
            rows.append(pipeline.process(fr, ms / 1000.0))
    return rows
