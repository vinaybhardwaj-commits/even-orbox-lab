"""SockSource: the guard reads the shared ot-cam feed instead of opening the camera. Fake unix-socket server, no camera."""
import json
import os
import shutil
import socket
import struct
import tempfile
import threading
import time

import pytest

from ot_guard import state
from ot_guard.camera import CameraBusy, CameraMissing, FeedStalled, SockSource, V4LSource


class Server:
    """Fake ot-cam socket: sends the newest `jpeg` (u32 length + bytes) at 20 fps, only when it changes or `repeat`."""

    def __init__(self, path):
        self.path, self.jpeg, self.seq, self.stop = path, b"\xff\xd8JPEG-A\xff\xd9", 1, threading.Event()
        self.hold = threading.Event()           # set = stop sending (a hung ot-cam: socket open, no frames)
        self.s = socket.socket(socket.AF_UNIX)
        self.s.bind(path)
        self.s.listen(2)
        self.s.settimeout(0.2)
        threading.Thread(target=self._acc, daemon=True).start()

    def _acc(self):
        while not self.stop.is_set():
            try:
                c, _ = self.s.accept()
            except (socket.timeout, OSError):
                continue
            threading.Thread(target=self._serve, args=(c,), daemon=True).start()

    def _serve(self, c):
        try:
            while not self.stop.is_set():
                if not self.hold.is_set():
                    j = self.jpeg or b""
                    c.sendall(struct.pack(">I", len(j)) + j)
                time.sleep(0.05)
        except OSError:
            pass
        finally:
            c.close()

    def close(self):
        self.stop.set()
        self.s.close()


@pytest.fixture
def sd():
    d = tempfile.mkdtemp(prefix="otg", dir="/tmp")
    yield d
    shutil.rmtree(d, ignore_errors=True)


class Fallback:
    def __init__(self, result="DEVICE"):
        self.result, self.calls = result, 0

    def grab(self):
        self.calls += 1
        if isinstance(self.result, Exception):
            raise self.result
        return [self.result, self.result]


def src(sd, **kw):
    kw.setdefault("decode", lambda j: j)          # frames are just the JPEG bytes in these tests
    kw.setdefault("resolve", lambda port: "/dev/video0")
    kw.setdefault("gap_s", 0.1)
    return SockSource("3-8", os.path.join(sd, "side.sock"), **kw)


def test_grab_two_frames_from_socket_without_touching_the_device(sd):
    s = Server(os.path.join(sd, "side.sock"))
    fb = Fallback()
    g = src(sd, fallback=fb)
    try:
        f = g.grab()
        assert f == [s.jpeg, s.jpeg] and fb.calls == 0 and not g.used_fallback
        s.jpeg = b"\xff\xd8JPEG-B\xff\xd9"
        time.sleep(0.3)
        assert g.grab()[1] == s.jpeg                       # follows the live feed
    finally:
        s.close()


def test_stale_frame_is_stalled_not_fault(sd):
    s = Server(os.path.join(sd, "side.sock"))
    g = src(sd, stale_s=0.4)
    try:
        assert g.grab()
        s.hold.set()                                       # ot-cam hangs: connected, no new frames
        time.sleep(0.7)
        with pytest.raises(FeedStalled):
            g.grab()
        assert issubclass(FeedStalled, CameraBusy)         # counts as BUSY for everything that only knows BUSY
        s.hold.clear()
        time.sleep(0.3)
        assert g.grab()                                    # recovers by itself
    finally:
        s.close()


def test_no_signal_zero_length_frame_is_stalled(sd):
    s = Server(os.path.join(sd, "side.sock"))
    s.jpeg = None
    g = src(sd)
    try:
        with pytest.raises(FeedStalled):
            g.grab()
    finally:
        s.close()


def test_undecodable_frame_is_stalled(sd):
    s = Server(os.path.join(sd, "side.sock"))
    g = src(sd, decode=lambda j: None)
    try:
        with pytest.raises(FeedStalled):
            g.grab()
    finally:
        s.close()


def test_unplugged_port_is_missing_even_if_socket_serves(sd):
    s = Server(os.path.join(sd, "side.sock"))
    g = src(sd, resolve=lambda p: None)
    try:
        with pytest.raises(CameraMissing):
            g.grab()
    finally:
        s.close()


def test_socket_absent_is_busy_until_5_minutes_then_device_fallback_only_if_it_opens(sd):
    t = [1000.0]
    fb = Fallback()
    g = src(sd, fallback=fb, absent_fallback_s=300.0, clock=lambda: t[0], sleep=lambda x: time.sleep(0.001))
    with pytest.raises(CameraBusy):
        g.grab()                                           # no socket, 0 s: wait for ot-cam
    t[0] += 299
    with pytest.raises(CameraBusy):
        g.grab()
    assert fb.calls == 0                                   # still inside the 5 minutes: the device is NOT opened
    t[0] += 2
    assert g.grab() == ["DEVICE", "DEVICE"] and fb.calls == 1 and g.used_fallback
    fb.result = CameraBusy()                               # the device does not open either: BUSY, not a made-up OK
    with pytest.raises(CameraBusy):
        g.grab()
    fb.result = CameraMissing()
    with pytest.raises(CameraMissing):
        g.grab()


def test_no_fallback_configured_stays_busy(sd):
    t = [0.0]
    g = src(sd, fallback=None, absent_fallback_s=1.0, clock=lambda: t[0], sleep=lambda x: time.sleep(0.001))
    t[0] += 50
    with pytest.raises(CameraBusy):
        g.grab()


def test_socket_appears_later_and_is_used_again(sd):
    t = [0.0]
    fb = Fallback()
    g = src(sd, fallback=fb, absent_fallback_s=300.0)
    with pytest.raises(CameraBusy):
        g.grab()
    s = Server(os.path.join(sd, "side.sock"))
    try:
        for _ in range(60):
            time.sleep(0.1)
            try:
                f = g.grab()
                break
            except CameraBusy:
                continue
        assert f == [s.jpeg, s.jpeg] and fb.calls == 0
    finally:
        s.close()


def test_socket_path_is_per_role_default_and_config_selects_source():
    from ot_guard import main
    a = main.make_source({"role": "head-down", "port": "1-1.2", "source": "sock"})
    assert isinstance(a, SockSource) and a.path == "/run/ot-vision/head-down.sock" and isinstance(a.fallback, V4LSource)
    assert isinstance(main.make_source({"role": "x", "port": "3-8"}), V4LSource)        # no "source": unchanged behaviour
    assert main.make_source({"role": "x", "port": "3-8", "source": "sock", "sock": "/run/z.sock"}).path == "/run/z.sock"
    here = os.path.dirname(os.path.dirname(__file__))
    for n, roles in (("orb3", {"side"}), ("pi", {"head-down", "head-diag"})):
        cfg = json.load(open(os.path.join(here, "deploy", f"config.{n}.json")))
        assert {c["role"] for c in cfg["cameras"]} == roles and all(c.get("source") == "sock" for c in cfg["cameras"])
        assert cfg["public_health"] == "/run/ot-vision/guard-health.json"


# ---- state: 10 stalled in a row = one "feed stalled" alert; BUSY unchanged -------------------------------------------------
def kinds(samples, key="STALLED"):
    st, out = state.new_cam_state(), []
    for i, smp in enumerate(samples):
        out += [k for k, _ in state.update_camera(st, smp, {}, 1e6 + i * 60)]
    return out


def test_stalled_ten_in_a_row_one_alert_then_hourly():
    assert kinds(["STALLED"] * 9) == []
    assert kinds(["STALLED"] * 10) == ["feed_stalled"]
    assert kinds(["STALLED"] * 40) == ["feed_stalled"]                    # persists: still one alert inside the hour
    assert len([k for k in kinds(["STALLED"] * 130) if k == "feed_stalled"]) == 3
    assert "unavailable" not in kinds(["STALLED"] * 30)                   # its own alert, not the BUSY one


def test_stalled_streak_resets_on_any_other_sample_and_does_not_mix_with_busy():
    assert kinds(["STALLED"] * 9 + ["OK"] + ["STALLED"] * 9) == []
    assert kinds(["STALLED"] * 5 + ["BUSY"] + ["STALLED"] * 5) == []
    assert kinds(["BUSY"] * 5 + ["STALLED"] * 6) == []
    assert kinds(["STALLED"] * 9 + ["MISSING"] + ["STALLED"] * 9) == []
    assert kinds(["STALLED"] * 10 + ["OK"] * 3) == ["feed_stalled", "recovered"]


def test_state_loaded_from_older_version_without_stalled_key():
    st = state.new_cam_state()
    del st["stalled"]
    out = []
    for i in range(10):
        out += [k for k, _ in state.update_camera(st, "STALLED", {}, 1e6 + i)]
    assert out == ["feed_stalled"]


def test_alert_text_and_priority():
    from ot_guard import notify
    title, body, prio, _ = notify.format_alert({"host": "pi", "role": "head-down", "kind": "feed_stalled", "numbers": {"count": 10}, "ts": 1e9})
    assert title == "OT3 head-down: camera feed stalled" and "count=10" in body and prio == "default"


# ---- integration: real cv2 decode, Guard cycle, baseline from the socket ------------------------------------------------------
cv2 = pytest.importorskip("cv2")
import numpy as np  # noqa: E402

from ot_guard import main  # noqa: E402
from ot_guard.notify import Notifier  # noqa: E402

from . import synth  # noqa: E402


def jpeg_of(gray):
    ok, buf = cv2.imencode(".jpg", gray, [cv2.IMWRITE_JPEG_QUALITY, 90])
    assert ok
    return buf.tobytes()


def test_guard_cycles_on_socket_frames_then_alerts_feed_stalled_and_writes_public_health(sd, tmp_path):
    scene = synth.scene()
    srv = Server(os.path.join(sd, "side.sock"))
    srv.jpeg = jpeg_of(synth.noisy(scene, 1))
    sent = []

    class Resp:
        status = 200
        def __enter__(self): return self
        def __exit__(self, *a): return False

    def op(req, timeout):
        sent.append(req.get_header("Title"))
        return Resp()
    pub = str(tmp_path / "pub.json")
    cfg = {**main.CFG_DEFAULTS, "host": "orbox3", "home": str(tmp_path / "var"), "baseline_frames": 12, "baseline_gap_s": 0,
           "cameras": [{"role": "side", "port": "3-8", "source": "sock"}], "public_health": pub}
    sock = SockSource("3-8", os.path.join(sd, "side.sock"), fallback=None, stale_s=0.6, gap_s=0.05, resolve=lambda p: "/dev/video0")
    t = [1_700_000_000.0]
    g = main.Guard(cfg, sources={"side": sock}, notifier=Notifier("https://ntfy.invalid/t", opener=op, sleep=lambda s: None),
                   clock=lambda: t.__setitem__(0, t[0] + 60) or t[0], sleep=lambda s: None)
    try:
        g.baseline("side", log=lambda s: None)
        h = g.cycle()
        assert h["roles"]["side"]["state"] == "OK"
        pubd = json.load(open(pub))
        assert pubd["roles"]["side"]["state"] == "OK" and oct(os.stat(pub).st_mode & 0o777) == "0o644"
        assert "luma" in pubd["roles"]["side"] and "frames" not in json.dumps(pubd)
        srv.hold.set()                                    # ot-cam hangs
        time.sleep(0.9)
        for _ in range(10):
            h = g.cycle()
        assert h["roles"]["side"]["state"] == "STALLED"
        assert sent == ["OT3 side: camera feed stalled"]
        assert json.load(open(pub))["roles"]["side"]["state"] == "STALLED"
    finally:
        srv.close()


def test_decode_gray_resizes_to_guard_size():
    from ot_guard.camera import decode_gray
    big = np.full((720, 1280), 120, np.uint8)
    out = decode_gray(jpeg_of(big))
    assert out.shape == (360, 640) and out.dtype == np.uint8
    assert decode_gray(b"not a jpeg") is None


def test_sock_grab_writes_nothing_to_disk(sd, tmp_path):
    import sys
    seen = []
    sys.addaudithook(lambda ev, a: seen.append(a[0]) if ev == "open" and a[2] is not None and a[2] & (os.O_WRONLY | os.O_RDWR | os.O_CREAT) and flag[0] else None)
    srv = Server(os.path.join(sd, "side.sock"))
    srv.jpeg = jpeg_of(np.full((360, 640), 90, np.uint8))
    g = SockSource("3-8", os.path.join(sd, "side.sock"), gap_s=0.05, resolve=lambda p: "/dev/video0")
    try:
        flag[0] = True
        g.grab(); g.grab()
        flag[0] = False
    finally:
        flag[0] = False
        srv.close()
    assert seen == []


flag = [False]
