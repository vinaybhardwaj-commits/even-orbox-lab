"""Shared parsing for the OT3 HL7 vitals feed (raw listener logs -> typed records). No network, no side effects.

Time base: OUR receipt epoch (t_recv). The monitor labels its local IST clock as +0000, so MSH-7 is read as an
IST wall clock (zone label ignored) and kept only as a second field (t_mon) to estimate monitor-minus-receipt."""
import calendar, gzip, hashlib, math, re, statistics, time
from datetime import datetime, timedelta, timezone

IST = timezone(timedelta(hours=5, minutes=30))
HEADER = re.compile(r"^### (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) (\d+(?:\.\d+)?) (MSG|CONNECT|CLOSE|ERR|LISTEN|PARTIAL|STOP)(?: (.*))?$")
INVALID_SAMPLE = 32767
SESSION_JOIN_S = 2.0          # CONNECTs closer than this belong to one monitor session (data + alarm connections)


def ist_str(t): return datetime.fromtimestamp(t, IST).strftime("%Y-%m-%d %H:%M:%S")
def ist_day(t): return datetime.fromtimestamp(t, IST).strftime("%Y-%m-%d")
def ist_hhmm(t): return datetime.fromtimestamp(t, IST).strftime("%H:%M")


def mon_epoch(stamp):
    """MSH-7 / OBR-7 -> epoch reading the wall clock as IST. Handles 20261110130620000+0000 (1.0) and 20261110135606.0000+0000 (1.2)."""
    m = re.match(r"^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(?:\.?(\d+))?", stamp or "")
    if not m: return None
    y, mo, d, h, mi, s = (int(x) for x in m.groups()[:6])
    frac = m.group(7) or ""
    sec = calendar.timegm((y, mo, d, h, mi, s)) - 5.5 * 3600
    return sec + (int(frac) / 10 ** len(frac) if frac else 0.0)


def proto_of(msh7, res_code=None):
    """'1.2' if MSH-7 has a dotted fraction or the resolution attribute is code 67917; '1.0' otherwise."""
    if res_code == "67917" or (msh7 and re.search(r"\d\.\d", msh7)): return "1.2"
    return "1.0"


def read_records(path, host):
    """Yield dict records from one raw-HH.log. kind in MSG/CONNECT/CLOSE/ERR/LISTEN. Unparseable '###' headers come as kind 'UNPARSED'.
    A MSG whose body is shorter than its declared byte count (less the trailing \\r) is flagged truncated=True."""
    opener = gzip.open if str(path).endswith(".gz") else open
    with opener(path, "rb") as f: text = f.read().decode("utf-8", "replace")
    cur, body = None, []
    def flush():
        if cur is None: return None
        r = dict(cur); b = list(body)
        if r["kind"] in ("MSG", "PARTIAL"):
            while b and b[-1] == "": b.pop()
            while b and b[0] == "": b.pop(0)
            r["text"] = "\n".join(b)
            r["truncated"] = r["kind"] == "MSG" and len(r["text"].encode("utf-8", "replace")) + 1 < r["nbytes"]   # +1: the trailing segment \r
        return r
    out = []
    for line in text.split("\n"):
        if line.startswith("### "):
            r = flush()
            if r: out.append(r)
            m = HEADER.match(line)
            if not m:
                cur, body = {"kind": "UNPARSED", "line": line[:200], "host": host, "file": path}, []
                continue
            wall, ep, kind, rest = m.groups(); rest = rest or ""
            cur = {"kind": kind, "host": host, "file": path, "t_recv": float(ep), "wall": wall, "rest": rest}
            cm = re.search(r"\bconn=(\S+)", rest)
            cur["conn_no"] = cm.group(1) if cm else None          # '<start-epoch>-<n>' (listener v3), '<n>' (v2) or None (seed)
            cur["clock_unsynced"] = bool(re.search(r"\bclock_unsynced\b", rest))
            if kind in ("MSG", "PARTIAL"):
                nm = re.match(r"(\d+)", rest); cur["nbytes"] = int(nm.group(1)) if nm else 0
            body = []
        elif cur is not None:
            body.append(line)
    r = flush()
    if r: out.append(r)
    return out


class SessionTracker:
    """Gives every record a session id. With conn=N (listener v2) it is exact: <host>:c<N>. Older logs have no id, so a session is
    the group of CONNECTs within SESSION_JOIN_S of each other (reset by LISTEN); data and alarm streams are told apart by message type."""
    def __init__(self, host): self.host, self.n, self.last_connect, self.cur = host, 0, None, f"{host}:s0"
    def feed(self, r):
        k = r["kind"]
        if k == "LISTEN": self.last_connect = None; self.n += 1; self.cur = f"{self.host}:s{self.n}"
        elif k == "CONNECT" and r.get("conn_no") is None:
            if self.last_connect is None or r["t_recv"] - self.last_connect > SESSION_JOIN_S:
                self.n += 1; self.cur = f"{self.host}:s{self.n}"
            self.last_connect = r["t_recv"]
        if r.get("conn_no") is not None: r["session"] = f"{self.host}:c{r['conn_no']}"
        else: r["session"] = self.cur
        return r


def sha256_file(path, chunk=1 << 20):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(chunk), b""): h.update(b)
    return h.hexdigest()


def comp(field, i):
    p = field.split("^")
    return p[i] if len(p) > i else ""


def parse_message(text):
    """HL7 text (segments on \\n) -> dict(msh, ctrl_id, mtype, mon7, obr[], obx[], pid_present). Unknown segments ignored."""
    segs = [s for s in text.replace("\r", "\n").split("\n") if s]
    out = {"ctrl_id": "", "mtype": "", "mon7": "", "obr": [], "obx": [], "pid_present": False, "ok": False}
    for s in segs:
        f = s.split("|")
        if f[0] == "MSH":
            out["mon7"] = f[6] if len(f) > 6 else ""; out["mtype"] = comp(f[8], 0) + "^" + comp(f[8], 1) if len(f) > 8 else ""
            out["ctrl_id"] = f[9] if len(f) > 9 else ""; out["ok"] = True
        elif f[0] == "PID":
            # Only presence is recorded; the segment text goes to *.admin.* files only (pid_seg).
            g = lambda i: f[i] if len(f) > i else ""
            out["pid_present"] = any(x.replace("^", "").strip() for x in (comp(g(2), 0), comp(g(3), 0), "".join(comp(g(5), i) for i in range(6)), g(7), g(8)))
            out["pid_seg"] = s
        elif f[0] == "OBR":
            g = lambda i: f[i] if len(f) > i else ""
            par = g(29)                       # OBR-29 parent: <placer>^<filler id&ns&univ&type>; the filler's first sub-component is the parent's OBR-3 id
            out["obr"].append({"code": comp(g(4), 0), "name": comp(g(4), 1), "t0": g(7), "t1": g(8), "filler": comp(g(3), 0),
                               "parent_filler": (comp(par, 1).split("&")[0] or comp(par, 0).split("&")[0]) if par else ""})
        elif f[0] == "OBX":
            g = lambda i: f[i] if len(f) > i else ""
            out["obx"].append({"seq": g(1), "vtype": g(2), "code": comp(g(3), 0), "name": comp(g(3), 1), "subid": g(4), "val": g(5),
                               "unit_code": comp(g(6), 0), "unit": comp(g(6), 1), "flags": g(8), "status": g(11), "t_obs": g(14)})
    return out


def to_float(s):
    try:
        v = float(s)
        return v if v == v and abs(v) != float("inf") else None
    except (TypeError, ValueError): return None


def split_obx(msg):
    """Split OBX rows of an R01 into waveform channels (NA type, with their sub-OBX attributes) and numeric/other rows.
    Sub-OBX = sub-id extends a channel/numeric parent's sub-id by one more component. Nothing is dropped: unknown rows stay in 'numerics'."""
    parents = {}
    chans, nums, attrs = [], [], []
    for o in msg["obx"]:
        if o["vtype"] == "NA":
            c = dict(o); c["attrs"] = {}; parents[o["subid"]] = c; chans.append(c)
    for o in msg["obx"]:
        if o["vtype"] == "NA": continue
        pid = o["subid"].rsplit(".", 1)[0] if o["subid"].count(".") >= 4 else None
        if pid in parents: parents[pid]["attrs"][o["name"]] = o
        elif o["subid"].count(".") >= 4: attrs.append(o)       # attribute of a non-waveform parent: kept, not a measurement
        else: nums.append(o)
    return chans, nums, attrs


# ---- one validity function for the whole tree (numerics.jsonl `valid` and the patient-connected rule both call it) ----
# Plausibility ranges (inclusive) by MDC name; anything parseable but outside is NOT valid. Names not listed only have to avoid the sentinels.
SENTINELS = {32767, -32768, 8388607, -8388608, 65535, 2147483647, -2147483648}
PLAUSIBLE = [(r"SAT_O2", 50, 100),                                          # SpO2 %
             (r"PULS_RATE|ECG_CARD_BEAT_RATE|ECG_HEART_RATE", 20, 300),     # PR / ECG HR per min
             (r"RESP_RATE", 4, 80),                                         # RR per min (airway and pleth-derived)
             (r"CO2_ET|ETCO2", 5, 250),                                     # etCO2 mmHg (>= 5: room air with a CO2 module reads 0-1)
             (r"PRESS_.*(CUFF|NONINV).*SYS", 40, 300)]                      # NIBP systolic mmHg


def valid_value(name, val):
    v = to_float(val)
    if v is None or v in SENTINELS: return False
    for pat, lo, hi in PLAUSIBLE:
        if re.search(pat, name or ""): return lo <= v <= hi
    return True


def numeric_valid(o): return valid_value(o["name"], o["val"])


def median_p95(xs):
    if not xs: return None, None
    s = sorted(xs); i = min(len(s) - 1, int(round(0.95 * (len(s) - 1))))
    return statistics.median(s), s[i]
