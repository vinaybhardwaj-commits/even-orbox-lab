"""One recorder per role: arecord (plughw, 16 kHz mono S16) -> flac/sox encoder, 60 s segments aligned to wall-clock minutes."""
from __future__ import annotations

import datetime as dt
import json
import logging
import os
import select
import shutil
import subprocess
import threading
import time

from . import retention, sysfs

RATE = 16000
SEG_S = 60
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
log = logging.getLogger("ot-labcap")


def pick_encoder(which=shutil.which):
    """flac preferred, sox fallback. -> argv builder name or None."""
    if which("flac"):
        return "flac"
    if which("sox"):
        return "sox"
    return None


def encoder_argv(kind, out, rate=RATE):
    if kind == "flac":
        return ["flac", "-s", "-f", "-8", "--force-raw-format", "--endian=little", "--sign=signed", "--channels=1",
                "--bps=16", f"--sample-rate={rate}", "-o", out, "-"]
    return ["sox", "-q", "-t", "raw", "-r", str(rate), "-e", "signed-integer", "-b", "16", "-c", "1", "-",
            "-t", "flac", out]


def iso_utc(epoch):
    return dt.datetime.fromtimestamp(epoch, dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")


def ist_date(epoch):
    return dt.datetime.fromtimestamp(epoch, IST).strftime("%Y-%m-%d")


def first_target(now, seg_s=SEG_S):
    """End of the first (partial) segment: the next minute boundary, or the one after if it is < 2 s away."""
    b = (int(now) // seg_s + 1) * seg_s
    return b if b - now >= 2 else b + seg_s


class Segment:
    def __init__(self, rec, start_utc, target_samples):
        self.rec, self.start_utc, self.target = rec, start_utc, target_samples
        self.samples = 0
        self.mono = rec.mono()
        d = os.path.join(rec.role_dir, ist_date(start_utc))
        os.makedirs(d, exist_ok=True)
        self.stem = os.path.join(d, iso_utc(start_utc))
        self.part = self.stem + ".flac.part"
        self.enc = rec.popen(encoder_argv(rec.encoder, self.part), stdin=subprocess.PIPE,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    def write(self, data):
        self.enc.stdin.write(data)
        self.samples += len(data) // 2

    def close(self, xruns):
        try:
            self.enc.stdin.close()
        except OSError:
            pass
        rc = self.enc.wait()
        if rc != 0 or not os.path.exists(self.part) or self.samples == 0:
            log.warning("segment %s: encoder rc=%s, dropped", self.stem, rc)
            try:
                os.unlink(self.part)
            except OSError:
                pass
            return False
        os.replace(self.part, self.stem + ".flac")  # flac first, sidecar last: the sidecar marks a closed segment
        side = {"start_utc": dt.datetime.fromtimestamp(self.start_utc, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "start_monotonic": round(self.mono, 3), "samples": self.samples, "rate": RATE,
                "role": self.rec.role, "port": self.rec.port, "xruns": xruns}
        tmp = self.stem + ".json.tmp"
        with open(tmp, "w") as f:
            json.dump(side, f)
        os.replace(tmp, self.stem + ".json")
        return True


class Recorder:
    def __init__(self, role, port, root, cap_bytes, max_age_days=None, encoder=None, sysroot=sysfs.SYSROOT,
                 clock=time.time, mono=time.monotonic, popen=subprocess.Popen, sleep=time.sleep,
                 arecord="arecord", max_drift_s=3.0, stall_s=15.0, retry_s=10.0):
        self.role, self.port = role, port
        self.role_dir = os.path.join(root, role)
        self.cap, self.max_age = cap_bytes, max_age_days
        self.encoder = encoder or pick_encoder()
        self.sysroot, self.clock, self.mono, self.popen, self.sleep = sysroot, clock, mono, popen, sleep
        self.arecord, self.max_drift, self.stall, self.retry = arecord, max_drift_s, stall_s, retry_s
        self.stop = False
        self.segments_closed = 0

    def _read(self, proc):
        out = proc.stdout
        try:
            fd = out.fileno()
        except (AttributeError, OSError, ValueError):
            return out.read(4096)
        r, _, _ = select.select([fd], [], [], self.stall)
        if not r:
            raise TimeoutError("no audio for %.0f s" % self.stall)
        return os.read(fd, 4096)

    def session(self):
        """Open the device once and record until it dies, stalls, drifts or stop is set. Returns a reason string."""
        card = sysfs.resolve_card(self.port, self.sysroot)
        if card is None:
            return "absent"
        os.makedirs(self.role_dir, exist_ok=True)
        argv = [self.arecord, "-q", "-D", sysfs.alsa_device(card), "-f", "S16_LE", "-r", str(RATE), "-c", "1", "-t", "raw"]
        try:
            proc = self.popen(argv, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        except OSError as e:
            return f"spawn failed: {e}"
        xr = {"n": 0, "last": ""}

        def watch():
            try:
                for line in proc.stderr:
                    s = line.decode("utf-8", "replace").lower() if isinstance(line, bytes) else str(line).lower()
                    if "overrun" in s or "xrun" in s:
                        xr["n"] += 1
                    elif s.strip():
                        xr["last"] = s.strip()[:200]
            except (OSError, ValueError):
                pass

        th = threading.Thread(target=watch, daemon=True)
        if proc.stderr is not None:
            th.start()
        now = self.clock()
        end_wall = first_target(now)
        seg = Segment(self, now, int(round((end_wall - now) * RATE)))
        reason = "stop"
        try:
            while not self.stop:
                try:
                    data = self._read(proc)
                except TimeoutError as e:
                    reason = str(e)
                    break
                if not data:
                    reason = "arecord exited"
                    break
                if len(data) % 2:
                    data = data[:-1]
                while data:
                    take = min(len(data), (seg.target - seg.samples) * 2)
                    try:
                        seg.write(data[:take])
                    except OSError as e:  # encoder died (ENOSPC, killed): end the session, reopen cleanly
                        reason = f"encoder died: {e}"
                        break
                    data = data[take:]
                    if seg.samples >= seg.target:
                        seg.close(xr["n"])
                        xr["n"] = 0
                        self.segments_closed += 1
                        retention.enforce(self.role_dir, self.cap, self.max_age, self.clock())
                        drift = abs(self.clock() - end_wall)
                        if self.max_drift is not None and drift > self.max_drift:
                            # keep arecord open: re-anchor to the wall clock (short segment up to the next minute boundary)
                            log.warning("%s: clock drift %.1f s, re-anchoring without reopening", self.role, drift)
                            now = self.clock()
                            end_wall = first_target(now)
                            seg = Segment(self, now, int(round((end_wall - now) * RATE)))
                            continue
                        seg = Segment(self, end_wall, SEG_S * RATE)
                        end_wall += SEG_S
                else:
                    continue
                break  # encoder died inside the inner loop
        finally:
            if seg is not None:
                if seg.samples >= RATE:  # keep a partial segment of >= 1 s
                    seg.close(xr["n"])
                else:
                    seg.samples = 0
                    seg.close(xr["n"])
            try:
                proc.kill()
            except OSError:
                pass
            try:
                proc.wait(timeout=5)
            except (OSError, subprocess.SubprocessError):
                pass
        if th.is_alive():
            th.join(1.0)
        if xr["last"] and (reason == "arecord exited" or reason.startswith("no audio")):
            reason += f": {xr['last']}"  # e.g. "device or resource busy"
        return reason

    def run(self):
        if not self.encoder:
            log.error("neither flac nor sox found")
            return 2
        while not self.stop:
            reason = self.session()
            if self.stop:
                break
            log.warning("%s: session ended (%s), reopening in %.0f s", self.role, reason, self.retry)
            self.sleep(self.retry)
        return 0
