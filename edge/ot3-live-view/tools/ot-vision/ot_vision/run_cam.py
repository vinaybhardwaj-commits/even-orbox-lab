"""ot-cam entry point: python -m ot_vision.run_cam --role a --port 3-7 (systemd ot-cam@a)."""
from __future__ import annotations

import argparse
import logging
import signal
import threading
from pathlib import Path

from .config import data_root, load_zones
from .ot_cam import EXIT_PORT_LOCKED, CameraOwner, FfmpegSource, PassthroughSource, PortBusy, PortLock, resolve_port, v4l2_set_controls
from .people import make_detector
from .pipeline import CamPipeline


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--role", required=True)
    ap.add_argument("--port", required=True, help="USB port path, e.g. 3-7 (never /dev/videoN)")
    ap.add_argument("--size", default="1280x720")
    ap.add_argument("--fps", type=int, default=5)
    ap.add_argument("--analysis", choices=("on", "off"), default="on",
                    help="off (the Pi): MJPEG passthrough for the viewer only, no L1/L2/L3 and no events")
    ap.add_argument("--zones")
    ap.add_argument("--model")
    ap.add_argument("--sock-dir", default="/run/ot-vision")
    a = ap.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(name)s %(message)s")
    try:      # F10: before anything touches the socket or the camera
        lock = PortLock(a.port, a.sock_dir)
    except PortBusy as e:
        logging.error("%s", e)
        return EXIT_PORT_LOCKED
    except FileNotFoundError:      # N3: manual run without the systemd RuntimeDirectory
        logging.error("--sock-dir %s does not exist; create it (systemd makes it via RuntimeDirectory=)", a.sock_dir)
        return 2
    analysis = a.analysis == "on"
    factory = (lambda dev: FfmpegSource(dev, a.size, a.fps)) if analysis else (lambda dev: PassthroughSource(dev, a.size, a.fps))
    owner = CameraOwner(a.role, lambda: resolve_port(a.port), factory, controls=v4l2_set_controls)
    pipe = CamPipeline(a.role, data_root(), owner, load_zones(a.zones), make_detector(a.model) if analysis else None,
                       sock_path=str(Path(a.sock_dir) / f"{a.role}.sock"), analysis=analysis, use_cv2=analysis)
    done = threading.Event()
    for s in (signal.SIGINT, signal.SIGTERM):
        signal.signal(s, lambda *_: done.set())
    pipe.start()
    done.wait()
    pipe.stop()
    lock.release()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
