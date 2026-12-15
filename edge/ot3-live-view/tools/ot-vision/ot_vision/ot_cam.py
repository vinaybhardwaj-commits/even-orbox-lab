"""ot_cam: single owner of one camera, identified by USB port path (never /dev/videoN).

Opens MJPEG via ffmpeg (v4l2), discards the C270's under-exposed warm-up, fans frames out in memory, reopens on loss and
re-resolves the port each time (the video node number may change; the port does not). No frame is ever written to disk.
"""
from __future__ import annotations

import fcntl
import logging
import os
import re
import subprocess
import threading
import time
from pathlib import Path
from typing import Callable, Optional, Protocol

from .frames import FanOut, Frame

log = logging.getLogger("ot_cam")

WARMUP_S = 1.5
ANALYSIS_W, ANALYSIS_H = 640, 360
PORT_RE = re.compile(r"^\d+-\d+(\.\d+)*$")
MAX_JPEG = 2_000_000             # F12: a JPEG larger than this is garbage (a 640x360 q6 frame is ~30 KB)
WATCHDOG_S = 5.0                 # F8: no frame for this long = lost
EXIT_PORT_LOCKED = 6             # F10: another ot-cam owns this USB port (same code room-recorder uses for "tape locked")
WANTED_CONTROLS = {"exposure_dynamic_framerate": 0}   # F3: the C270 halves fps in dim light with this at 1


class PortBusy(RuntimeError):
    pass


class PortLock:
    """F10: exclusive flock per USB port, held for the life of the process (across resolve, open and re-pin)."""

    def __init__(self, port: str, lock_dir: str = "/run/ot-vision"):
        if not PORT_RE.match(port):
            raise ValueError(f"bad USB port path: {port!r}")
        self.path = os.path.join(lock_dir, f"port-{port}.lock")
        self._fd = os.open(self.path, os.O_CREAT | os.O_RDWR, 0o640)
        try:
            fcntl.flock(self._fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            os.close(self._fd)
            self._fd = -1
            raise PortBusy(f"USB port {port} is owned by another ot-cam")

    def release(self) -> None:
        if self._fd >= 0:
            os.close(self._fd)
            self._fd = -1


def v4l2_set_controls(device: str, wanted: Optional[dict] = None, run=subprocess.run, binary: str = "/usr/bin/v4l2-ctl") -> dict:
    """F3: set each wanted V4L2 control, read it back. Returns {"ok": bool, "values": {name: int|None}, "error": str?}."""
    wanted = WANTED_CONTROLS if wanted is None else wanted
    out: dict = {"ok": True, "values": {}}
    for name, want in wanted.items():
        try:
            run([binary, "-d", device, "-c", f"{name}={want}"], check=True, capture_output=True, timeout=5)
            r = run([binary, "-d", device, "-C", name], check=True, capture_output=True, text=True, timeout=5)
            m = re.search(rf"{re.escape(name)}\s*[:=]\s*(-?\d+)", r.stdout)
            got = int(m.group(1)) if m else None
        except Exception as e:
            got = None
            out["error"] = type(e).__name__
        out["values"][name] = got
        if got != want:
            out["ok"] = False
    return out


def jpeg_scan(buf: bytes, emit: Callable[[bytes], None], max_jpeg: int = MAX_JPEG) -> bytes:
    """Pull complete JPEGs (FFD8..FFD9) out of buf, return the unconsumed rest. F12: a start marker with no end marker
    within max_jpeg bytes is dropped and the scan resyncs on the next start marker."""
    while True:
        s = buf.find(b"\xff\xd8")
        if s < 0:
            return buf[-1:]
        e = buf.find(b"\xff\xd9", s + 2)
        if e < 0:
            if len(buf) - s > max_jpeg:
                buf = buf[s + 2:]
                continue
            return buf[s:]
        emit(buf[s:e + 2])
        buf = buf[e + 2:]


def resolve_port(port: str, sys_root: str = "/sys") -> Optional[str]:
    """USB port path (e.g. '3-7') -> /dev/videoN of its capture node (lowest index), or None if absent.

    Reads /sys/bus/usb/devices/<port>:*/video4linux/video*; never relies on a fixed videoN.
    """
    if not PORT_RE.match(port):
        raise ValueError(f"bad USB port path: {port!r}")
    base = Path(sys_root) / "bus/usb/devices"
    nodes = []
    for v4l in base.glob(f"{port}:*/video4linux/video*"):
        m = re.fullmatch(r"video(\d+)", v4l.name)
        if not m:
            continue
        idx_file = v4l / "index"
        try:
            idx = int(idx_file.read_text().strip())
        except (OSError, ValueError):
            idx = 0
        nodes.append((idx, int(m.group(1))))
    if not nodes:
        return None
    nodes.sort()
    return f"/dev/video{nodes[0][1]}"


class Source(Protocol):
    def read(self) -> Optional[Frame]: ...   # None = device lost / EOF
    def close(self) -> None: ...


class FfmpegSource:
    """ffmpeg reads the camera as MJPEG and emits (1) raw rgb24 640x360 on stdout for analysis and (2) MJPEG 640x360 on a
    pipe for the viewer. Both are pipes: no file is created. The latest JPEG is attached to each analysis frame."""

    def __init__(self, device: str, size: str = "1280x720", fps: int = 5, view_fps: int = 5, ffmpeg: str = "/usr/bin/ffmpeg"):
        r, w = os.pipe()
        cmd = [ffmpeg, "-hide_banner", "-loglevel", "error", "-f", "v4l2", "-input_format", "mjpeg",
               "-video_size", size, "-framerate", str(fps), "-i", device,
               "-vf", f"fps={fps},scale={ANALYSIS_W}:{ANALYSIS_H}", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
               "-vf", f"fps={view_fps},scale={ANALYSIS_W}:{ANALYSIS_H}", "-f", "image2pipe", "-c:v", "mjpeg", "-q:v", "6", f"pipe:{w}"]
        self._proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, pass_fds=(w,))
        os.close(w)
        self._jr = os.fdopen(r, "rb")
        self._jpeg: Optional[bytes] = None
        self._jseq = 0
        self._seq = 0
        self._fsize = ANALYSIS_W * ANALYSIS_H * 3
        threading.Thread(target=self._jpeg_loop, daemon=True, name="ot-cam-jpeg").start()

    def _on_jpeg(self, j: bytes) -> None:
        self._jpeg = j
        self._jseq += 1

    def _jpeg_loop(self) -> None:
        buf = b""
        try:
            while True:
                chunk = self._jr.read1(65536)
                if not chunk:
                    return
                buf = jpeg_scan(buf + chunk, self._on_jpeg)
        except (OSError, ValueError):
            return

    def read(self) -> Optional[Frame]:
        import numpy as np
        data = self._proc.stdout.read(self._fsize)
        if data is None or len(data) < self._fsize:
            return None
        self._seq += 1
        rgb = np.frombuffer(data, dtype=np.uint8).reshape(ANALYSIS_H, ANALYSIS_W, 3)
        return Frame(self._seq, time.monotonic(), rgb, self._jpeg, self._jseq)

    def close(self) -> None:
        try:
            self._proc.kill()
            self._proc.wait(timeout=3)
        except Exception:
            pass
        for f in (self._proc.stdout, self._jr):
            try:
                f.close()
            except Exception:
                pass


class PassthroughSource:
    """Analysis OFF (the Pi): ffmpeg copies the camera's native MJPEG frames to a pipe, no decode, no scale, no re-encode.
    `-bsf:v mjpeg2jpeg` makes every frame a complete JFIF (adds the Huffman tables some UVC cameras omit). Frames are
    thinned to `fps` here (latest-frame-wins downstream). Both ends are pipes: no file is created. rgb is None."""

    def __init__(self, device: str, size: str = "640x360", fps: int = 5, ffmpeg: str = "/usr/bin/ffmpeg",
                 input_args=None, codec_args=None):
        inp = input_args or ["-f", "v4l2", "-input_format", "mjpeg", "-video_size", size, "-framerate", str(fps), "-i", device]
        codec = codec_args or ["-c:v", "copy", "-bsf:v", "mjpeg2jpeg"]
        cmd = [ffmpeg, "-hide_banner", "-loglevel", "error", *inp, *codec, "-f", "mjpeg", "pipe:1"]
        self._proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self._q: list = []
        self._buf = b""
        self._seq = 0
        self._dt = 0.9 / fps
        self._t_last = -1e9

    def read(self) -> Optional[Frame]:
        while True:
            while self._q:
                j = self._q.pop(0)
                now = time.monotonic()
                if now - self._t_last < self._dt:
                    continue                      # thin to ~fps; the newest frame always wins
                self._t_last = now
                self._seq += 1
                return Frame(self._seq, now, None, j, self._seq)
            chunk = self._proc.stdout.read1(65536)
            if not chunk:
                return None
            self._buf = jpeg_scan(self._buf + chunk, self._q.append)

    def close(self) -> None:
        try:
            self._proc.kill()
            self._proc.wait(timeout=3)
        except Exception:
            pass
        try:
            self._proc.stdout.close()
        except Exception:
            pass


class CameraOwner:
    def __init__(self, name: str, resolver: Callable[[], Optional[str]], source_factory: Callable[[str], Source],
                 fanout: Optional[FanOut] = None, warmup_s: float = WARMUP_S, retry_s: float = 2.0,
                 clock: Callable[[], float] = time.monotonic, max_retry_s: Optional[float] = None,
                 watchdog_s: float = WATCHDOG_S, controls: Optional[Callable[[str], dict]] = None):
        self.name = name
        self.fanout = fanout or FanOut()
        self._resolver = resolver
        self._factory = source_factory
        self._warmup = warmup_s
        self._retry = retry_s
        self._max_retry = max_retry_s if max_retry_s is not None else retry_s * 15     # 2 s -> 30 s
        self._watchdog_s = watchdog_s
        self._controls = controls
        self._clock = clock
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self.opens = 0
        self.frames_in = 0
        self.warmup_dropped = 0
        self.published = 0
        self.watchdog_trips = 0
        self.state = "init"
        self.last_device: Optional[str] = None
        self.controls_state: Optional[dict] = None     # F3: read-back values of the camera controls, for health.json
        self.on_open: Optional[Callable[[], None]] = None
        self.on_lost: Optional[Callable[[], None]] = None

    def start(self) -> None:
        self._thread = threading.Thread(target=self._run, daemon=True, name=f"ot-cam-{self.name}")
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=5)

    def _set_state(self, st: str) -> None:
        """F11: log on a state change only (a retry loop in one state is silent)."""
        if st != self.state:
            (log.info if st in ("streaming", "warmup") else log.warning)("camera %s: %s -> %s", self.name, self.state, st)
            self.state = st

    def _apply_controls(self, dev: str) -> None:
        if self._controls is None:
            return
        try:
            res = self._controls(dev)
        except Exception as e:
            res = {"ok": False, "values": {}, "error": type(e).__name__}
        if not res.get("ok") and (self.controls_state is None or self.controls_state.get("ok", True)):
            log.warning("camera %s: controls not applied: %s", self.name, res)
        self.controls_state = res

    def _watch(self, src: Source, done: threading.Event, last: list) -> None:
        """F8: no frame for watchdog_s -> the camera is lost; closing the source (kills ffmpeg) unblocks the reader."""
        while not done.wait(min(0.5, self._watchdog_s / 4)):
            if self._clock() - last[0] > self._watchdog_s:
                self.watchdog_trips += 1
                self._set_state("lost")
                try:
                    src.close()
                except Exception:
                    pass
                return

    def _run(self) -> None:
        delay = self._retry
        while not self._stop.is_set():
            try:
                dev = self._resolver()
            except Exception as e:
                log.debug("resolve failed: %s", e)
                dev = None
            if dev is None:
                self._set_state("absent")
                self._stop.wait(delay)
                delay = min(delay * 2, self._max_retry)
                continue
            self._apply_controls(dev)
            try:
                src = self._factory(dev)
            except Exception as e:
                log.debug("open failed on %s: %s", dev, e)
                self._set_state("open_failed")
                self._stop.wait(delay)
                delay = min(delay * 2, self._max_retry)
                continue
            if dev != self.last_device:
                log.info("camera %s on %s", self.name, dev)
            self.last_device = dev
            self.opens += 1
            self._set_state("warmup")
            if self.on_open:
                self.on_open()
            t_first = None
            last = [self._clock()]
            done = threading.Event()
            threading.Thread(target=self._watch, args=(src, done, last), daemon=True, name="ot-cam-watchdog").start()
            try:
                while not self._stop.is_set():
                    f = src.read()
                    if f is None:
                        break
                    last[0] = self._clock()
                    self.frames_in += 1
                    if t_first is None:
                        t_first = f.ts
                    if f.ts - t_first < self._warmup:
                        self.warmup_dropped += 1
                        continue
                    self._set_state("streaming")
                    delay = self._retry          # F11: reset on the first streamed frame
                    self.published += 1
                    self.fanout.publish(f)
            except Exception as e:
                log.debug("read error: %s", e)
            finally:
                done.set()
                src.close()
            if not self._stop.is_set():
                self._set_state("lost")
                if self.on_lost:
                    self.on_lost()
                self._stop.wait(delay)
                delay = min(delay * 2, self._max_retry)
