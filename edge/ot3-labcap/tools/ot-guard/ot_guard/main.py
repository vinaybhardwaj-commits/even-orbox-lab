"""ot-guard CLI: run | baseline <role|all> | rebase <role> | status | selftest <role> | notify-test"""
from __future__ import annotations

import argparse
import json
import os
import signal
import sys
import time

from . import __version__, audio, notify, refmodel, state, store
from .camera import CameraBusy, CameraMissing, FeedStalled, SockSource, V4LSource, SOCK_DIR

DEFAULT_CONFIG = "/etc/ot-guard/config.json"
CFG_DEFAULTS = {"host": "unknown", "home": "/var/lib/ot-guard", "notify_env": "/etc/ot-guard/notify.env",
                "interval_s": 60, "baseline_frames": 12, "baseline_gap_s": 15, "cameras": [], "mic": None, "public_health": None,
                "tuning": {}}


def load_config(path):
    with open(path) as f:
        return {**CFG_DEFAULTS, **json.load(f)}


def make_source(c):
    """Per-camera config: {"role", "port"} opens the device each sample; add "source": "sock" to read the shared ot-cam
    feed instead (optional "sock" path, default /run/ot-vision/<role>.sock; the device is the fallback)."""
    if c.get("source") == "sock":
        return SockSource(c["port"], c.get("sock") or f"{SOCK_DIR}/{c['role']}.sock", fallback=V4LSource(c["port"]))
    return V4LSource(c["port"])


class Guard:
    def __init__(self, cfg, sources=None, notifier=None, clock=time.time, sleep=time.sleep, mic_io=None):
        self.cfg, self.clock, self.sleep = cfg, clock, sleep
        self.home = cfg["home"]
        self.tune = cfg.get("tuning", {})
        self.sources = sources or {c["role"]: make_source(c) for c in cfg["cameras"]}
        self.notifier = notifier or notify.Notifier(notify.load_url(cfg["notify_env"]))
        self.st = store.load_state(self.home)
        self.st.setdefault("cams", {})
        self.st.setdefault("queue", [])
        self.mic_io = mic_io or MicIO(cfg.get("mic") or {})
        self.last = {}
        self.baselining = {}

    # ---- references
    def ref_path(self, role):
        return os.path.join(self.home, "baseline", role + ".npz")

    def baseline(self, role, log=print):
        src = self.sources[role]
        frames = []
        for i in range(self.cfg["baseline_frames"]):
            if i:
                self.sleep(self.cfg["baseline_gap_s"])
            frames.append(src.grab()[0])
        ref = refmodel.build_reference(frames, self.tune)
        refmodel.save_reference(ref, self.ref_path(role))
        self.st["cams"][role] = state.new_cam_state()
        self._save()
        log(f"baseline {role}: stable={ref['stable']} cells={ref['cells']} frames={ref['frames']} "
            f"luma={ref['luma']:.1f}")
        return ref

    def rebase(self, role, log=print):
        ref = self.baseline(role, log)
        store.append_event(self.home, role, self.clock(), {"state": "REBASE", "stable": ref["stable"]})
        return ref

    # ---- one sample
    def sample_camera(self, role):
        try:
            frames = self.sources[role].grab()
        except CameraMissing:
            return "MISSING", {}
        except FeedStalled:  # shared ot-cam feed stale/empty: BUSY-like, but 10 in a row says "feed stalled"
            return "STALLED", {}
        except Exception:  # CameraBusy or any open/read failure
            return "BUSY", {}
        ref = refmodel.load_reference(self.ref_path(role))
        if ref is None:
            return "NOBASELINE", {"luma": float(frames[0].mean())}
        m = refmodel.compare_frames(ref, frames, self.tune)
        return refmodel.classify(m, self.tune), m

    def _alert(self, role, kind, nums, now):
        self.st["queue"].append({"host": self.cfg["host"], "role": role, "kind": kind,
                                 "numbers": {k: round(float(v), 3) for k, v in nums.items()
                                             if isinstance(v, (int, float))}, "ts": now})

    def apply_requests(self):
        """CLI baseline/rebase/mic-reset requests are applied here, by the running service, at the start of a cycle."""
        d = os.path.join(self.home, "requests")
        for fn in sorted(os.listdir(d)) if os.path.isdir(d) else []:
            if not fn.endswith(".json"):
                continue
            path = os.path.join(d, fn)
            try:
                with open(path) as f:
                    req = json.load(f)
                os.remove(path)
                cmd, role = req["cmd"], req["role"]
            except Exception:
                try:
                    os.remove(path)
                except OSError:
                    pass
                continue
            now = self.clock()
            try:
                if role == (self.cfg.get("mic") or {}).get("role", "roof-mic") and self.cfg.get("mic"):
                    self.st["mic"] = audio.new_mic_state()
                    store.append_event(self.home, role, now, {"state": cmd.upper(), "detail": "mic numbers reset"})
                elif role in self.sources:
                    # one baseline frame per cycle (see _step_baseline): cycle() never sleeps or blocks on a baseline
                    self.baselining[role] = {"cmd": cmd, "frames": [], "fails": 0}
                    store.append_event(self.home, role, now, {"state": cmd.upper() + "_STARTED"})
            except Exception as e:
                self._request_failed(role, now, type(e).__name__)

    def _request_failed(self, role, now, detail):
        self.baselining.pop(role, None)
        store.append_event(self.home, role, now, {"state": "REQUEST_FAILED", "detail": detail[:120]})
        self._alert(role, "baseline_failed", {}, now)

    def _step_baseline(self, role, now):
        """Grab ONE baseline frame for a queued baseline/rebase; on the last frame build + save the reference."""
        b = self.baselining[role]
        try:
            b["frames"].append(self.sources[role].grab()[0])
        except CameraMissing:  # unplugged: abort now, the normal disconnect timing applies
            self._request_failed(role, now, "camera missing")
            return "MISSING"
        except Exception:
            b["fails"] += 1
            if b["fails"] >= 10:
                self._request_failed(role, now, "camera unavailable")
            return
        if len(b["frames"]) < self.cfg["baseline_frames"]:
            return
        try:
            ref = refmodel.build_reference(b["frames"], self.tune)
            refmodel.save_reference(ref, self.ref_path(role))
        except Exception as e:
            self._request_failed(role, now, str(e) if isinstance(e, refmodel.BaselineError) else type(e).__name__)
            return
        del self.baselining[role]
        self.st["cams"][role] = state.new_cam_state()
        store.append_event(self.home, role, now, {"state": "REBASE" if b["cmd"] == "rebase" else "BASELINE",
                                                  "stable": ref["stable"]})

    def _check_camera(self, role, now):
        """-> (state, metrics). Any exception is ERROR, never propagates."""
        try:
            if role in self.baselining:
                return (self._step_baseline(role, now) or "BASELINING"), {}
            return self.sample_camera(role)
        except Exception:
            return "ERROR", {}

    def _check_mic(self, now, health):
        role = self.cfg["mic"].get("role", "roof-mic")
        mst = self.st.setdefault("mic", audio.new_mic_state())
        obs = {}
        try:
            obs = self.mic_io.observe(now)
            for kind, nums in audio.update_mic(mst, obs, now, self.cfg["mic"].get("tuning")):
                self._alert(role, kind, nums, now)
            for kind, nums in state.note_error(mst, False, now):
                self._alert(role, kind, nums, now)
            err = False
        except Exception:
            err = True
            for kind, nums in state.note_error(mst, True, now, self.cfg["mic"].get("tuning")):
                self._alert(role, kind, nums, now)
        m = obs.get("metrics") or {}
        rec = {"state": "ERROR" if err else "OK", "present": obs.get("present"), "size": obs.get("size"),
               "ref_floor_db": obs.get("ref_floor"), **{k: round(v, 2) for k, v in m.items() if isinstance(v, float)}}
        self._event(role, now, rec)
        health["roles"][role] = {**rec, "active": list(mst["active"]), "baseline": mst["base"] is not None,
                                 "ref_available": obs.get("ref_floor") is not None}

    def cycle(self):
        self.apply_requests()
        now = self.clock()
        health = {"host": self.cfg["host"], "version": __version__, "ts": now, "ist": notify.ist_str(now), "roles": {}}
        if self.cfg.get("mic"):  # mic first: a slow camera step must never delay the tape analysis
            self._check_mic(now, health)
        samples = {c["role"]: self._check_camera(c["role"], now) for c in self.cfg["cameras"]}
        tun = {**self.tune, **self.cfg.get("alarm", {})}

        unusable = ("MISSING", "BUSY", "STALLED", "ERROR", "NOBASELINE", "BASELINING")

        def others_state(role):
            """True: some other camera is lit. False: another is DARK and none lit. None: no usable sample (F2)."""
            o = [samples[r][0] for r in samples if r != role and samples[r][0] not in unusable]
            if any(x != "DARK" for x in o):
                return True
            return False if o else None
        for c in self.cfg["cameras"]:
            role = c["role"]
            s, m = samples[role]
            cst = self.st["cams"].setdefault(role, state.new_cam_state())
            others_lit = others_state(role)
            try:
                if s != "BASELINING":
                    for kind, nums in state.update_camera(cst, s, m, now, tun, others_lit):
                        self._alert(role, kind, nums, now)
            except Exception:
                s = "ERROR"
                for kind, nums in state.note_error(cst, True, now, tun):
                    self._alert(role, kind, nums, now)
            rec = {"state": s, **{k: round(v, 3) for k, v in m.items() if isinstance(v, (int, float))}}
            self._event(role, now, rec)
            health["roles"][role] = {**rec, "active": list(cst.get("active", [])), "moved": cst.get("moved", 0),
                                     "lost": cst.get("lost", 0), "error": cst.get("error", 0)}
        self.st["queue"] = notify.flush(self.st["queue"], self.notifier)[-50:]
        health["queue_len"] = len(self.st["queue"])
        try:
            self._save()
            store.write_health(self.home, health)
            store.write_public_health(self.cfg.get("public_health"), health)
        except OSError:
            pass
        self.last = health
        return health

    def _event(self, role, now, rec):
        try:
            store.append_event(self.home, role, now, rec)
        except OSError:
            pass

    def _save(self):
        store.save_state(self.home, self.st)

    def run(self):
        stop = []
        signal.signal(signal.SIGTERM, lambda *a: stop.append(1))
        signal.signal(signal.SIGINT, lambda *a: stop.append(1))
        n = 0
        while not stop:
            t0 = time.monotonic()
            try:
                self.cycle()
            except Exception as e:  # keep watching; class name only (no text that could hold a URL)
                print(f"cycle error: {type(e).__name__}", file=sys.stderr, flush=True)
            n += 1
            if n % 60 == 1:
                store.prune(self.home, self.clock())
            end = t0 + self.cfg["interval_s"]
            while not stop and time.monotonic() < end:
                time.sleep(min(1.0, max(0.0, end - time.monotonic())))


class MicIO:
    """Gathers one roof-mic observation. Reads the tape tail into memory only."""

    def __init__(self, mc):
        self.mc = mc

    def observe(self, now):
        mc = self.mc
        present = audio.usb_audio_present(mc["port"]) if mc.get("port") else True
        tape = mc.get("tape", "/var/lib/room-recorder/tape/tape.pcm")
        size = audio.tape_size(tape, mc.get("sudo", True))
        metrics = None
        if size is not None:
            samples = audio.read_tail(tape, mc.get("tail_s", 60), mc.get("sudo", True))
            if samples is not None and len(samples) >= audio.RATE * audio.DEFAULTS["min_tail_s"]:
                metrics = audio.analyze(samples, now, mc.get("tuning"))
            del samples
        ref = None
        rts = {}
        if mc.get("ref_source"):
            r = audio.read_labcap_ref_ts(mc["ref_source"], time.time(), mc.get("ref_max_age_s", 180))
            if r is not None:
                ref = audio.floor_of(r[0])
                rts = {"ref_start_ts": r[1], "ref_end_ts": r[2]}
        if ref is None and mc.get("ref_card") and not mc.get("ref_source"):  # live open only without labcap (it would steal the device)
            r = audio.record_ref(mc["ref_card"], mc.get("ref_s", 5))
            ref = audio.floor_of(r) if r is not None else None
            rts = {}
        return {"present": present, "size": size, "metrics": metrics, "ref_floor": ref, **rts}


# ---------------------------------------------------------------- selftest (all in memory)

def synthetic_warps(frame):
    import cv2
    import numpy as np
    h, w = frame.shape
    out = {}
    out["shift 20 px"] = cv2.warpAffine(frame, np.float32([[1, 0, 20], [0, 1, 0]]), (w, h))
    out["rotate 5 deg"] = cv2.warpAffine(frame, cv2.getRotationMatrix2D((w / 2, h / 2), 5, 1.0), (w, h))
    occ = frame.copy()
    occ[:int(h * 0.5), :int(w * 0.8)] = 128
    out["40% occluded"] = occ
    out["brightness x0.6"] = (frame.astype(np.float32) * 0.6).astype(np.uint8)
    out["black"] = np.zeros_like(frame)
    return out


def selftest(guard, role, log=print):
    ref = refmodel.load_reference(guard.ref_path(role))
    if ref is None:
        raise SystemExit(f"selftest {role}: no baseline")
    frames = guard.sources[role].grab()
    frame = frames[0]
    rows = [("live frame", frame)] + list(synthetic_warps(frame).items())
    res = {}
    for name, f in rows:
        m = refmodel.compare_frames(ref, [f, f], guard.tune)
        s = refmodel.classify(m, guard.tune)
        res[name] = s
        sh = "-" if m["shift_px"] is None else f"{m['shift_px']:.1f}"
        log(f"{role:10s} {name:16s} -> {s:8s} matched={m['matched']:.2f} inliers={m['inliers']} shift_px={sh} "
            f"luma={m['luma']:.0f}")
    return res


def queue_request(home, cmd, role):
    """CLI -> service. The service owns state.json and the camera, so the CLI only drops a request file."""
    d = os.path.join(home, "requests")
    os.makedirs(d, exist_ok=True)
    name = f"{time.time():.3f}-{cmd}-{role}.json"
    tmp = os.path.join(d, name + ".tmp")
    with open(tmp, "w") as f:
        json.dump({"cmd": cmd, "role": role}, f)
    os.replace(tmp, os.path.join(d, name))


def main(argv=None):
    ap = argparse.ArgumentParser(prog="ot-guard")
    ap.add_argument("--config", default=os.environ.get("OT_GUARD_CONFIG", DEFAULT_CONFIG))
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("run")
    for n in ("baseline", "rebase", "selftest"):
        sp = sub.add_parser(n)
        sp.add_argument("role")
        if n != "selftest":
            sp.add_argument("--direct", action="store_true",
                            help="do it in this process (only when the service is stopped)")
    sub.add_parser("status")
    sub.add_parser("notify-test")
    a = ap.parse_args(argv)
    cfg = load_config(a.config)
    g = Guard(cfg)
    if a.cmd == "run":
        g.run()
        return 0
    if a.cmd in ("baseline", "rebase", "selftest"):
        roles = [c["role"] for c in cfg["cameras"]] if a.role == "all" else [a.role]
        mic_role = (cfg.get("mic") or {}).get("role", "roof-mic")
        for r in roles:
            is_mic = r == mic_role and cfg.get("mic")
            if not is_mic and r not in g.sources:
                print(f"unknown role {r}", file=sys.stderr)
                return 2
            if a.cmd == "selftest":
                if is_mic:
                    print("selftest is for cameras", file=sys.stderr)
                    return 2
                selftest(g, r)
            elif not a.direct:
                queue_request(g.home, a.cmd, r)
                print(f"{r}: {a.cmd} queued, the running service applies it at the start of its next cycle")
            elif is_mic:
                g.st["mic"] = audio.new_mic_state()
                g._save()
                print(f"{r}: baseline reset (direct), rebuilds from the next 30 samples")
            else:
                try:
                    (g.rebase if a.cmd == "rebase" else g.baseline)(r)
                except (refmodel.BaselineError, CameraBusy, CameraMissing) as e:
                    print(f"{a.cmd} {r} FAILED: {type(e).__name__}: {e}", file=sys.stderr)
                    return 1
        return 0
    if a.cmd == "status":
        try:
            with open(os.path.join(g.home, "health.json")) as f:
                h = json.load(f)
        except (OSError, ValueError):
            print("no health.json yet")
            return 1
        print(f"{h['host']} v{h['version']} {h['ist']} IST queue={h['queue_len']}")
        for r, v in sorted(h["roles"].items()):
            print(f"  {r}: {v.get('state', 'mic')} active={v.get('active')}")
        return 0
    if a.cmd == "notify-test":
        ok = g.notifier.send({"host": cfg["host"], "role": "notify-test", "kind": "test", "numbers": {},
                              "ts": time.time()})
        print("notify-test: sent" if ok else "notify-test: FAILED")
        return 0 if ok else 1
    return 2


if __name__ == "__main__":
    sys.exit(main())
