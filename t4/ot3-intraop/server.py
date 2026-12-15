"""ot3-intraop: intra-operative page for the anaesthetist in OT3 (tailnet only, no login).
Shows live vitals (read-only from the OT3 live board), a placeholder alarm forecast panel, and an
append-only intervention log filled by touch. Python 3.10 standard library only.
The server never edits or deletes a log line; a correction is a new event that voids an earlier one.
No path from a request is used to build a file path."""
import datetime, fcntl, json, math, os, random, re, sys, threading, time, unicodedata, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

IST = datetime.timezone(datetime.timedelta(hours=5, minutes=30))
HERE = os.path.dirname(os.path.abspath(__file__))
MAX_BODY = 4096
LIVE_TIMEOUT = 3.0
LIVE_CACHE_S = 2.0
VOID_LOOKBACK_DAYS = 2
DEFAULT_WINDOW_H = 12
KEY_RE = re.compile(r"[A-Za-z0-9_-]{8,64}\Z")   # client-made idempotency key
BIDI = set("\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069")
BIG_INT = 10 ** 15
MAX_RETRY_AGE_S = 900
MAX_QUICK_MOST_USED = 8
LINE_TOTALS = ("new_iv", "arterial_line_in", "central_line_in")   # lines put in; flush, zero and cuff moved are not lines


def config_from_env(env=None):
    e = os.environ if env is None else env
    return {
        "bind": e.get("INTRAOP_BIND", "100.86.4.104"),
        "port": int(e.get("INTRAOP_PORT", "8492")),
        "data": e.get("INTRAOP_DATA", "/home/eta/eta-data/ot3-intraop"),
        "live_url": e.get("INTRAOP_LIVE_URL", "http://100.86.4.104:8490/api/latest"),
        "cases": e.get("INTRAOP_CASES", "/home/eta/eta-data/ot3-table-watch/cases.jsonl"),
    }


def iso(dt):
    return dt.astimezone(IST).isoformat(timespec="milliseconds")


def parse_iso(s):
    d = datetime.datetime.fromisoformat(s)
    if d.tzinfo is None:
        raise ValueError("no offset")
    return d


class Bad(Exception):
    """A request the server refuses; the message is the plain reason sent back."""


# ---------------------------------------------------------------- vocabulary

class Vocab:
    def __init__(self, path):
        with open(path, "rb") as f:
            self.raw = f.read()
        self.doc = json.loads(self.raw)
        self.groups = self.doc["groups"]
        self.offsets = tuple(self.doc["offsets_min"])
        self._check_quick()

    def _check_quick(self):
        """Every quick item and every most_used item must be a complete, valid event; a bad vocabulary file stops the start."""
        for g, grp in self.groups.items():
            for e, items in (grp.get("quick") or {}).items():
                for it in items:
                    self.validate(dict(it, group=g, entry=e))
            for e in grp.get("ask") or []:
                if e not in grp["entries"]:
                    raise ValueError("ask: unknown entry " + e)
        mu = self.doc.get("most_used") or []
        if len(mu) > MAX_QUICK_MOST_USED:
            raise ValueError("most_used has more than %d items" % MAX_QUICK_MOST_USED)
        for it in mu:
            self.validate(dict(it))

    def validate(self, body):
        """Return the cleaned event fields or raise Bad. Unknown groups, entries and fields are refused."""
        if not isinstance(body, dict):
            raise Bad("body must be a JSON object")
        g = body.get("group")
        if not isinstance(g, str) or g not in self.groups:
            raise Bad("unknown group")
        grp = self.groups[g]
        e = body.get("entry")
        if not isinstance(e, str) or e not in grp["entries"]:
            raise Bad("unknown entry for group " + g)
        fields = grp["fields"]
        voids = body.get("voids")
        allowed = {"group", "entry", "offset_min", "voids", "key", "retry_age_s"} | set(fields)
        for k in body:
            if k not in allowed:
                raise Bad("unknown field: " + str(k)[:40])
        off = body.get("offset_min", 0)
        if isinstance(off, bool) or not isinstance(off, int) or off not in self.offsets:
            raise Bad("offset_min must be one of " + ",".join(map(str, self.offsets)))
        if voids is not None and (not isinstance(voids, str) or not 0 < len(voids) <= 80):
            raise Bad("voids must be an event id or null")
        age = body.get("retry_age_s", 0)
        if isinstance(age, bool) or not isinstance(age, int) or not 0 <= age <= MAX_RETRY_AGE_S:
            raise Bad("retry_age_s must be a whole number from 0 to %d" % MAX_RETRY_AGE_S)
        key = body.get("key")
        if "key" in body and (not isinstance(key, str) or not KEY_RE.match(key)):
            raise Bad("key must be 8 to 64 letters, digits, - or _")
        out = {"group": g, "entry": e, "offset_min": off}
        if "retry_age_s" in body:
            out["retry_age_s"] = age
        if key is not None:
            out["key"] = key
        if voids is not None:
            extra = [k for k in body if k in fields]
            if extra:
                raise Bad("a voiding event carries no other fields")
            out["voids"] = voids
            return out
        for name, spec in fields.items():
            if name not in body:
                if spec.get("required"):
                    raise Bad("missing required field: " + name)
                continue
            out[name] = self._field(name, spec, body[name])
        for name, spec in fields.items():
            if name in out and spec.get("needs") and spec["needs"] not in out:
                raise Bad(name + " needs " + spec["needs"])
        return out

    @staticmethod
    def _field(name, spec, v):
        t = spec["type"]
        if t == "text":
            if not isinstance(v, str):
                raise Bad(name + " must be text")
            v = v.strip()
            if not v:
                raise Bad(name + " is empty")
            if len(v) > spec.get("max", 100):
                raise Bad(name + " is too long")
            for ch in v:
                if ch == "\n" and spec.get("multiline"):
                    continue
                if unicodedata.category(ch) in ("Cc", "Cs") or ch in BIDI or ch in "\u2028\u2029":
                    raise Bad(name + " has a control character")
            return v
        if t == "number":
            if isinstance(v, int) and not isinstance(v, bool) and not -BIG_INT < v < BIG_INT:
                raise Bad(name + " is out of range")
            if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
                raise Bad(name + " must be a number")
            if v < 0 or (spec.get("positive") and v <= 0) or v > spec.get("max", 1e6):
                raise Bad(name + " is out of range")
            return v
        if t == "enum":
            if not isinstance(v, str) or v not in spec["values"]:
                raise Bad(name + " must be one of " + ",".join(spec["values"]))
            return v
        raise Bad("bad vocabulary")


# ---------------------------------------------------------------- cases (read-only)

def read_cases(path):
    """Return (cases, last) from cases.jsonl. cases maps patient_on -> latest table_empty (or None).
    last is the last valid line {patient_on, table_empty}. Missing or empty file, blank and truncated lines are tolerated."""
    try:
        with open(path, "rb") as f:
            size = os.fstat(f.fileno()).st_size
            skip_first = size > 1 << 20
            if skip_first:
                f.seek(size - (1 << 20))
            data = f.read()
    except OSError:
        return {}, None
    lines = data.split(b"\n")
    if skip_first:
        lines = lines[1:]
    cases, last = {}, None
    for raw in lines:
        raw = raw.strip()
        if not raw:
            continue
        try:
            d = json.loads(raw)
            po = d["patient_on"]
            parse_iso(po)
            te = d.get("table_empty")
            if te is not None:
                parse_iso(te)
        except Exception:
            continue
        cases[po] = te
        last = {"patient_on": po, "table_empty": te}
    return cases, last


def case_open_at(path, t):
    """The patient_on of the case that was open at time t (latest patient_on <= t whose table_empty is unset or >= t), else None."""
    cases, _ = read_cases(path)
    best = None
    for po, te in cases.items():
        p0 = parse_iso(po)
        if p0 <= t and (te is None or parse_iso(te) >= t) and (best is None or p0 > best[0]):
            best = (p0, po)
    return best[1] if best else None


def open_case(path):
    """The LAST valid line decides: table_empty null means a case is open."""
    _, last = read_cases(path)
    if last and last["table_empty"] is None:
        return {"open": True, "patient_on": last["patient_on"], "table_empty": None}
    return {"open": False, "patient_on": last["patient_on"] if last else None, "table_empty": last["table_empty"] if last else None}


# ---------------------------------------------------------------- live vitals (read-only, never blocks)

class Live:
    """Fetch the live board payload in a background thread, cache 2 s, 3 s total deadline per fetch.
    get() returns at once with the last result; the first call waits at most 1 s."""

    def __init__(self, url, clock):
        self.url, self.clock = url, clock
        self.lock = threading.Lock()
        self.result = None
        self.fetched = 0.0
        self.in_flight = False
        self.first = threading.Event()

    def _fetch(self):
        start = time.monotonic()
        req = urllib.request.Request(self.url, headers={"Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=LIVE_TIMEOUT) as r:
            buf = b""
            while True:
                if time.monotonic() - start > LIVE_TIMEOUT:
                    raise TimeoutError("live source too slow")
                chunk = r.read1(65536)   # one recv, so the deadline is checked between packets
                if not chunk:
                    break
                buf += chunk
                if len(buf) > 4 << 20:
                    raise ValueError("live payload too large")
        d = json.loads(buf)
        if not isinstance(d, dict):
            raise ValueError("live payload is not an object")
        return d

    def _run(self):
        try:
            res = {"ok": True, "payload": self._fetch()}
        except Exception as e:
            res = {"ok": False, "error": (type(e).__name__ + ": " + str(e))[:100]}
        with self.lock:
            self.result, self.fetched, self.in_flight = res, time.monotonic(), False
        self.first.set()

    def get(self):
        if not self.url:
            return {"ok": False, "error": "no live url configured"}
        with self.lock:
            if not self.in_flight and (self.result is None or time.monotonic() - self.fetched > LIVE_CACHE_S):
                self.in_flight = True
                threading.Thread(target=self._run, daemon=True).start()
        self.first.wait(1.0)
        with self.lock:
            return self.result or {"ok": False, "error": "pending"}

    def view(self, now_epoch):
        r = self.get()
        if not r["ok"]:
            return {"ok": False, "age_s": None, "monitor": None, "vent": None, "table": None, "error": r["error"]}
        p = r["payload"]
        t = p.get("t")
        age = round(now_epoch - t, 1) if isinstance(t, (int, float)) and not isinstance(t, bool) else None
        return {"ok": True, "age_s": age, "monitor": p.get("monitor"), "vent": p.get("vent"), "table": p.get("table"),
                "errors": p.get("errors"), "polled": p.get("polled"), "error": None}


def fluid_name(n):
    """Fluid names match case-insensitively, with spaces and underscores treated alike."""
    return re.sub(r"[\s_]+", "_", (n or "").strip().lower())


# ---------------------------------------------------------------- the app

class App:
    def __init__(self, cfg, clock=None, vocab_path=None):
        self.cfg = cfg
        self.clock = clock or (lambda: datetime.datetime.now(IST))
        self.vocab = Vocab(vocab_path or os.path.join(HERE, "vocabulary.json"))
        self.logdir = os.path.join(cfg["data"], "log")
        self.write_lock = threading.Lock()
        self.last_ms = 0
        self.live = Live(cfg["live_url"], self.clock)

    # ---- log files
    def _day_file(self, day):
        return os.path.join(self.logdir, day + ".jsonl")

    def _days_between(self, d0, d1):
        d, out = d0, []
        while d <= d1 and len(out) < 400:
            out.append(d.isoformat())
            d += datetime.timedelta(days=1)
        return out

    def _read_days(self, days):
        evs = []
        for day in days:
            try:
                with open(self._day_file(day), "rb") as f:
                    data = f.read()
            except OSError:
                continue
            for raw in data.split(b"\n"):
                if not raw.strip():
                    continue
                try:
                    d = json.loads(raw)
                    if isinstance(d, dict) and "id" in d and "ts_event" in d:
                        evs.append(d)
                except Exception:
                    continue   # a truncated line is skipped, never repaired
        return evs

    def _new_id(self, now):
        ms = int(now.timestamp() * 1000)
        self.last_ms = max(ms, self.last_ms + 1)
        return "%013d-%s" % (self.last_ms, "%06x" % random.getrandbits(24))

    # ---- POST /api/event
    def post_event(self, body, client):
        """Validate, then under the thread lock and an flock (a second process on the same data dir) either
        return the stored event for a repeated key, or append exactly one new line."""
        clean = self.vocab.validate(body)
        with self.write_lock, self._file_lock():
            now = self.clock()
            recent = None
            if clean.get("voids") or clean.get("key"):
                today = now.astimezone(IST).date()
                days = [(today - datetime.timedelta(days=i)).isoformat() for i in range(VOID_LOOKBACK_DAYS)]
                recent = self._read_days(days)
            if clean.get("key"):   # a retry after a lost reply: give back the first stored object, write nothing
                for e in recent:
                    if e.get("key") == clean["key"]:
                        return e
            if clean.get("voids"):
                known = {e["id"]: e for e in recent}
                tgt = known.get(clean["voids"])
                if tgt is None:
                    raise Bad("voids: no such event in the last 2 days")
                if tgt.get("voids"):
                    raise Bad("voids: a voiding event cannot be voided")
                if any(e.get("voids") == tgt["id"] for e in known.values()):
                    raise Bad("voids: event is already voided")
                if (tgt["group"], tgt["entry"]) != (clean["group"], clean["entry"]):
                    raise Bad("voids: group and entry must match the event")
            cs = open_case(self.cfg["cases"])
            cpo = cs["patient_on"] if cs["open"] else None
            if clean.get("retry_age_s"):   # a retry belongs to the case that was open at its first attempt, not at the retry
                cpo = case_open_at(self.cfg["cases"], now - datetime.timedelta(seconds=clean["retry_age_s"]))
            ev = dict(clean)
            ev.setdefault("voids", None)
            ev.update({
                "id": self._new_id(now),
                "ts_server": iso(now),
                "ts_event": iso(now - datetime.timedelta(minutes=clean["offset_min"], seconds=clean.get("retry_age_s", 0))),
                "case_patient_on": cpo,
                "client": str(client)[:64],
            })
            line = (json.dumps(ev, separators=(",", ":"), sort_keys=True) + "\n").encode()
            self._append(now.astimezone(IST).date().isoformat(), line)
        return ev

    def _file_lock(self):
        os.makedirs(self.logdir, exist_ok=True)
        app = self

        class L:
            def __enter__(self):
                self.fd = os.open(os.path.join(os.path.dirname(app.logdir), "log.lock"), os.O_RDWR | os.O_CREAT, 0o600)
                fcntl.flock(self.fd, fcntl.LOCK_EX)

            def __exit__(self, *a):
                fcntl.flock(self.fd, fcntl.LOCK_UN)
                os.close(self.fd)
        return L()

    def _append(self, day, line):
        os.makedirs(self.logdir, exist_ok=True)
        p = self._day_file(day)
        new = not os.path.exists(p)
        with open(p, "ab+") as f:
            if f.tell() > 0:   # a crash may have left a line without its newline; do not glue onto it
                f.seek(-1, os.SEEK_END)
                if f.read(1) != b"\n":
                    line = b"\n" + line
            f.write(line)
            f.flush()
            os.fsync(f.fileno())
        if new:
            fd = os.open(self.logdir, os.O_RDONLY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)

    # ---- case selection and event listing
    def _select(self, case):
        """Return (case_info or None, events with voided flags) for case = open | today | <patient_on> | None."""
        now = self.clock().astimezone(IST)
        cases, _ = read_cases(self.cfg["cases"])
        oc = open_case(self.cfg["cases"])
        info = None
        if case in (None, "", "open"):
            if oc["open"]:
                info = oc
            elif case == "open":
                return {"open": False, "patient_on": None, "table_empty": None}, []
        elif case == "today":
            pass
        else:
            if case not in cases:
                raise KeyError("no such case")
            te = cases[case]
            info = {"open": te is None, "patient_on": case, "table_empty": te}
        today = now.date()
        if info:
            p0 = parse_iso(info["patient_on"]).astimezone(IST)
            p1 = parse_iso(info["table_empty"]).astimezone(IST) if info["table_empty"] else None
            days = self._days_between(p0.date(), max(today, p1.date()) if p1 else today)
        elif case == "today":
            days = [today.isoformat()]
        else:
            days = [(today - datetime.timedelta(days=1)).isoformat(), today.isoformat()]
        evs = self._read_days(days)
        voided_by = {}
        for e in evs:   # voided status is judged over everything read, not only the case members
            if e.get("voids"):
                voided_by.setdefault(e["voids"], e["id"])
        keep = []
        for e in evs:
            if info:
                cpo = e.get("case_patient_on")
                inside = cpo == info["patient_on"]
                if not inside and cpo is None:   # an event logged for another case never joins this one by time
                    te = parse_iso(e["ts_event"])
                    inside = te >= p0 and (p1 is None or te <= p1)
            elif case == "today":
                inside = e["ts_event"][:10] == today.isoformat()
            else:
                inside = parse_iso(e["ts_event"]) >= now - datetime.timedelta(hours=DEFAULT_WINDOW_H)
            if inside:
                e = dict(e)
                e["voided"] = e["id"] in voided_by
                e["voided_by"] = voided_by.get(e["id"])
                keep.append(e)
        keep.sort(key=lambda e: (e["ts_event"], e["id"]), reverse=True)
        return info, keep

    def events(self, case):
        info, evs = self._select(case)
        return {"case": info, "events": evs}

    # ---- totals
    def totals(self, case):
        info, evs = self._select(case)
        live = [e for e in evs if not e["voided"] and not e.get("voids")]
        live.sort(key=lambda e: (e["ts_event"], e["id"]))   # oldest first
        t = {"crystalloid_ml": 0, "colloid_ml": 0, "red_cells_units": 0, "plasma_units": 0, "platelets_units": 0,
             "estimated_blood_loss_ml": None, "urine_output_ml": None, "vasopressor_boluses": 0,
             "last_position": None, "technique": None, "lines": [], "loss_warnings": []}
        # Fluid rule: a 'completed' entry always counts. A 'started' entry counts only if no 'completed'
        # entry with the same fluid kind (crystalloid/colloid) and the same name (case-insensitive, missing
        # name = "") comes later in ts_event order. So start 500 then complete 500 counts 500 once; two starts
        # then one completion count only the completion; a start that never completes counts its volume.
        fluids = [e for e in live if e["group"] == "fluid"]
        for i, e in enumerate(fluids):
            key = (e["entry"], fluid_name(e.get("name")))
            if e["state"] == "started":
                if any(f["state"] == "completed" and (f["entry"], fluid_name(f.get("name"))) == key for f in fluids[i + 1:]):
                    continue
            t[e["entry"] + "_ml"] += e["volume_ml"]
        for e in live:
            g, n = e["group"], e["entry"]
            if g == "blood_product":
                t[n + "_units"] += e["units"]
            elif g == "loss":
                prev = t[n + "_ml"]
                t[n + "_ml"] = e["cumulative_ml"]   # latest cumulative wins
                t["loss_warnings"] = [w for w in t["loss_warnings"] if w["entry"] != n]   # the next loss entry clears the warning
                if prev is not None and e["cumulative_ml"] < prev:
                    t["loss_warnings"].append({"entry": n, "from_ml": prev, "to_ml": e["cumulative_ml"]})
            elif g == "drug" and n == "vasopressor" and e.get("mode", "bolus") == "bolus":
                t["vasopressor_boluses"] += 1   # a vasopressor with no mode counts as a bolus
            elif g == "position":
                t["last_position"] = n
            elif g == "technique":
                t["technique"] = n
            elif g == "line" and n in LINE_TOTALS:
                t["lines"].append({"entry": n, "site": e.get("site"), "ts_event": e["ts_event"]})
        for k in ("crystalloid_ml", "colloid_ml", "red_cells_units", "plasma_units", "platelets_units"):
            t[k] = round(t[k], 2)
        out = dict(t)
        out["case"] = info
        return out

    # ---- GET /api/state
    def state(self):
        now = self.clock().astimezone(IST)
        cs = open_case(self.cfg["cases"])
        return {"now": iso(now), "now_epoch": round(now.timestamp(), 3), "case": cs,
                "live": self.live.view(now.timestamp())}


# ---------------------------------------------------------------- HTTP

class Handler(BaseHTTPRequestHandler):
    server_version = "ot3-intraop"
    timeout = 10   # socket timeout: a stalled or lying client is dropped instead of holding a thread forever
    sys_version = ""

    def log_message(self, *a):
        pass

    def _send(self, code, body, ctype="application/json", extra=None):
        if not isinstance(body, bytes):
            body = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _plain(self, code, msg, extra=None):
        self._send(code, (msg + "\n").encode(), "text/plain; charset=utf-8", extra)

    def do_GET(self):
        app = self.server.app
        u = urlparse(self.path)
        q = parse_qs(u.query)
        try:
            if u.path in ("/", "/index.html"):
                with open(os.path.join(HERE, "page.html"), "rb") as f:
                    return self._send(200, f.read(), "text/html; charset=utf-8")
            if u.path == "/api/vocab":
                return self._send(200, app.vocab.raw)
            if u.path == "/api/state":
                return self._send(200, app.state())
            if u.path in ("/api/events", "/api/totals"):
                case = q.get("case", [None])[0]
                try:
                    r = app.events(case) if u.path == "/api/events" else app.totals(case)
                except KeyError:
                    return self._plain(404, "no such case")
                return self._send(200, r)
            if u.path == "/api/event":
                return self._plain(405, "use POST", {"Allow": "POST"})
            return self._plain(404, "not found")
        except Exception as e:
            return self._plain(500, "server error: " + type(e).__name__)

    def do_POST(self):
        app = self.server.app
        u = urlparse(self.path)
        if u.path != "/api/event":
            if u.path in ("/", "/index.html", "/api/vocab", "/api/state", "/api/events", "/api/totals"):
                return self._plain(405, "use GET", {"Allow": "GET"})
            return self._plain(404, "not found")
        try:
            if "chunked" in self.headers.get("Transfer-Encoding", "").lower():
                self.close_connection = True
                raise Bad("Content-Length is required")
            try:
                n = int(self.headers.get("Content-Length", ""))
                if n < 0:
                    raise ValueError
            except ValueError:
                self.close_connection = True
                raise Bad("Content-Length is required")
            if n > MAX_BODY:
                try:
                    self.rfile.read(min(n, 1 << 20))   # drain so the client can read our answer
                except Exception:
                    pass
                self.close_connection = True
                raise Bad("body over 4 KB")
            raw = self.rfile.read(n)
            if len(raw) != n:
                raise Bad("body shorter than Content-Length")
            try:
                def no_const(c):
                    raise ValueError(c)
                body = json.loads(raw.decode("utf-8"), parse_constant=no_const)
            except (ValueError, UnicodeDecodeError, RecursionError):
                raise Bad("body is not valid JSON")
            ev = app.post_event(body, self.client_address[0])
            return self._send(200, ev)
        except Bad as e:
            return self._plain(400, str(e))
        except Exception as e:
            return self._plain(500, "server error: " + type(e).__name__)

    def _no(self):
        u = urlparse(self.path)
        if u.path in ("/", "/index.html", "/api/vocab", "/api/state", "/api/events", "/api/totals", "/api/event"):
            return self._plain(405, "method not allowed", {"Allow": "POST" if u.path == "/api/event" else "GET"})
        return self._plain(404, "not found")

    do_PUT = do_DELETE = do_PATCH = do_OPTIONS = do_HEAD = do_TRACE = do_CONNECT = _no

    def __getattr__(self, name):
        """Any other method (FOO, PROPFIND, ...) is 405, not the library's 501."""
        if name.startswith("do_"):
            return self._unknown_method
        raise AttributeError(name)

    def _unknown_method(self):
        self.close_connection = True
        return self._plain(405, "method not allowed", {"Allow": "GET, POST"})


class Server(ThreadingHTTPServer):
    daemon_threads = True
    request_queue_size = 64

    def __init__(self, addr, app):
        self.app = app
        super().__init__(addr, Handler)


def main():
    cfg = config_from_env()
    app = App(cfg)
    srv = Server((cfg["bind"], cfg["port"]), app)
    print("ot3-intraop on %s:%d, data %s" % (cfg["bind"], cfg["port"], cfg["data"]), flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
