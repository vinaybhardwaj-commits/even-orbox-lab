"""oref4 adversarial tests for ot-guard fix4 (0197f1d0). Run from tools/ot-guard:
    PYTHONDONTWRITEBYTECODE=1 python -B -m pytest -q -p no:cacheprovider ../../.bc/oref4-tests/test_oref4.py --rootdir .
test_DEFECT_* assert the correct behaviour and are expected to FAIL on 0197f1d0.
"""
import os
import sys

import numpy as np
import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))

cv2 = pytest.importorskip("cv2")
from ot_guard import main, refmodel  # noqa: E402
from tests import synth  # noqa: E402
from tests.test_oref2 import dim, feed, mk, night  # noqa: E402

MON = [(40, 40, 110, 70), (480, 60, 110, 70), (260, 20, 100, 60)]  # each ~3% of the frame


@pytest.fixture(scope="module")
def sc():
    return synth.scene()


@pytest.fixture(scope="module")
def lit(sc):
    return [synth.noisy(sc, i) for i in range(12)]


def fallen(seed=99, g=0.55):
    return dim(synth.scene(seed), g)


def monitors(day, n, seed=1):
    """Lights off, n patient monitors left on: dark noisy room + n self-lit screens (a bit brighter than by day)."""
    f = night(day, 22, 0.06, 6, seed=seed)
    b = cv2.GaussianBlur(day, (0, 0), 1)
    for x, y, w, h in MON[:n]:
        f[y:y + h, x:x + w] = np.clip(b[y:y + h, x:x + w].astype(int) + 60, 0, 255)
    return f


def kinds(sent):
    return [s.split(": ", 1)[1] for s in sent]


# ---------------------------------------------------------------- F1 fixed for real
@pytest.mark.parametrize("seed,g", [(99, 0.55), (123, 0.55), (5, 0.4), (11, 0.4)])  # 0.25x: below 0.35 x ref, DARK by the ruled luma rule
def test_f1_fallen_dim_views_read_lost(sc, lit, seed, g):
    ref = refmodel.build_reference(lit)
    alerts, states = feed(ref, [sc, sc] + [fallen(seed, g)] * 20)
    assert "lost" in alerts and "DARK" not in states, states[2:5]


def test_f1_pi_bracket_falls_both_dim_alerts(tmp_path, sc, lit):
    g, sent, _ = mk(tmp_path, {"head-down": lit + [sc, sc, fallen(99)], "head-diag": lit + [sc, sc, fallen(123)]})
    g.baseline("head-down", log=lambda *a: None)
    g.baseline("head-diag", log=lambda *a: None)
    for _ in range(20):
        g.cycle()
    assert sum("view lost" in s for s in sent) == 2, sent


def test_f1_plain_night_still_dark(sc):
    d = dim(sc, 0.6)
    ref = refmodel.build_reference([synth.noisy(d, i) for i in range(12)])
    alerts, states = feed(ref, [night(d, 22, 0.06, 6, seed=i) for i in range(60)])
    assert alerts == [] and set(states) == {"DARK"}


# ---------------------------------------------------------------- G1: night with patient monitors left on
def test_DEFECT_G1_night_one_monitor_single_camera_alarms(sc):
    """orbox3, darker OT (ref luma 69, the oref2 D1 scene). Lights off, one monitor on (3% of frame): luma 28.7 is
    above dark_thr 25 and below 0.6 x ref; inliers 2; but blurred std 17 > 8 -> LOST -> 'view lost' at 15 min,
    then hourly all night. Same frame without the monitor: std 2.5 -> DARK."""
    d = dim(sc, 0.6)
    ref = refmodel.build_reference([synth.noisy(d, i) for i in range(12)])
    alerts, states = feed(ref, [monitors(d, 1, seed=i) for i in range(8 * 60)])
    assert alerts == [], (alerts.count("lost"), states[:3])


def test_DEFECT_G1_night_three_monitors_bright_room(sc, lit):
    """Bright OT (ref luma 115, thr 40): three monitors push the mean to 41 -> past the absolute rule; std 41 -> LOST."""
    ref = refmodel.build_reference(lit)
    alerts, states = feed(ref, [monitors(sc, 3, seed=i) for i in range(60)])
    assert "lost" not in alerts, states[:3]


def test_DEFECT_G1_pi_night_monitor_in_one_view_double_alarm(tmp_path, sc):
    """Pi, darker OT. Lights off; head-diag sees a monitor (LOST = 'lit'), head-down sees the dark floor (DARK).
    head-diag LOST counts as lit, so head-down's dark_slow runs too: two alert kinds all night, both false."""
    d = dim(sc, 0.6)
    day = [synth.noisy(d, i) for i in range(12)]
    g, sent, _ = mk(tmp_path, {"head-down": day + [night(d, 22, 0.06, 6, seed=2)],
                               "head-diag": day + [monitors(d, 1, seed=3)]})
    g.baseline("head-down", log=lambda *a: None)
    g.baseline("head-diag", log=lambda *a: None)
    for _ in range(60):
        g.cycle()
    assert sent == [], kinds(sent)


def test_g1_fix_hint_iqr_separates(sc):
    """A robust contrast (IQR of the 5x5-blurred frame) ignores small bright patches: night+monitors <= 4,
    fallen views >= 14 even at 0.25x brightness. Median luma would also keep the absolute rule from moving."""
    d = dim(sc, 0.6)
    iqr = lambda f: float(np.subtract(*np.percentile(cv2.GaussianBlur(f, (5, 5), 0), [75, 25])))  # noqa: E731
    assert max(iqr(monitors(d, n)) for n in range(4)) < 8
    assert min(iqr(fallen(s, gg)) for s in (99, 123, 5, 11) for gg in (0.25, 0.4, 0.55)) > 12


# ---------------------------------------------------------------- F2 fixed; tri-state edges
def test_f2_other_busy_head_down_face_down_alerts(tmp_path, sc, lit):
    black = np.full((360, 640), 18, np.uint8)
    g, sent, _ = mk(tmp_path, {"head-down": lit + [sc, sc, black],
                               "head-diag": lit + [sc, sc] + [sc, sc, sc, "busy"] * 60 + [sc]})
    g.baseline("head-down", log=lambda *a: None)
    g.baseline("head-diag", log=lambda *a: None)
    for _ in range(30):
        g.cycle()
    assert any(s.startswith("OT3 head-down") and "dark" in s for s in sent), sent


@pytest.mark.parametrize("other", ["busy", "missing"])
def test_f2_other_unusable_whole_time_is_single_camera(tmp_path, sc, lit, other):
    """Other camera never usable -> None -> single-camera path: dark_long only (12 h), no reset, no false 'dark'."""
    black = np.full((360, 640), 18, np.uint8)
    g, sent, _ = mk(tmp_path, {"head-down": lit + [sc, sc, black], "head-diag": lit + [other]})
    g.baseline("head-down", log=lambda *a: None)
    g.baseline("head-diag", log=lambda *a: None)
    for _ in range(40):
        g.cycle()
    assert not any(s.startswith("OT3 head-down") for s in sent), sent
    assert g.st["cams"]["head-down"]["dark"] >= 38


def test_f2_both_dark_is_room_lights(tmp_path, sc, lit):
    nt = night(sc, 22, 0.06, 6, seed=4)
    g, sent, _ = mk(tmp_path, {"head-down": lit + [sc, sc, nt], "head-diag": lit + [sc, sc, nt]})
    g.baseline("head-down", log=lambda *a: None)
    g.baseline("head-diag", log=lambda *a: None)
    for _ in range(60):
        g.cycle()
    assert sent == [] and g.st["cams"]["head-down"]["dark_slow"] == 0


def test_f2_others_state_tristate(tmp_path, sc, lit):
    """Three cameras: A DARK, B DARK, C BUSY -> False (reset). A DARK, B BUSY, C OK -> True."""
    nt = night(sc, 22, 0.06, 6, seed=4)
    g, sent, _ = mk(tmp_path, {"a": lit + [sc, sc, nt], "b": lit + [sc, sc, nt], "c": lit + [sc, sc, "busy"]})
    for r in "abc":
        g.baseline(r, log=lambda *a: None)
    for _ in range(30):
        g.cycle()
    assert not any(x.startswith(("OT3 a", "OT3 b")) for x in sent) and g.st["cams"]["a"]["dark_slow"] == 0
    assert kinds(sent) == ["camera unavailable"]  # c BUSY 10+ in a row: its own alert only


# ---------------------------------------------------------------- minor: unplug during baselining
def test_minor_unplug_mid_baseline_timing(tmp_path, sc, lit):
    g, sent, _ = mk(tmp_path, {"side": lit[:3] + ["missing"]}, host="orbox3")
    main.queue_request(g.home, "rebase", "side")
    st, first = [], {}
    for i in range(8):
        h = g.cycle()
        st.append(h["roles"]["side"]["state"])
        for s in sent:
            first.setdefault(s.split(": ", 1)[1], i)
    assert st[3] == "MISSING" and first.get("baseline request failed") == 3, (st, first)
    assert first.get("camera disconnected") == 4, (st, first)  # missing_streak 2: normal 2-cycle timing
    assert "side" not in g.baselining


def test_minor_busy_mid_baseline_still_tolerated(tmp_path, sc, lit):
    """Only CameraMissing aborts; a BUSY grab mid-baseline is counted (< 10) and the baseline completes."""
    g, sent, _ = mk(tmp_path, {"side": lit[:3] + ["busy"] + lit[3:] + lit}, host="orbox3")
    main.queue_request(g.home, "baseline", "side")
    for _ in range(16):
        g.cycle()
    assert os.path.exists(g.ref_path("side")) and sent == [], sent
