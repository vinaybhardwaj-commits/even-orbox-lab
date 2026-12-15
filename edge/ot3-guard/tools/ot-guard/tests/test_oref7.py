"""oref7 adversarial tests for ot-guard fix7 (cdcb0624). Run from repo root:
    PYTHONDONTWRITEBYTECODE=1 python -B -m pytest -q -p no:cacheprovider .bc/oref7-tests
test_DEFECT_* assert the correct behaviour and are expected to FAIL on cdcb0624 (they pass on aa4caeca).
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
from tests.test_oref2 import feed  # noqa: E402
from tests.test_oref5 import floor  # noqa: E402


@pytest.fixture(scope="module")
def lit_ref():
    sc = synth.scene()
    return refmodel.build_reference([synth.noisy(sc, i) for i in range(12)])


def fallen_bright(ref, seed, frac, g):
    """Fallen camera in a LIT OT: dim plain floor in the camera's shadow (0.40-0.50 x ref luma) and, in the left `frac`
    of the frame, the lit room/floor beyond it at g x normal brightness (textured)."""
    f = floor(ref["luma_med"], frac).copy()
    w = int(frac * synth.W)
    f[:, :w] = np.clip(synth.scene(seed)[:, :w].astype(float) * g, 0, 255).astype(np.uint8)
    return f


@pytest.mark.parametrize("seed,frac,g", [(78, 0.3, 1.0), (79, 0.3, 1.0), (77, 0.3, 1.2), (80, 0.4, 1.2)])
def test_DEFECT_K1_fallen_view_with_lit_textured_part_reads_dark_single_camera(lit_ref, seed, frac, g):
    """orbox3 (one camera). The lit textured part is > frame median + 40, so fix7 drops it as 'self-lit'; the rest is plain
    -> tex_frac 0.06-0.14 < 0.15 -> soft-DARK -> single camera waits 12 h (dark_long). fix6 read all 60 probes LOST."""
    f = fallen_bright(lit_ref, seed, frac, g)
    alerts, states = feed(lit_ref, [synth.noisy(f, i) for i in range(16)])
    assert "DARK" not in states and alerts, (alerts, states[:5])
