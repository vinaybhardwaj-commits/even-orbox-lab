"""OT3 live board server (t4, tailnet only). Live: latest monitor + ventilator values polled read-only from the boxes every 5 s.
Review: every 5 s snapshot is appended to ~/eta-data/ot3-live/history/<IST date>.jsonl; /api/at and /frame serve any past moment.
Nothing is written to the boxes. Camera pictures in live mode come straight from the ORB3 viewer in the browser."""
import bisect, datetime, glob, json, os, sys, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs
import parsers, poller

IST = datetime.timezone(datetime.timedelta(hours=5, minutes=30))
HOME = os.path.expanduser("~")
HIST = os.path.join(HOME, "eta-data/ot3-live/history")
FRAMES = os.path.join(HOME, "eta-data/ot3-frames")
TABLE = os.path.join(HOME, "eta-data/ot3-table-watch/events.jsonl")
ROLES = {"side": "orbox3", "head-down": "pi", "head-diag": "pi"}
HERE = os.path.dirname(os.path.abspath(__file__))
LOCK = threading.Lock()
STATE = {"monitor": {}, "vent": {}, "table": None, "errors": {}, "polled": {}}
WAVE = {"ecg": [], "pleth": [], "co2": []}   # channel -> list of (t, rate, res, vals), last ~14 s
WAVE_SEEN = {"t": 0.0}


def ist_day(t):
    return datetime.datetime.fromtimestamp(t, IST).strftime("%Y-%m-%d")


SNAP_SRC = {"head-diag": "pi", "head-down": "pi", "side": "orbox3"}
_snap_cache, _snap_lock = {}, threading.Lock()


def live_snap(role):
    """Newest archived frame for a camera, read over ssh from the box that owns it. Cached 3 s so many viewers cost one read."""
    import subprocess
    host = SNAP_SRC[role]
    now = time.time()
    with _snap_lock:
        c = _snap_cache.get(role)
        if c and now - c[0] < 3:
            return c[1]
    cmd = ("d=$(sudo -n ls -1d /var/lib/ot-frames/%s/*/ | tail -1); f=$(sudo -n ls -1 $d | grep Z.jpg | tail -1); sudo -n cat $d$f" % role)
    r = subprocess.run(poller.SSH + [host, cmd], capture_output=True, timeout=12)
    if r.returncode != 0 or not r.stdout.startswith(b"\xff\xd8"):
        raise RuntimeError("snap %s rc=%s" % (role, r.returncode))
    with _snap_lock:
        _snap_cache[role] = (now, r.stdout)
    return r.stdout


def table_state():
    try:
        with open(TABLE, "rb") as f:
            f.seek(max(0, os.path.getsize(TABLE) - 4000))
            lines = [l for l in f.read().split(b"\n") if l.strip().startswith(b"{")]
        # the file also holds alert rows; the state is the last row that carries a transition
        for l in reversed(lines):
            d = json.loads(l)
            if d.get("to"):
                return {"to": d.get("to"), "since": d.get("since")}
        return None
    except Exception:
        return None


def poll_monitor(hp):
    data = hp.run(poller.monitor_cmd(260000))
    if data is None:
        return
    new = parsers.parse_monitor(data)
    wb = parsers.wave_blocks(data)
    if wb:
        newest = max(x[0] for x in wb)
        with LOCK:
            for t, ch, rate, res, vals in wb:
                if t <= WAVE_SEEN["t"] or t >= newest - 0.05 or not vals:
                    continue   # already taken, or the newest second (may still be being written)
                WAVE[ch].append((t, rate, res, vals))
            taken = [x[0] for c in WAVE.values() for x in c]
            if taken:
                WAVE_SEEN["t"] = max(WAVE_SEEN["t"], max(taken))
            for ch in WAVE:
                WAVE[ch] = [x for x in WAVE[ch] if x[0] > WAVE_SEEN["t"] - 14]
    with LOCK:
        m = STATE["monitor"]
        for k, v in new.items():
            if k == "_last" or k not in m or v["t"] >= m[k]["t"]:
                m[k] = v
        STATE["polled"]["monitor"] = time.time()
        STATE["errors"].pop("monitor", None)


def poll_vent(hp):
    data = hp.run(poller.vent_cmd(9000))
    if data is None:
        return
    v = parsers.parse_vent(data)
    with LOCK:
        if v.get("t"):
            STATE["vent"] = v
        STATE["polled"]["vent"] = time.time()
        STATE["errors"].pop("vent", None)


def loop(name, fn, host):
    hp = poller.HostPoller(host)
    while True:
        t0 = time.time()
        try:
            fn(hp)
        except Exception as e:
            with LOCK:
                STATE["errors"][name] = type(e).__name__ + ": " + str(e)[:80]
        time.sleep(max(0.5, (2 if name == "monitor" else 5) - (time.time() - t0)))


def snapshot():
    with LOCK:
        s = {"t": time.time(), "monitor": dict(STATE["monitor"]), "vent": dict(STATE["vent"]), "table": STATE["table"],
             "errors": dict(STATE["errors"]), "polled": dict(STATE["polled"])}
    return s


def recorder():
    os.makedirs(HIST, exist_ok=True)
    while True:
        time.sleep(5)
        with LOCK:
            STATE["table"] = table_state()
        s = snapshot()
        rec = {"t": round(s["t"], 1), "m": {k: [v["v"], round(v["t"], 1)] for k, v in s["monitor"].items() if isinstance(v, dict)},
               "v": {"state": s["vent"].get("state"), "mode": s["vent"].get("mode"), "t": s["vent"].get("t"),
                     "vals": {k: x["v"] for k, x in (s["vent"].get("vals") or {}).items()}}, "table": s["table"]}
        try:
            with open(os.path.join(HIST, ist_day(s["t"]) + ".jsonl"), "a") as f:
                f.write(json.dumps(rec, separators=(",", ":")) + "\n")
        except Exception:
            pass


_hist_cache = {}


def load_day(day):
    p = os.path.join(HIST, day + ".jsonl")
    try:
        st = os.stat(p)
    except OSError:
        return [], []
    c = _hist_cache.get(day)
    if c and c[0] == st.st_size:
        return c[1], c[2]
    recs = []
    with open(p) as f:
        for l in f:
            try:
                recs.append(json.loads(l))
            except Exception:
                pass
    recs.sort(key=lambda r: r["t"])
    ts = [r["t"] for r in recs]
    _hist_cache[day] = (st.st_size, ts, recs)
    return ts, recs


def at(t):
    ts, recs = load_day(ist_day(t))
    i = bisect.bisect_right(ts, t) - 1
    return recs[i] if i >= 0 else None


def days():
    out = []
    for p in sorted(glob.glob(os.path.join(HIST, "*.jsonl"))):
        d = os.path.basename(p)[:-6]
        ts, _ = load_day(d)
        if ts:
            out.append({"day": d, "from": ts[0], "to": ts[-1], "n": len(ts)})
    return out


_frame_idx = {}


def frame_at(role, t):
    """Nearest saved frame at or before t (within 90 s) from the t4 copy; names are <UTC>Z.jpg in <UTC date> folders."""
    if role not in ROLES:
        return None
    best = None
    for dt in (datetime.datetime.fromtimestamp(t, datetime.timezone.utc), datetime.datetime.fromtimestamp(t - 86400, datetime.timezone.utc)):
        for sub in (dt.strftime("%Y-%m-%d"), datetime.datetime.fromtimestamp(dt.timestamp(), IST).strftime("%Y-%m-%d")):
            d = os.path.join(FRAMES, role, sub)
            try:
                st = os.stat(d)
            except OSError:
                continue
            c = _frame_idx.get(d)
            if not c or c[0] != st.st_mtime:
                names = sorted(n for n in os.listdir(d) if n.endswith("Z.jpg"))
                c = (st.st_mtime, names)
                _frame_idx[d] = c
            key = datetime.datetime.fromtimestamp(t, datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ.jpg")
            i = bisect.bisect_right(c[1], key) - 1
            if i >= 0:
                n = c[1][i]
                ft = datetime.datetime.strptime(n[:16], "%Y%m%dT%H%M%SZ").replace(tzinfo=datetime.timezone.utc).timestamp()
                if 0 <= t - ft <= 90 and (best is None or ft > best[0]):
                    best = (ft, os.path.join(d, n))
        if best:
            break
    return best


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, code, body, ctype="application/json", cache="no-store"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        u = urlparse(self.path)
        q = parse_qs(u.query)
        try:
            if u.path in ("/", "/index.html"):
                with open(os.path.join(HERE, "page.html"), "rb") as f:
                    return self._send(200, f.read(), "text/html; charset=utf-8")
            if u.path == "/api/latest":
                return self._send(200, json.dumps(snapshot()).encode())
            if u.path == "/api/wave":
                with LOCK:
                    out = {"t": WAVE_SEEN["t"]}
                    for ch, segs in WAVE.items():
                        segs = sorted(segs)
                        if not segs:
                            out[ch] = None
                            continue
                        rate, res = segs[-1][1], segs[-1][2]
                        vals = [v for s_ in segs for v in s_[3]]
                        step = 2 if rate >= 400 else 1
                        out[ch] = {"rate": rate / step, "res": res, "t0": segs[0][0], "t1": segs[-1][0], "v": vals[::step]}
                return self._send(200, json.dumps(out, separators=(",", ":")).encode())
            if u.path == "/api/days":
                return self._send(200, json.dumps(days()).encode())
            if u.path == "/api/at":
                return self._send(200, json.dumps(at(float(q["t"][0]))).encode())
            if u.path == "/api/series":
                ts, recs = load_day(q["day"][0])
                step = max(1, len(recs) // 720)
                out = [[r["t"], (r["m"].get("hr") or r["m"].get("pulse") or [None])[0], (r["m"].get("spo2") or [None])[0],
                        (r["m"].get("nibp_sys") or [None])[0], (r["m"].get("nibp_dia") or [None])[0],
                        r["v"]["vals"].get("etco2"), r["v"]["vals"].get("ppeak"), r["v"]["vals"].get("fio2"), r["v"].get("mode"),
                        (r.get("table") or {}).get("to")] for r in recs[::step]]
                return self._send(200, json.dumps(out).encode())
            if u.path.startswith("/snap/"):
                role = u.path[6:].replace(".jpg", "")
                if role not in SNAP_SRC:
                    return self._send(404, b"no such camera", "text/plain")
                return self._send(200, live_snap(role), "image/jpeg")
            if u.path.startswith("/frame/"):
                role = u.path[7:].replace(".jpg", "")
                fr = frame_at(role, float(q["t"][0]))
                if not fr:
                    return self._send(404, b"no frame", "text/plain")
                with open(fr[1], "rb") as f:
                    return self._send(200, f.read(), "image/jpeg", "max-age=3600")
            return self._send(404, b"not found", "text/plain")
        except Exception as e:
            return self._send(500, (type(e).__name__).encode(), "text/plain")


def main():
    host, port = (sys.argv[1], int(sys.argv[2])) if len(sys.argv) > 2 else ("100.86.4.104", 8490)
    os.makedirs("/tmp/ot3live-ssh", mode=0o700, exist_ok=True)
    threading.Thread(target=loop, args=("monitor", poll_monitor, "pi"), daemon=True).start()
    threading.Thread(target=loop, args=("vent", poll_vent, "orbox3"), daemon=True).start()
    threading.Thread(target=recorder, daemon=True).start()
    ThreadingHTTPServer((host, port), H).serve_forever()


if __name__ == "__main__":
    main()
