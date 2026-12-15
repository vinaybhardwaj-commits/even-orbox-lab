import argparse
import json
import os
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone

from . import model as M
from .budget import Budget
from .common import CAMS, DATA, FRAMES, IST, frame_ts
from .watcher import Watcher


def _ist(day, hhmm):
    h, m = hhmm.split(":")
    return datetime.strptime(day, "%Y-%m-%d").replace(hour=int(h), minute=int(m), tzinfo=IST)


class DayFrames:
    def __init__(self, root, day):
        self.root, self.day, self.idx = root, day, {}
        for c in CAMS:
            d = os.path.join(root, c, day)
            names = sorted(n for n in (os.listdir(d) if os.path.isdir(d) else []) if frame_ts(n))
            self.idx[c] = ([frame_ts(n).timestamp() for n in names], names)

    def at(self, cam, t, tol=20):
        import bisect
        ts, names = self.idx.get(cam, ([], []))
        i = bisect.bisect_right(ts, t) - 1
        if i < 0 or t - ts[i] > tol:
            return None
        n = names[i]
        return n, open(os.path.join(self.root, cam, self.day, n), "rb").read()

    def last_ts(self):
        return max((v[0][-1] for v in self.idx.values() if v[0]), default=None)


def cmd_backtest(a):
    out = a.outdir or os.path.join(DATA, "backtest", a.date + "_" + a.frm.replace(":", "") + "-" + a.to.replace(":", ""))
    df = DayFrames(a.frames, a.date)
    t0, t1 = _ist(a.date, a.frm), (_ist(a.date, a.to) if a.to != "end" else None)
    end = t1.timestamp() if t1 else (df.last_ts() or t0.timestamp())
    vis = M.PoolVision()
    w = Watcher(vis, Budget(cap=a.cap, path=os.path.join(out, "spend.json")), outdir=out, shadow=True, use_gate=not a.no_gate, restore=False)
    t = t0.timestamp()
    while t <= end:
        fr = {c: df.at(c, t) for c in CAMS}
        fr = {c: v for c, v in fr.items() if v}
        w.tick(datetime.fromtimestamp(t, IST), fr)
        t += a.step_s
    print(json.dumps({"date": a.date, "looks": sum(w.counts.values()), "per_label": w.counts, "errors": w.errors,
                      "spent_usd": round(w.budget.spent(), 4),
                      "transitions": [(e["since"][11:16], e["ts"][11:16], e["from"], e["to"]) for e in w.events]}, indent=1))


def _fetch(host, path):
    r = subprocess.run(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", host, "sudo -n cat " + path], capture_output=True, timeout=40)
    return r.stdout if r.returncode == 0 and r.stdout else None


def _newest(host, d):
    """newest frame name; "" = directory has none; None = ssh failed."""
    r = subprocess.run(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", host, "sudo -n ls -1 " + d + " | grep Z.jpg | tail -1"], capture_output=True, timeout=40, text=True)
    if r.returncode not in (0, 1):      # grep exits 1 when nothing matches
        return None
    return r.stdout.strip()


SRC = {"head-diag": ("pi", "/var/lib/ot-frames/head-diag"), "head-down": ("pi", "/var/lib/ot-frames/head-down"), "side": ("orbox3", "/var/lib/ot-frames/side")}


def fetch_cam(host, base, day, now, fetch=_fetch, newest=_newest):
    """-> ((name, bytes) | None, reason | None)."""
    try:
        n = newest(host, base + "/" + day)
        if n is None:
            return None, "ssh_failed"
        ts = frame_ts(n) if n else None
        if not ts:
            return None, "no_file"
        age = now.timestamp() - ts.timestamp()
        if abs(age) >= 120:
            return None, "stale_%ds" % age
        b = fetch(host, base + "/" + day + "/" + n)
        return ((n, b), None) if b else (None, "empty_or_failed_read")
    except Exception as e:  # noqa: BLE001
        return None, "ssh_exc:" + type(e).__name__


def cmd_live(a):
    w = Watcher(M.PoolVision(), Budget(cap=a.cap), shadow=a.shadow)
    print("live shadow=%s cap=%.2f state=%s" % (a.shadow, a.cap, w.machine.state), flush=True)
    while True:
        now = datetime.now(IST)
        # frame dirs are named by the IST date (UTC 18:30 rollover)
        day = now.strftime("%Y-%m-%d")
        frames, skipped = {}, {}
        for cam, (host, base) in SRC.items():
            f, why = fetch_cam(host, base, day, now)
            if f:
                frames[cam] = f
            else:
                skipped[cam] = why
        w.tick(now, frames, skipped)
        time.sleep(30)


def cmd_events(a):
    p = os.path.join(a.dir or DATA, "events.jsonl")
    evs = []
    for line in open(p) if os.path.exists(p) else []:
        try:
            e = json.loads(line)
        except ValueError:
            continue
        if e.get("to") in ("PATIENT_ON", "TABLE_EMPTY") and e.get("since", "")[:10] == a.date:
            evs.append(e)
    cur = None
    for e in evs:
        if e["to"] == "PATIENT_ON":
            if cur:
                print("PATIENT_ON %s (confirmed %s)  TABLE_EMPTY -" % cur)
            cur = (e["since"][11:16], e["ts"][11:16])
        else:
            print(("PATIENT_ON %s (confirmed %s)  " % cur if cur else "PATIENT_ON -  ") + "TABLE_EMPTY %s (confirmed %s)" % (e["since"][11:16], e["ts"][11:16]))
            cur = None
    if cur:
        print("PATIENT_ON %s (confirmed %s)  TABLE_EMPTY -" % cur)
    if not evs:
        print("no PATIENT_ON/TABLE_EMPTY events on", a.date)


def cmd_status(a):
    b = Budget(cap=a.cap)
    print("spent today USD %.4f of cap %.2f" % (b.spent(), a.cap))
    for f in ("events.jsonl", "looks.jsonl"):
        p = os.path.join(DATA, f)
        if os.path.exists(p):
            lines = open(p).read().splitlines()
            print(f, len(lines), "lines; last:", lines[-1][:300] if lines else "-")
        else:
            print(f, "absent")


def main(argv=None):
    p = argparse.ArgumentParser(prog="ot-table-watch")
    p.add_argument("--cap", type=float, default=6.0, help="daily USD cap")
    s = p.add_subparsers(dest="cmd", required=True)
    b = s.add_parser("backtest")
    b.add_argument("--date", required=True, help="IST date YYYY-MM-DD")
    b.add_argument("--from", dest="frm", default="00:00")
    b.add_argument("--to", default="23:59", help="HH:MM IST or 'end'")
    b.add_argument("--step-s", type=int, default=300)
    b.add_argument("--no-gate", action="store_true", help="ask at every step (default uses the 60 s/300 s gate)")
    b.add_argument("--frames", default=FRAMES)
    b.add_argument("--outdir")
    l = s.add_parser("live")
    l.add_argument("--shadow", action="store_true")
    s.add_parser("status")
    e = s.add_parser("events", help="PATIENT_ON/TABLE_EMPTY pairs for one IST day (case packs)")
    e.add_argument("--date", required=True)
    e.add_argument("--dir")
    a = p.parse_args(argv)
    {"backtest": cmd_backtest, "live": cmd_live, "status": cmd_status, "events": cmd_events}[a.cmd](a)


if __name__ == "__main__":
    main()
