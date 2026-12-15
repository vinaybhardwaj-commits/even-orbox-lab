import json
import os
import urllib.error

import numpy as np
import pytest

cv2 = pytest.importorskip("cv2")
from ot_guard import audio, main, refmodel, store  # noqa: E402
from ot_guard.camera import FakeSource  # noqa: E402
from ot_guard.notify import Notifier  # noqa: E402

from . import synth  # noqa: E402


class Resp:
    status = 200

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


class Clock:
    t = 1_700_000_000.0

    def __call__(self):
        self.t += 60
        return self.t


def make(tmp_path, items, mic=None, opener=None, mic_io=None):
    cfg = {**main.CFG_DEFAULTS, "host": "orbox3", "home": str(tmp_path / "var"), "baseline_frames": 12,
           "baseline_gap_s": 0, "cameras": [{"role": "side", "port": "3-8"}], "mic": mic}
    sent = []

    def op(req, timeout):
        sent.append((req.get_header("Title"), req.data.decode()))
        return Resp()
    g = main.Guard(cfg, sources={"side": FakeSource(items)}, notifier=Notifier("https://ntfy.invalid/t", opener=opener or op,
                                                                                sleep=lambda s: None),
                   clock=Clock(), sleep=lambda s: None, mic_io=mic_io)
    return g, sent


def baseline_frames(scene):
    return [synth.noisy(scene, i) for i in range(12)]


def test_full_cycle_moved_alert_events_health(tmp_path):
    scene = synth.scene()
    g, sent = make(tmp_path, baseline_frames(scene))
    g.baseline("side", log=lambda s: None)
    g.sources["side"].items.clear()
    g.sources["side"].items.extend([synth.noisy(synth.shifted(scene, 20), 5)] * 3)
    for _ in range(3):
        h = g.cycle()
    assert len(sent) == 1 and sent[0][0] == "OT3 side: moved/fallen" and "shift_px=20" in sent[0][1]
    assert h["roles"]["side"]["state"] == "MOVED" and h["queue_len"] == 0
    day = os.listdir(tmp_path / "var" / "events" / "side")
    assert len(day) == 1 and day[0].endswith(".jsonl")
    lines = [json.loads(x) for x in open(tmp_path / "var" / "events" / "side" / day[0])]
    assert [x["state"] for x in lines] == ["MOVED"] * 3 and lines[0]["shift_px"] > 19


def test_notify_failure_stays_queued_and_survives_restart(tmp_path):
    scene = synth.scene()

    def down(req, timeout):
        raise urllib.error.URLError("down")
    g, _ = make(tmp_path, baseline_frames(scene), opener=down)
    g.baseline("side", log=lambda s: None)
    g.sources["side"].items.clear()
    g.sources["side"].items.append("missing")
    g.cycle()
    h = g.cycle()
    assert h["queue_len"] == 1
    g2, sent = make(tmp_path, ["missing"])
    h = g2.cycle()
    assert h["queue_len"] == 0 and sent and "disconnected" in sent[0][0]


def test_busy_ten_then_one_alert(tmp_path):
    scene = synth.scene()
    g, sent = make(tmp_path, baseline_frames(scene))
    g.baseline("side", log=lambda s: None)
    g.sources["side"].items.clear()
    g.sources["side"].items.append("busy")
    for _ in range(9):
        g.cycle()
    assert sent == []
    for _ in range(5):
        g.cycle()
    assert len(sent) == 1 and "unavailable" in sent[0][0]


def test_no_baseline_never_alarms(tmp_path):
    g, sent = make(tmp_path, [synth.noisy(synth.scene(), 1)])
    for _ in range(9):
        h = g.cycle()
    assert sent == [] and h["roles"]["side"]["state"] == "NOBASELINE"
    for _ in range(21):  # fix3 (E4): 10 in a row -> one "no baseline" alert, not repeated within the hour
        h = g.cycle()
    assert [t for t, _ in sent] == ["OT3 side: no baseline - camera not watched"]


def test_rebase_logs_event_and_resets(tmp_path):
    scene = synth.scene()
    g, _ = make(tmp_path, baseline_frames(scene))
    g.rebase("side", log=lambda s: None)
    ev = os.listdir(tmp_path / "var" / "events" / "side")[0]
    assert "REBASE" in open(tmp_path / "var" / "events" / "side" / ev).read()


def test_mic_cycle_alerts_on_stopped_tape(tmp_path):
    class IO:
        def observe(self, now):
            return {"present": True, "size": 5, "metrics": None, "ref_floor": None}
    scene = synth.scene()
    g, sent = make(tmp_path, [synth.noisy(scene, 1)], mic={"role": "roof-mic"}, mic_io=IO())
    for _ in range(4):
        h = g.cycle()
    assert [s for s in sent if "recorder stopped" in s[0]] and h["roles"]["roof-mic"]["ref_available"] is False


def test_selftest_states(tmp_path, capsys):
    scene = synth.scene()
    g, _ = make(tmp_path, baseline_frames(scene))
    g.baseline("side", log=lambda s: None)
    g.sources["side"].items.clear()
    g.sources["side"].items.append(synth.noisy(scene, 77))
    res = main.selftest(g, "side", log=lambda s: None)
    assert res["live frame"] == "OK" and res["shift 20 px"] == "MOVED" and res["rotate 5 deg"] == "MOVED"
    assert res["40% occluded"] in ("OK", "PARTIAL") and res["brightness x0.6"] == "OK" and res["black"] == "DARK"


def test_prune_14_days(tmp_path):
    home = str(tmp_path)
    now = 1_700_000_000.0
    store.append_event(home, "side", now - 20 * 86400, {"state": "OK"})
    store.append_event(home, "side", now - 13 * 86400, {"state": "OK"})
    store.append_event(home, "side", now, {"state": "OK"})
    assert store.prune(home, now) == 1 and len(os.listdir(tmp_path / "events" / "side")) == 2


# ---------------------------------------------------------------- hard rule 1: nothing image-like on disk

IMG_MAGIC = (b"\xff\xd8\xff", b"\x89PNG", b"BM", b"GIF8", b"RIFF")


def test_no_image_ever_written(tmp_path, monkeypatch):
    home = tmp_path / "HOME"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("TMPDIR", str(tmp_path / "tmp"))
    (tmp_path / "tmp").mkdir()

    def boom(*a, **k):
        raise AssertionError("image write attempted")
    for name in ("imwrite", "imencode"):
        monkeypatch.setattr(cv2, name, boom)
    monkeypatch.setattr(np, "save", boom)
    monkeypatch.setattr(np, "savetxt", boom)

    scene = synth.scene()
    g, _ = make(tmp_path, baseline_frames(scene))
    g.baseline("side", log=lambda s: None)
    g.sources["side"].items.clear()
    g.sources["side"].items.extend([synth.noisy(scene, 3), synth.noisy(synth.shifted(scene, 20), 4), "busy", "missing"])
    for _ in range(4):
        g.cycle()
    g.sources["side"].items.clear()
    g.sources["side"].items.append(synth.noisy(scene, 3))
    main.selftest(g, "side", log=lambda s: None)
    audio_samples = np.zeros(audio.RATE * 60, np.int16)
    audio.analyze(audio_samples, 0)

    files = [os.path.join(d, f) for d, _, fs in os.walk(tmp_path) for f in fs]
    assert files
    for p in files:
        assert not p.lower().endswith((".jpg", ".jpeg", ".png", ".bmp", ".gif", ".webp", ".pgm", ".ppm", ".raw", ".pcm", ".wav"))
        with open(p, "rb") as f:
            head = f.read(8)
        assert not head.startswith(IMG_MAGIC), p
        if p.endswith(".npz"):
            z = np.load(p, allow_pickle=False)
            for k in z.files:
                a = z[k]
                assert a.ndim < 2 or min(a.shape) < 64, (k, a.shape)  # keypoints (N,2), descriptors (N,32)
                assert a.size < 100_000
    ref = np.load(str(tmp_path / "var" / "baseline" / "side.npz"))
    assert set(ref.files) == {"pts", "desc", "stats"}


# ---------------------------------------------------------------- fix2
def two_cam(tmp_path, a_items, b_items, clock=None):
    cfg = {**main.CFG_DEFAULTS, "host": "pi", "home": str(tmp_path / "var"), "baseline_frames": 12, "baseline_gap_s": 0,
           "cameras": [{"role": "ca", "port": "1-1.1"}, {"role": "cb", "port": "1-1.2"}]}
    sent = []

    def op(req, timeout):
        sent.append(req.get_header("Title"))
        return Resp()
    g = main.Guard(cfg, sources={"ca": FakeSource(a_items), "cb": FakeSource(b_items)},
                   notifier=Notifier("https://ntfy.invalid/t", opener=op, sleep=lambda s: None), clock=Clock(),
                   sleep=lambda s: None)
    return g, sent


def test_d2_covered_camera_with_other_lit_alerts_but_lights_off_does_not(tmp_path):
    scene, scene2 = synth.scene(), synth.scene(11)
    g, sent = two_cam(tmp_path, baseline_frames(scene), baseline_frames(scene2))
    g.baseline("ca", log=lambda s: None)
    g.baseline("cb", log=lambda s: None)
    lit_a, lit_b = synth.noisy(scene, 70), synth.noisy(scene2, 71)
    dark = np.full((360, 640), 12, np.uint8)
    for s_, f in (("ca", lit_a), ("cb", lit_b)):
        g.sources[s_].items.clear()
        g.sources[s_].items.append(f)
    for _ in range(3):
        g.cycle()
    # lights off: both dark -> no alert
    for r in ("ca", "cb"):
        g.sources[r].items.clear()
        g.sources[r].items.append(dark)
    for _ in range(20):
        g.cycle()
    assert sent == []
    # lights back; then ca falls face-down while cb stays lit
    for r, f in (("ca", lit_a), ("cb", lit_b)):
        g.sources[r].items.clear()
        g.sources[r].items.append(f)
    for _ in range(3):
        g.cycle()
    g.sources["ca"].items.clear()
    g.sources["ca"].items.append(dark)
    for _ in range(6):
        g.cycle()
    assert sent == ["OT3 ca: view dark (lens covered or fallen face-down)"]


def test_d5_bad_camera_does_not_stop_other_camera_or_health(tmp_path):
    scene, scene2 = synth.scene(), synth.scene(11)
    g, sent = two_cam(tmp_path, baseline_frames(scene), baseline_frames(scene2))
    g.baseline("ca", log=lambda s: None)
    g.baseline("cb", log=lambda s: None)
    g.sources["ca"].items.clear()
    g.sources["ca"].items.append(RuntimeError("boom"))
    g.sources["cb"].items.clear()
    g.sources["cb"].items.append(synth.noisy(synth.shifted(scene2, 20), 3))
    for _ in range(12):
        h = g.cycle()
    assert h["roles"]["ca"]["state"] == "BUSY"  # grab failures are BUSY (10 -> unavailable)
    assert h["roles"]["cb"]["state"] == "MOVED"
    assert sorted(sent) == ["OT3 ca: camera unavailable", "OT3 cb: moved/fallen"]


def test_d5_exception_in_compare_is_error_alert_after_10(tmp_path, monkeypatch):
    scene = synth.scene()
    g, sent = make(tmp_path, baseline_frames(scene), mic={"role": "roof-mic"}, mic_io=type("M", (), {
        "observe": lambda self, now: {"present": True, "size": int(now), "metrics": None, "ref_floor": None}})())
    g.baseline("side", log=lambda s: None)
    g.sources["side"].items.clear()
    g.sources["side"].items.append(synth.noisy(scene, 1))
    monkeypatch.setattr(refmodel, "compare_frames", lambda *a, **k: 1 / 0)
    for _ in range(10):
        h = g.cycle()
    assert h["roles"]["side"]["state"] == "ERROR" and "roof-mic" in h["roles"]
    assert [t for t, _ in sent] == ["OT3 side: guard check failing"]


def test_d5_corrupt_baseline_is_error_and_health_written(tmp_path):
    scene = synth.scene()
    g, _ = make(tmp_path, baseline_frames(scene) + [scene])
    g.baseline("side", log=lambda s: None)
    open(g.ref_path("side"), "wb").write(b"PK\x03\x04junk")
    h = g.cycle()
    assert h["roles"]["side"]["state"] == "ERROR" and os.path.exists(tmp_path / "var" / "health.json")


def test_d5_mic_exception_isolated(tmp_path):
    class Bad:
        def observe(self, now):
            raise OSError("x")
    scene = synth.scene()
    g, sent = make(tmp_path, [synth.noisy(scene, 1)], mic={"role": "roof-mic"}, mic_io=Bad())
    for _ in range(10):
        h = g.cycle()
    assert h["roles"]["side"]["state"] == "NOBASELINE" and h["roles"]["roof-mic"]["state"] == "ERROR"
    assert sorted(t for t, _ in sent) == ["OT3 roof-mic: guard check failing", "OT3 side: no baseline - camera not watched"]


def test_d6_camera_baseline_request_done_by_service(tmp_path, capsys):
    scene = synth.scene()
    g, sent = make(tmp_path, baseline_frames(scene) + [synth.noisy(scene, 40)])
    cfgf = tmp_path / "c.json"
    cfgf.write_text(json.dumps(g.cfg))
    assert main.main(["--config", str(cfgf), "baseline", "side"]) == 0
    assert "queued" in capsys.readouterr().out
    assert not os.path.exists(g.ref_path("side")) and os.listdir(tmp_path / "var" / "requests")
    calls = g.sources["side"].calls
    assert calls == 0  # the CLI never opened the camera
    for i in range(12):  # fix3 (E5): one baseline frame per cycle, 12 cycles
        g.cycle()
        assert g.sources["side"].calls == i + 1
        assert g.last["roles"]["side"]["state"] == "BASELINING"
    assert os.path.exists(g.ref_path("side"))
    assert not os.listdir(tmp_path / "var" / "requests")


def test_d6_rebase_request_resets_tracker_and_logs(tmp_path):
    scene = synth.scene()
    g, sent = make(tmp_path, baseline_frames(scene))
    g.baseline("side", log=lambda s: None)
    g.st["cams"]["side"]["moved"] = 2
    main.queue_request(g.home, "rebase", "side")
    g.sources["side"].items.clear()
    g.sources["side"].items.extend(baseline_frames(scene))
    for _ in range(12):
        g.cycle()
    assert g.st["cams"]["side"]["moved"] == 0
    ev = os.listdir(tmp_path / "var" / "events" / "side")[0]
    assert "REBASE" in open(tmp_path / "var" / "events" / "side" / ev).read()


def test_d6_failed_request_is_logged_and_alerted(tmp_path):
    g, sent = make(tmp_path, [np.full((360, 640), 90, np.uint8)])
    main.queue_request(g.home, "baseline", "side")
    for _ in range(12):
        g.cycle()
    assert [t for t, _ in sent] == ["OT3 side: baseline request failed"]


def test_d6_direct_flag_and_unknown_role(tmp_path, capsys):
    scene = synth.scene()
    g, _ = make(tmp_path, [np.full((360, 640), 90, np.uint8)])
    cfgf = tmp_path / "c.json"
    cfgf.write_text(json.dumps(g.cfg))
    assert main.main(["--config", str(cfgf), "baseline", "nope"]) == 2
    assert main.main(["--config", str(cfgf), "baseline", "--direct", "side"]) == 1  # blank scene -> loud failure


def test_e5_baselining_never_sleeps_and_mic_runs_first(tmp_path):
    scene = synth.scene()
    order = []

    class IO:
        def observe(self, now):
            order.append("mic")
            return {"present": True, "size": int(now), "metrics": None, "ref_floor": None}
    g, _ = make(tmp_path, baseline_frames(scene), mic={"role": "roof-mic"}, mic_io=IO())

    def no_sleep(s):
        raise AssertionError("cycle() slept")
    g.sleep = no_sleep
    src = g.sources["side"]
    orig = src.grab
    src.grab = lambda: (order.append("cam"), orig())[1]
    main.queue_request(g.home, "baseline", "side")
    for _ in range(12):
        g.cycle()
    assert order == ["mic", "cam"] * 12 and os.path.exists(g.ref_path("side"))
    assert audio.DEFAULTS["pending_s"] == 300
