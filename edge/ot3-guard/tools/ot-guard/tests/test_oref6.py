"""oref6 adversarial tests for ot-guard fix6 (aa4caeca). Run from repo root:
    PYTHONDONTWRITEBYTECODE=1 python -B -m pytest -q -p no:cacheprovider .bc/oref6-tests
test_DEFECT_* assert the correct behaviour and are expected to FAIL on aa4caeca.
"""
import os
import sys

import numpy as np
import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))

cv2 = pytest.importorskip("cv2")
from ot_guard import refmodel  # noqa: E402
from tests import synth  # noqa: E402
from tests.test_oref2 import dim, feed  # noqa: E402
from tests.test_oref4 import MON, night  # noqa: E402


def mons(day, rects, seed, base=22, sigma=6):
    """Lights off, self-lit monitors at the given rects (same model as oref4 monitors())."""
    f = night(day, base, 0.06, sigma, seed=seed)
    b = cv2.GaussianBlur(day, (0, 0), 1)
    for x, y, w, h in rects:
        f[y:y + h, x:x + w] = np.clip(b[y:y + h, x:x + w].astype(int) + 60, 0, 255)
    return f


def layout(off, scale):
    return [(x + off, y + off, int(w * scale), int(h * scale)) for x, y, w, h in MON]


@pytest.fixture(scope="module")
def dark_ot():
    d = dim(synth.scene(), 0.6)
    return d, refmodel.build_reference([synth.noisy(d, i) for i in range(12)])


def test_ruled_3_monitors_off_grid_still_dark(dark_ot):
    """Ruled case passes, but with ~0.007 margin: 3 x 3% monitors offset 13 px from the 40 px tile grid -> tex 0.243."""
    d, ref = dark_ot
    alerts, states = feed(ref, [mons(d, layout(13, 1.0), i) for i in range(30)])
    assert alerts == [] and set(states) == {"DARK"}


LAYOUTS = [[(36, 59, 126, 80), (465, 75, 126, 80), (240, 38, 114, 69)],
           [(38, 40, 126, 80), (474, 63, 126, 80), (252, 30, 114, 69)]]


@pytest.mark.parametrize("rects", LAYOUTS)
@pytest.mark.parametrize("sigma", [6, 10])
def test_DEFECT_J1_night_3_slightly_bigger_monitors_view_lost(dark_ot, rects, sigma):
    """Dark OT (ref median 65), lights off, 3 monitors each ~4% of the frame (1.15 x the oref4 size) not on the tile grid.
    Each monitor dilates to up to 4x3 tiles -> tex_frac 0.26-0.28 > 0.25, inliers ~20 < 30 -> LOST -> 'view lost' at
    15 min, every night (monitors do not move). Fallen floor with 30% texture is 0.27, so 16x9 tiles cannot separate them."""
    d, ref = dark_ot
    alerts, states = feed(ref, [mons(d, rects, i, sigma=sigma) for i in range(30)])
    assert alerts == [] and set(states) == {"DARK"}, (alerts, states[:5])
