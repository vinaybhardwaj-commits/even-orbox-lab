#!/usr/bin/env python3
"""ot3-link health writer: one JSON snapshot of PAN link, chrony and Bluetooth.

Runs every 60 s from ot3-health.timer on both hosts. Pure parsing functions
are unit tested (tests/test_ot3_health.py) against synthetic fixtures.
"""
import argparse
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import time

LINK_DOWN_ALARM_S = 600
OFFSET_ALARM_MS = 50.0
MAC_RE = re.compile(r"^[0-9A-Fa-f]{2}(:[0-9A-Fa-f]{2}){5}$")


def _f(s):
    try:
        return float(s)
    except (TypeError, ValueError):
        return None


def parse_chrony_tracking(text):
    """Parse one line of `chronyc -c tracking`. Returns dict or None.

    Fields (chronyc(1)): 0 ref-id hex, 1 ref name, 2 stratum, 3 ref time,
    4 system time offset (s), 5 last offset, 6 rms offset, 7 frequency ppm,
    8 residual freq, 9 skew, 10 root delay, 11 root dispersion,
    12 update interval, 13 leap status.
    """
    for line in (text or "").splitlines():
        parts = line.strip().split(",")
        if len(parts) < 14:
            continue
        stratum = _f(parts[2])
        offset = _f(parts[4])
        if stratum is None or offset is None:
            continue
        return {
            "ref_id": parts[0],
            "ref_name": parts[1],
            "stratum": int(stratum),
            "offset_s": offset,
            "offset_ms": abs(offset) * 1000.0,
            "rms_offset_s": _f(parts[6]),
            "root_delay_s": _f(parts[10]),
            "leap_status": parts[13],
        }
    return None


def parse_chrony_sources(text):
    """Parse `chronyc -c sources`. Returns list of dicts.

    Fields: mode (^ server, = peer, # refclock), state (* selected,
    + combined, - not combined, ? unreachable, x falseticker, ~ too variable),
    name, stratum, poll, reach (octal), lastrx, last sample offset...
    """
    out = []
    for line in (text or "").splitlines():
        parts = line.strip().split(",")
        if len(parts) < 7 or parts[0] not in ("^", "=", "#"):
            continue
        out.append({
            "mode": parts[0],
            "state": parts[1],
            "name": parts[2],
            "stratum": int(_f(parts[3]) or 0),
            "poll": int(_f(parts[4]) or 0),
            "reach": parts[5],
            "last_rx_s": _f(parts[6]),
        })
    return out


def selected_source(sources):
    for s in sources:
        if s["state"] == "*":
            return s["name"]
    return None


def parse_bt_kv(text):
    """Parse `bluetoothctl show` / `bluetoothctl info MAC` output.

    Lines look like `\\tPaired: yes`. yes/no become bool. A first line of
    `Device XX (public)` is recorded as _device. Unknown-device messages
    give {"_available": False}.
    """
    d = {}
    lines = (text or "").splitlines()
    for line in lines:
        ls = line.strip()
        if "not available" in ls or "No default controller" in ls:
            d["_available"] = False
            continue
        m = re.match(r"^(Device|Controller)\s+([0-9A-Fa-f:]{17})", ls)
        if m:
            d["_" + m.group(1).lower()] = m.group(2).upper()
            continue
        if ":" in ls and line[:1] in ("\t", " "):
            k, v = ls.split(":", 1)
            v = v.strip()
            if v in ("yes", "no"):
                d[k.strip()] = (v == "yes")
            else:
                d.setdefault(k.strip(), v)
    d.setdefault("_available", bool(d))
    return d


def parse_ping(text):
    """Return average RTT ms from ping output, or None if no reply."""
    m = re.search(r"rtt min/avg/max/\w+ = [\d.]+/([\d.]+)/", text or "")
    if m:
        return float(m.group(1))
    m = re.search(r"time[=<]([\d.]+) ?ms", text or "")
    return float(m.group(1)) if m else None


def compute_alarm(link_up, down_since, now, chrony):
    reasons = []
    if not link_up and down_since is not None and now - down_since > LINK_DOWN_ALARM_S:
        reasons.append("link_down_gt_10min")
    if chrony is None:
        reasons.append("chrony_unavailable")
    elif chrony["offset_ms"] > OFFSET_ALARM_MS:
        reasons.append("offset_gt_50ms")
    return {"active": bool(reasons), "reasons": reasons}


def update_state(state, link_up, now):
    """Track link_down_since and reconnect_count across runs."""
    st = dict(state or {})
    st.setdefault("reconnect_count", 0)
    prev_up = st.get("last_link_up")
    if link_up:
        if prev_up is False:
            st["reconnect_count"] += 1
        st["link_down_since"] = None
    else:
        if st.get("link_down_since") is None:
            st["link_down_since"] = now
    st["last_link_up"] = link_up
    return st


def sh(cmd, timeout=8):
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, check=False)
        return r.stdout
    except (OSError, subprocess.TimeoutExpired):
        return ""


def load_json(path):
    try:
        with open(path, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return {}


def atomic_write(path, obj):
    d = os.path.dirname(path) or "."
    os.makedirs(d, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=d, prefix=".health-")
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(obj, fh, indent=2, sort_keys=True)
        fh.write("\n")
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)


def stand_in_info(path="/etc/ot3-link/STAND-IN"):
    """Contents of the stand-in marker (written by --stand-in installs), else None."""
    try:
        with open(path) as fh:
            return fh.read().strip().replace("\n", "; ")
    except OSError:
        return None


def snapshot(role, peer_ip, peer_mac, state, now=None, runner=sh):
    now = time.time() if now is None else now
    rtt = parse_ping(runner(["ping", "-c", "1", "-W", "2", peer_ip], timeout=6))
    link_up = rtt is not None
    state = update_state(state, link_up, now)
    chrony = parse_chrony_tracking(runner(["chronyc", "-c", "tracking"]))
    sources = parse_chrony_sources(runner(["chronyc", "-c", "sources"]))
    bt_show = parse_bt_kv(runner(["bluetoothctl", "show"]))
    bt_peer = parse_bt_kv(runner(["bluetoothctl", "info", peer_mac])) if peer_mac else {}
    ch = None
    if chrony:
        ch = dict(chrony)
        ch["selected_source"] = selected_source(sources)
    return {
        "schema": 1,
        "ts": time.strftime("%Y-%m-%dT%H:%M:%S%z", time.localtime(now)),
        "ts_epoch": int(now),
        "role": role,
        "stand_in": stand_in_info(),
        "host": socket.gethostname(),
        "peer_ip": peer_ip,
        "link_up": link_up,
        "ping_rtt_ms": rtt,
        "link_down_since_epoch": state.get("link_down_since"),
        "reconnect_count": state["reconnect_count"],
        "chrony": ch,
        "bt_adapter": {
            "available": bt_show.get("_available", False),
            "powered": bt_show.get("Powered"),
            "discoverable": bt_show.get("Discoverable"),
            "pairable": bt_show.get("Pairable"),
        },
        "bt_peer": {
            "mac": peer_mac or None,
            "paired": bt_peer.get("Paired"),
            "trusted": bt_peer.get("Trusted"),
            "connected": bt_peer.get("Connected"),
        },
        "alarm": compute_alarm(link_up, state.get("link_down_since"), now, ch),
    }, state


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--role", default=os.environ.get("OT3_ROLE", ""), choices=["orb3", "pi"])
    ap.add_argument("--peer-ip", default=os.environ.get("OT3_PEER_IP", ""))
    ap.add_argument("--peer-mac", default=os.environ.get("OT3_PEER_MAC", ""))
    ap.add_argument("--out", default="/var/lib/ot3-link/health.json")
    ap.add_argument("--state", default="/var/lib/ot3-link/health-state.json")
    ap.add_argument("--print", action="store_true", help="also print JSON to stdout")
    a = ap.parse_args(argv)
    if not a.role or not a.peer_ip:
        ap.error("--role and --peer-ip (or OT3_ROLE / OT3_PEER_IP) are required")
    if a.peer_mac and not MAC_RE.match(a.peer_mac):
        ap.error("bad --peer-mac")
    snap, state = snapshot(a.role, a.peer_ip, a.peer_mac, load_json(a.state))
    atomic_write(a.out, snap)
    atomic_write(a.state, state)
    if a.print:
        print(json.dumps(snap, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
