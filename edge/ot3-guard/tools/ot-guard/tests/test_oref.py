"""Refuter adversarial tests for ot-guard (commit 354affab). Copied from .bc/oref-tests (fix2). Run from tools/ot-guard: python -B -m pytest -q tests/test_oref.py
Tests named test_DEFECT_* are EXPECTED TO FAIL on the current code (they assert the correct behaviour).
"""
import os
import sys

import numpy as np
import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, ".."))

cv2 = pytest.importorskip("cv2")
from ot_guard import audio, camera, main, refmodel, state, store  # noqa: E402
from ot_guard.camera import FakeSource  # noqa: E402
from ot_guard.notify import Notifier  # noqa: E402
from tests import synth  # noqa: E402


@pytest.fixture(scope="module")
def sc():
    return synth.scene()


@pytest.fixture(scope="module")
def ref(sc):
    return refmodel.build_reference([synth.noisy(sc, i) for i in range(12)])


def night(sc, base, gain, sigma, seed=3):
    rng = np.random.RandomState(seed)
    return np.clip(base + sc.astype(np.float32) * gain + rng.normal(0, sigma, sc.shape), 0, 255).astype(np.uint8)


def feed(ref, frames, st=None, t0=1e6):
    st = st or state.new_cam_state()
    out, states = [], []
    for i, f in enumerate(frames):
        m = refmodel.compare_frames(ref, [f, f])
        s = refmodel.classify(m)
        states.append(s)
        out += [k for k, _ in state.update_camera(st, s, m, t0 + i * 60)]
    return out, states


# ---------------------------------------------------------------- camera: false alarms / misses
def test_DEFECT_dim_night_room_is_not_lost(ref, sc):
    """Lights off, black level ~22, faint scene, sensor noise: luma ~27-31. Must not alarm (night = DARK/neutral)."""
    frames = [night(sc, 22, 0.06, 6, seed=i) for i in range(60)]
    alerts, states = feed(ref, frames)
    assert alerts == [], (alerts, states[:5])


def test_DEFECT_face_down_black_eventually_alarms(ref, sc):
    """Camera fell lens-down onto the floor in daytime: frame near black (luma 18) for 24 h -> some alert."""
    st = state.new_cam_state()
    feed(ref, [synth.noisy(sc, 1)] * 3, st)
    alerts, states = feed(ref, [np.full((360, 640), 18, np.uint8)] * (24 * 60), st, t0=2e6)
    assert set(states) == {"DARK"}
    assert alerts, "24 h of DARK right after a lit OK view never alerts"


def test_DEFECT_moved_with_people_alternating_alarms(ref, sc):
    """Camera knocked 20 px; staff block the view every other minute -> MOVED/LOST alternate -> must alarm."""
    mv = synth.shifted(sc, 20)
    blocked = mv.copy()
    blocked[:, :] = 128
    blocked = synth.noisy(blocked, 9, 3)
    frames = [mv if i % 2 == 0 else blocked for i in range(60)]
    alerts, states = feed(ref, frames)
    assert states[:4] == ["MOVED", "LOST", "MOVED", "LOST"]
    assert alerts, "60 min of MOVED/LOST alternation never alerts"


def test_face_down_uniform_floor_lost(ref, sc):
    alerts, _ = feed(ref, [synth.noisy(np.full((360, 640), 110, np.uint8), i, 3) for i in range(15)])
    assert alerts == ["lost"]


def test_tilted_view_few_features_lost(ref, sc):
    f = synth.rotated(sc, 35)
    f = cv2.GaussianBlur(f, (31, 31), 10)  # defocused, few features
    alerts, _ = feed(ref, [f] * 15)
    assert alerts in (["lost"], ["moved"])


@pytest.mark.parametrize("kind", ["gamma0.5", "gamma2", "contrast"])
def test_auto_exposure_swing_ok(ref, sc, kind):
    f = {"gamma0.5": (255 * (sc / 255.0) ** 0.5).astype(np.uint8),
         "gamma2": (255 * (sc / 255.0) ** 2).astype(np.uint8),
         "contrast": cv2.convertScaleAbs(sc, alpha=1.6, beta=-60)}[kind]
    assert feed(ref, [f] * 40)[0] == []


def test_jpeg_noise_static_no_drift(ref, sc):
    fr = []
    for i in range(40):
        f = synth.noisy(sc, 100 + i, 4)
        f = cv2.imdecode(cv2.imencode(".jpg", f, [cv2.IMWRITE_JPEG_QUALITY, 60])[1], 0)  # in memory only
        fr.append(f)
    assert feed(ref, fr)[0] == []


def test_repeated_busy_one_alert_then_hourly():
    st, out = state.new_cam_state(), []
    for i in range(130):
        out += [k for k, _ in state.update_camera(st, "BUSY", {}, 1e6 + i * 60)]
    assert out == ["unavailable"] * 3  # t=9, 69, 129 min


def test_resolve_path_lowest_index(monkeypatch):
    monkeypatch.setattr(camera.glob, "glob", lambda p: ["/sys/bus/usb/devices/3-8:1.0/video4linux/video10",
                                                         "/sys/bus/usb/devices/3-8:1.0/video4linux/video2"])
    assert camera.resolve_path("3-8") == "/dev/video2"
    monkeypatch.setattr(camera.glob, "glob", lambda p: [])
    assert camera.resolve_path("3-8") is None


# ---------------------------------------------------------------- audio
def tone_noise(sec, db, seed=0):
    rng = np.random.RandomState(seed)
    amp = 10 ** (db / 20) * 32768
    return np.clip(rng.normal(0, amp, int(sec * audio.RATE)), -32768, 32767).astype(np.int16)


def mic_with_baseline():
    st = audio.new_mic_state()
    size = 1000
    for i in range(30):
        size += 32000 * 60
        audio.update_mic(st, {"present": True, "size": size, "metrics": audio.analyze(tone_noise(60, -22, i), 0)},
                         i * 60.0)
    return st, size


def test_DEFECT_clatter_then_talk_is_not_mic_fall():
    """Tray drop clips (0 dBFS) at t=57 s, then 3 s of talk at -14 dBFS (8 dB over the -22 floor); mic still on the ceiling."""
    st, size = mic_with_baseline()
    x = tone_noise(60, -22, 99)
    i0 = 57 * audio.RATE
    x[i0:i0 + 400] = 32767
    x[i0 + 400:] = tone_noise(3, -14, 5)[: len(x) - i0 - 400]
    out = audio.update_mic(st, {"present": True, "size": size + 32000 * 60, "metrics": audio.analyze(x, 2000.0)}, 2000.0)
    assert out == [], out


def test_tape_truncation_no_alert():
    st, size = mic_with_baseline()
    out = []
    for i, s in enumerate([100, 100 + 32000 * 60, 100 + 2 * 32000 * 60]):
        out += audio.update_mic(st, {"present": True, "size": s, "metrics": audio.analyze(tone_noise(60, -22, i), 0)},
                                5000.0 + i * 60)
    assert out == []


# ---------------------------------------------------------------- main: isolation, restart, CLI vs service
class Resp:
    status = 200

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def mk(tmp_path, items, mic=None, mic_io=None, t=1_700_000_000.0):
    cfg = {**main.CFG_DEFAULTS, "host": "orbox3", "home": str(tmp_path / "var"), "baseline_gap_s": 0,
           "cameras": [{"role": "side", "port": "3-8"}], "mic": mic}
    sent = []

    def op(req, timeout):
        sent.append(req.get_header("Title"))
        return Resp()
    clk = {"t": t}

    def clock():
        clk["t"] += 60
        return clk["t"]
    return main.Guard(cfg, sources={"side": FakeSource(items)}, notifier=Notifier("https://ntfy.invalid/x", opener=op,
                      sleep=lambda s: None), clock=clock, sleep=lambda s: None, mic_io=mic_io), sent


class MicOK:
    def __init__(self):
        self.size = 0

    def observe(self, now):
        self.size += 32000 * 60
        return {"present": True, "size": self.size, "metrics": audio.analyze(tone_noise(60, -22), now), "ref_floor": None}


def test_DEFECT_corrupt_baseline_does_not_kill_mic_watch(tmp_path, sc):
    g, _ = mk(tmp_path, [synth.noisy(sc, i) for i in range(12)] + [sc], mic={"role": "roof-mic"}, mic_io=MicOK())
    g.baseline("side", log=lambda *a: None)
    with open(g.ref_path("side"), "r+b") as f:  # truncated npz (e.g. power cut on an fs without data=ordered)
        f.truncate(100)
    try:
        g.cycle()
    except Exception as e:
        pytest.fail(f"one bad camera reference aborts the whole cycle (mic + health): {type(e).__name__}")


def test_restart_mid_alert_no_duplicate(tmp_path, sc):
    items = [synth.noisy(sc, i) for i in range(12)] + [synth.shifted(sc, 20)]
    g, sent = mk(tmp_path, items)
    g.baseline("side", log=lambda *a: None)
    for _ in range(4):
        g.cycle()
    assert sent == ["OT3 side: moved/fallen"]
    g2, sent2 = mk(tmp_path, [synth.shifted(sc, 20)], t=g.clock())
    for _ in range(5):
        g2.cycle()
    assert sent2 == []


def test_DEFECT_cli_mic_reset_survives_running_service(tmp_path, sc):
    """README: `baseline roof-mic` resets the mic numbers. The running service must not overwrite that reset."""
    svc, _ = mk(tmp_path, [sc], mic={"role": "roof-mic"}, mic_io=MicOK())
    for _ in range(31):
        svc.cycle()
    assert svc.st["mic"]["base"] is not None
    # fix2 (D6): the CLI no longer writes state.json; it queues a request that the service applies itself.
    # (The refuter's original version wrote state.json from a second Guard, which can never survive the service.)
    cfgfile = tmp_path / "c.json"
    import json
    cfgfile.write_text(json.dumps({**svc.cfg}))
    assert main.main(["--config", str(cfgfile), "baseline", "roof-mic"]) == 0
    svc.cycle()  # service keeps running and applies the request first
    assert store.load_state(svc.home)["mic"]["base"] is None, "service overwrote the CLI reset"
    assert not os.listdir(os.path.join(svc.home, "requests"))


def test_ist_day_rollover():
    t = 1_700_000_000 - (1_700_000_000 % 86400) + 18 * 3600 + 30 * 60  # 18:30 UTC = 00:00 IST next day
    assert store.ist_day(t - 1) != store.ist_day(t)
