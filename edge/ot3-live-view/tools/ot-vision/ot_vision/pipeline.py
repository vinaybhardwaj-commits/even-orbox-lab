"""CamPipeline: one camera owner + L1/L2/L3 analysis worker + viewer hand-off + health. Frames never leave memory."""
from __future__ import annotations

import threading
import time
from pathlib import Path
from typing import Callable, Optional

from .analysis import LightAnalyzer, MotionAnalyzer
from .config import DEFAULT_ZONES
from .events import EventSink
from .health import HealthWriter
from .jpegsock import JpegServer
from .ot_cam import CameraOwner
from .people import Detector, PeopleAnalyzer, UnavailableDetector


class CamPipeline:
    def __init__(self, cam: str, root: Path, owner: CameraOwner, zones: Optional[dict] = None,
                 detector: Optional[Detector] = None, sock_path: Optional[str] = None,
                 health_interval: float = 30.0, now=None, use_cv2: bool = True, analysis: bool = True):
        zones = zones or dict(DEFAULT_ZONES)
        self.cam, self.owner = cam, owner
        self.sink = EventSink(root, cam, now=now)
        self.detector = detector or UnavailableDetector("not configured")
        self.light = LightAnalyzer(zones)
        self.motion = MotionAnalyzer(zones, use_cv2=use_cv2)
        self.people = PeopleAnalyzer(zones, self.detector)
        self.health = HealthWriter(root, cam, self.snapshot, health_interval)
        self.analysis = analysis      # False (the Pi): viewer hand-off + health only, no L1/L2/L3, no events
        self._an = owner.fanout.subscribe("analysis") if analysis else None
        self._vw = owner.fanout.subscribe("viewer")
        self._latest_jpeg: tuple = (0, None)
        self._pub = 0
        self._stop = threading.Event()
        self._t0 = time.monotonic()
        self._out = 0
        self.sock = JpegServer(sock_path, lambda: self._latest_jpeg) if sock_path else None
        owner.on_open = self._on_open
        owner.on_lost = self._clear_latest
        self._threads = [threading.Thread(target=self._viewer_loop, daemon=True, name="ot-viewer-feed")]
        if analysis:
            self._threads.insert(0, threading.Thread(target=self._analysis_loop, daemon=True, name="ot-analysis"))

    def _on_open(self) -> None:
        self.motion.reset()
        self._clear_latest()

    def _clear_latest(self) -> None:
        """F9: a new viewer must never be handed a pre-loss frame as if it were live."""
        self._pub += 1
        self._latest_jpeg = (self._pub, None)

    def _analysis_loop(self) -> None:
        while not self._stop.is_set():
            f = self._an.get(0.5)
            if f is None:
                continue
            for a in (self.light, self.motion, self.people):
                try:
                    ev = a.update(f)
                except Exception as e:
                    ev = None
                    self.sink.emit("error", analyzer=a.kind, err=type(e).__name__)
                if ev:
                    self._out += 1
                    self.sink.emit(ev.pop("kind"), **ev)

    def _viewer_loop(self) -> None:
        while not self._stop.is_set():
            f = self._vw.get(0.5)
            if f is not None and f.jpeg is not None and self.owner.state == "streaming":
                self._pub += 1
                self._latest_jpeg = (self._pub, f.jpeg)

    def snapshot(self) -> dict:
        el = max(time.monotonic() - self._t0, 1e-6)
        st = self.owner.fanout.stats()
        return {
            "cam": self.cam, "state": self.owner.state, "device": self.owner.last_device, "opens": self.owner.opens,
            "fps_in": round(self.owner.frames_in / el, 2), "fps_out": round(self.owner.published / el, 2),
            "warmup_dropped": self.owner.warmup_dropped,
            "drops": sum(v["dropped"] for v in st.values()),
            "dark_pct": self.light.dark_pct, "last_event": self.sink.last_ts, "events": self.sink.count,
            "subscribers": self.owner.fanout.count(), "viewer_clients": self.sock.clients if self.sock else 0,
            "controls": self.owner.controls_state, "controls_ok": bool(self.owner.controls_state and self.owner.controls_state.get("ok")),
            "watchdog_trips": self.owner.watchdog_trips, "detector": self.detector.state, "motion_method": self.motion.method,
        }

    def start(self) -> None:
        for t in self._threads:
            t.start()
        self.health.start()
        self.owner.start()

    def stop(self) -> None:
        self._stop.set()
        self.owner.stop()
        self.health.stop()
        if self.sock:
            self.sock.close()
