"""oref2 adversarial tests for ot-guard fix2 (d7f6e101). Run from tools/ot-guard:
    PYTHONDONTWRITEBYTECODE=1 python -B -m pytest -q -p no:cacheprovider ../../.bc/oref2-tests/test_oref2.py --rootdir .
test_DEFECT_* assert the correct behaviour and are expected to FAIL on d7f6e101.
"""
import json
import os
import sys

import numpy as np
import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))

cv2 = pytest.importorskip("cv2")
from ot_guard import audio, main, refmodel, state, store  # noqa: E402
from ot_guard.camera import FakeSource  # noqa: E402
from ot_guard.notify import Notifier  # noqa: E402
from tests import synth  # noqa: E402


@pytest.fixture(scope="module")
def sc():
    return synth.scene()


def dim(img, g):
    return (img.astype(np.float32) * g).astype(np.uint8)


def night(sc, base, gain, sigma, seed=3):
    rng = np.random.RandomState(seed)
    return np.clip(base + sc.astype(np.float32) * gain + rng.normal(0, sigma, sc.shape), 0, 255).astype(np.uint8)


def feed(ref, frames, st=None, t0=1e6, others_lit=None):
    st = st or state.new_cam_state()
    out, states = [], []
    for i, f in enumerate(frames):
        m = refmodel.compare_frames(ref, [f, f])
        s = refmodel.classify(m)
        states.append(s)
        out += [k for k, _ in state.update_camera(st, s, m, t0 + i * 60, None, others_lit)]
    return out, states


class Resp:
    status = 200

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def mk(tmp_path, cams, mic=None, mic_io=None, t=1_700_000_000.0, grab_s=0.0, **extra):
    """cams: {role: items}. clock advances 60 s per clock() call plus whatever sleep()/grab cost."""
    clk = {"t": t}
    cfg = {**main.CFG_DEFAULTS, "host": "pi", "home": str(tmp_path / "var"), "baseline_gap_s": 15,
           "cameras": [{"role": r, "port": "x"} for r in cams], "mic": mic, **extra}
    sent = []

    def op(req, timeout):
        sent.append(req.get_header("Title"))
        return Resp()

    class Src(FakeSource):
        def grab(self):
            clk["t"] += grab_s
            return super().grab()

    def clock():
        clk["t"] += 60
        return clk["t"]

    def sleep(s):
        clk["t"] += s
    g = main.Guard(cfg, sources={r: Src(v) for r, v in cams.items()},
                   notifier=Notifier("https://ntfy.invalid/x", opener=op, sleep=lambda s: None),
                   clock=clock, sleep=sleep, mic_io=mic_io)
    return g, sent, clk


# ---------------------------------------------------------------- D1: night
def test_DEFECT_D1_night_on_darker_scene_still_lost(sc):
    """D1 fix is relative to ref luma. A scene baselined at luma ~66 (darker drapes/floor) has threshold
    max(25, 23) = 25, so the same night frames (black level 22, luma 25-30) are LOST again -> 'view lost' alarm."""
    d = dim(sc, 0.6)
    ref = refmodel.build_reference([synth.noisy(d, i) for i in range(12)])
    assert ref["luma"] < 72
    frames = [night(d, 22, 0.06, 6, seed=i) for i in range(60)]
    alerts, states = feed(ref, frames)
    assert alerts == [], (alerts, states[:3], ref["luma"])


def test_laparoscopy_all_dim_no_alert(tmp_path, sc):
    """Room lights dimmed for laparoscopy on both Pi cameras: no alert in 60 min."""
    lit = [synth.noisy(sc, i) for i in range(12)]
    g, sent, _ = mk(tmp_path, {"head-down": lit + [dim(sc, 0.25)], "head-diag": lit + [dim(sc, 0.25)]})
    g.baseline("head-down", log=lambda *a: None)
    g.baseline("head-diag", log=lambda *a: None)
    for _ in range(60):
        g.cycle()
    assert sent == []


# ---------------------------------------------------------------- D2: new false alarm / missed fall
def test_DEFECT_D2_shadowed_camera_high_alarm_in_5_min(tmp_path, sc):
    """Pi: head-down camera shadowed by staff (dark gown in front, luma ~30 < 0.35 * ref) while head-diag is lit.
    Spec: blocked view alarms only via LOST after 15 min. fix2 raises HIGH 'view dark' after 5 min."""
    lit = [synth.noisy(sc, i) for i in range(12)]
    gown = synth.noisy(np.full((360, 640), 30, np.uint8), 4, 4)
    g, sent, _ = mk(tmp_path, {"head-down": lit + [sc, sc] + [gown] * 10 + [sc], "head-diag": lit + [sc]})
    g.baseline("head-down", log=lambda *a: None)
    g.baseline("head-diag", log=lambda *a: None)
    states = []
    for _ in range(12):
        g.cycle()
        states.append(g.last["roles"]["head-down"]["state"])
    assert "DARK" in states
    assert sent == [], (sent, states)


def test_DEFECT_D2_knocked_face_down_while_blocked_never_alerts(tmp_path, sc):
    """Pi: staff stand in front (LOST) and knock head-down off; it lands lens-down (luma 18) while head-diag stays lit.
    The last non-DARK sample was LOST, not OK, so dark_lit never counts: 24 h, zero alerts."""
    lit = [synth.noisy(sc, i) for i in range(12)]
    blocked = synth.noisy(np.full((360, 640), 128, np.uint8), 9, 3)
    black = np.full((360, 640), 18, np.uint8)
    g, sent, _ = mk(tmp_path, {"head-down": lit + [sc, sc, blocked, blocked, black], "head-diag": lit + [sc]})
    g.baseline("head-down", log=lambda *a: None)
    g.baseline("head-diag", log=lambda *a: None)
    for _ in range(24 * 60):
        g.cycle()
    assert sent, "camera face-down for 24 h with the other camera lit: no alert"


def test_dark_long_single_camera_weekend_count(sc):
    """orbox3 (single camera) lights off 36 h (Sunday): count of 'view dark for 12 h' pushes."""
    st = state.new_cam_state()
    n = 0
    for i in range(36 * 60):
        n += len(state.update_camera(st, "DARK", {"luma": 10.0}, 1e6 + i * 60, None, None))
    print("dark_long pushes in 36 h:", n)
    assert n == 1  # fix3 (E6): once per dark streak (oref2 expected 25 hourly repeats)


# ---------------------------------------------------------------- D5: corrupt baseline is now silent
def test_DEFECT_D5_corrupt_baseline_silent_forever(tmp_path, sc):
    """Truncated npz -> load_reference None -> NOBASELINE, which never alerts. The camera is unwatched with no push."""
    g, sent, _ = mk(tmp_path, {"side": [synth.noisy(sc, i) for i in range(12)] + [synth.shifted(sc, 40)]},
                    host="orbox3")
    g.baseline("side", log=lambda *a: None)
    with open(g.ref_path("side"), "r+b") as f:
        f.truncate(100)
    for _ in range(30):
        g.cycle()
    assert g.last["roles"]["side"]["state"] == "ERROR"  # fix3 (E4): a corrupt npz raises -> ERROR path alerts
    assert sent, "30 min with an unreadable baseline (and the camera moved 40 px): no alert"


# ---------------------------------------------------------------- D6: in-service baseline vs mic
def tone_noise(sec, db, seed=0):
    rng = np.random.RandomState(seed)
    return np.clip(rng.normal(0, 10 ** (db / 20) * 32768, int(sec * audio.RATE)), -32768, 32767).astype(np.int16)


class FallMic:
    """Floor -22 dBFS; at cycle `fall` the mic clips at t=57 s of the tail and the floor drops to -40 (fell)."""

    def __init__(self, fall):
        self.size, self.n, self.fall = 0, 0, fall

    def observe(self, now):
        self.size += 32000 * 60
        self.n += 1
        if self.n < self.fall:
            x = tone_noise(60, -22, self.n)
        elif self.n == self.fall:
            x = tone_noise(60, -22, self.n)
            i0 = 57 * audio.RATE
            x[i0:i0 + 400] = 32767
            x[i0 + 400:] = tone_noise(3, -40, 5)[: len(x) - i0 - 400]
        else:
            x = tone_noise(60, -40, self.n)
        return {"present": True, "size": self.size, "metrics": audio.analyze(x, now), "ref_floor": None}


def run_fall(tmp_path, sc, queue_baseline):
    g, sent, _ = mk(tmp_path, {"side": [synth.noisy(sc, i) for i in range(12)] + [sc]}, mic={"role": "roof-mic"},
                    mic_io=FallMic(32), grab_s=2.0, host="orbox3")
    g.baseline("side", log=lambda *a: None)
    for _ in range(32):
        g.cycle()
    assert g.st["mic"]["base"] is not None and g.st["mic"]["pending_impact"] is not None
    if queue_baseline:
        main.queue_request(g.home, "baseline", "side")
    for _ in range(3):
        g.cycle()
    return sent


def test_mic_fall_detected_control(tmp_path, sc):
    assert "OT3 roof-mic: possible roof-mic fall (impact + level change)" in str(run_fall(tmp_path, sc, False)) \
        or any("roof-mic fall" in s for s in run_fall(tmp_path, sc, False))


def test_DEFECT_D6_in_service_baseline_drops_pending_mic_impact(tmp_path, sc):
    """A queued camera baseline blocks the cycle ~190 s (11 x 15 s gaps + 12 grabs of ~2 s). The pending impact
    (needs 30 s more tail) is then > pending_s 240 s old and is dropped: the mic fall is never pushed."""
    sent = run_fall(tmp_path, sc, True)
    assert any("roof-mic fall" in s for s in sent), sent


# ---------------------------------------------------------------- v1 state.json upgrade
def test_v1_state_upgrade(tmp_path, sc):
    home = tmp_path / "var"
    home.mkdir()
    v1 = {"cams": {"side": {"moved": 2, "lost": 3, "missing": 0, "busy": 0, "ok": 0, "shifts": [1.0],
                            "active": ["lost"], "last_alert": {"lost": 1.0}}},
          "mic": {"missing": 0, "stale": 0, "last_size": 5, "base": {"floor_db": -22.0, "ratio_db": 0.0},
                  "base_floor": [], "base_ratio": [], "base_ref": [], "ref_base": None, "level": 0, "ok": 0,
                  "pending_impact": 1699999990.0, "active": [], "last_alert": {}},
          "queue": []}
    (home / "state.json").write_text(json.dumps(v1))

    class M:
        size = 10

        def observe(self, now):
            M.size += 32000 * 60
            return {"present": True, "size": M.size, "metrics": audio.analyze(tone_noise(60, -22), now),
                    "ref_floor": None}
    g, sent, _ = mk(tmp_path, {"side": [synth.noisy(sc, i) for i in range(12)] + [sc]}, mic={"role": "roof-mic"},
                    mic_io=M(), host="orbox3")
    refmodel.save_reference(refmodel.build_reference([synth.noisy(sc, i) for i in range(12)]), g.ref_path("side"))
    g.st = store.load_state(str(home))
    for _ in range(4):
        g.cycle()
    assert g.last["roles"]["side"]["state"] == "OK" and g.last["roles"]["roof-mic"]["state"] == "OK"
    assert sent == ["OT3 side: recovered"] or sent == [], sent


def test_v1_npz_has_ref_luma(tmp_path, sc):
    ref = refmodel.build_reference([synth.noisy(sc, i) for i in range(12)])
    p = str(tmp_path / "b.npz")
    refmodel.save_reference(ref, p)
    assert "luma" in refmodel.load_reference(p)


# ---------------------------------------------------------------- request files
def test_request_tmp_not_consumed_and_bad_file_dropped(tmp_path, sc):
    g, sent, _ = mk(tmp_path, {"side": [synth.noisy(sc, i) for i in range(12)] + [sc]}, host="orbox3",
                    baseline_gap_s=0)
    d = os.path.join(g.home, "requests")
    os.makedirs(d)
    open(os.path.join(d, "1-baseline-side.json.tmp"), "w").write('{"cmd": "baseli')  # CLI mid-write
    open(os.path.join(d, "2-x.json"), "w").write("not json")
    g.cycle()
    assert sorted(os.listdir(d)) == ["1-baseline-side.json.tmp"]
    assert not os.path.exists(g.ref_path("side"))
