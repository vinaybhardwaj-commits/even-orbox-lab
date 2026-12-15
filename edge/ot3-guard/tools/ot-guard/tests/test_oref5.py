"""oref5 adversarial tests for ot-guard fix5 (e0fa9078). Run from tools/ot-guard:
    PYTHONDONTWRITEBYTECODE=1 python -B -m pytest -q -p no:cacheprovider ../../.bc/oref5-tests/test_oref5.py --rootdir .
test_DEFECT_* assert the correct behaviour and are expected to FAIL on e0fa9078.
"""
import json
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
from tests.test_oref4 import monitors  # noqa: E402


@pytest.fixture(scope="module")
def sc():
    return synth.scene()


def save_v1(ref, path):
    """The npz format live on the hosts (0940c6e3..0197f1d0): stats = luma (mean), stable, cells, frames."""
    with open(path, "wb") as f:
        np.savez(f, pts=ref["pts"], desc=ref["desc"],
                 stats=np.array(json.dumps({k: ref[k] for k in ("luma", "stable", "cells", "frames")})))


def v1(tmp_path, frames):
    p = str(tmp_path / "v1.npz")
    save_v1(refmodel.build_reference(frames), p)
    r = refmodel.load_reference(p)
    assert "luma_med" not in r
    return r


def floor(ref_luma, frac, seed=4):
    """Fallen camera: dim plain floor (0.40-0.50 x ref luma), the left `frac` of the frame textured (table base, cables)."""
    rng = np.random.RandomState(seed)
    f = np.clip(np.tile(np.linspace(0.40, 0.50, synth.W), (synth.H, 1)) * ref_luma + rng.normal(0, 3, (synth.H, synth.W)),
                0, 255)
    w = int(synth.W * frac)
    f[:, :w] = dim(synth.scene(77), 0.5)[:, :w]
    return f.astype(np.uint8)


# ---------------------------------------------------------------- v1 npz fallback (live baselines)
@pytest.mark.parametrize("g,n", [(0.6, 1), (0.6, 3), (1.0, 3)])  # G1 a, 3 monitors dark OT, G1 b
def test_v1_npz_g1_night_monitors_dark(tmp_path, sc, g, n):
    d = dim(sc, g) if g != 1.0 else sc
    ref = v1(tmp_path, [synth.noisy(d, i) for i in range(12)])
    alerts, states = feed(ref, [monitors(d, n, seed=i) for i in range(60)])
    assert alerts == [] and set(states) == {"DARK"}


def test_v1_npz_lit_ok_and_fallen_textured_lost(tmp_path, sc):
    ref = v1(tmp_path, [synth.noisy(sc, i) for i in range(12)])
    assert refmodel.dark_threshold(ref) == pytest.approx(0.35 * ref["luma"])
    alerts, states = feed(ref, [synth.noisy(sc, 40)] * 3 + [dim(synth.scene(99), 0.55)] * 16)
    assert states[:3] == ["OK"] * 3 and "lost" in alerts


def test_v1_npz_pi_head_diag_monitor_room_lights(tmp_path, sc):
    """G1 c on v1 baselines: both cameras DARK -> others_lit False -> no dark_slow alert."""
    d = dim(sc, 0.6)
    ref = v1(tmp_path, [synth.noisy(d, i) for i in range(12)])
    alerts, states = feed(ref, [monitors(d, 1, seed=i) for i in range(60)], others_lit=False)
    assert alerts == [] and set(states) == {"DARK"}


# ---------------------------------------------------------------- H1: IQR hides a fallen camera on orbox3
@pytest.mark.parametrize("g,frac", [(0.6, 0.3), (1.0, 0.3), (1.0, 0.45)])
def test_DEFECT_H1_fallen_partly_textured_floor_single_camera(sc, g, frac):
    """orbox3 (one camera). The camera falls and sees a dim plain floor with 30-45% of the frame textured. Blurred std
    14-19 (fix4: LOST -> 'view lost' at 15 min). The IQR is 5-7 (< 8), inliers ~6 -> soft-DARK -> dark_long only at 12 h."""
    d = dim(sc, g) if g != 1.0 else sc
    ref = refmodel.build_reference([synth.noisy(d, i) for i in range(12)])
    f = floor(ref["luma"], frac)
    assert cv2.GaussianBlur(f, (5, 5), 0).std() > 14  # a textured view by the fix4 rule
    alerts, states = feed(ref, [synth.noisy(d, 40)] * 3 + [f] * 20)
    assert "lost" in alerts, states[3:6]


# ---------------------------------------------------------------- H2: v1 fallback mixes live median with ref mean
def test_DEFECT_H2_v1_npz_skewed_lit_view_reads_dark(tmp_path, sc):
    """A lit view where 60% of the frame is dark drapes (~30) and 40% bright: mean 113, median 35. On a v1 npz the
    threshold is 0.35 x MEAN = 39.6 but the live value is the MEDIAN 35 -> DARK all day under full light (a new npz: OK)."""
    sk = sc.astype(np.float32)
    sk[:, :384] = 22 + sk[:, :384] * 0.08
    sk[:, 384:] = np.clip(140 + sk[:, 384:] * 0.9, 0, 255)
    sk = sk.astype(np.uint8)
    frames = [synth.noisy(sk, i) for i in range(12)]
    assert refmodel.classify(refmodel.compare_frames(refmodel.build_reference(frames), [synth.noisy(sk, 50)] * 2)) == "OK"
    ref = v1(tmp_path, frames)
    alerts, states = feed(ref, [synth.noisy(sk, 50 + i) for i in range(20)], others_lit=True)
    assert "DARK" not in states and alerts == [], (states[:3], alerts)
