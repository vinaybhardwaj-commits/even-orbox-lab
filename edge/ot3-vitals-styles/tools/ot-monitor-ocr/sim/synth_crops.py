"""Synthetic stand-in for the camera: render cycle-mode variants in headless Chromium, put each shot in a degraded
camera frame (sim/degrade.py), and feed capture_train.run() with the Pi-clock timestamps. Used by the tests and to
build a dev data set when no camera is around.
  python sim/synth_crops.py --out /tmp/synth --frames 10 [--cells all|N] [--family all|t|v] [--cycle 30]
"""
import argparse
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path[:0] = [HERE, ROOT]
import capture  # noqa: E402
import capture_train  # noqa: E402
import truth as T  # noqa: E402
from degrade import camera_frame  # noqa: E402


def cell_sequence(cells):
    """cells: list of (font, theme, layout) index triples."""
    return [T.slot_of_cell(f, t, l) for f, t, l in cells]


def frames_for(renderer, cycle, cells, per_cell, off_true, level="degraded", seed0=0, rounds=1000):
    """Yield (pi_ts, frame). Device time of a cell visit = (slot + K*m)*cycle + offset into the slot; Pi time = dev - off_true."""
    for ci, (f, t, l) in enumerate(cells):
        slot = T.slot_of_cell(f, t, l)
        base = (slot + T.GRID_K * (rounds + ci % 97)) * cycle
        span = cycle - 4
        for j in range(per_cell):
            dev = base + 2 + (span * j) / max(per_cell, 1) + 0.37 * (ci % 3)
            fr = camera_frame(renderer.shot(int(dev * 1000)), seed=seed0 + ci * 100 + j, level=level)
            yield dev - off_true, fr


def all_cells(family="all"):
    """Every (font, theme, layout) cell; family 't' = layouts 1-4, 'v' = layouts 5-10 (the generic multi-parameter styles)."""
    return [(f, t, l) for l in range(1, T.N_LAYOUTS + 1) if family in ("all", T.family_of(l))
            for t in range(len(T.THEME_KEYS)) for f in range(len(T.FONT_KEYS))]


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--frames", type=int, default=10)
    ap.add_argument("--cells", default="all", help="'all' or a count to sample")
    ap.add_argument("--family", default="all", choices=["all", "t", "v"], help="restrict the cells to one screen family")
    ap.add_argument("--cycle", type=int, default=30)
    ap.add_argument("--offset-true", type=float, default=7.5)
    ap.add_argument("--cam", default="synth")
    a = ap.parse_args(argv)
    cells = all_cells(a.family)
    if a.cells != "all":
        import random
        cells = random.Random(1).sample(cells, min(int(a.cells), len(cells)))
    r = capture.SimRenderer(1, cycle=a.cycle)
    try:
        src = frames_for(r, a.cycle, cells, a.frames, a.offset_true)
        print(capture_train.run(src, a.out, a.cam, a.cycle, offset=str(a.offset_true), grid=T.GRID_K))
    finally:
        r.close()


if __name__ == "__main__":
    main()
