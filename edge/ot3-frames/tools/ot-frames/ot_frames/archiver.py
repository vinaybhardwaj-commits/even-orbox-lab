"""Edge side: 1 JPEG per camera every N s from the ot-vision unix socket (never the camera device) into
<root>/<role>/<IST date>/<UTC ts>.jpg plus <root>/<role>/<IST date>/index.jsonl (ts, role, luma, bytes[, label])."""
from __future__ import annotations

import argparse
import glob
import hashlib
import datetime as dt
import json
import logging
import os
import signal
import socket
import struct
import threading
import time

IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
SOCK_DIR = "/run/ot-vision"


def read_one(path, timeout=5.0):
    """Connect to an ot-vision socket and return the first JPEG message (u32 length + JPEG); None for no signal / error."""
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        s.settimeout(timeout)
        s.connect(path)
        buf = b""
        while len(buf) < 4:
            c = s.recv(4 - len(buf))
            if not c:
                return None
            buf += c
        (n,) = struct.unpack(">I", buf)
        if n == 0 or n > 8_000_000:
            return None
        out = b""
        while len(out) < n:
            c = s.recv(n - len(out))
            if not c:
                return None
            out += c
        return out
    except OSError:
        return None
    finally:
        s.close()


def reencode(jpeg, w=640, h=360, quality=80):
    """-> (jpeg bytes at w x h, mean luma 0..255) or None if undecodable."""
    import cv2
    import numpy as np
    fr = cv2.imdecode(np.frombuffer(jpeg, dtype=np.uint8), cv2.IMREAD_COLOR)
    if fr is None:
        return None
    if fr.shape[1] != w or fr.shape[0] != h:
        fr = cv2.resize(fr, (w, h), interpolation=cv2.INTER_AREA)
    luma = float(cv2.cvtColor(fr, cv2.COLOR_BGR2GRAY).mean())
    ok, enc = cv2.imencode(".jpg", fr, [cv2.IMWRITE_JPEG_QUALITY, quality])
    return (enc.tobytes(), round(luma, 1)) if ok else None


def save_frame(root, role, jpeg, now=None, label=None, **enc):
    """Store one frame; returns the path or None. Atomic (tmp + rename) so a pull never sees half a file."""
    r = reencode(jpeg, **enc)
    if r is None:
        return None
    data, luma = r
    now = now or dt.datetime.now(dt.timezone.utc)
    d = os.path.join(root, role, now.astimezone(IST).strftime("%Y-%m-%d"))
    os.makedirs(d, exist_ok=True)
    name = now.strftime("%Y%m%dT%H%M%S") + "Z.jpg"
    p = os.path.join(d, name)
    if os.path.exists(p):
        return p
    with open(p + ".tmp", "wb") as f:
        f.write(data)
    os.replace(p + ".tmp", p)
    row = {"ts": now.strftime("%Y-%m-%dT%H:%M:%SZ"), "role": role, "luma": luma, "bytes": len(data)}
    if label:
        row["label"] = label
    with open(os.path.join(d, "index.jsonl"), "a") as f:
        f.write(json.dumps(row) + "\n")
    return p


STALE_S = 30.0


class Freshness:
    """A frame byte-identical to the previous one for > STALE_S is a stalled stream, not a new picture: skip it."""

    def __init__(self, stale_s=STALE_S, clock=time.monotonic):
        self.stale_s, self.clock, self.h, self.since = stale_s, clock, None, 0.0

    def fresh(self, jpeg):
        h, now = hashlib.sha1(jpeg).digest(), self.clock()
        if h != self.h:
            self.h, self.since = h, now
            return True
        return now - self.since <= self.stale_s


def clean_tmp(root, max_age_s=3600, now=None):
    """Remove *.jpg.tmp leftovers (a failed write) older than max_age_s. Returns the number removed."""
    now = now or time.time()
    n = 0
    for p in glob.glob(os.path.join(root, "*", "????-??-??", "*.jpg.tmp")):
        try:
            if now - os.path.getmtime(p) > max_age_s:
                os.unlink(p)
                n += 1
        except OSError:
            pass
    return n


def run(cfg, stop):
    interval = float(cfg.get("interval_s", 5))
    root = cfg.get("root", "/var/lib/ot-frames")
    sock_dir = cfg.get("sock_dir", SOCK_DIR)
    cams = cfg["cameras"]  # [{"role": "side", "label": optional}]

    def loop(cam):
        role = cam["role"]
        nxt = time.monotonic()
        fr, last_clean = Freshness(), 0.0
        while not stop.is_set():
            if time.monotonic() - last_clean > 3600:
                clean_tmp(root)
                last_clean = time.monotonic()
            j = read_one(cam.get("sock") or f"{sock_dir}/{role}.sock")
            if j and not fr.fresh(j):
                logging.warning("%s: stale (identical frame for > %.0f s), not saved", role, STALE_S)
            elif j:
                try:
                    save_frame(root, role, j, label=cam.get("label"), quality=cfg.get("quality", 80))
                except OSError as e:
                    logging.error("%s: write failed: %s", role, e)
            nxt += interval
            stop.wait(max(0.0, nxt - time.monotonic()))
            if nxt < time.monotonic() - interval:
                nxt = time.monotonic()
    ts = [threading.Thread(target=loop, args=(c,), daemon=True) for c in cams]
    for t in ts:
        t.start()
    for t in ts:
        while t.is_alive() and not stop.is_set():
            t.join(0.5)


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    a = ap.parse_args(argv)
    cfg = json.load(open(a.config))
    os.umask(0o002)  # group-writable tree: the t4 ssh user (same group) moves cleared files
    stop = threading.Event()
    for sg in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sg, lambda *_: stop.set())
    logging.basicConfig(level=logging.INFO)
    run(cfg, stop)


if __name__ == "__main__":
    main()
