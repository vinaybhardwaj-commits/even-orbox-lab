"""oref3 adversarial tests for ot-guard fix3 (b8dc60d6). Run from tools/ot-guard:
    PYTHONDONTWRITEBYTECODE=1 python -B -m pytest -q -p no:cacheprovider ../../.bc/oref3-tests/test_oref3.py --rootdir .
test_DEFECT_* assert the correct behaviour and are expected to FAIL on b8dc60d6.
"""
import json
import os
import sys

import numpy as np
import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))

cv2 = pytest.importorskip("cv2")
from ot_guard import main, refmodel, state, store  # noqa: E402
from tests import synth  # noqa: E402
from tests.test_oref2 import FallMic, dim, feed, mk, night  # noqa: E402


@pytest.fixture(scope="module")
def sc():
    return synth.scene()


@pytest.fixture(scope="module")
def lit(sc):
    return [synth.noisy(sc, i) for i in range(12)]


def fallen(seed=99, g=0.55):
    """Camera fell and now sees another textured surface (floor / under-table), somewhat darker than the OT view."""
    return dim(synth.scene(seed), g)


def kinds(sent):
    return [s.split(": ", 1)[1] for s in sent]


# ---------------------------------------------------------------- E1 deviation (inliers instead of keypoints)
def test_fallen_dim_view_is_textured_not_night(sc, lit):
    ref = refmodel.build_reference(lit)
    m = refmodel.compare_frames(ref, [fallen(), fallen()])
    assert m["n_live"] > 0.2 * ref["stable"]  # plenty of real structure: the ruling's keypoint test says not-dark
    assert m["luma"] > ref["dark_thr"] if "dark_thr" in ref else m["luma"] > 40


def test_DEFECT_F1_fallen_dim_view_single_camera_silent(sc, lit):
    """orbox3: camera falls, sees a textured floor at luma ~66 (ref 115). Inliers ~0 -> DARK (E1 inliers rule)
    -> single-camera dark path -> nothing for 12 h. fix2 said LOST -> 'view lost' at 15 min."""
    ref = refmodel.build_reference(lit)
    alerts, states = feed(ref, [sc, sc] + [fallen()] * 60)
    assert "lost" in alerts or "moved" in alerts, (alerts, states[2:5])


def test_control_fallen_bright_view_single_camera_alerts(sc, lit):
    ref = refmodel.build_reference(lit)
    alerts, _ = feed(ref, [sc, sc] + [fallen(g=0.8)] * 60)
    assert "lost" in alerts


def test_DEFECT_F1_pi_bracket_falls_both_dim_silent(tmp_path, sc, lit):
    """Pi: both cameras come down together (shared bracket) onto dimmer textured views. Both DARK by the inliers
    rule -> 'all dark = room lights' -> 0 alerts in 60 min."""
    g, sent, _ = mk(tmp_path, {"head-down": lit + [sc, sc, fallen(99)], "head-diag": lit + [sc, sc, fallen(123)]})
    g.baseline("head-down", log=lambda *a: None)
    g.baseline("head-diag", log=lambda *a: None)
    for _ in range(60):
        g.cycle()
    assert sent, "both cameras fallen 60 min: no alert"


def test_e1_night_dark_scene_ok(sc):
    d = dim(sc, 0.6)
    ref = refmodel.build_reference([synth.noisy(d, i) for i in range(12)])
    alerts, states = feed(ref, [night(d, 22, 0.06, 6, seed=i) for i in range(60)])
    assert alerts == [] and set(states) == {"DARK"}


def test_night_vs_fallen_separable_by_contrast(sc):
    """Fix hint for F1: night frames are low-contrast noise, a fallen view is not (blurred std)."""
    d = dim(sc, 0.6)
    nt = night(d, 22, 0.06, 6, seed=1)
    b = lambda f: float(cv2.GaussianBlur(f, (5, 5), 0).std())  # noqa: E731
    assert b(nt) < 8 < 20 < b(fallen())


# ---------------------------------------------------------------- E2/E3/E6 confirmations
def test_e3_blocked_then_face_down_alerts_15(tmp_path, sc, lit):
    blocked = synth.noisy(np.full((360, 640), 128, np.uint8), 9, 3)
    black = np.full((360, 640), 18, np.uint8)
    g, sent, _ = mk(tmp_path, {"head-down": lit + [sc, sc, blocked, blocked, black], "head-diag": lit + [sc]})
    g.baseline("head-down", log=lambda *a: None)
    g.baseline("head-diag", log=lambda *a: None)
    for _ in range(20):
        g.cycle()
    assert any("view lost/dark" in s for s in sent)


def test_e2_floor_lens_down_fast(tmp_path, sc, lit):
    black = np.full((360, 640), 18, np.uint8)
    g, sent, _ = mk(tmp_path, {"head-down": lit + [sc, sc, black], "head-diag": lit + [sc]})
    g.baseline("head-down", log=lambda *a: None)
    g.baseline("head-diag", log=lambda *a: None)
    n = 0
    while not sent and n < 30:
        g.cycle()
        n += 1
    assert any("view dark (lens" in s for s in sent) and n <= 8, (n, sent)
    for _ in range(120):
        g.cycle()
    assert not any("view lost/dark" in s for s in sent)  # no second alert kind for the same streak
    assert sum("view dark (lens" in s for s in sent) <= 3  # hourly repeat only


def test_DEFECT_F2_other_camera_busy_masks_face_down(tmp_path, sc, lit):
    """Spec: cameras 'will be held by a recorder instance later' -> BUSY. head-diag BUSY one cycle in 4 resets
    head-down's dark counters (others_lit False = 'room lights'): head-down face-down 3 h, never alerted."""
    black = np.full((360, 640), 18, np.uint8)
    g, sent, _ = mk(tmp_path, {"head-down": lit + [sc, sc, black],
                               "head-diag": lit + [sc, sc] + [sc, sc, sc, "busy"] * 60 + [sc]})
    g.baseline("head-down", log=lambda *a: None)
    g.baseline("head-diag", log=lambda *a: None)
    for _ in range(180):
        g.cycle()
    assert any(s.startswith("OT3 head-down") for s in sent), sent


# ---------------------------------------------------------------- BASELINING
def test_baselining_takes_12_cycles_mic_every_cycle(tmp_path, sc, lit):
    g, sent, _ = mk(tmp_path, {"side": lit * 3}, mic={"role": "roof-mic"}, mic_io=FallMic(10 ** 6), host="orbox3")
    main.queue_request(g.home, "baseline", "side")
    st = []
    for _ in range(13):
        h = g.cycle()
        st.append(h["roles"]["side"]["state"])
        assert h["roles"]["roof-mic"]["state"] == "OK"
    assert st[:11] == ["BASELINING"] * 11 and os.path.exists(g.ref_path("side")) and st[12] == "OK", st


def test_e5_mic_fall_during_baseline(tmp_path, sc):
    from tests.test_oref2 import run_fall
    assert any("roof-mic fall" in s for s in run_fall(tmp_path, sc, True))


def test_camera_unplugged_during_baselining(tmp_path, sc, lit):
    g, sent, _ = mk(tmp_path, {"side": lit[:3] + ["missing"]}, host="orbox3")
    main.queue_request(g.home, "rebase", "side")
    for _ in range(16):
        g.cycle()
    assert "baseline request failed" in str(sent) and "camera disconnected" in str(sent), sent


def test_fall_during_baselining_alerts(tmp_path, sc, lit):
    """Rebase after a re-aim; the loose mount drops at frame 3 of 12 (12 min window now, was ~3 min).
    Checked: the mixed set fails the stable-point test -> 'baseline request failed' + 'no baseline' (not silent)."""
    g, sent, _ = mk(tmp_path, {"side": lit[:3] + [synth.noisy(fallen(99, 0.9), i) for i in range(40)]},
                    host="orbox3")
    main.queue_request(g.home, "rebase", "side")
    for _ in range(40):
        g.cycle()
    assert sent, (g.last["roles"]["side"]["state"], sent)


def test_request_repeated_mid_baseline_restarts(tmp_path, sc, lit):
    g, sent, _ = mk(tmp_path, {"side": lit * 4}, host="orbox3")
    main.queue_request(g.home, "baseline", "side")
    for _ in range(6):
        g.cycle()
    main.queue_request(g.home, "baseline", "side")
    n = 0
    while g.last.get("roles", {}).get("side", {}).get("state") != "OK" and n < 30:
        g.cycle()
        n += 1
    assert 12 <= n <= 14 and sent == [], (n, sent)


def test_restart_mid_baseline_request_lost(tmp_path, sc, lit):
    """Service restart mid-baseline: request file already deleted, in-memory progress gone. Records the outcome."""
    g, sent, clk = mk(tmp_path, {"side": lit * 4}, host="orbox3")
    main.queue_request(g.home, "baseline", "side")
    for _ in range(5):
        g.cycle()
    g2 = main.Guard(g.cfg, sources=g.sources, notifier=g.notifier, clock=g.clock, sleep=g.sleep)
    for _ in range(12):
        g2.cycle()
    assert not os.path.exists(g.ref_path("side"))
    assert g2.last["roles"]["side"]["state"] == "NOBASELINE"
    assert any("no baseline" in s for s in sent)  # not silent: E4 nobaseline alert covers it


# ---------------------------------------------------------------- fix2 state.json upgrade
def test_fix2_state_upgrade(tmp_path, sc, lit):
    home = tmp_path / "var"
    home.mkdir()
    cam = {"moved": 0, "lost": 0, "missing": 0, "busy": 0, "ok": 5, "shifts": [], "active": ["dark_long"],
           "last_alert": {"dark_long": 1.0}, "recent": [], "dark": 800, "dark_lit": 0, "last_ok": True, "error": 0}
    (home / "state.json").write_text(json.dumps({"cams": {"side": cam}, "queue": []}))
    g, sent, _ = mk(tmp_path, {"side": [np.full((360, 640), 10, np.uint8)] * 5 + [sc]}, host="orbox3")
    refmodel.save_reference(refmodel.build_reference(lit), g.ref_path("side"))
    g.st = store.load_state(str(home))
    for _ in range(9):
        g.cycle()
    assert kinds(sent) == ["recovered"], sent
    assert g.st["cams"]["side"]["dark_slow"] == 0 and g.st["cams"]["side"]["nobase"] == 0


# ---------------------------------------------------------------- alert storms
def test_no_storm_24h_pi_one_camera_blocked(tmp_path, sc, lit):
    gown = synth.noisy(np.full((360, 640), 30, np.uint8), 4, 4)
    g, sent, _ = mk(tmp_path, {"head-down": lit + [sc, sc, gown], "head-diag": lit + [sc]})
    g.baseline("head-down", log=lambda *a: None)
    g.baseline("head-diag", log=lambda *a: None)
    for _ in range(24 * 60):
        g.cycle()
    assert 20 <= len(sent) <= 26 and set(kinds(sent)) == {"view lost/dark (blocked, covered or fallen)"}, sent[:4]


def test_no_storm_nobaseline_24h(tmp_path, sc, lit):
    g, sent, _ = mk(tmp_path, {"head-down": [sc], "head-diag": [sc]})
    for _ in range(24 * 60):
        g.cycle()
    assert len(sent) <= 2 * 24 + 2, len(sent)
