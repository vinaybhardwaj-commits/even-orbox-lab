"""Live view: relay (Pi -> ORB3) end to end over localhost TCP, token rejection, viewer with 3 panels, passthrough source,
analysis-off pipeline, and no-disk mutants. Fakes only: no camera, no tailscale."""
import base64
import http.client
import json
import os
import shutil
import socket
import struct
import subprocess
import tempfile
import threading
import time
from pathlib import Path

import pytest

from ot_vision import relay as R
from ot_vision.fakecam import FakeSource, TINY_JPEG
from ot_vision.guardview import GuardHealth, summarize
from ot_vision.jpegsock import JpegClient, JpegServer
from ot_vision.ot_cam import CameraOwner, PassthroughSource, jpeg_scan
from ot_vision.pipeline import CamPipeline
from ot_vision.viewer import BindRefused, LIVE_PANELS, ViewerServer
from guards import WriteSpy, media_files, viewer_denies_without_login

TOK = b"relay-token-0123456789"


def wait(pred, t=6.0):
    end = time.time() + t
    while time.time() < end:
        if pred():
            return True
        time.sleep(0.02)
    return False


@pytest.fixture
def sd():
    d = tempfile.mkdtemp(prefix="otlv", dir="/tmp")      # short path: unix socket names are limited to ~100 bytes
    yield d
    shutil.rmtree(d, ignore_errors=True)


class Feed:
    """A fake ot-cam: a JpegServer on <dir>/<role>.sock whose frame we set from the test."""

    def __init__(self, d, role, jpeg=TINY_JPEG):
        self.v = (1, jpeg)
        self.srv = JpegServer(os.path.join(d, role + ".sock"), lambda: self.v, fps=50)

    def set(self, jpeg):
        self.v = (self.v[0] + 1, jpeg)


def make_relay(d, roles=("head-down",), health=None, **kw):
    feeds = {r: Feed(d, r) for r in roles}
    srv = R.RelayServer("127.0.0.1", 0, TOK, {r: os.path.join(d, r + ".sock") for r in roles}, health,
                        fps=50, allow_loopback=True, **kw).start()
    return feeds, srv


# ---- relay end to end --------------------------------------------------------------------------------------------------
def test_relay_end_to_end_two_roles_and_no_signal(sd):
    feeds, srv = make_relay(sd, ("head-down", "head-diag"))
    out = os.path.join(sd, "orb3")
    os.mkdir(out)
    pulls = [R.RelayPuller("127.0.0.1", srv.port, TOK, r, os.path.join(out, r + ".sock"), fps=50, stale_s=1.5).start()
             for r in ("head-down", "head-diag")]
    cl = {r: JpegClient(os.path.join(out, r + ".sock")) for r in ("head-down", "head-diag")}
    try:
        assert wait(lambda: all(c.jpeg == TINY_JPEG for c in cl.values()))
        big = TINY_JPEG + b"\x00" * 100
        feeds["head-down"].set(big)
        assert wait(lambda: cl["head-down"].jpeg == big)
        assert cl["head-diag"].jpeg == TINY_JPEG                      # roles are independent
        feeds["head-down"].set(None)                                  # Pi camera lost -> "no signal" crosses the relay
        assert wait(lambda: cl["head-down"].jpeg is None and cl["head-down"].seq > 2)
        feeds["head-down"].set(TINY_JPEG)
        assert wait(lambda: cl["head-down"].jpeg == TINY_JPEG)        # and live frames resume
    finally:
        for c in cl.values():
            c.close()
        for p in pulls:
            p.close()
        srv.close()


def test_relay_stale_pi_feed_becomes_no_signal(sd):
    """ot-cam on the Pi hangs (no new frames, socket still open): the relay stops sending live, the puller publishes none."""
    feeds, srv = make_relay(sd)
    p = R.RelayPuller("127.0.0.1", srv.port, TOK, "head-down", os.path.join(sd, "pull.sock"), fps=50, stale_s=0.8).start()
    try:
        assert wait(lambda: p.latest()[1] == TINY_JPEG)
        feeds["head-down"].srv._stop.set()                            # the Pi's ot-cam stops serving frames
        assert wait(lambda: p.latest()[1] is None, 8)
    finally:
        p.close()
        srv.close()


def test_relay_puller_reconnects_after_server_restart(sd):
    feeds, srv = make_relay(sd)
    port = srv.port
    p = R.RelayPuller("127.0.0.1", port, TOK, "head-down", os.path.join(sd, "pull.sock"), fps=50, stale_s=1.0).start()
    try:
        assert wait(lambda: p.latest()[1] == TINY_JPEG)
        srv.close()
        assert wait(lambda: p.latest()[1] is None)
        srv2 = R.RelayServer("127.0.0.1", port, TOK, {"head-down": os.path.join(sd, "head-down.sock")}, None, fps=50,
                             allow_loopback=True).start()
        try:
            assert wait(lambda: p.latest()[1] == TINY_JPEG, 12)
        finally:
            srv2.close()
    finally:
        p.close()


def test_relay_health_channel(sd, tmp_path):
    hp = tmp_path / "h.json"
    hp.write_text(json.dumps({"ts": 1, "roles": {"head-down": {"state": "OK", "shift_px": 1.25}}}))
    feeds, srv = make_relay(sd, health=str(hp))
    try:
        h = R.fetch_health("127.0.0.1", srv.port, TOK)
        assert h["roles"]["head-down"]["state"] == "OK"
        assert R.fetch_health("127.0.0.1", srv.port, b"x" * 20) == {}
        hp.write_bytes(b"{" + b" " * 70000 + b"}")                    # oversized -> {}
        assert R.fetch_health("127.0.0.1", srv.port, TOK) == {}
        hp.unlink()
        assert R.fetch_health("127.0.0.1", srv.port, TOK) == {}
    finally:
        srv.close()


# ---- token rejection ----------------------------------------------------------------------------------------------------
def raw_connect(port, role=b"head-down", token=TOK, send_mac=True):
    s = socket.create_connection(("127.0.0.1", port), timeout=3)
    nonce = b""
    while len(nonce) < 16:
        nonce += s.recv(16 - len(nonce))
    if send_mac:
        s.sendall(bytes([len(role)]) + role + R.mac(token, nonce, role))
    return s


def drain(s, t=1.5):
    s.settimeout(t)
    got = b""
    try:
        while True:
            c = s.recv(4096)
            if not c:
                return got, True
            got += c
            if len(got) > 100:
                return got, False
    except socket.timeout:
        return got, False


def test_relay_rejects_wrong_token_and_sends_nothing(sd):
    feeds, srv = make_relay(sd)
    try:
        s = raw_connect(srv.port, token=b"wrong-token-0123456789")
        got, closed = drain(s)
        assert got == b"" and closed
        assert srv.rejected == 1
        good = raw_connect(srv.port)                                   # control: the right token streams
        got, _ = drain(good, 0.5)
        assert len(got) > 4
    finally:
        srv.close()


def test_relay_rejects_replayed_mac_garbage_and_silence(sd):
    feeds, srv = make_relay(sd, hs_timeout=0.4)
    try:
        # a MAC computed for an earlier nonce does not work on a new connection (fresh nonce each time)
        s1 = socket.create_connection(("127.0.0.1", srv.port), timeout=3)
        n1 = s1.recv(16)
        mac1 = R.mac(TOK, n1, b"head-down")
        s1.close()
        s2 = socket.create_connection(("127.0.0.1", srv.port), timeout=3)
        n2 = s2.recv(16)
        assert n1 != n2
        s2.sendall(bytes([9]) + b"head-down" + mac1)
        assert drain(s2) == (b"", True)
        # garbage and a client that says nothing are dropped
        s3 = socket.create_connection(("127.0.0.1", srv.port), timeout=3)
        s3.recv(16)
        s3.sendall(b"GET / HTTP/1.1\r\n\r\n")
        assert drain(s3)[0] == b""
        s4 = socket.create_connection(("127.0.0.1", srv.port), timeout=3)
        s4.recv(16)
        assert drain(s4, 2.0) == (b"", True)                           # handshake timeout closes it
        # valid token, unknown role: closed, no frames
        s5 = raw_connect(srv.port, role=b"nonesuch")
        assert drain(s5) == (b"", True)
    finally:
        srv.close()


def test_relay_puller_with_wrong_token_never_publishes(sd):
    feeds, srv = make_relay(sd)
    p = R.RelayPuller("127.0.0.1", srv.port, b"wrong-token-0123456789", "head-down", os.path.join(sd, "pull.sock"), fps=50).start()
    try:
        time.sleep(1.5)
        assert p.latest()[1] is None and p.frames == 0
    finally:
        p.close()
        srv.close()


def test_relay_refuses_non_tailscale_bind_and_weak_token(sd):
    for h in ("0.0.0.0", "127.0.0.1", "192.168.1.5", "10.77.0.2", "::", "localhost"):
        with pytest.raises(BindRefused):
            R.RelayServer(h, 0, TOK, {})
    with pytest.raises(ValueError):
        R.RelayServer("127.0.0.1", 0, b"short", {}, allow_loopback=True)
    with pytest.raises(BindRefused):
        R.RelayServer("0.0.0.0", 0, TOK, {}, allow_loopback=True)      # loopback allowance never opens the wildcard
    from ot_vision.run_relay import main
    t = Path(sd) / "tok"
    t.write_text("x" * 20)
    os.chmod(t, 0o600)
    assert main(["serve", "--bind", "0.0.0.0", "--roles", "head-down", "--token-file", str(t)]) == 2
    assert main(["serve", "--bind", "192.168.1.5", "--roles", "head-down", "--token-file", str(t)]) == 2
    assert main(["pull", "--host", "192.168.1.5", "--role", "head-down", "--token-file", str(t)]) == 2


def test_run_relay_refuses_token_file_not_root_owned(sd):
    from ot_vision.run_relay import main
    t = Path(sd) / "tok"
    t.write_text("x" * 20)
    os.chmod(t, 0o600)
    if os.getuid() != 0:                       # owned by us, not root -> refused
        assert main(["serve", "--bind", "100.99.87.10", "--roles", "head-down", "--token-file", str(t)]) == 2
    with pytest.raises(PermissionError):
        R.load_token(str(t), require_root=True) if os.getuid() != 0 else (_ for _ in ()).throw(PermissionError())
    t.write_text("short")
    with pytest.raises(ValueError):
        R.load_token(str(t), require_root=False)


def test_relay_back_pressure_cuts_stalled_client_and_keeps_latest(sd):
    """A client that authenticates and then never reads is cut after send_timeout; memory does not grow (nothing queued)."""
    big = b"\xff\xd8" + os.urandom(3_000_000) + b"\xff\xd9"
    feeds, srv = make_relay(sd, send_timeout=0.6)
    feeds["head-down"].set(big)
    try:
        s = raw_connect(srv.port)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4096)
        # never read: the server's sendall blocks, times out and drops the connection
        assert wait(lambda: srv._slots._value == 6, 8)                 # the slot is given back
        s.settimeout(3)
        total = 0
        try:
            while True:
                c = s.recv(1 << 20)
                if not c:
                    break
                total += len(c)
        except (socket.timeout, OSError):
            pass
        assert total < 3 * len(big)                                    # bounded: at most the frames in flight, not a backlog
    finally:
        srv.close()


# ---- viewer: 3 panels, age, no signal, guard line -----------------------------------------------------------------------
class FakeSrc:
    def __init__(self, jpeg=TINY_JPEG, age=0.1):
        self.jpeg, self.seq = jpeg, 1
        self.stamp = time.monotonic() - age if age is not None else 0.0
        self.connected = True

    def latest(self):
        return self.seq, self.jpeg


AUTH = {"Authorization": "Basic " + base64.b64encode(b"ot:s3cret-token").decode()}


def live_server(tmp_path, srcs, guard=None):
    srv = ViewerServer("127.0.0.1", 0, "ot", "s3cret-token", srcs, tmp_path, allow_loopback=True, panels=LIVE_PANELS,
                       cams={r: r for r in srcs}, guard=guard)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def get(srv, path, hdr=None):
    c = http.client.HTTPConnection("127.0.0.1", srv.server_address[1], timeout=5)
    c.request("GET", path, headers=hdr if hdr is not None else AUTH)
    r = c.getresponse()
    return r, r.read()


def test_viewer_three_panels_labels_and_auth(tmp_path):
    srv = live_server(tmp_path, {"side": FakeSrc(), "head-down": FakeSrc(), "head-diag": FakeSrc()})
    try:
        assert viewer_denies_without_login("127.0.0.1", srv.server_address[1])
        r, body = get(srv, "/")
        assert r.status == 200 and r.getheader("Cache-Control") == "no-store"
        for label in (b"ORB3 side", b"Pi head-down", b"Pi head-diag"):
            assert label in body
        for role in (b"side", b"head-down", b"head-diag"):
            assert b'id="i-' + role + b'"' in body
        assert b"stream/" not in body and b"snap/" in body        # fix2: polling, no mjpg <img>
        assert body.count(b"<img ") == 3 and b"awaiting relay" not in body
        r, _ = get(srv, "/stream/head-down.mjpg", {})
        assert r.status == 401
    finally:
        srv.shutdown()


def test_viewer_status_age_no_signal_and_guard(tmp_path):
    guard = lambda: {"side": {"state": "OK", "shift_px": 1.5, "stale": False},
                     "head-down": {"state": "MOVED", "shift_px": 22.0, "stale": False}}
    srv = live_server(tmp_path, {"side": FakeSrc(age=0.2), "head-down": FakeSrc(jpeg=None, age=0.5),
                                 "head-diag": FakeSrc(age=60.0)}, guard)
    try:
        r, body = get(srv, "/status.json")
        c = json.loads(body)["cams"]
        assert c["side"]["signal"] == "ok" and 0 <= c["side"]["age_s"] < 5
        assert c["head-down"]["signal"] == "no signal"                 # the relay says the Pi camera has no signal
        assert c["head-diag"]["signal"] == "no signal" and c["head-diag"]["age_s"] > 50      # stale = no signal
        assert c["side"]["guard"] == {"state": "OK", "shift_px": 1.5, "stale": False}
        assert c["head-down"]["guard"]["state"] == "MOVED" and c["head-diag"]["guard"] is None
        r, page = get(srv, "/")
        assert b"no signal" in page and b"guard " in page             # the page script renders both
    finally:
        srv.shutdown()


def test_viewer_missing_source_shows_awaiting_and_stream_404(tmp_path):
    srv = live_server(tmp_path, {"side": FakeSrc()})
    try:
        r, body = get(srv, "/")
        assert body.count(b"awaiting relay") == 2 and b"Pi head-down" in body
        assert get(srv, "/stream/head-down.mjpg")[0].status == 404
        assert get(srv, "/stream/../etc.mjpg")[0].status == 404
    finally:
        srv.shutdown()


def test_viewer_stream_sends_no_signal_image_for_dead_role(tmp_path):
    from ot_vision.nosignal import NO_SIGNAL_JPEG
    srv = live_server(tmp_path, {"head-down": FakeSrc(jpeg=None, age=100)})
    try:
        c = http.client.HTTPConnection("127.0.0.1", srv.server_address[1], timeout=8)
        c.request("GET", "/stream/head-down.mjpg", headers=AUTH)
        r = c.getresponse()
        buf = b""
        while NO_SIGNAL_JPEG not in buf and len(buf) < 400_000:
            buf += r.read1(65536) if hasattr(r, "read1") else r.read(4096)
        assert NO_SIGNAL_JPEG in buf
        c.close()
    finally:
        srv.shutdown()


def test_viewer_bad_role_names_rejected(tmp_path):
    with pytest.raises(ValueError):
        ViewerServer("127.0.0.1", 0, "ot", "s3cret-token", {}, tmp_path, allow_loopback=True, panels=(("../x", "X"),))


def test_run_view_live_refuses_wildcard(tmp_path):
    from ot_vision.run_view import main
    t = tmp_path / "t"
    t.write_text("x" * 20)
    os.chmod(t, 0o600)
    assert main(["--bind", "0.0.0.0", "--live", "--token-file", str(t), "--roles", "side"]) == 2


def test_guardview_summarize_and_local_file(tmp_path):
    h = {"ts": time.time(), "roles": {"side": {"state": "OK", "shift_px": 2.345, "luma": 90.0}, "bad": {"x": 1}}}
    s = summarize(h)
    assert s == {"side": {"state": "OK", "shift_px": 2.3, "stale": False}}          # only state + shift_px survive
    assert summarize({"ts": time.time() - 1000, "roles": h["roles"]})["side"]["stale"] is True
    assert summarize({"roles": h["roles"]})["side"]["stale"] is True
    p = tmp_path / "g.json"
    p.write_text(json.dumps(h))
    assert GuardHealth(str(p))()["side"]["state"] == "OK"
    assert GuardHealth(str(tmp_path / "none.json"))() == {}
    p.write_text("not json")
    assert GuardHealth(str(p))() == {}


def test_guardview_pulls_pi_health_over_relay(sd, tmp_path):
    hp = tmp_path / "h.json"
    hp.write_text(json.dumps({"ts": time.time(), "roles": {"head-diag": {"state": "LOST", "shift_px": None}}}))
    feeds, srv = make_relay(sd, health=str(hp))
    g = GuardHealth(None, ("127.0.0.1", srv.port, TOK), poll_s=0.2)
    try:
        assert wait(lambda: g().get("head-diag", {}).get("state") == "LOST")
    finally:
        g.close()
        srv.close()


# ---- passthrough source and the analysis-off pipeline -------------------------------------------------------------------
needs_ffmpeg = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="no ffmpeg")


@needs_ffmpeg
def test_passthrough_source_real_ffmpeg_pipe_only(tmp_path):
    cwd = os.getcwd()
    os.chdir(tmp_path)
    try:
        src = PassthroughSource("x", fps=10, ffmpeg=shutil.which("ffmpeg"),
                                input_args=["-re", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=30"],
                                codec_args=["-c:v", "mjpeg", "-q:v", "6"])
        try:
            fs = [src.read() for _ in range(4)]
        finally:
            src.close()
        assert all(f is not None and f.rgb is None and f.jpeg[:2] == b"\xff\xd8" and f.jpeg[-2:] == b"\xff\xd9" for f in fs)
        assert [f.seq for f in fs] == [1, 2, 3, 4]
        assert fs[3].ts - fs[0].ts >= 0.25                                  # thinned: 30 fps in, ~10 fps out
        assert media_files(tmp_path) == []
    finally:
        os.chdir(cwd)


@needs_ffmpeg
def test_mjpeg2jpeg_bitstream_filter_accepts_frames():
    ff = shutil.which("ffmpeg")
    gen = subprocess.run([ff, "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=5", "-t", "1", "-c:v", "mjpeg",
                          "-f", "mjpeg", "pipe:1"], capture_output=True, timeout=30).stdout
    out = subprocess.run([ff, "-loglevel", "error", "-f", "mjpeg", "-i", "pipe:0", "-c:v", "copy", "-bsf:v", "mjpeg2jpeg", "-f", "mjpeg", "pipe:1"],
                         input=gen, capture_output=True, timeout=30).stdout
    n_in, n_out = [], []
    jpeg_scan(gen, n_in.append)
    jpeg_scan(out, n_out.append)
    assert len(n_in) == len(n_out) == 5 and all(j.startswith(b"\xff\xd8") for j in n_out)


def test_pipeline_analysis_off_publishes_but_analyses_and_writes_nothing(sd, tmp_path):
    src = FakeSource("moving", n=None, fps=50, realtime=True)
    o = CameraOwner("head-down", lambda: "fake0", lambda d: src, retry_s=0.01, warmup_s=0.1)
    sock = os.path.join(sd, "head-down.sock")
    p = CamPipeline("head-down", tmp_path / "home", o, sock_path=sock, health_interval=60, use_cv2=False, analysis=False)
    assert [t.name for t in p._threads] == ["ot-viewer-feed"] and o.fanout.count() == 1       # no analysis subscriber at all
    cl = JpegClient(sock)
    with WriteSpy() as spy:
        p.start()
        ok = wait(lambda: cl.jpeg == TINY_JPEG)
        time.sleep(0.4)
        p.health.write_once()
        p.stop()
    cl.close()
    assert ok
    assert not (tmp_path / "home" / "events").exists()                  # analysis off: no events
    h = json.loads((tmp_path / "home/health/head-down/health.json").read_text())
    assert h["state"] in ("streaming", "lost") and h["fps_out"] > 0
    assert media_files(tmp_path) == []
    assert all(str(tmp_path / "home" / "health") in w for w in spy.paths)      # the only writes: health.json(.tmp)


# ---- no-disk: the whole relay path writes nothing, and a leaking mutant is caught ---------------------------------------------
def run_relay_path(sd, leak=None):
    feeds, srv = make_relay(sd)
    out = os.path.join(sd, "o")
    os.makedirs(out, exist_ok=True)
    p = R.RelayPuller("127.0.0.1", srv.port, TOK, "head-down", os.path.join(out, "head-down.sock"), fps=50, stale_s=2).start()
    cl = JpegClient(os.path.join(out, "head-down.sock"))
    sub_stop = threading.Event()
    if leak:
        def sink():
            last = 0
            while not sub_stop.is_set():
                s, j = p.latest()
                if j and s != last:
                    last = s
                    leak(s, j)
                time.sleep(0.01)
        threading.Thread(target=sink, daemon=True).start()
    try:
        for i in range(30):
            feeds["head-down"].set(TINY_JPEG + bytes([i]))
            time.sleep(0.02)
        assert wait(lambda: cl.jpeg is not None)
        time.sleep(0.3)
    finally:
        sub_stop.set()
        cl.close()
        p.close()
        srv.close()


def test_relay_path_writes_no_file(sd):
    with WriteSpy() as spy:
        run_relay_path(sd)
    assert spy.paths == [] and media_files(sd) == []


def test_mutant_relay_leak_jpeg_is_caught(sd):
    leak_dir = Path(sd) / "leak"
    leak_dir.mkdir()
    with WriteSpy() as spy:
        run_relay_path(sd, leak=lambda s, j: (leak_dir / f"{s}.dat").write_bytes(j))
    assert spy.paths != [] and (media_files(sd) != [] or any(leak_dir.iterdir()))


def test_mutant_jpeg_extension_leak_caught_by_media_scan(sd):
    leak_dir = Path(sd) / "leak"
    leak_dir.mkdir()
    run_relay_path(sd, leak=lambda s, j: (leak_dir / f"{s}.jpg").write_bytes(j))
    assert media_files(sd) != []


# ---- fix2: /snap polling instead of MJPEG <img> -------------------------------------------------------------------------------
def test_snap_endpoint_auth_no_store_and_frame(tmp_path):
    srv = live_server(tmp_path, {"side": FakeSrc(age=0.2)})
    try:
        assert get(srv, "/snap/side.jpg", {})[0].status == 401
        bad = {"Authorization": "Basic " + base64.b64encode(b"ot:wrong").decode()}
        assert get(srv, "/snap/side.jpg", bad)[0].status == 401
        r, body = get(srv, "/snap/side.jpg")
        assert r.status == 200 and body == TINY_JPEG and r.getheader("Content-Type") == "image/jpeg"
        assert r.getheader("Cache-Control") == "no-store" and r.getheader("Content-Length") == str(len(TINY_JPEG))
        assert get(srv, "/snap/head-down.jpg")[0].status == 404 and get(srv, "/snap/../x.jpg")[0].status == 404
        assert get(srv, "/snap/side.jpg?123")[1] == TINY_JPEG          # cache-busting query is ignored
    finally:
        srv.shutdown()


def test_snap_no_signal_when_none_or_stale(tmp_path):
    from ot_vision.nosignal import NO_SIGNAL_JPEG
    srv = live_server(tmp_path, {"side": FakeSrc(jpeg=None, age=0.1), "head-down": FakeSrc(age=60.0), "head-diag": FakeSrc(age=0.1)})
    try:
        assert get(srv, "/snap/side.jpg")[1] == NO_SIGNAL_JPEG
        assert get(srv, "/snap/head-down.jpg")[1] == NO_SIGNAL_JPEG     # an old frame is never served as live
        assert get(srv, "/snap/head-diag.jpg")[1] == TINY_JPEG
    finally:
        srv.shutdown()


def test_page_polls_snapshots_and_shows_client_age(tmp_path):
    srv = live_server(tmp_path, {"side": FakeSrc(), "head-down": FakeSrc(), "head-diag": FakeSrc()})
    try:
        body = get(srv, "/")[1].decode()
        assert "fetch('snap/'+r+'.jpg" in body and "nextDelay" in body and "pickFps" in body and "?fps" not in body
        assert "URL.createObjectURL" in body and "revokeObjectURL" in body and "AbortController" in body
        assert body.count('id="age-') == 3 and "updated '+a.toFixed(1)+' s ago" in body
        assert ".mjpg" not in body                                    # the stream route stays for other clients, not this page
        r, _ = get(srv, "/stream/side.mjpg", {})
        assert r.status == 401
    finally:
        srv.shutdown()


NODE = shutil.which("node")


@pytest.mark.skipif(not NODE, reason="no node")
def test_pacing_logic_under_node():
    from ot_vision.viewer import PACING_JS
    js = PACING_JS + """
const a=[nextDelay(5,50,0),nextDelay(5,300,0),nextDelay(10,0,0),nextDelay(5,50,1),nextDelay(5,50,2),nextDelay(5,50,3),nextDelay(5,0,30),
pickFps('3'),pickFps(null),pickFps('0'),pickFps('11'),pickFps('abc'),pickFps('10'),pickFps('1'),ageClass(0.3),ageClass(3.5),ageClass(null)];
console.log(JSON.stringify(a))"""
    out = subprocess.run([NODE, "-e", js], capture_output=True, text=True, timeout=20)
    assert out.returncode == 0, out.stderr
    assert json.loads(out.stdout) == [150, 0, 100, 500, 1000, 2000, 15000, 3, 5, 5, 5, 5, 10, 1, "ok", "bad", "bad"]


@pytest.mark.skipif(not NODE, reason="no node")
def test_page_script_is_valid_javascript(tmp_path):
    import re
    srv = live_server(tmp_path, {"side": FakeSrc(), "head-down": FakeSrc(), "head-diag": FakeSrc()})
    try:
        js = re.search(r"<script>(.*)</script>", get(srv, "/")[1].decode(), re.S).group(1)
    finally:
        srv.shutdown()
    f = tmp_path / "page.js"
    f.write_text(js)
    r = subprocess.run([NODE, "--check", str(f)], capture_output=True, text=True, timeout=20)
    assert r.returncode == 0, r.stderr
