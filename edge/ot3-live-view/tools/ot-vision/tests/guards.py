"""Guard helpers the tests apply to a real run AND to deliberately broken ("mutant") runs, which they must flag."""
import base64
import http.client
from pathlib import Path

MEDIA_EXT = {".jpg", ".jpeg", ".png", ".bmp", ".gif", ".webp", ".mp4", ".mkv", ".avi", ".mjpg", ".mjpeg", ".raw", ".rgb", ".yuv", ".ppm", ".pgm", ".h264", ".webm", ".ts"}


def media_files(*roots) -> list:
    """Files that are frames/video by extension OR by magic bytes (JPEG FFD8FF, PNG, or a raw-frame-sized blob)."""
    bad = []
    for root in roots:
        for p in Path(root).rglob("*"):
            if not p.is_file():
                continue
            if p.suffix.lower() in MEDIA_EXT:
                bad.append(p)
                continue
            with open(p, "rb") as f:
                head = f.read(8)
            if head[:3] == b"\xff\xd8\xff" or head[:4] == b"\x89PNG" or p.stat().st_size > 200_000:
                bad.append(p)
    return bad


def viewer_denies_without_login(host: str, port: int) -> bool:
    """True iff every route answers 401 with no credentials and with a wrong password."""
    for path in ("/", "/status.json", "/stream/a.mjpg", "/snap/a.jpg"):
        for hdr in ({}, {"Authorization": "Basic " + base64.b64encode(b"ot:wrong").decode()}):
            c = http.client.HTTPConnection(host, port, timeout=5)
            c.request("GET", path, headers=hdr)
            r = c.getresponse()
            r.read()
            c.close()
            if r.status != 401:
                return False
    return True


_SPIES = []
_HOOKED = []


def _audit(event, args):
    if event == "open" and _SPIES:
        import os
        path, mode, flags = args
        if flags is not None and flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND):
            for spy in _SPIES:
                spy.paths.append(str(path))


class WriteSpy:
    """Context manager: records every path opened for writing (any module, any thread) while active. Uses the interpreter's
    audit hook, so pathlib / io / os.open / open() are all seen. Sockets are not files and are not recorded."""

    def __init__(self):
        self.paths = []

    def __enter__(self):
        import sys
        if not _HOOKED:
            sys.addaudithook(_audit)
            _HOOKED.append(1)
        _SPIES.append(self)
        return self

    def __exit__(self, *a):
        _SPIES.remove(self)
