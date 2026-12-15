import json
import threading
import time
from datetime import datetime
from pathlib import Path

import numpy as np
import pytest

from ot_vision.analysis import LightAnalyzer, MotionAnalyzer
from ot_vision.config import DEFAULT_ZONES, zone_masks, zone_of_point, load_zones
from ot_vision.events import EventSink, latest_events, IST
from ot_vision.fakecam import FakeSource, synth
from ot_vision.frames import FanOut, Frame
from ot_vision.ot_cam import CameraOwner, resolve_port
from ot_vision.people import PeopleAnalyzer, UnavailableDetector, decode_yolo, Detection, make_detector
from ot_vision.pipeline import CamPipeline
from guards import media_files


def fr(kind, i=0, fps=5.0, w=640, h=360):
    return Frame(i + 1, i / fps, synth(kind, w, h, i))


# ---- L1 -------------------------------------------------------------------------------------------------------------
def test_light_dark_and_bright():
    a = LightAnalyzer(DEFAULT_ZONES)
    d = a.update(fr("dark"))
    assert d["dark"] and not d["lamp_on"] and d["luma"] < 10
    b = LightAnalyzer(DEFAULT_ZONES).update(fr("bright"))
    assert b["lamp_on"] and not b["dark"] and b["zones"]["room"] > 150


def test_light_rate_1hz():
    a = LightAnalyzer(DEFAULT_ZONES)
    n = sum(1 for i in range(50) if a.update(fr("bright", i)))   # 10 s at 5 fps
    assert n == 10


def test_light_per_zone():
    zones = {"left": [[0, 0], [.5, 0], [.5, 1], [0, 1]], "right": [[.5, 0], [1, 0], [1, 1], [.5, 1]]}
    rgb = np.zeros((360, 640, 3), np.uint8)
    rgb[:, :320] = 220
    ev = LightAnalyzer(zones).update(Frame(1, 0.0, rgb))
    assert ev["zones"]["left"] > 200 and ev["zones"]["right"] < 5


def test_zone_masks_and_points():
    z = {"tri": [[0, 0], [1, 0], [0, 1]]}
    m = zone_masks(z, 100, 100)["tri"]
    assert m[10, 10] and not m[90, 90]
    assert zone_of_point(z, .2, .2) == ["tri"] and zone_of_point(z, .9, .9) == []


def test_zone_config_validation(tmp_path):
    p = tmp_path / "z.json"
    p.write_text(json.dumps({"zones": {"bad": [[0, 0], [2, 0], [1, 1]]}}))
    with pytest.raises(ValueError):
        load_zones(str(p))
    assert load_zones(None) == DEFAULT_ZONES


# ---- L2 -------------------------------------------------------------------------------------------------------------
def test_motion_detects_moving_block_not_static():
    m = MotionAnalyzer(DEFAULT_ZONES, use_cv2=False)
    evs = [e for i in range(20) if (e := m.update(fr("moving", i)))]
    assert evs and all(e["moving"] for e in evs) and evs[0]["method"] == "framediff"
    s = MotionAnalyzer(DEFAULT_ZONES, use_cv2=False)
    evs = [e for i in range(20) if (e := s.update(fr("mid", i)))]
    assert evs and not any(e["moving"] for e in evs)


def test_motion_rate_2hz_and_reset():
    m = MotionAnalyzer(DEFAULT_ZONES, use_cv2=False)
    got = [i for i in range(25) if m.update(fr("moving", i))]
    assert 7 <= len(got) <= 10       # 5 s at ~2 Hz on 5 fps frames (granularity 0.2 s), minus the priming sample
    m.reset()
    assert m.update(fr("moving", 26)) is None   # primes again after a reopen


# ---- L3 -------------------------------------------------------------------------------------------------------------
def test_people_stub_reports_unavailable_once():
    p = PeopleAnalyzer(DEFAULT_ZONES, UnavailableDetector("no model"))
    a = p.update(fr("mid", 0))
    assert a["detector"].startswith("unavailable") and a["count"] is None
    assert p.update(fr("mid", 5)) is None


def test_make_detector_without_model_is_stub(tmp_path):
    d = make_detector(str(tmp_path / "nope.onnx"))
    assert d.state.startswith("unavailable")


class FakeDet:
    state = "ok"
    def detect(self, rgb):
        return [Detection(.9, .25, .5, .1, .3), Detection(.6, .75, .5, .1, .3), Detection(.5, .76, .5, .1, .3)]


def test_people_counts_per_zone():
    z = {"l": [[0, 0], [.5, 0], [.5, 1], [0, 1]], "r": [[.5, 0], [1, 0], [1, 1], [.5, 1]]}
    ev = PeopleAnalyzer(z, FakeDet()).update(fr("mid"))
    assert ev["count"] == 3 and ev["zones"] == {"l": 1, "r": 2} and ev["conf"] == .9


def test_decode_yolo_nms():
    out = np.zeros((1, 5, 8), np.float32)     # (1, 4+nc, N)
    out[0, :, 0] = [320, 320, 100, 200, .9]
    out[0, :, 1] = [322, 322, 100, 200, .8]    # overlaps -> suppressed
    out[0, :, 2] = [100, 100, 50, 50, .2]      # below threshold
    out[0, :, 3] = [500, 100, 50, 50, .7]
    dets = decode_yolo(out, 640)
    assert len(dets) == 2 and dets[0].conf == pytest.approx(.9)


# ---- events ---------------------------------------------------------------------------------------------------------
def test_events_jsonl_layout(tmp_path):
    t = [datetime(2026, 11, 5, 23, 59, 59, tzinfo=IST)]
    s = EventSink(tmp_path, "a", now=lambda: t[0])
    s.emit("light", luma=1.0)
    t[0] = datetime(2026, 11, 6, 0, 0, 1, tzinfo=IST)
    s.emit("motion", fraction=0.5)
    assert sorted(p.name for p in (tmp_path / "events/a").iterdir()) == ["2026-11-05.jsonl", "2026-11-06.jsonl"]
    last = latest_events(tmp_path, "a")
    assert last["light"]["luma"] == 1.0 and last["motion"]["fraction"] == 0.5


# ---- fan-out / back-pressure -----------------------------------------------------------------------------------------
def test_fanout_latest_wins_never_queues():
    fo = FanOut()
    slow, fast = fo.subscribe("slow"), fo.subscribe("fast")
    for i in range(1000):
        fo.publish(Frame(i, i, None))
        if i % 2 == 0:
            fast.get(0)
    f = slow.get(0)
    assert f.seq == 999                 # newest, not the oldest of 1000
    assert slow.get(0) is None          # nothing queued behind it
    assert slow.dropped == 999
    assert fast.dropped == 0 or fast.dropped < 500


def test_fanout_unsubscribe():
    fo = FanOut()
    s = fo.subscribe("x")
    fo.unsubscribe(s)
    fo.publish(Frame(1, 0, None))
    assert fo.count() == 0 and s.get(0) is None


# ---- owner ----------------------------------------------------------------------------------------------------------
def test_warmup_frames_dropped():
    src = FakeSource("bright", n=20, fps=5)   # 4 s of video; 1.5 s warm-up = frames at t<1.5 -> 8 frames
    o = CameraOwner("a", lambda: "fake0", lambda d: src, retry_s=0.01, warmup_s=1.5)
    sub = o.fanout.subscribe("t")
    seen = []
    o.start()
    deadline = time.time() + 5
    while time.time() < deadline and o.frames_in < 20:
        f = sub.get(0.05)
        if f:
            seen.append(f.ts)
    o.stop()
    assert o.frames_in == 20 and o.warmup_dropped == 8
    assert all(t >= 1.5 for t in seen)


def test_reopen_on_loss_and_port_follows():
    nodes = ["/dev/video0", "/dev/video4", "/dev/video4"]
    opened = []

    def resolver():
        return nodes[min(len(opened), 2)] if len(opened) < 3 else "/dev/video4"

    def factory(dev):
        opened.append(dev)
        return FakeSource("bright", n=10, fps=50, t0=0.0)

    o = CameraOwner("a", resolver, factory, retry_s=0.01, warmup_s=0.0)
    o.start()
    t = time.time()
    while time.time() - t < 5 and len(opened) < 3:
        time.sleep(0.02)
    o.stop()
    assert len(opened) >= 3 and opened[0] == "/dev/video0" and opened[1] == "/dev/video4"
    assert o.opens >= 3


def test_absent_device_then_appears():
    state = {"dev": None}
    o = CameraOwner("a", lambda: state["dev"], lambda d: FakeSource("bright", n=3, fps=100), retry_s=0.01, warmup_s=0)
    o.start()
    time.sleep(0.1)
    assert o.state == "absent" and o.opens == 0
    state["dev"] = "/dev/video0"
    t = time.time()
    while time.time() - t < 3 and o.opens == 0:
        time.sleep(0.02)
    o.stop()
    assert o.opens >= 1


def test_resolve_port_by_sysfs(tmp_path):
    base = tmp_path / "bus/usb/devices/3-7:1.0/video4linux"
    for name, idx in (("video3", 1), ("video2", 0)):
        d = base / name
        d.mkdir(parents=True)
        (d / "index").write_text(str(idx))
    assert resolve_port("3-7", str(tmp_path)) == "/dev/video2"      # capture node = index 0, not the lowest number
    assert resolve_port("3-8", str(tmp_path)) is None
    with pytest.raises(ValueError):
        resolve_port("/dev/video0", str(tmp_path))


# ---- whole pipeline, and nothing on disk but events/health ----------------------------------------------------------
def run_pipeline(tmp_path, frame_sink=None):
    src = FakeSource(kinds=lambda i: "dark" if i < 15 else "moving", n=60, fps=20)
    o = CameraOwner("a", lambda: "fake0", lambda d: src, retry_s=0.01, warmup_s=1.0)
    p = CamPipeline("a", tmp_path / "home", o, health_interval=0.2, use_cv2=False)
    if frame_sink:
        sub = o.fanout.subscribe("mutant")
        def writer():
            while True:
                f = sub.get(0.5)
                if f is None:
                    return
                frame_sink(f)
        threading.Thread(target=writer, daemon=True).start()
    p.start()
    t = time.time()
    while time.time() - t < 10 and o.frames_in < 60:
        time.sleep(0.02)
    time.sleep(0.5)
    p.health.write_once()
    p.stop()
    return p


def test_pipeline_events_health_and_no_media(tmp_path):
    p = run_pipeline(tmp_path)
    days = list((tmp_path / "home/events/a").glob("*.jsonl"))
    assert len(days) == 1
    evs = [json.loads(l) for l in days[0].read_text().splitlines()]
    kinds = {e["kind"] for e in evs}
    assert {"light", "motion", "people"} <= kinds
    assert any(e["kind"] == "people" and e["detector"].startswith("unavailable") for e in evs)
    h = json.loads((tmp_path / "home/health/a/health.json").read_text())
    for k in ("fps_in", "fps_out", "drops", "dark_pct", "last_event", "subscribers", "detector", "state"):
        assert k in h
    assert media_files(tmp_path) == []
    for e in evs:                      # events carry numbers, never pixel data
        assert len(json.dumps(e)) < 600


# ---- mutants: the guard must catch a pipeline that writes frames ---------------------------------------------------
def test_mutant_frames_written_to_disk_is_caught(tmp_path):
    out = tmp_path / "leak"
    out.mkdir()

    def leak(f):
        (out / f"{f.seq}.jpg").write_bytes(f.jpeg)
    run_pipeline(tmp_path, frame_sink=leak)
    assert media_files(tmp_path) != []


def test_mutant_raw_frame_dump_is_caught(tmp_path):
    out = tmp_path / "leak"
    out.mkdir()

    def leak(f):
        (out / "x.dat").write_bytes(np.ascontiguousarray(f.rgb).tobytes())     # no media extension, 691 KB
    run_pipeline(tmp_path, frame_sink=leak)
    assert media_files(tmp_path) != []
