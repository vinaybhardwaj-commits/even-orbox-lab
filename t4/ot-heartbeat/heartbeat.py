#!/usr/bin/env python3
"""ot-heartbeat: always-on checker for the OT2/OT3 capture systems (runs on t4).

Read-only towards pi / orbox3. Python 3 stdlib only. CLI: run-once [--no-alert], status.
Never prints or logs the ntfy URL.
"""
import argparse, fcntl, json, os, re, subprocess, sys, time, urllib.request, shutil
from datetime import datetime, timezone, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
HOST_FAIL = "C1"

REMOTE_PROBE = r'''
import json, os, re, subprocess, sys, time
cfg = json.loads(sys.argv[1])
now = time.time()
today = time.strftime("%Y-%m-%d")
yesterday = time.strftime("%Y-%m-%d", time.localtime(now - 86400))
def newest(path):
    best = None
    for dp, dn, fn in os.walk(path):
        for f in fn:
            try:
                m = os.stat(os.path.join(dp, f)).st_mtime
            except OSError:
                continue
            if best is None or m > best:
                best = m
    return best
def newest2(base):      # F5: today's directory and, just after midnight, yesterday's
    ms = [m for m in (newest(base + "/" + today), newest(base + "/" + yesterday)) if m is not None]
    return max(ms) if ms else None
out = {"epoch": now, "units": {}, "frames": {}, "labcap": {}, "errors": {}}
DEADLINE = time.time() + cfg.get("budget_s", 20)
def left(cap):
    r = DEADLINE - time.time()
    if r <= 0.5:
        raise RuntimeError("deadline")
    return min(cap, r)
def section(name, fn):
    try:
        fn()
    except BaseException as e:
        out["errors"][name] = "deadline" if str(e) == "deadline" or isinstance(e, subprocess.TimeoutExpired) else type(e).__name__
def s_units():
    for u in cfg["units"]:
        r = subprocess.run(["systemctl", "show", u + ".service", "-p", "LoadState,ActiveState"],
                           capture_output=True, text=True, timeout=left(5))
        d = dict(l.split("=", 1) for l in r.stdout.splitlines() if "=" in l)
        out["units"][u] = [d.get("LoadState", "?"), d.get("ActiveState", "?")]
def s_frames():
    for role in cfg["frames"]:
        left(1e9)
        m = newest2("/var/lib/ot-frames/%s" % role)
        out["frames"][role] = None if m is None else round(now - m, 1)
def s_labcap():
    for name in cfg["labcap"]:
        left(1e9)
        m = newest2("/var/lib/ot-labcap/%s" % name)
        out["labcap"][name] = None if m is None else round(now - m, 1)
def s_disk():
    st = os.statvfs("/")
    out["disk_free_pct"] = round(100.0 * st.f_bavail / st.f_blocks, 1)
def s_dw():
    r = subprocess.run(["sudo", "-n", "python3", "/opt/ot-device-watch/device_watch.py",
                        "--config", "/etc/ot-device-watch/config.json", "status"],
                       capture_output=True, text=True, timeout=left(12))
    out["device_watch"] = {"rc": r.returncode, "lines": [l[:120] for l in r.stdout.splitlines()[:8]]}
def s_health():
    h = {}
    try:
        h["temp_c"] = round(int(open("/sys/class/thermal/thermal_zone0/temp").read()) / 1000.0, 1)
    except Exception:
        h["temp_c"] = None
    try:
        r = subprocess.run(["vcgencmd", "get_throttled"], capture_output=True, text=True, timeout=left(5))
        h["throttled"] = int(r.stdout.split("=")[1].strip(), 16) if r.returncode == 0 and "=" in r.stdout else None
    except RuntimeError:
        raise
    except Exception:
        h["throttled"] = None
    try:
        for l in open("/proc/meminfo"):
            if l.startswith("MemAvailable:"):
                h["mem_avail_mb"] = int(l.split()[1]) // 1024
    except Exception:
        h["mem_avail_mb"] = None
    h.setdefault("mem_avail_mb", None)
    try:
        st = os.statvfs(cfg.get("vitals_path") or "/")
        h["vitals_free_pct"] = round(100.0 * st.f_bavail / st.f_blocks, 1)
    except Exception:
        h["vitals_free_pct"] = None
    out["health"] = h
def s_silent():
    sc = cfg["silent"]
    try:
        oper = open("/sys/class/net/%s/operstate" % sc["iface"]).read().strip()
    except OSError:
        oper = None
    res = {"oper": oper, "newest_age": None}
    if oper == "up":
        off = cfg.get("tz_offset_min", 330) * 60
        best = None
        for back in (0, 86400):        # F5: the new date first, then (just after midnight) the previous date
            day = time.strftime("%Y-%m-%d", time.gmtime(now + off - back))
            d = os.path.join(sc["dir"], day)
            r = subprocess.run(["sudo", "-n", "ls", "-1", d], capture_output=True, text=True, timeout=left(8))
            if r.returncode != 0 and "No such file" not in r.stderr:
                raise RuntimeError("ls rc=%d" % r.returncode)
            files = sorted(f for f in r.stdout.split() if re.fullmatch(r"raw-\d\d\.log", f))
            for f in reversed(files[-2:]):      # newest hour file; the one before it if that has no MSG yet
                t = subprocess.run(["sudo", "-n", "tail", "-c", "65536", os.path.join(d, f)],
                                   capture_output=True, text=True, errors="replace", timeout=left(8))
                if t.returncode != 0:
                    raise RuntimeError("tail rc=%d" % t.returncode)
                for l in t.stdout.splitlines():
                    m = re.match(r"### \S+ \S+ (\d+(?:\.\d+)?) MSG\b", l)
                    if m:
                        e = float(m.group(1))
                        best = e if best is None or e > best else best
                if best is not None:
                    break
            if best is not None:
                break
        res["newest_age"] = None if best is None else round(now - best, 1)
    out["silent"] = res
def s_dhcp():
    r = subprocess.run(["systemctl", "is-active", cfg["dhcp_unit"]], capture_output=True, text=True, timeout=left(5))
    out["dhcp"] = r.stdout.strip() or "unknown"
section("units", s_units)
section("frames", s_frames)
section("labcap", s_labcap)
section("disk", s_disk)
if cfg.get("device_watch"):
    section("device_watch", s_dw)
if cfg.get("health"):
    section("health", s_health)
if cfg.get("silent"):
    section("silent", s_silent)
if cfg.get("dhcp_unit"):
    section("dhcp", s_dhcp)
print(json.dumps(out))
'''


def expand(p):
    return os.path.expanduser(p)


def load_config(path=None):
    with open(path or os.path.join(HERE, "config.json")) as f:
        return json.load(f)


def ist(now, cfg):
    return datetime.fromtimestamp(now, timezone(timedelta(minutes=cfg["tz_offset_min"])))


def hm(s):
    h, m = s.split(":")
    return int(h) * 60 + int(m)


def in_quiet(now, cfg):
    t = ist(now, cfg)
    cur = t.hour * 60 + t.minute
    a, b = hm(cfg["quiet"]["start"]), hm(cfg["quiet"]["end"])
    return (a <= cur < b) if a < b else (cur >= a or cur < b)


# ---------------------------------------------------------------- checks

def R(key, ok, detail, host=None, blind=False, plain=None, label=None):
    """Result. key like 'C3.pi'; host = box this check needs (for blind suppression).
    plain = sentence for a doctor when failing; label = short noun used in 'back' messages."""
    return {"key": key, "check": key.split(".")[0], "ok": ok, "detail": detail,
            "host": host, "blind": blind, "plain": plain or detail, "label": label or key}


def ssh_probe(host, hcfg, cfg):
    """Returns (probe, err). probe None only when ssh itself failed (rc 255 or timeout)."""
    t0 = time.time()
    arg = json.dumps({"units": hcfg["units"], "frames": hcfg["frames"],
                      "labcap": hcfg["labcap"], "device_watch": hcfg.get("device_watch", False),
                      "health": bool(hcfg.get("health")), "vitals_path": hcfg.get("vitals_path"),
                      "budget_s": cfg.get("probe_budget_s", 20), "silent": hcfg.get("silent"), "dhcp_unit": hcfg.get("dhcp_unit"),
                      "tz_offset_min": cfg.get("tz_offset_min", 330)})
    script = "import sys\nsys.argv=['p',%r]\n%s" % (arg, REMOTE_PROBE)
    try:
        r = subprocess.run(["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=%d" % cfg["ssh_timeout_s"],
                            host, "python3", "-"], input=script, capture_output=True, text=True,
                           timeout=cfg["ssh_timeout_s"] + cfg.get("probe_budget_s", 20) + 6)   # remote deadline always fires first
    except subprocess.TimeoutExpired:
        return None, "timeout"
    t1 = time.time()
    if r.returncode == 255:
        return None, "ssh rc=255"
    d = None
    if r.returncode == 0:
        try:
            d = json.loads(r.stdout.strip().splitlines()[-1])
        except Exception:
            d = None
    if d is None:
        # ssh worked, the probe itself broke: host is reachable, every section fails
        d = {"epoch": time.time(), "units": {}, "frames": {}, "labcap": {},
             "errors": {k: "probe rc=%d" % r.returncode for k in ("units", "frames", "labcap", "disk", "device_watch", "health", "silent", "dhcp")}}
    d["_local_mid"] = (t0 + t1) / 2
    d["_rtt"] = t1 - t0
    return d, None


def nice(cfg, name):
    """Plain word for a unit / recording / role id: cfg["names"] first, else the id with - @ _ as spaces."""
    n = cfg.get("names", {}).get(name)
    return n if n else re.sub(r"[-@_]+", " ", name)


def hnames(host, hcfg):
    """(ot, box) plain names, e.g. ('OT3', 'OT3 Pi box')."""
    ot = hcfg.get("ot", "OT")
    return ot, hcfg.get("box", ot + " " + host)


def parse_devices(lines):
    dev = {}
    for l in lines:
        if ": " in l and not l.startswith("no state"):
            n, rest = l.split(": ", 1)
            if not re.fullmatch(r"[A-Za-z0-9_-]+", n.strip()):
                continue
            dev[n.strip()] = rest.split()[0] if rest.split() else "?"
    return dev


HEALTH_KEYS = ("C11", "C12", "C13", "C14")


def health_rows(host, hcfg, probe, errs, cfg, box):
    th = cfg.get("health", {})
    names = {"C11": "CPU temperature", "C12": "power and heat limits", "C13": "free memory", "C14": "vitals disk"}
    if "health" in errs:
        return [perr_row(errs["health"], "%s.%s" % (k, host), host, box, names[k]) for k in HEALTH_KEYS]
    h = probe.get("health") or {}
    rows = []

    def row(k, val, ok, detail, plain):
        key = "%s.%s" % (k, host)
        if val is None:
            rows.append(R(key, False, "cannot read", host, blind=True, label="%s %s" % (box, names[k])))
        else:
            rows.append(R(key, ok, detail, host, plain=plain, label="%s %s" % (box, names[k])))
    t = h.get("temp_c")
    row("C11", t, t is not None and t <= th.get("temp_max_c", 80), "%.1f C (alert above %s)" % (t or 0, th.get("temp_max_c", 80)),
        "%s is running hot (%.0f C)" % (box, t or 0))
    th_ = h.get("throttled")
    mask = th.get("throttle_mask", 15)
    row("C12", th_, th_ is not None and not (th_ & mask), "flags 0x%x (alert on mask 0x%x)" % (th_ or 0, mask),
        "%s is being slowed down (low power or too hot)" % box)
    m = h.get("mem_avail_mb")
    row("C13", m, m is not None and m >= th.get("mem_min_mb", 150), "%s MB available (alert below %s)" % (m, th.get("mem_min_mb", 150)),
        "%s is nearly out of memory (%s MB free)" % (box, m))
    v = h.get("vitals_free_pct")
    row("C14", v, v is not None and v >= th.get("vitals_min_free_pct", 10), "%s%% free (alert below %s%%)" % (v, th.get("vitals_min_free_pct", 10)),
        "%s vitals disk nearly full (%s%% free)" % (box, v))
    return rows


def perr_row(err, key, host, box, what):
    slow = err == "deadline"
    return R(key, False, "probe section health %s (%s)" % ("ran out of time" if slow else "failed", err), host,
             plain="%s: %s check %s" % (box, what, "is slow (the box answered but not in time)" if slow else "cannot be done"),
             label="%s %s" % (box, what))


def _tail_lines(path, nbytes):
    with open(path, "rb") as f:
        f.seek(0, 2)
        f.seek(max(0, f.tell() - nbytes))
        return f.read().decode("utf-8", "replace").splitlines()


def read_room(cfg, now):
    """Room state from table-watch. known: state.json readable; fresh: its last decision is recent (F2 rule);
    patient_on / since: newest cases.jsonl line (table_empty null = patient on since patient_on), else the state.json machine;
    people: people_in_room of the newest looks.jsonl line that has a table key (only a count is read)."""
    r = {"known": False, "fresh": False, "patient_on": False, "since": None, "people": None}
    tdir = expand(cfg["table_watch_dir"])
    try:
        with open(os.path.join(tdir, "state.json")) as f:
            m = json.load(f)["machine"]
        mstate, last = m["state"], float(m["last_dec_t"])
    except Exception:
        return r
    r["known"] = True
    r["fresh"] = -300 <= now - last <= cfg["table_watch_max_age_min"] * 60     # a decision time in the future is not fresh
    on = mstate == "PATIENT_ON"      # oref H1: the live machine decides; cases.jsonl may hold an open case from before a restart
    try:
        since = datetime.fromisoformat(m["on_since"]).timestamp() if m.get("on_since") else None
    except Exception:
        since = None
    try:
        ls = [l for l in _tail_lines(os.path.join(tdir, "cases.jsonl"), 8192) if l.strip()]
        c = json.loads(ls[-1])
        if on and c.get("table_empty") is None and c.get("patient_on"):
            since = datetime.fromisoformat(c["patient_on"]).timestamp()
    except Exception:
        pass
    r["patient_on"] = r["fresh"] and on
    r["since"] = since if r["patient_on"] else None
    try:
        for l in reversed(_tail_lines(os.path.join(tdir, "looks.jsonl"), 65536)):
            try:
                d = json.loads(l)
            except Exception:
                continue
            if isinstance(d, dict) and "table" in d:
                p = d.get("people_in_room")
                r["people"] = p if isinstance(p, int) and not isinstance(p, bool) else None
                break
    except Exception:
        pass
    return r


def patient_on(cfg, now=None):
    """True only when table-watch says a patient is on the table and its state is fresh."""
    return read_room(cfg, now or time.time())["patient_on"]


SILENT_DEFAULTS = {"C15": {"key": "monitor", "device": "monitor", "other": "monitor"},
                   "C16": {"key": "anaesthesia_machine", "device": "anaesthesia machine", "other": "machine"}}
DEFAULT_INTRAOP_URL = "http://100.86.4.104:8492/api/state"


def silent_cfg(hcfg):
    """hcfg["silent"] with the hb-states keys filled in for a config that predates them (oref H5)."""
    sc = hcfg["silent"]
    return {**SILENT_DEFAULTS.get(sc.get("id"), {}), "not_connected_s": 180, **sc}


def silent_row(host, hcfg, probe, errs, cfg, box, now=None):
    """C15 monitor / C16 anaesthesia machine. Device states: OK, SILENT, NOT_CONNECTED, OFF_EXPECTED, STANDBY_IDLE, BLIND
    (plus LINK_DOWN_WAIT: link down, patient on, not yet for not_connected_s)."""
    now = now or time.time()
    sc = silent_cfg(hcfg)
    ot = hcfg.get("ot", "OT")
    dev = sc.get("device", sc["name"])
    key = "%s.%s" % (sc["id"], host)
    label = "%s %s silent" % (ot, sc["name"])
    s = probe.get("silent")
    link = None if not s or s.get("oper") is None else ("up" if s["oper"] == "up" else "down")
    age = s.get("newest_age") if s else None

    rm = {}

    def mk(row, state, **kw):
        row["device"] = {"name": sc.get("key", sc["name"]), "state": state, "link": link, "last_msg_age_s": age}
        row["dev_label"] = dev
        if rm:
            row["case"] = {"on": rm["patient_on"], "since": rm["since"], "usable": rm["usable"], "ot": ot, "dev": dev}
        row.update(kw)
        return row
    if "silent" in errs:
        slow = errs["silent"] == "deadline"
        return mk(R(key, False, "probe section silent %s (%s)" % ("ran out of time" if slow else "failed", errs["silent"]), host,
                    plain="%s: %s check %s" % (box, sc["name"], "is slow (the box answered but not in time)" if slow else "cannot be done"), label=label), "BLIND")
    if link is None:
        return mk(R(key, False, "cannot read", host, blind=True, label=label), "BLIND")
    room = read_room(cfg, now)
    rm.update(patient_on=room["patient_on"], since=room["since"], usable=room["known"] and room["fresh"])
    if link == "down":
        if not room["known"] or not room["fresh"]:
            return mk(R(key, False, "link down, table watch state not usable", host, blind=True, label=label), "BLIND")
        if not room["patient_on"]:
            return mk(R(key, True, "not connected", host, label=label,
                        plain="%s off or in standby (room empty)" % dev), "OFF_EXPECTED", ok_kind="ended")
        if room["since"] is None or room["since"] > now + 60:     # oref H2: start time unknown or in the future
            return mk(R(key, False, "not connected, patient on the table (start time unknown)", host,
                        plain="%s: patient on the table but the %s is not connected to the box. Cable out, or a different %s is in use."
                              % (ot, dev, sc.get("other", dev)), label=label), "NOT_CONNECTED")
        if now - room["since"] >= sc.get("not_connected_s", 180):
            return mk(R(key, False, "not connected, patient on the table since %s" % ist(room["since"], cfg).strftime("%H:%M"), host,
                        plain="%s: patient on the table but the %s is not connected to the box. Cable out, or a different %s is in use."
                              % (ot, dev, sc.get("other", dev)), label=label), "NOT_CONNECTED", immediate=True)
        return mk(R(key, True, "not connected", host, label=label), "LINK_DOWN_WAIT", ok_kind="pending")
    # link up
    if sc.get("needs_patient") and not room["patient_on"]:
        idle = age is None or age > sc["stale_s"]
        return mk(R(key, True, "no patient on the table", host, label=label), "STANDBY_IDLE" if idle else "OK",
                  ok_kind="ended" if idle else "resumed")
    if age is not None and age <= sc["stale_s"]:
        return mk(R(key, True, "last message %ds ago (alert above %ds)" % (age, sc["stale_s"]), host, label=label), "OK", ok_kind="resumed")
    since = "nothing received today" if age is None else "last message %d min ago" % max(1, round(age / 60))
    how = " and a patient on the table" if sc.get("needs_patient") else ""
    mins = "" if age is None else " %d min" % max(1, round(age / 60))
    return mk(R(key, False, since, host,
                plain="%s %s silent%s with its cable live%s: %s" % (ot, sc["name"], mins, how, sc["fix"]), label=label), "SILENT")


def dhcp_row(host, hcfg, probe, errs, box):
    key = "C17.%s" % host
    label = "%s monitor network helper" % box
    if "dhcp" in errs:
        return R(key, False, "probe section dhcp failed (%s)" % errs["dhcp"], host,
                 plain="%s: monitor network helper check cannot be done" % box, label=label)
    st = probe.get("dhcp")
    if st is None:
        return R(key, False, "cannot read", host, blind=True, label=label)
    return R(key, st == "active", "%s is %s" % (hcfg["dhcp_unit"], st), host,
             plain="%s: the monitor network helper (DHCP) is not running" % box, label=label)


def host_check_keys(host, hcfg):
    ks = ["C2", "C3" if hcfg["frames"] else None, "C4" if hcfg["labcap"] else None,
          "C6" if hcfg.get("device_watch") else None, "C7", "C9"] + (list(HEALTH_KEYS) if hcfg.get("health") else []) \
        + ([hcfg["silent"]["id"]] if hcfg.get("silent") else []) + (["C17"] if hcfg.get("dhcp_unit") else [])
    return ["%s.%s" % (k, host) for k in ks if k]


def checks_for_host(host, hcfg, probe, err, cfg, known_unknown=None, now=None):
    out = []
    ot, box = hnames(host, hcfg)
    if probe is None:
        out.append(R("C1." + host, False, "unreachable (%s)" % err, plain="%s unreachable" % box, label=box))
        for k in host_check_keys(host, hcfg):      # F1: blind rows keep state, never deleted
            row = R(k, False, "not seen: %s unreachable" % host, host, blind=True)
            if hcfg.get("silent") and k == "%s.%s" % (hcfg["silent"]["id"], host):
                sc = silent_cfg(hcfg)
                row["device"] = {"name": sc.get("key", sc["name"]), "state": "BLIND", "link": None, "last_msg_age_s": None}
            out.append(row)
        return out
    errs = probe.get("errors", {})
    out.append(R("C1." + host, True, "ssh ok %.1fs" % probe["_rtt"], label=box))

    def perr(sec, key, what):
        slow = errs[sec] == "deadline"
        return R(key, False, "probe section %s %s (%s)" % (sec, "ran out of time" if slow else "failed", errs[sec]), host,
                 plain="%s: %s check %s" % (box, what, "is slow (the box answered but not in time)" if slow else "cannot be done"),
                 label="%s %s check" % (box, what))
    # C2 units
    if "units" in errs:
        out.append(perr("units", "C2." + host, "services"))
    else:
        bad, unknown = [], []
        for u, (load, active) in probe["units"].items():
            if load == "not-found":
                unknown.append(u)
            elif active != "active":
                bad.append(u)
        miss = ["%s (missing)" % u for u in unknown]
        r = R("C2." + host, not bad and not unknown,
              "; ".join(["%s=not active" % u for u in bad] + miss) if bad or unknown else "%d units active" % len(probe["units"]),
              host, plain="%s: %s not running" % (box, ", ".join(nice(cfg, u) for u in bad + unknown)), label="%s services" % box)
        r["unknown"] = [host + ":" + u for u in unknown]
        out.append(r)
    # C3 frames
    if hcfg["frames"]:
        if "frames" in errs:
            out.append(perr("frames", "C3." + host, "cameras"))
        else:
            bad, words = [], []
            for role, age in probe["frames"].items():
                nm = nice(cfg, role) if role not in cfg.get("roles", {}) else cfg["roles"][role]
                if age is None:
                    bad.append("%s none today" % role); words.append("%s %s: no picture today" % (ot, nm))
                elif age > cfg["frame_max_age_s"]:
                    bad.append("%s %ds old" % (role, age)); words.append("%s %s: no new picture for %d min" % (ot, nm, max(1, round(age / 60))))
            out.append(R("C3." + host, not bad, "; ".join(bad) if bad else "frames fresh " + ",".join(hcfg["frames"]),
                         host, plain="; ".join(words), label="%s cameras" % ot))
    # C4 labcap
    if hcfg["labcap"]:
        if "labcap" in errs:
            out.append(perr("labcap", "C4." + host, "lab recordings"))
        else:
            bad, words = [], []
            for name, age in probe["labcap"].items():
                if age is None:
                    bad.append("%s none today" % name); words.append("%s lab recording %s: nothing today" % (ot, nice(cfg, name)))
                elif age > cfg["labcap_max_age_s"]:
                    bad.append("%s %dm old" % (name, age // 60)); words.append("%s lab recording %s: nothing new for %d min" % (ot, nice(cfg, name), age // 60))
            out.append(R("C4." + host, not bad, "; ".join(bad) if bad else "labcap growing " + ",".join(hcfg["labcap"]),
                         host, plain="; ".join(words), label="%s lab recordings" % ot))
    # C6 device watch
    if hcfg.get("device_watch"):
        if "device_watch" in errs or "units" in errs:
            out.append(perr("device_watch" if "device_watch" in errs else "units", "C6." + host, "device watch"))
        else:
            dw = probe.get("device_watch") or {"rc": 1, "lines": []}
            unit_ok = probe["units"].get("ot-device-watch", ["", ""])[1] == "active"
            lines = dw.get("lines", [])
            has_state = bool(lines) and not lines[0].startswith("no state")   # F7: status exits 0 even with no state
            ok = unit_ok and dw["rc"] == 0 and has_state
            r = R("C6." + host, ok, lines[0] if ok else "device-watch unit_active=%s status_rc=%s state=%s" % (unit_ok, dw["rc"], has_state),
                  host, plain="%s monitor/ventilator tracker not running" % ot, label="%s device tracker" % ot)
            r["extra"] = {"devices": parse_devices(lines)}
            out.append(r)
    # C7 disk
    if "disk" in errs:
        out.append(perr("disk", "C7." + host, "disk space"))
    else:
        free = probe["disk_free_pct"]
        out.append(R("C7." + host, free > cfg["disk_min_free_pct"], "root %.0f%% free" % free, host,
                     plain="%s disk nearly full (%.0f%% free)" % (box, free), label="%s disk" % box))
    # C11-C14 Pi health (thresholds in cfg["health"])
    if hcfg.get("health"):
        out += health_rows(host, hcfg, probe, errs, cfg, box)
    if hcfg.get("silent"):
        out.append(silent_row(host, hcfg, probe, errs, cfg, box, now))
    if hcfg.get("dhcp_unit"):
        out.append(dhcp_row(host, hcfg, probe, errs, box))
    # C9 clock
    skew = probe["epoch"] - probe["_local_mid"]
    out.append(R("C9." + host, abs(skew) <= cfg["clock_max_skew_s"], "skew %+.1fs" % skew, host,
                 plain="%s clock is off by %d s" % (box, abs(skew)), label="%s clock" % box))
    return out


def newest_mtime(paths):
    best = None
    for p in paths:
        for dp, dn, fn in os.walk(p):
            for f in fn:
                try:
                    m = os.stat(os.path.join(dp, f)).st_mtime
                except OSError:
                    continue
                best = m if best is None or m > best else best
    return best


class Blind(Exception):
    """The checker itself cannot run (missing pinned script / node_modules / node): rows show blind, not failing."""


def neon_select(q, cfg):
    """Read-only query via the pinned vendor/neon-select.mjs (own node_modules; credentials never printed)."""
    script = expand(cfg["neon_select"])
    mod = os.path.join(os.path.dirname(script), "node_modules", "@neondatabase", "serverless")
    if not os.path.isfile(script) or not os.path.isdir(mod) or not shutil.which("node"):
        raise Blind("pinned neon-select not installed")
    r = subprocess.run(["node", script, q], cwd=os.path.dirname(script),
                       capture_output=True, text=True, timeout=cfg.get("neon_timeout_s", 30))
    if r.returncode:
        raise RuntimeError("neon-select rc=%d" % r.returncode)     # stderr deliberately dropped
    return json.loads(r.stdout)


def room_ot(cfg, label):
    return cfg.get("room_ot", {}).get(label, label)


def check_c5(cfg, now, neon=None):
    """C5 live: newest bench_chunk per room (ended_at age, and digital silence when levels exist)."""
    out = []
    rooms = cfg["rooms"]
    ids = ",".join("'%s'" % r for r in rooms)
    w = cfg["audio_max_age_min"]
    q = ("SELECT bs.room_id, extract(epoch from now()) dbnow, extract(epoch from max(c.ended_at)) newest, "
         "max(c.peak_level) FILTER (WHERE c.ended_at > now() - interval '%d minutes') pk, "
         "count(c.peak_level) FILTER (WHERE c.ended_at > now() - interval '%d minutes') npk "
         "FROM bench_chunk c JOIN bench_session bs ON bs.id=c.session_id "
         "WHERE bs.room_id IN (%s) AND c.started_at > now() - interval '6 hours' GROUP BY 1" % (w, w, ids))
    try:
        rows = {r["room_id"]: r for r in (neon or neon_select)(q, cfg)}
        err = None
    except Blind:
        return [R("C5." + label, False, "%s cannot run the check (pinned neon-select not installed)" % label, blind=True,
                  label="%s audio" % room_ot(cfg, label)) for label in rooms.values()]
    except Exception as e:
        rows, err = {}, type(e).__name__
    for room, label in rooms.items():
        ot = room_ot(cfg, label)
        key = "C5." + label
        nm = "%s audio" % ot
        if err:
            out.append(R(key, False, "%s cannot read recorder status (%s)" % (label, err),
                         plain="%s: cannot check whether sound is reaching the recorder" % ot, label=nm))
            continue
        r = rows.get(room)
        if r is None or r.get("newest") is None:
            out.append(R(key, False, "%s no chunk in 6h" % label, plain="%s: no sound reaching the recorder for over 6 hours" % ot, label=nm))
            continue
        age = (float(r["dbnow"]) - float(r["newest"])) / 60
        npk = int(r.get("npk") or 0)
        silent = npk > 0 and r.get("pk") is not None and float(r["pk"]) <= cfg.get("silence_peak", 0)
        if age > w:
            out.append(R(key, False, "%s newest chunk %dm old" % (label, age), plain="%s: no sound reaching the recorder for %d min" % (ot, age), label=nm))
        elif silent:
            out.append(R(key, False, "%s digital silence %dm" % (label, w), plain="%s: recorder is getting silence (no sound for %d min)" % (ot, w), label=nm))
        else:
            out.append(R(key, True, "%s newest chunk %dm old%s" % (label, age, "" if npk else " (levels not recorded)"), label=nm))
    return out


def check_c5b(cfg, now):
    """Tape-pull freshness (coarse), the old C5."""
    out = []
    t = ist(now, cfg)
    days = [t.strftime("%Y-%m-%d"), (t - timedelta(days=1)).strftime("%Y-%m-%d")]
    root = expand(cfg["tapes_root"])
    for room, label in cfg["rooms"].items():
        ot = room_ot(cfg, label)
        m = newest_mtime([os.path.join(root, room, d) for d in days])
        nm = "%s audio tape copy" % ot
        if m is None:
            out.append(R("C5b." + label, False, "%s no tape piece (coarse)" % label, plain="%s: no audio tape copied to t4" % ot, label=nm))
        else:
            age = (now - m) / 60
            out.append(R("C5b." + label, age <= cfg["tape_max_age_min"], "%s newest tape %dm old (coarse)" % (label, age),
                         plain="%s: newest audio tape copy on t4 is %d min old" % (ot, age), label=nm))
    return out


def unit_load_state(unit):
    r = subprocess.run(["systemctl", "--user", "show", unit + ".service", "-p", "LoadState,ActiveState"],
                       capture_output=True, text=True, timeout=10)
    d = dict(l.split("=", 1) for l in r.stdout.splitlines() if "=" in l)
    return d.get("LoadState", "?"), d.get("ActiveState", "?")


def check_local(cfg, now):
    out = []
    u = shutil.disk_usage("/")
    free_gb = u.free / 1e9
    min_gb = cfg.get("disk_override", {}).get("t4", {}).get("min_free_gb")
    if min_gb is not None:
        ok = free_gb >= min_gb
        out.append(R("C7.t4", ok, "root %.0f GB free (alert below %d GB)" % (free_gb, min_gb),
                     plain="t4 computer disk getting full (%.0f GB free)" % free_gb, label="t4 disk"))
    else:
        pct = 100.0 * u.free / u.total
        out.append(R("C7.t4", pct > cfg["disk_min_free_pct"], "root %.0f%% free" % pct,
                     plain="t4 computer disk getting full (%.0f%% free)" % pct, label="t4 disk"))
    bad, unknown, bad_words = [], [], []
    for unit in cfg["t4_user_units"]:
        try:
            load, active = unit_load_state(unit)
        except Exception as e:
            bad.append(unit); bad_words.append("%s cannot be checked" % nice(cfg, unit)); continue
        if load == "not-found":
            unknown.append("t4:" + unit); bad.append(unit + " (missing)"); bad_words.append("%s is missing" % nice(cfg, unit))
        elif active != "active":
            bad.append(unit); bad_words.append("%s not running" % nice(cfg, unit))
    try:
        with urllib.request.urlopen(cfg["t4_http"], timeout=5) as r:
            if r.status != 200:
                bad.append("orbox-demo http %d" % r.status); bad_words.append("demo page not answering")
    except Exception as e:
        bad.append("orbox-demo http %s" % type(e).__name__); bad_words.append("demo page not answering")
    r = R("C8.t4", not bad, "; ".join(bad) if bad else "t4 services ok",
          plain="t4 computer: %s" % ", ".join(bad_words), label="t4 services")
    r["unknown"] = unknown
    out.append(r)
    return out


def check_c10(cfg, now, unit_state=None):
    """Table watch: user unit active and looks.jsonl newer than table_watch_max_age_min."""
    tdir = expand(cfg["table_watch_dir"])
    probs, words = [], []
    try:
        load, active = (unit_state or unit_load_state)(cfg["table_watch_unit"])
        if active != "active":
            probs.append("unit %s" % active); words.append("not running")
    except Exception as e:
        probs.append("unit state %s" % type(e).__name__); words.append("cannot check")
    lp = os.path.join(tdir, "looks.jsonl")
    try:
        age = (now - os.stat(lp).st_mtime) / 60
        if age > cfg["table_watch_max_age_min"]:
            probs.append("looks.jsonl %dm old" % age); words.append("no new look at the table for %d min" % age)
    except OSError:
        probs.append("looks.jsonl missing"); words.append("no table looks recorded")
    r = R("C10.t4", not probs, "; ".join(probs) if probs else "table watch ok",
          plain="OT3 table watch: %s" % ", ".join(words), label="OT3 table watch")
    extra = {}
    try:
        ev = [json.loads(l) for l in open(os.path.join(tdir, "events.jsonl")).readlines()[-1:]]
        if ev:
            extra["state"], extra["since"] = ev[0].get("to"), ev[0].get("since")
        lk = [json.loads(l) for l in open(lp).readlines()[-1:]]
        if lk:
            extra["last_look"] = {k: lk[0].get(k) for k in ("ts", "table", "people_in_room")}
    except Exception:
        pass
    r["extra"] = {"table_watch": extra}
    return [r]


def check_intraop(cfg, now):
    """C18: the intra-op page answers within intraop_timeout_s."""
    try:
        with urllib.request.urlopen(cfg.get("intraop_url", DEFAULT_INTRAOP_URL), timeout=cfg.get("intraop_timeout_s", 3)) as r:
            ok, why = r.status == 200, "http %d" % r.status
    except Exception as e:
        ok, why = False, type(e).__name__
    return [R("C18.t4", ok, "answering" if ok else "not answering (%s)" % why, plain="Intra-op page is not answering", label="intra-op page")]


def collect(cfg, now=None):
    now = now or time.time()
    results = []
    for host, hcfg in cfg["hosts"].items():
        try:
            probe, err = ssh_probe(host, hcfg, cfg)
        except Exception as e:
            probe, err = None, "probe " + type(e).__name__
        results += checks_for_host(host, hcfg, probe, err, cfg, None, now)
    for fname in ("check_c5", "check_c5b", "check_local", "check_c10", "check_intraop"):
        try:
            results += globals()[fname](cfg, now)
        except Exception as e:     # a failing section fails only its own checks
            keys = {"check_c5": ["C5." + l for l in cfg["rooms"].values()], "check_c5b": ["C5b." + l for l in cfg["rooms"].values()],
                    "check_local": ["C7.t4", "C8.t4"], "check_c10": ["C10.t4"], "check_intraop": ["C18.t4"]}[fname]
            for k in keys:       # keep each row's state (blind), never delete it
                results.append(R(k, False, "check raised %s" % type(e).__name__, blind=True))
    return results


# ---------------------------------------------------------------- state machine

def apply_blind(results):
    """Checks that need a host whose C1 fails are blind (not ok, not fail)."""
    down = {r["key"].split(".", 1)[1] for r in results if r["check"] == HOST_FAIL and not r["ok"]}
    for r in results:
        if r["host"] in down:
            r["blind"] = True
    return down


def apply_case(st, results, now, cfg):
    """End-of-case grace (hb-endcase). Per device, st["device_case"][name] = {since, seen_ok, down_at, used}:
    seen_ok = the device was OK at some run since the current patient_on; down_at = first run that saw the link down or the data
    silent since it was last OK. A device that WAS OK this case and then goes down/silent while the patient is still on the table
    is ENDING_WAIT (row ok, no alert) for end_grace_s: the staff detach the patient, then switch off, before table watch sees the
    table empty. Table empty inside the grace -> OFF_EXPECTED. Grace over, patient still on -> NOT_CONNECTED (mid case).
    A device never OK this case, an unknown case start, and a failure that is already alerted keep the plain rules.
    oref: used = graced outage seconds already spent this case; no grace once used + this outage reaches end_grace_case_s
    (default 2 x end_grace_s). Silent with the room empty is OFF_EXPECTED only with a usable table watch."""
    grace = cfg.get("end_grace_s", 600)
    cap = cfg.get("end_grace_case_s", 2 * grace)      # oref H11: total graced outage per case, so a bouncing device cannot hide for ever
    num = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool)
    dcs = st.setdefault("device_case", {})
    if not isinstance(dcs, dict):
        dcs = st["device_case"] = {}
    for r in results:
        dv, cs = r.get("device"), r.get("case")
        if not dv:
            continue
        dc = dcs.get(dv["name"])
        if not isinstance(dc, dict) or not num(dc.get("since")):
            dc = {}                                                             # oref H12: a wrong shape starts the case clean (no grace)
        else:
            dc = {"since": dc["since"], "seen_ok": dc.get("seen_ok") is True,
                  "down_at": dc["down_at"] if num(dc.get("down_at")) else None, "used": dc["used"] if num(dc.get("used")) else 0}
        if cs and not r["blind"]:
            raw, on, since = dv["state"], cs["on"], cs["since"]
            if on and since is not None:
                if dc.get("since") is None or abs(dc["since"] - since) > 60:
                    dc = {"since": since, "seen_ok": False, "down_at": None, "used": 0}       # a new patient_on resets the case
                if raw == "OK":
                    if dc.get("down_at") is not None and dc["down_at"] <= now:
                        dc["used"] = dc.get("used", 0) + now - dc["down_at"]        # oref H11: this outage counts against the case cap
                    dc["seen_ok"], dc["down_at"] = True, None
                elif raw in ("NOT_CONNECTED", "LINK_DOWN_WAIT", "SILENT") and dc.get("seen_ok"):
                    ck = st.get("checks", {}).get(r["key"], {})
                    if not (ck.get("status") == "fail" and ck.get("alerted")):      # an alerted failure stays a failure
                        if dc.get("down_at") is None or dc["down_at"] > now:
                            dc["down_at"] = now
                        if now - dc["down_at"] < grace and dc.get("used", 0) + now - dc["down_at"] < cap:
                            end = dc["down_at"] + grace
                            dv["grace_ends"] = ist(end, cfg).isoformat()
                            dv["state"] = "ENDING_WAIT"
                            r.update(ok=True, ok_kind="pending", plain="%s: waiting for the case to end" % cs["ot"],
                                     detail="%s, waiting for the case to end (until %s)" % (
                                         "not connected" if raw != "SILENT" else "silent", ist(end, cfg).strftime("%H:%M")))
                            r.pop("immediate", None)
                        elif raw == "SILENT":
                            r["immediate"] = True              # the grace was the wait; no second debounce run
                        else:
                            dv["state"] = "NOT_CONNECTED"
                            r.update(ok=False, detail="stopped in mid case, patient still on the table", immediate=True,
                                     plain="%s: the %s stopped in mid case, patient still on the table" % (cs["ot"], cs["dev"]))
                            r.pop("ok_kind", None)
            elif not on and cs.get("usable") and raw == "SILENT" and dc.get("seen_ok"):
                # the device was OK in the case that just ended and the table watch says the room is empty (oref H13: only with a
                # usable table watch; H14: also when the silence shows only after the table emptied). Ends at the next patient_on.
                dv["state"] = "OFF_EXPECTED"
                r.update(ok=True, ok_kind="ended", detail="silent, room empty", plain="%s off or in standby (room empty)" % cs["dev"])
            if dc:
                dcs[dv["name"]] = dc
        dv["seen_ok_this_case"] = bool(dc.get("seen_ok"))


def apply_mute(results, cfg, now):
    """cfg["mute"]: [{"check": "C2", "host": "pi" (optional), "until": ISO time (required), "note": "..."}].
    A muted row is still checked and shown (state muted) but never alerts; an entry without a valid future 'until' is ignored."""
    for m in cfg.get("mute", []):
        try:
            until = datetime.fromisoformat(m["until"]).timestamp()
        except Exception:
            continue
        if now >= until:
            continue
        for r in results:
            ck, _, hst = r["key"].partition(".")
            if ck == m.get("check") and (not m.get("host") or m["host"] == hst):
                r["muted"] = True


def step(state, results, now, cfg):
    """Pure. Returns dict sent_state / unsent_state / text / events.

    sent_state is used when the message was delivered, unsent_state otherwise (alert flags do not
    advance, so the alert is retried next run; recoveries become pending).
    """
    import copy
    down = apply_blind(results)
    apply_mute(results, cfg, now)
    quiet = in_quiet(now, cfg)
    qchecks = set(cfg["quiet"]["checks"])
    st = copy.deepcopy(state)
    st.setdefault("checks", {})
    apply_case(st, results, now, cfg)
    st.setdefault("pending_recovery", [])
    st.setdefault("unknown_seen", [])
    events, new_lines, rec_lines, remind_lines = [], [], [], []
    muts = []
    seen = set()
    for r in results:
        k = r["key"]
        seen.add(k)
        c = st["checks"].setdefault(k, {"status": "ok", "fails": 0, "since": None, "alerted": False, "last_alert": None})
        c["check"] = r["check"]
        c["label"] = r.get("label", k)
        dv = r.get("device")
        if dv:
            ds = st.setdefault("device_state", {})
            if ds.get(dv["name"], {}).get("state") != dv["state"]:
                ds[dv["name"]] = {"state": dv["state"], "since": now}
        if r["blind"]:
            c["blind"] = True          # F1: status / fails / since / alerted are kept while blind
            continue
        c["blind"] = False
        if r.get("muted"):
            c["muted"] = True          # shown in status, never alerts, state kept
            continue
        c["muted"] = False
        c["detail"] = r["detail"]
        c["plain"] = r.get("plain", r["detail"])
        allowed = (not quiet) or r["check"] in qchecks
        if r["ok"]:
            if (c["status"] == "fail" and c.get("alerted") and c.get("fail_dev") == "NOT_CONNECTED"
                    and r.get("ok_kind") == "resumed"):
                c["ok_runs"] = c.get("ok_runs", 0) + 1       # oref H3: a bouncing cable is one problem, not one per bounce
                if c["ok_runs"] < cfg["debounce_runs"]:
                    continue
            c["ok_runs"] = 0
            if c["status"] == "fail":
                kind, dl = r.get("ok_kind"), r.get("dev_label")
                if kind == "ended":      # F4: the patient left, data did not resume
                    c["end_note"] = "Patient left, %s was %s until the end" % (dl, "not connected" if c.get("fail_dev") == "NOT_CONNECTED" else "silent")
                elif kind == "pending":
                    c["end_note"] = "%s was %s, now its link is down" % (dl, "not connected" if c.get("fail_dev") == "NOT_CONNECTED" else "silent")
                else:
                    c["end_note"] = None
                events.append({"t": now, "key": k, "event": "recovered", "detail": r["detail"]})
                if c["alerted"]:
                    if allowed:
                        rec_lines.append(k)
                    else:
                        muts.append(("pend", k))
                muts.append(("clear", k))
            c["status"], c["fails"], c["since"] = "ok", 0, None
            continue
        c["ok_runs"] = 0
        if c["status"] != "fail":
            c["status"], c["since"] = "fail", c.get("since") or now
            c["fails"] = 1
        else:
            c["fails"] += 1
        c["fail_dev"] = dv["state"] if dv else None
        need = 1 if r.get("immediate") else cfg["debounce_runs"]      # NOT_CONNECTED already waited its own grace
        if c["fails"] == need:
            events.append({"t": now, "key": k, "event": "failing", "detail": r["detail"]})
        if c["fails"] >= need and allowed:
            if not c["alerted"]:
                new_lines.append(k)
                muts.append(("alert", k))
            elif not quiet and c["last_alert"] is not None and now - c["last_alert"] >= cfg["remind_min"] * 60:
                remind_lines.append(k)                 # F5/6: no reminders at night
                muts.append(("alert", k))
    for k in list(st["checks"]):
        if k not in seen:
            del st["checks"][k]
    for r in results:
        for u in r.get("unknown", []):
            if u not in st["unknown_seen"]:
                st["unknown_seen"].append(u)
                events.append({"t": now, "key": r["key"], "event": "unknown unit", "detail": u})
    # F12: deferred recoveries flush only when allowed and the check is still ok now
    flush, drop = [], []
    if not quiet:
        for k in st["pending_recovery"]:
            if k in rec_lines:
                continue
            c = st["checks"].get(k)
            if c and c["status"] == "ok" and not c.get("blind"):
                flush.append(k)
            elif not c or c["status"] == "fail":
                drop.append(k)           # failing again (or gone): no "OK again"
    # blind pending stays for a later run
    plain = {r["key"]: r.get("plain", r["detail"]) for r in results}
    label = lambda k: st["checks"].get(k, {}).get("label", k)
    lines = []

    def since_hm(k):
        s = st["checks"].get(k, {}).get("since")
        return ist(s, cfg).strftime("%H:%M") if s else "?"

    def host_line(h):
        nblind = sum(1 for r in results if r["host"] == h)
        return "%s unreachable since %s; %d checks cannot be seen" % (label("C1." + h), since_hm("C1." + h), nblind)
    for h in sorted(down):
        k = "C1." + h
        if k in new_lines:
            lines.append("DOWN: " + host_line(h))
        elif k in remind_lines:
            lines.append("STILL DOWN: " + host_line(h))
    new_other = [k for k in new_lines if not k.startswith("C1.")]
    rem_other = [k for k in remind_lines if not k.startswith("C1.")]
    if new_other:
        lines.append("PROBLEM: " + "; ".join(plain[k] for k in new_other))
    if rem_other:
        lines.append("STILL FAILING: " + "; ".join(plain[k] for k in rem_other))
    recs = rec_lines + flush
    noted = [k for k in recs if st["checks"].get(k, {}).get("end_note")]
    plainrecs = [k for k in recs if k not in noted]
    if plainrecs:
        lines.append("OK again: " + ", ".join(label(k) for k in plainrecs))
    for k in noted:
        lines.append(st["checks"][k]["end_note"])
    summary_slot = None
    t = ist(now, cfg)
    for s in cfg["summary_times"]:
        mins = hm(s)
        cur = t.hour * 60 + t.minute
        slot = "%s %s" % (t.strftime("%Y-%m-%d"), s)
        if mins <= cur < mins + cfg["summary_grace_min"] and st.get("last_summary") != slot:
            summary_slot = slot
    if summary_slot:
        bad = [k for k, c in st["checks"].items() if c["status"] == "fail" and not c.get("blind") and not c.get("muted")]
        blind = [k for k, c in st["checks"].items() if c.get("blind")]
        if not bad and not blind:
            lines.append("Daily: all %d checks ok" % len(st["checks"]))
        else:
            lines.append("Daily: %d problems (%s), %d cannot be seen" % (
                len(bad), "; ".join(st["checks"][k].get("plain", k) for k in bad), len(blind)))
    text = "\n".join(lines) if lines else None

    unsent = copy.deepcopy(st)
    sent = copy.deepcopy(st)
    for kind, k in muts:
        for S in (sent, unsent):
            c = S["checks"].get(k)
            if kind == "pend":
                if k not in S["pending_recovery"]:
                    S["pending_recovery"].append(k)       # F12: kept in both, a failed send must not lose it
            elif kind == "clear" and c:
                c["alerted"], c["last_alert"] = False, None
            elif kind == "alert" and c and S is sent:
                c["alerted"], c["last_alert"] = True, now
    for k in rec_lines:                                    # recovery sent: clear flags; unsent: retry as pending
        c = sent["checks"].get(k)
        if c:
            c["alerted"], c["last_alert"] = False, None
        if k not in unsent["pending_recovery"] and k in unsent["checks"]:
            unsent["pending_recovery"].append(k)
    for S in (sent, unsent):
        S["pending_recovery"] = [k for k in S["pending_recovery"] if k not in drop]
    sent["pending_recovery"] = [k for k in sent["pending_recovery"] if k not in flush and k not in rec_lines]
    if summary_slot:
        sent["last_summary"] = summary_slot
    return {"sent_state": sent, "unsent_state": unsent, "text": text, "events": events}


# ---------------------------------------------------------------- sender

def read_ntfy_url(cfg):
    p = expand(cfg["ntfy_env"])
    with open(p) as f:
        for line in f:
            line = line.strip()
            if line.startswith("NTFY_URL="):
                return line.split("=", 1)[1].strip().strip('"').strip("'")
    raise RuntimeError("NTFY_URL missing in env file")


def send_ntfy(text, cfg, log):
    """Returns True on success; never raises, never logs the URL."""
    try:
        url = read_ntfy_url(cfg)
        req = urllib.request.Request(url, data=text.encode("utf-8"),
                                    headers={"Title": cfg["ntfy_title"]}, method="POST")
        with urllib.request.urlopen(req, timeout=10) as r:
            return 200 <= r.status < 300
    except Exception as e:
        log("send failed: %s" % type(e).__name__)
        return False


# ---------------------------------------------------------------- run

def run_once(cfg, alert=True, sender=None, collector=None, now=None):
    now = now or time.time()
    d = expand(cfg["data_dir"])
    os.makedirs(d, exist_ok=True)

    def log(msg):
        with open(os.path.join(d, "run.log"), "a") as f:
            f.write("%s %s\n" % (ist(time.time(), cfg).strftime("%Y-%m-%dT%H:%M:%S"), msg))
    lock = open(os.path.join(d, ".lock"), "w")          # F11: one run at a time
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        log("another run in progress; skipped")
        return None, None
    sp = os.path.join(d, "state.json")
    try:
        with open(sp) as f:
            state = json.load(f)
    except Exception:
        state = {}
    if not isinstance(state, dict) or not isinstance(state.get("checks", {}), dict) \
            or not isinstance(state.get("pending_recovery", []), list) or not isinstance(state.get("unknown_seen", []), list):
        state = {}                       # oref H4: wrong shape would crash every run; start clean (re-alerts once)
    results = (collector or collect)(cfg)
    out = step(state, results, now, cfg)
    text = out["text"]
    new_state = out["sent_state"]
    delivered = False
    if text and alert:
        delivered = bool((sender or send_ntfy)(text, cfg, log))
        if not delivered:
            log("alert not delivered; will retry next run")
            new_state = out["unsent_state"]
    elif text and not alert:
        new_state = out["unsent_state"]
        log("alert suppressed (--no-alert)")
    tmp = sp + ".tmp"
    with open(tmp, "w") as f:
        json.dump(new_state, f)
    os.replace(tmp, sp)
    with open(os.path.join(d, "events.jsonl"), "a") as f:
        for e in out["events"]:
            f.write(json.dumps(e) + "\n")
    write_status(cfg, d, new_state, results, now)
    nfail = sum(1 for r in results if not r["ok"] and not r["blind"])
    log("run: %d checks, %d failing, %d blind, alert=%s" % (
        len(results), nfail, sum(1 for r in results if r["blind"]), "sent" if delivered else "none"))
    return results, text


CHECK_IDS = {"C1": "host reachable by ssh", "C2": "systemd units active", "C3": "camera frames fresh",
             "C4": "lab captures growing", "C5": "room audio reaching the recorder (newest bench_chunk age / silence)",
             "C5b": "audio tape copy to t4 fresh (coarse)", "C6": "device watch running", "C7": "disk free",
             "C8": "t4 services", "C9": "clock skew vs t4", "C11": "Pi CPU temperature", "C12": "Pi throttling flag (vcgencmd get_throttled)",
             "C13": "Pi memory available", "C14": "Pi free disk on the vitals volume", "C10": "table watch running and producing looks",
             "C15": "OT3 monitor silent while its cable is live and a patient is on the table, or not connected while a patient is on the table",
             "C16": "OT3 anaesthesia machine (ventilator) silent while its cable is live, or not connected while a patient is on the table",
             "C17": "Pi monitor network helper (ot-monitor-dhcp) active", "C18": "intra-op page answering"}


def write_status(cfg, d, state, results, now):
    checks, devices, table = {}, {}, None
    for r in results:
        c = state["checks"].get(r["key"], {})
        if "extra" in r:
            for n, v in r["extra"].get("devices", {}).items():
                devices["%s:%s" % (r["key"].split(".", 1)[1], n)] = v
            if "table_watch" in r["extra"]:
                table = r["extra"]["table_watch"]
        st = "blind" if c.get("blind") or r["blind"] else "muted" if r.get("muted") else c.get("status", "ok")
        checks[r["key"]] = {"ok": r["ok"] and not r["blind"], "state": st,
                            "detail": r["detail"], "plain": None if r["ok"] else r.get("plain"),
                            "failing_since": ist(c["since"], cfg).isoformat() if c.get("since") else None}
    dstate = {}
    for r in results:
        dv = r.get("device")
        if dv:
            ent = state.get("device_state", {}).get(dv["name"], {})
            dstate[dv["name"]] = {"state": dv["state"], "since": ist(ent["since"], cfg).isoformat() if ent.get("since") else None,
                                  "link": dv["link"], "last_msg_age_s": dv["last_msg_age_s"],
                                  "seen_ok_this_case": dv.get("seen_ok_this_case", False)}
            if dv.get("grace_ends"):
                dstate[dv["name"]]["grace_ends"] = dv["grace_ends"]
    iv = cfg.get("interval_s", 180)
    doc = {"schema": "ot-heartbeat/2",
           "description": "OT2/OT3 capture system checks; one row per check id.host. state: ok|fail|blind (blind = needed host unreachable, previous state kept).",
           "check_ids": CHECK_IDS,
           "last_run": ist(now, cfg).isoformat(), "written_at": ist(time.time(), cfg).isoformat(),
           "interval_s": iv, "stale_after_s": cfg.get("stale_after_s", 3 * iv),
           "all_ok": all(v["ok"] or v["state"] == "muted" for v in checks.values()),
           "devices": devices, "device_state": dstate, "table_watch": table,
           "checks": checks}
    tmp = os.path.join(d, "status.json.tmp")
    with open(tmp, "w") as f:
        json.dump(doc, f, indent=1, sort_keys=True)
    os.replace(tmp, os.path.join(d, "status.json"))


def main(argv=None):
    ap = argparse.ArgumentParser(prog="ot-heartbeat")
    ap.add_argument("--config")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("run-once")
    p.add_argument("--no-alert", action="store_true")
    sub.add_parser("status")
    a = ap.parse_args(argv)
    cfg = load_config(a.config)
    if a.cmd == "run-once":
        results, text = run_once(cfg, alert=not a.no_alert)
        if results is None:
            print("another run in progress; skipped")
            return 0
        for r in results:
            print("%-10s %-5s %s" % (r["key"], "BLIND" if r["blind"] else "ok" if r["ok"] else "FAIL", r["detail"]))
        if text:
            print("-- message --\n" + text)
        return 0
    with open(os.path.join(expand(cfg["data_dir"]), "status.json")) as f:
        doc = json.load(f)
    print("last run %s all_ok=%s" % (doc["last_run"], doc["all_ok"]))
    for k, v in sorted(doc["checks"].items()):
        print("%-10s %-5s %s%s" % (k, v["state"], v["detail"], " since " + v["failing_since"] if v["failing_since"] else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main())
