"""fix1 (VERDICT-oref1 F1-F14): one test per finding (F1, F2, F13 and the unit-file checks are in test_scripts.py)."""
import base64
import errno
import http.client
import json
import logging
import os
import socket
import subprocess
import sys
import threading
import time
from pathlib import Path

import pytest

from ot_vision import viewer
from ot_vision.fakecam import TINY_JPEG, FakeSource
from ot_vision.jpegsock import JpegClient, JpegServer
from ot_vision.ot_cam import PortBusy, PortLock, CameraOwner, jpeg_scan, v4l2_set_controls
from ot_vision.pipeline import CamPipeline
from ot_vision.viewer import BindRefused, ViewerServer, authorized, check_bind, load_credentials

TOK = "s3cret-token-0123456789"
AUTH = {"Authorization": "Basic " + base64.b64encode(f"ot:{TOK}".encode()).decode()}


def wait_for(cond, t=5.0):
    end = time.time() + t
    while time.time() < end:
        if cond():
            return True
        time.sleep(0.02)
    return cond()


class Src:
    def __init__(self, jpeg=TINY_JPEG):
        self.n, self.jpeg = 0, jpeg

    def latest(self):
        self.n += 1
        return self.n, self.jpeg


def start(srv):
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


# F3 ---------------------------------------------------------------------------------------------------------------
def test_f3_controls_set_on_every_open_and_in_health(tmp_path):
    calls = []

    def setter(dev):
        calls.append(dev)
        return {"ok": True, "values": {"exposure_dynamic_framerate": 0}}

    o = CameraOwner("a", lambda: "/dev/video0", lambda d: FakeSource("bright", n=3, fps=100), retry_s=0.01, warmup_s=0, controls=setter)
    p = CamPipeline("a", tmp_path, o, now=None)
    o.start()
    assert wait_for(lambda: o.opens >= 3)
    o.stop()
    assert len(calls) >= 3 and len(calls) >= o.opens - 1          # called before every open
    snap = p.snapshot()
    assert snap["controls"]["values"] == {"exposure_dynamic_framerate": 0} and snap["controls_ok"] is True


def test_f3_failed_set_is_flagged_and_v4l2_wrapper_reads_back():
    def fake_run(cmd, **kw):
        class R:
            stdout = "exposure_dynamic_framerate: 1\n"
        return R()
    r = v4l2_set_controls("/dev/video0", run=fake_run)          # device ignores the set: read-back is 1, not 0
    assert r["ok"] is False and r["values"]["exposure_dynamic_framerate"] == 1
    sent = []

    def good_run(cmd, **kw):
        sent.append(cmd)

        class R:
            stdout = "exposure_dynamic_framerate: 0\n"
        return R()
    r = v4l2_set_controls("/dev/video0", run=good_run)
    assert r["ok"] is True and any("exposure_dynamic_framerate=0" in c for cmd in sent for c in cmd)

    def boom(cmd, **kw):
        raise FileNotFoundError("v4l2-ctl")
    r = v4l2_set_controls("/dev/video0", run=boom)
    assert r["ok"] is False and r["error"] == "FileNotFoundError"
    o = CameraOwner("a", lambda: "x", lambda d: FakeSource("bright", n=1, fps=100), retry_s=0.01, controls=lambda d: 1 / 0)
    o.start()
    assert wait_for(lambda: o.controls_state is not None)
    o.stop()
    assert o.controls_state["ok"] is False and o.opens >= 1       # a failing setter never blocks the camera


# F4 ---------------------------------------------------------------------------------------------------------------
def test_f4_idle_connection_times_out(tmp_path):
    srv = start(ViewerServer("127.0.0.1", 0, "ot", TOK, {"a": Src()}, tmp_path, allow_loopback=True, request_timeout=0.4))
    s = socket.create_connection(("127.0.0.1", srv.server_address[1]))
    s.settimeout(3)
    t0 = time.time()
    assert s.recv(10) == b"" and time.time() - t0 < 2.5            # server closed the idle socket
    srv.shutdown()


def test_f4_stalled_stream_frees_slot_and_streams_are_capped(tmp_path):
    big = b"\xff\xd8" + b"\x00" * 6_000_000 + b"\xff\xd9"
    srv = start(ViewerServer("127.0.0.1", 0, "ot", TOK, {"a": Src(big)}, tmp_path, allow_loopback=True, request_timeout=0.5, max_streams=1))
    port = srv.server_address[1]
    s = socket.socket()
    s.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 2048)
    s.connect(("127.0.0.1", port))
    s.sendall(f"GET /stream/a.mjpg HTTP/1.1\r\nHost: x\r\nAuthorization: {AUTH['Authorization']}\r\n\r\n".encode())     # never read
    assert wait_for(lambda: srv.active_streams == 1, 3)
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    c.request("GET", "/stream/a.mjpg", headers=AUTH)
    assert c.getresponse().status == 503                           # cap reached
    assert wait_for(lambda: srv.active_streams == 0, 6)            # the stalled client's thread timed out and freed its slot
    s.close()
    srv.shutdown()


# F5 ---------------------------------------------------------------------------------------------------------------
def test_f5_address_not_up_yet_exits_restartable(tmp_path, monkeypatch):
    from ot_vision.run_view import EXIT_RETRY, main
    d = tmp_path / "cred"
    d.mkdir()
    (d / "view.token").write_text(TOK)
    monkeypatch.setenv("CREDENTIALS_DIRECTORY", str(d))

    def refuse(self, *a, **k):
        raise OSError(errno.EADDRNOTAVAIL, "Cannot assign requested address")
    monkeypatch.setattr("socketserver.TCPServer.server_bind", refuse)
    assert main(["--bind", "100.100.100.100", "--token-file", "cred:view.token", "--sock-dir", str(tmp_path)]) == EXIT_RETRY == 75
    assert main(["--bind", "0.0.0.0", "--token-file", "cred:view.token", "--sock-dir", str(tmp_path)]) == 2     # policy stays 2
    assert main(["--bind", "100.100.100.100", "--token-file", "cred:missing", "--sock-dir", str(tmp_path)]) == 2


# F6 / F7 / F14 ------------------------------------------------------------------------------------------------------
def test_f6_v6_refused():
    for h in ("fd7a:115c:a1e0::1", "::1", "::ffff:100.64.0.1"):
        with pytest.raises(BindRefused):
            check_bind(h, allow_loopback=True)


def test_f7_empty_and_short_credentials_rejected(tmp_path):
    p = tmp_path / "tok"
    for raw in (":", "ot:", ":abcdefghijklmnopqrstuvwxyz", "ot:short", "short"):
        p.write_text(raw)
        os.chmod(p, 0o600)
        with pytest.raises(ValueError):
            load_credentials(str(p), require_root=False)
    p.write_text("ot:0123456789abcdef")
    assert load_credentials(str(p), require_root=False) == ("ot", "0123456789abcdef")
    assert not authorized("Basic " + base64.b64encode(b":").decode(), "", "")      # never authorizes an empty pair
    assert not authorized("Basic " + base64.b64encode(b"ot:").decode(), "ot", "")
    with pytest.raises(ValueError):
        ViewerServer("127.0.0.1", 0, "ot", "", {}, ".", allow_loopback=True)


def test_f14_unspecified_check_alone(monkeypatch):
    monkeypatch.setattr(viewer, "TAILSCALE_V4", viewer.ipaddress.ip_network("0.0.0.0/0"))   # range check can no longer catch it
    with pytest.raises(BindRefused, match="wildcard"):
        check_bind("0.0.0.0")


# F8 ---------------------------------------------------------------------------------------------------------------
class HangSource:
    """Delivers 2 frames, then blocks forever (no EOF) until closed, like a stalled ffmpeg / USB link."""

    def __init__(self):
        self.ev, self.i, self.closed = threading.Event(), 0, False

    def read(self):
        self.i += 1
        if self.i <= 2:
            return FakeSource("bright", fps=100).read()
        self.ev.wait()
        return None

    def close(self):
        self.closed = True
        self.ev.set()


def test_f8_watchdog_kills_hung_source_and_reopens():
    srcs = []

    def factory(dev):
        srcs.append(HangSource() if not srcs else FakeSource("bright", n=3, fps=100))
        return srcs[-1]
    o = CameraOwner("a", lambda: "x", factory, retry_s=0.01, warmup_s=0, watchdog_s=0.3)
    o.start()
    assert wait_for(lambda: o.watchdog_trips >= 1 and o.opens >= 2, 5)
    o.stop()
    assert srcs[0].closed


# F9 ---------------------------------------------------------------------------------------------------------------
def test_f9_latest_jpeg_cleared_on_loss_and_reopen(tmp_path):
    opened = threading.Event()
    n = {"k": 0}

    def factory(dev):
        n["k"] += 1
        if n["k"] == 1:
            return FakeSource("bright", n=20, fps=50, realtime=True)
        opened.set()
        return FakeSource("bright", n=0, fps=50)          # second open: no frames at all
    o = CameraOwner("a", lambda: "x", factory, retry_s=0.3, warmup_s=0)
    p = CamPipeline("a", tmp_path, o)
    for t in p._threads:
        t.start()
    o.start()
    assert wait_for(lambda: p._latest_jpeg[1] is not None)
    live_seq = p._latest_jpeg[0]
    assert wait_for(lambda: o.state == "lost" and p._latest_jpeg[1] is None, 5)    # loss clears it
    assert p._latest_jpeg[0] != live_seq                                         # and the sequence moved on
    assert wait_for(opened.is_set, 5)
    assert p._latest_jpeg[1] is None                                             # a reopen with no frames shows nothing
    o.stop()
    p._stop.set()


def test_f9_client_and_stream_show_no_signal(tmp_path):
    state = {"jpeg": TINY_JPEG, "seq": 1}
    srv = JpegServer(str(tmp_path / "a.sock"), lambda: (state["seq"], state["jpeg"]), fps=50)
    cli = JpegClient(str(tmp_path / "a.sock"))
    assert wait_for(lambda: cli.latest()[1] == TINY_JPEG)
    state.update(seq=2, jpeg=None)                                  # camera lost
    assert wait_for(lambda: cli.latest()[1] is None)                # ot-view drops its copy
    cli.close()
    srv.close()
    s = start(ViewerServer("127.0.0.1", 0, "ot", TOK, {"a": Src(None)}, tmp_path, allow_loopback=True))
    c2 = http.client.HTTPConnection("127.0.0.1", s.server_address[1], timeout=5)
    c2.request("GET", "/", headers=AUTH)
    page = c2.getresponse().read()
    assert b"snap/" in page and b"stream/a.mjpg" not in page and b"status.json" in page and b"ns-a" not in page      # N5: the stream banner is the only source
    s.shutdown()


# N2 ---------------------------------------------------------------------------------------------------------------
def _read_until(sock, needle, secs):
    buf, end = b"", time.time() + secs
    sock.settimeout(0.5)
    while time.time() < end and needle not in buf:
        try:
            d = sock.recv(65536)
        except socket.timeout:
            continue
        if not d:
            break
        buf += d
    return buf


def test_n2_stream_never_ends_sends_no_signal_then_resumes(tmp_path):
    from ot_vision.nosignal import NO_SIGNAL_JPEG
    assert NO_SIGNAL_JPEG[:2] == b"\xff\xd8" and NO_SIGNAL_JPEG[-2:] == b"\xff\xd9"
    state = {"jpeg": TINY_JPEG, "seq": 1}

    class S:
        def latest(self):
            return state["seq"], state["jpeg"]
    s = start(ViewerServer("127.0.0.1", 0, "ot", TOK, {"a": S()}, tmp_path, allow_loopback=True))
    k = socket.create_connection(("127.0.0.1", s.server_address[1]), timeout=5)
    k.sendall(b"GET /stream/a.mjpg HTTP/1.1\r\nHost: x\r\nAuthorization: " + AUTH["Authorization"].encode() + b"\r\n\r\n")
    assert TINY_JPEG in _read_until(k, TINY_JPEG, 3)
    state.update(seq=2, jpeg=None)                                   # a blip far shorter than health_interval (30 s)
    t0 = time.time()
    got, end = b"", t0 + 4.0
    k.settimeout(0.5)
    while time.time() < end and got.count(NO_SIGNAL_JPEG) < 2:
        try:
            d = k.recv(65536)
        except socket.timeout:
            continue
        if not d:
            break
        got += d
    # N4: >= 2 NO SIGNAL parts within 4.0 s of the loss (a browser needs a following part to paint one; sent-once fails)
    assert got.count(NO_SIGNAL_JPEG) >= 2 and time.time() - t0 < 4.0
    assert got.count(NO_SIGNAL_JPEG + b"\r\n--otframe\r\n") == got.count(NO_SIGNAL_JPEG)
    state.update(seq=3, jpeg=TINY_JPEG)                              # camera returns
    assert TINY_JPEG in _read_until(k, TINY_JPEG, 3)                 # the same open stream carries live frames again
    k.close()
    s.shutdown()


def test_n4_every_part_is_followed_by_a_boundary(tmp_path):
    state = {"jpeg": TINY_JPEG, "seq": 1}

    class S:
        def latest(self):
            return state["seq"], state["jpeg"]
    s = start(ViewerServer("127.0.0.1", 0, "ot", TOK, {"a": S()}, tmp_path, allow_loopback=True))
    k = socket.create_connection(("127.0.0.1", s.server_address[1]), timeout=5)
    k.sendall(b"GET /stream/a.mjpg HTTP/1.1\r\nHost: x\r\nAuthorization: " + AUTH["Authorization"].encode() + b"\r\n\r\n")
    _read_until(k, TINY_JPEG, 3)
    state.update(seq=2, jpeg=TINY_JPEG + b"")
    time.sleep(0.6)
    buf = _read_until(k, b"never", 0.5)
    k.close()
    s.shutdown()
    body = buf.split(b"\r\n\r\n", 1)[-1] if b"HTTP/1.1" in buf[:9] else buf
    assert body.count(b"Content-Type: image/jpeg") >= 1
    assert body.count(TINY_JPEG + b"\r\n--otframe\r\n") == body.count(TINY_JPEG)     # each part ends with the next boundary
    assert b"--otframe\r\nContent-Type" in buf or buf.count(b"--otframe") >= 1


# N1 ---------------------------------------------------------------------------------------------------------------
def test_n1_running_ffmpegsource_loop_is_capped_and_one_class():
    import io
    import ot_vision.ot_cam as oc
    src = open(oc.__file__).read()
    assert src.count("class FfmpegSource") == 1
    fs = oc.FfmpegSource.__new__(oc.FfmpegSource)
    fs._jpeg, fs._jseq = None, 0
    peak = {"n": 0}

    class R:
        def __init__(self):
            self.parts = [b"\xff\xd8"] + [b"\x00" * 65536] * 320 + [b"\xff\xd8hi\xff\xd9"]     # ~20 MB, no FFD9
        def read1(self, n):
            if not self.parts:
                return b""
            return self.parts.pop(0)
    orig = oc.jpeg_scan

    def spy(buf, emit, *a, **k):
        rest = orig(buf, emit, *a, **k)
        peak["n"] = max(peak["n"], len(rest))                         # what the loop keeps between reads
        return rest
    oc.jpeg_scan = spy
    try:
        fs._jr = R()
        fs._jpeg_loop()
    finally:
        oc.jpeg_scan = orig
    assert peak["n"] <= 2_000_000, peak                                  # retained buffer never exceeds 2 MB
    assert fs._jpeg == b"\xff\xd8hi\xff\xd9"                             # and it resynced on the next frame


# N3 ---------------------------------------------------------------------------------------------------------------
def test_n3_missing_sock_dir_exits_2_with_message(tmp_path, caplog):
    from ot_vision.run_cam import main
    assert main(["--role", "a", "--port", "3-7", "--sock-dir", str(tmp_path / "nope")]) == 2
    assert "does not exist" in caplog.text


# F10 --------------------------------------------------------------------------------------------------------------
def test_f10_port_lock_exclusive_and_exit_code(tmp_path):
    a = PortLock("3-7", str(tmp_path))
    with pytest.raises(PortBusy):
        PortLock("3-7", str(tmp_path))
    PortLock("3-8", str(tmp_path)).release()                       # other ports are independent
    from ot_vision.run_cam import main
    assert main(["--role", "a", "--port", "3-7", "--sock-dir", str(tmp_path)]) == 6
    a.release()
    PortLock("3-7", str(tmp_path)).release()                       # released -> available again
    with pytest.raises(ValueError):
        PortLock("../x", str(tmp_path))


# F11 --------------------------------------------------------------------------------------------------------------
def test_f11_backoff_grows_caps_resets_and_logs_on_change_only(caplog):
    stamps = []
    mode = {"fail": True}

    def factory(dev):
        stamps.append(time.monotonic())
        if mode["fail"]:
            raise OSError("busy")
        return FakeSource("bright", n=3, fps=100)
    o = CameraOwner("a", lambda: "x", factory, retry_s=0.05, max_retry_s=0.2, warmup_s=0)
    with caplog.at_level(logging.DEBUG, logger="ot_cam"):
        o.start()
        assert wait_for(lambda: len(stamps) >= 6, 5)
        mode["fail"] = False
        assert wait_for(lambda: o.state in ("streaming", "lost") and o.published > 0, 5)
        o.stop()
    gaps = [b - a for a, b in zip(stamps, stamps[1:])]
    assert gaps[1] > gaps[0] * 1.5 and max(gaps[:5]) < 0.2 + 0.1       # grows, capped at max_retry_s
    warn = [r for r in caplog.records if r.levelno >= logging.WARNING and "open_failed" in r.getMessage()]
    assert len(warn) == 1                                              # one warning for the whole failing stretch


# F12 --------------------------------------------------------------------------------------------------------------
def test_f12_unterminated_jpeg_is_capped_and_resyncs():
    got = []
    buf = b""
    buf = jpeg_scan(buf + b"\xff\xd8" + b"\x00" * 5000, got.append, max_jpeg=4096)
    assert len(buf) <= 4096 + 8 and not got                           # bounded, nothing emitted
    buf = jpeg_scan(buf + b"\x00" * 100_000, got.append, max_jpeg=4096)
    assert len(buf) <= 4096 + 8                                      # keeps being bounded as junk arrives
    buf = jpeg_scan(buf + b"\xff\xd8abc\xff\xd9", got.append, max_jpeg=4096)
    assert got == [b"\xff\xd8abc\xff\xd9"]
