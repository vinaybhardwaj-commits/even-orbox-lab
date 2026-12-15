import base64
import http.client
import os
import threading
import time
import socket

import pytest

from ot_vision import viewer
from ot_vision.fakecam import TINY_JPEG
from ot_vision.jpegsock import JpegClient, JpegServer
from ot_vision.viewer import BindRefused, ViewerServer, authorized, check_bind, load_credentials
from guards import viewer_denies_without_login, media_files

AUTH = {"Authorization": "Basic " + base64.b64encode(b"ot:s3cret-token").decode()}


class Src:
    def __init__(self):
        self.n = 0

    def latest(self):
        self.n += 1
        return self.n, TINY_JPEG


@pytest.fixture
def server(tmp_path):
    srv = ViewerServer("127.0.0.1", 0, "ot", "s3cret-token", {"a": Src()}, tmp_path, allow_loopback=True)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    yield srv
    srv.shutdown()


def get(srv, path, hdr=None):
    c = http.client.HTTPConnection("127.0.0.1", srv.server_address[1], timeout=5)
    c.request("GET", path, headers=hdr or {})
    r = c.getresponse()
    return r, r.read()


def test_bind_refuses_wildcards_and_non_tailscale():
    for h in ("0.0.0.0", "::", "192.168.1.5", "127.0.0.1", "10.0.0.2", "localhost"):
        with pytest.raises(BindRefused):
            check_bind(h)
    assert check_bind("100.125.97.127") == "100.125.97.127"
    with pytest.raises(BindRefused):
        check_bind("fd7a:115c:a1e0::1")                            # F6: v6 refused (server is AF_INET only)
    with pytest.raises(BindRefused):
        ViewerServer("0.0.0.0", 0, "ot", "t", {}, ".", allow_loopback=True)    # loopback allowance never opens the wildcard


def test_run_view_refuses_wildcard(tmp_path, capsys):
    from ot_vision.run_view import main
    tok = tmp_path / "t"
    tok.write_text("x")
    os.chmod(tok, 0o600)
    assert main(["--bind", "0.0.0.0", "--token-file", str(tok)]) == 2


def test_unauthenticated_gets_401(server):
    assert viewer_denies_without_login("127.0.0.1", server.server_address[1])
    r, _ = get(server, "/")
    assert r.status == 401 and "Basic" in r.getheader("WWW-Authenticate")


def test_authenticated_page_status_and_headers(server):
    r, body = get(server, "/", AUTH)
    assert r.status == 200 and r.getheader("Cache-Control") == "no-store"
    assert body.count(b"awaiting relay") == 2 and b"stream/a.mjpg" not in body and b"snap/" in body
    r, body = get(server, "/status.json", AUTH)
    assert r.status == 200 and r.getheader("Cache-Control") == "no-store" and b"cams" in body
    r, _ = get(server, "/stream/b.mjpg", AUTH)
    assert r.status == 404


def test_mjpeg_stream_multipart(server):
    c = http.client.HTTPConnection("127.0.0.1", server.server_address[1], timeout=5)
    c.request("GET", "/stream/a.mjpg", headers=AUTH)
    r = c.getresponse()
    assert r.status == 200 and "multipart/x-mixed-replace" in r.getheader("Content-Type")
    assert r.getheader("Cache-Control") == "no-store"
    t0 = time.time()
    data = r.read(len(TINY_JPEG) * 3 + 300)
    c.close()
    assert data.count(b"--otframe") >= 2 and b"image/jpeg" in data
    assert time.time() - t0 < 2.5       # ~5 fps: two frames well under 2.5 s


def test_credentials_file_rules(tmp_path):
    p = tmp_path / "tok"
    p.write_text("ot:abcdefghijklmnop\n")
    os.chmod(p, 0o600)
    with pytest.raises(PermissionError):
        load_credentials(str(p))                                   # not root-owned (we are not root)
    assert load_credentials(str(p), require_root=False) == ("ot", "abcdefghijklmnop")
    p.write_text("justatoken-0123456789")
    assert load_credentials(str(p), require_root=False) == ("ot", "justatoken-0123456789")
    os.chmod(p, 0o644)
    with pytest.raises(PermissionError):
        load_credentials(str(p), require_root=True)


def test_authorized_is_strict():
    good = AUTH["Authorization"]
    assert authorized(good, "ot", "s3cret-token")
    for bad in (None, "", "Bearer s3cret-token", "Basic !!!", "Basic " + base64.b64encode(b"ot:s3cret-tokeX").decode()):
        assert not authorized(bad, "ot", "s3cret-token")


def test_mutant_viewer_without_auth_is_caught(tmp_path, monkeypatch):
    monkeypatch.setattr(viewer.Handler, "authed", lambda self: True)
    srv = ViewerServer("127.0.0.1", 0, "ot", "s3cret-token", {"a": Src()}, tmp_path, allow_loopback=True)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        assert not viewer_denies_without_login("127.0.0.1", srv.server_address[1])
    finally:
        srv.shutdown()


def test_mutant_weak_compare_is_caught(tmp_path, monkeypatch):
    monkeypatch.setattr(viewer, "authorized", lambda h, u, t: bool(h))      # "any header" login
    srv = ViewerServer("127.0.0.1", 0, "ot", "s3cret-token", {"a": Src()}, tmp_path, allow_loopback=True)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        assert not viewer_denies_without_login("127.0.0.1", srv.server_address[1])
    finally:
        srv.shutdown()


def test_jpegsock_roundtrip_latest_wins(tmp_path):
    cur = {"seq": 0}
    path = str(tmp_path / "a.sock")
    srv = JpegServer(path, lambda: (cur["seq"], TINY_JPEG + bytes([cur["seq"] % 256])) if cur["seq"] else (0, None), fps=50)
    cli = JpegClient(path)
    try:
        for i in range(1, 6):
            cur["seq"] = i
            time.sleep(0.05)
        t = time.time()
        while time.time() - t < 3 and cli.latest()[0] < 1:
            time.sleep(0.02)
        assert cli.connected and cli.latest()[1].startswith(b"\xff\xd8")
    finally:
        cli.close()
        srv.close()
    assert media_files(tmp_path) == []      # a socket is not a file with frame content
