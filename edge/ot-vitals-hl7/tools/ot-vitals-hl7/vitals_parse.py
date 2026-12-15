#!/usr/bin/env python3
"""vitals_parse.py --day D : raw listener logs (all hosts) -> ~/eta-data/ot3-vitals/<day>/

Writes numerics.jsonl alarms.jsonl alarm_pairs.jsonl waveforms/<channel>-<HH>.npz events.jsonl patient.jsonl day.json RESULT.md
(and pid.admin.jsonl only if a message carried patient demographics). Idempotent; raw is never modified; rerun overwrites the outputs.
Time base = our receipt epoch. De-duplication across hosts: key (MSH-10 control id, MSH-7, message type, sha1 of the body) - a connection id
cannot be part of the key because the same monitor message re-pulled from the other host would carry a different one."""
import argparse, collections, glob, hashlib, json, os, re, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import vitals_core as vc

HOME = os.path.expanduser("~")
RAW_ROOT = os.path.join(HOME, "eta-data/ot3-vitals/raw")
OUT_ROOT = os.path.join(HOME, "eta-data/ot3-vitals")
HOSTS = ("orbox3", "pi")
GAP_S = 15.0

BOOT_GAP_S = 60.0         # a gap > 60 s followed by a CONNECT = the monitor was off / rebooted: a new "boot" (clock offsets, alarm ids, slot phase are per boot)
RECONNECT_S = 3.0         # an alarm start within 3 s after a CONNECT is the monitor re-announcing an active alarm, not an onset

# ---- patient-connected rule (amendment 1 + fix1 F4/F5): all constants here; plausibility ranges live in vitals_core.PLAUSIBLE ----
PATIENT_CFG = dict(
    slot_s=10.0,         # the monitor reports every 10 s: one slot per report period; a slot without a fresh valid anchor parameter is empty
    window=6, need=4,    # connected when >= 4 of the last 6 slots hold a fresh valid patient parameter
    end_empty_slots=12,  # ... ends after 12 consecutive empty slots (120 s)
    fresh_s=30.0,        # fresh = OBX-14 (monitor time, corrected by the per-boot offset) within 30 s of receipt; stale values never count
    edge_s=60.0,         # look for Standby/sensor-off alarms within +-60 s of each edge
    # parameters that need a patient (matched on the MDC name); validity/ranges come from vitals_core.valid_value
    param_re=r"(SAT_O2|PULS_RATE|ECG_CARD_BEAT_RATE|ECG_HEART_RATE|PRESS_.*(CUFF|NONINV).*SYS|RESP_RATE|CO2_ET|ETCO2)",
    # a slot is valid only with one of these: PR or RR alone is not enough (a dangling probe can throw a pulse rate)
    anchor_re=r"(SAT_O2|ECG_CARD_BEAT_RATE|ECG_HEART_RATE|CO2_ET|ETCO2|PRESS_.*(CUFF|NONINV).*SYS)",
    off_alarm_re=r"(STAT_OFF|STANDBY|SENSOR_OFF|LEAD_OFF|PROBE_OFF|SENSOR_DISCON|_OFF$)",
)


def msg_category(msg, chans, nums):
    if msg["mtype"].startswith("ORU^R40"): return "alarm"
    if chans and not nums: return "waveform"
    if nums and not chans: return "numerics"
    if chans and nums: return "mixed"
    return "other"


def iter_hours(raw_root, day, hosts):
    hrs = set()
    for h in hosts:
        for p in glob.glob(os.path.join(raw_root, h, day, "raw-*.log")) + glob.glob(os.path.join(raw_root, h, day, "raw-*.log.gz")):
            m = re.search(r"raw-(\d\d)\.log(\.gz)?$", p)
            if m: hrs.add(m.group(1))
    return sorted(hrs)


def raw_path(raw_root, h, day, hh):
    for suf in (".log", ".log.gz"):
        p = os.path.join(raw_root, h, day, f"raw-{hh}{suf}")
        if os.path.exists(p): return p
    return None


# ---------------- monitor boots ----------------
def find_boots(data_times, connect_times, gap=BOOT_GAP_S, listen_times=()):
    """-> (boot_starts, closers). boot_starts: sorted epoch of the first data message of every boot. closers: every data gap > `gap` as
    (gap_start, gap_end, new_boot) where new_boot = a CONNECT arrived inside the gap (monitor came back on a fresh connection).
    connect_times / listen_times: epochs, or (epoch, host) pairs. A CONNECT on a host whose own listener (re)started inside the gap (a LISTEN record
    of that host in the gap) is the monitor reconnecting to a NEW LISTENER, not a monitor boot: it does not start a boot (fix2 N2)."""
    pair = lambda x: x if isinstance(x, (tuple, list)) else (x, None)
    conns, listens = [pair(x) for x in connect_times], [pair(x) for x in listen_times]
    ts = sorted(data_times); starts, closers = ([ts[0]] if ts else []), []
    for a, b in zip(ts, ts[1:]):
        if b - a > gap:
            restarted = {h for t, h in listens if a <= t <= b}
            nb = any(a <= t <= b and h not in restarted for t, h in conns)
            closers.append((a, b, nb))
            if nb: starts.append(b)
    return starts, closers


def boot_of(starts, t):
    import bisect
    return max(0, bisect.bisect_right(starts, t) - 1)


# ---------------- alarms ----------------
def alarm_row(msg, rec, proto):
    o = {x["name"]: x for x in msg["obx"]}
    ev = next((x for x in msg["obx"] if x["name"] == "MDC_EVT_ALARM"), None)
    obr = msg["obr"][0] if msg["obr"] else {}
    row = {"t_recv": rec["t_recv"], "t_recv_ist": vc.ist_str(rec["t_recv"]), "t_mon": msg["mon7"], "host": rec["host"], "conn": rec["session"],
           "ctrl_id": msg["ctrl_id"], "proto": proto, "event_code": vc.comp(ev["val"], 0) if ev else "", "event_name": vc.comp(ev["val"], 1) if ev else "",
           "subid": ev["subid"] if ev else "", "flags": ev["flags"] if ev else "", "filler": obr.get("filler", ""), "parent_filler": obr.get("parent_filler", "")}
    row["alarm_key"] = row["event_name"] or ("code:" + row["event_code"])           # same MDC name in 1.0 and 1.2 -> one key (raw codes differ: LEAD_OFF 196680 vs 196880)
    val = lambda n: o[n]["val"] if n in o else ""
    row.update(phase=val("MDC_ATTR_EVENT_PHASE"), state=val("MDC_ATTR_ALARM_STATE"), inactivation=val("MDC_ATTR_ALARM_INACTIVATION_STATE"),
               priority=val("MDC_ATTR_ALARM_PRIORITY"), atype=val("MDC_ATTR_ALERT_TYPE"), source=vc.comp(val("MDC_ATTR_ALERT_SOURCE"), 1))
    known = {"MDC_EVT_ALARM", "MDC_ATTR_EVENT_PHASE", "MDC_ATTR_ALARM_STATE", "MDC_ATTR_ALARM_INACTIVATION_STATE", "MDC_ATTR_ALARM_PRIORITY",
             "MDC_ATTR_ALERT_TYPE", "MDC_ATTR_ALERT_SOURCE"}
    row["extra"] = {x["name"]: x["val"] for x in msg["obx"] if x["name"] not in known}
    return row


def pair_alarms(rows, boot_fn=lambda t: 0, closers=(), data_end=None):
    """One row per alarm episode, paired across hosts and protocols within one monitor boot.
    start opens a pair (a second start of the same alarm_key while open is a refresh: repeats += 1, and its filler id joins the pair).
    end closes the open pair of the SAME alarm_key whose (connection, filler id) list includes the end's (connection, OBR-29 parent filler) - filler ids restart per connection, so the exact connection wins; failing that the filler number alone within the same alarm_key (a reconnect leaves the parent naming the original filler); an end WITH a parent reference never
    falls back to another pair (orphan if nothing is named). An end without one closes the most recent open pair with the same alarm_key.
    A start still open at the next data gap > 60 s is closed there (`monitor_off` if the monitor reconnected after the gap, else `link_lost`);
    at the end of the day's data it is closed with `end_of_data` (open_at_end_of_data). Closed-by-gap pairs keep open=True: they never had an end."""
    open_, pairs = [], []
    for r in sorted(rows, key=lambda r: r["t_recv"]):
        b = boot_fn(r["t_recv"])
        if r["phase"] == "start":
            p = next((q for q in reversed(open_) if q["boot"] == b and q["alarm_key"] == r["alarm_key"]), None)
            if p is not None:
                p["repeats"] += 1; p["fillers"].append(r["filler"]); p["filler_keys"].append((r.get("conn"), r["filler"]))
                if r["start_at_connect"]: p["reannouncements"] += 1
                else: p["restarts_not_at_connect"] += 1
                continue
            p = {"alarm_key": r["alarm_key"], "event_name": r["event_name"], "event_codes": [r["event_code"]], "hosts": [r["host"]], "boot": b, "priority": r["priority"], "atype": r["atype"],
                 "t_start": r["t_recv"], "t_start_ist": r["t_recv_ist"], "start_ctrl_id": r["ctrl_id"], "fillers": [r["filler"]], "filler_keys": [(r.get("conn"), r["filler"])], "start_at_connect": r["start_at_connect"],
                 "kind": "reannouncement" if r["start_at_connect"] else "onset", "t_end": None, "t_end_ist": None, "duration_s": None, "open": True,
                 "closed_reason": None, "t_closed": None, "open_at_end_of_data": False, "repeats": 0, "reannouncements": 0, "restarts_not_at_connect": 0}
            open_.append(p); pairs.append(p)
        elif r["phase"] == "end":
            if r["parent_filler"]:
                cand = [q for q in reversed(open_) if q["boot"] == b and q["alarm_key"] == r["alarm_key"]]            # the same alarm only
                p = (next((q for q in cand if (r.get("conn"), r["parent_filler"]) in q["filler_keys"]), None)       # (connection, filler) exact first
                     or next((q for q in cand if r["parent_filler"] in q["fillers"]), None))                       # else the filler number alone: after a reconnect the parent still names the ORIGINAL filler (real 10 Nov 13:55:18)
            else:
                p = next((q for q in reversed(open_) if q["boot"] == b and q["alarm_key"] == r["alarm_key"]), None)
            if p is None:
                pairs.append({"alarm_key": r["alarm_key"], "event_name": r["event_name"], "event_codes": [r["event_code"]], "hosts": [r["host"]], "boot": b, "priority": r["priority"],
                              "atype": r["atype"], "t_start": None, "t_start_ist": None, "t_end": r["t_recv"], "t_end_ist": r["t_recv_ist"], "duration_s": None, "open": False,
                              "orphan_end": True, "closed_reason": "end", "parent_filler": r["parent_filler"], "repeats": 0, "kind": "orphan_end"})
                continue
            open_.remove(p)
            if r["event_code"] not in p["event_codes"]: p["event_codes"].append(r["event_code"])
            if r["host"] not in p["hosts"]: p["hosts"].append(r["host"])
            p.update(t_end=r["t_recv"], t_end_ist=r["t_recv_ist"], duration_s=round(r["t_recv"] - p["t_start"], 3), open=False, closed_reason="end", t_closed=r["t_recv"],
                     duration_is_lower_bound=bool(p["start_at_connect"]))
    for p in open_:
        gap = next((g for g in sorted(closers) if g[0] >= p["t_start"]), None)
        if gap is not None:
            p["t_closed"] = gap[0]; p["closed_reason"] = "monitor_off" if gap[2] else "link_lost"
        else:
            p["t_closed"] = max(data_end or p["t_start"], p["t_start"]); p["closed_reason"] = "end_of_data"; p["open_at_end_of_data"] = True
        p["observed_s"] = round(p["t_closed"] - p["t_start"], 3)
    return pairs


# ---------------- patient-connected ----------------
def patient_params(report, offset, cfg=PATIENT_CFG):
    """-> (valid_fresh_names, anchor_ok). report: {t, params:{name:(val, t_obs_epoch|None)}}."""
    names = []
    for n, (v, tobs) in report["params"].items():
        if not re.search(cfg["param_re"], n or ""): continue
        if not vc.valid_value(n, v): continue
        if tobs is None or abs(report["t"] - (tobs - offset)) > cfg["fresh_s"]: continue        # stale (a resent NIBP keeps its old OBX-14) or unstamped
        names.append(n)
    return sorted(names), any(re.search(cfg["anchor_re"], n) for n in names)


def patient_intervals(reports, alarms, link_events, cfg=PATIENT_CFG, data_end=None, boot_fn=lambda t: 0, offset_fn=lambda t: 0.0):
    """reports: [{t, host, params:{name:(value_str, t_obs_epoch)}}] one per numerics message (after de-dup). 10 s slots per monitor boot (slot centres at the
    boot's report phase); a slot is valid when it holds a fresh valid anchor parameter; connected at >= need valid among the last `window` slots (missing slots
    count as empty); ends after `end_empty_slots` consecutive empty slots. Returns (intervals, valid_slots_outside_intervals)."""
    import math
    reports = sorted(reports, key=lambda r: r["t"]); S = cfg["slot_s"]
    by_boot = collections.defaultdict(list)
    for r in reports: by_boot[boot_fn(r["t"])].append(r)
    slots = {}                                   # centre time -> {"valid": bool, "names": set, "t": first valid report time}
    for b, rs in by_boot.items():
        ang = [2 * math.pi * (r["t"] % S) / S for r in rs]
        phase = (math.atan2(sum(math.sin(a) for a in ang), sum(math.cos(a) for a in ang)) % (2 * math.pi)) * S / (2 * math.pi)
        for r in rs:
            k = math.floor((r["t"] - phase) / S + 0.5); c = round(phase + S * k, 3)
            sl = slots.setdefault((b, c), {"valid": False, "names": set(), "t": None, "c": c})
            names, anchor = patient_params(r, offset_fn(r["t"]), cfg)
            if anchor:
                if not sl["valid"]: sl["t"] = r["t"]
                sl["valid"] = True; sl["names"].update(names)
    order = sorted(slots.values(), key=lambda s: s["c"])
    out, cur, win, empty, prev_c, in_iv = [], None, [], 0, None, set()
    def push(sl, c):
        nonlocal cur, win, empty
        win = (win + [sl])[-cfg["window"]:]
        if cur is not None:
            if sl["valid"]:
                cur["last_valid"] = sl["t"]; cur["n_valid_slots"] += 1; empty = 0
                for n in sl["names"]: cur["live"][n] = cur["live"].get(n, 0) + 1
                in_iv.add(c)
            else:
                empty += 1
                if empty >= cfg["end_empty_slots"]: out.append(cur); cur = None; win = []
            return
        good = [w for w in win if w["valid"]]
        if len(good) >= cfg["need"]:
            live = {}
            for w in good:
                for n in w["names"]: live[n] = live.get(n, 0) + 1
                in_iv.add(w["c"])
            cur = {"first_valid": good[0]["t"], "last_valid": good[-1]["t"], "n_valid_slots": len(good), "live": live}; empty = 0
    for sl in order:
        if prev_c is not None:
            for _ in range(min(cfg["end_empty_slots"] + cfg["window"], max(0, round((sl["c"] - prev_c) / S) - 1))): push({"valid": False, "names": set(), "t": None, "c": None}, None)
        push(sl, sl["c"]); prev_c = sl["c"]
    if cur is not None: out.append(cur)
    for i in out:
        i["t_start"], i["t_end"] = i["first_valid"], i["last_valid"]
        i["t_start_ist"], i["t_end_ist"] = vc.ist_str(i["t_start"]), vc.ist_str(i["t_end"])
        i["duration_s"] = round(i["t_end"] - i["t_start"], 3)
        i["params_live"] = sorted(i["live"]); i["valid_slots_per_param"] = dict(sorted(i["live"].items()))
        lim = i["last_valid"] + cfg["end_empty_slots"] * S
        if any(i["last_valid"] < t <= lim + 5 for t in link_events): i["end_reason"] = "link_or_monitor_off"
        elif data_end is not None and lim > data_end: i["end_reason"] = "end_of_data"
        else: i["end_reason"] = "no_valid_%ds" % (cfg["end_empty_slots"] * S)
        for edge, t0 in (("start", i["t_start"]), ("end", i["t_end"])):
            near = [{"t_ist": vc.ist_str(a["t_recv"]), "name": a["event_name"], "phase": a["phase"], "priority": a["priority"],
                     "at_connect": a.get("start_at_connect", False)}
                    for a in alarms if abs(a["t_recv"] - t0) <= cfg["edge_s"] and re.search(cfg["off_alarm_re"], a["event_name"])]
            i["edge_alarms_" + edge] = near; i["standby_or_sensor_off_at_" + edge] = bool(near)
        del i["live"], i["first_valid"], i["last_valid"]
    return out, sum(1 for s in order if s["valid"] and s["c"] not in in_iv)


def write_jsonl(path, rows):
    with open(path, "w") as f:
        for r in rows: f.write(json.dumps(r, ensure_ascii=False, sort_keys=False) + "\n")


def flush_waveforms(wf, outdir, hh):
    n = 0
    os.makedirs(os.path.join(outdir, "waveforms"), exist_ok=True)
    for ch, w in wf.items():
        blens = np.array([len(s) for s in w["samples"]], dtype=np.int32)
        flat = np.concatenate(w["samples"]) if w["samples"] else np.zeros(0, np.int64)
        np.savez_compressed(os.path.join(outdir, "waveforms", f"{ch}-{hh}.npz"), samples=flat.astype(np.int16), block_len=blens,
                            invalid=(flat == vc.INVALID_SAMPLE), block_t_recv=np.array(w["t_recv"]), block_t_mon=np.array(w["t_mon"], dtype="f8"),
                            samp_rate=np.array(w["rate"], dtype="f4"), resolution=np.array(w["res"], dtype="f8"), inop=np.array(w["inop"], dtype="f8"),
                            host=np.array(w["host"]), channel=np.array(ch))
        n += 1
    return n


def to_ints(s):
    return np.array([int(float(x)) if x.strip() not in ("", "-") else vc.INVALID_SAMPLE for x in s.split("^")], dtype=np.int64)


def run(day, raw_root=RAW_ROOT, out_root=OUT_ROOT, hosts=HOSTS):
    outdir = os.path.join(out_root, day); os.makedirs(outdir, exist_ok=True)
    for old in glob.glob(os.path.join(outdir, "waveforms", "*.npz")): os.remove(old)
    trackers = {h: vc.SessionTracker(h) for h in hosts}
    seen = set()
    counts = collections.defaultdict(lambda: collections.Counter())
    numerics, alarms, events, reports, pid_rows, unparsed = [], [], [], [], [], []
    data_times = {h: [] for h in hosts}
    meta = []                                         # (t_recv, host, mon - recv)
    proto_counts = collections.Counter()
    wf_blocks = collections.Counter()
    for hh in iter_hours(raw_root, day, hosts):
        wf = {}
        for h in hosts:
            p = raw_path(raw_root, h, day, hh)
            if p is None: continue
            for r in vc.read_records(p, h):
                if r["kind"] == "UNPARSED":
                    counts[h]["unparsed_header"] += 1; unparsed.append({"host": h, "file": os.path.basename(p), "line": r["line"][:120]}); continue
                trackers[h].feed(r)
                if r.get("clock_unsynced"): counts[h]["clock_unsynced"] += 1
                if r["kind"] not in ("MSG", "PARTIAL"):
                    events.append({"t_recv": r["t_recv"], "t_recv_ist": vc.ist_str(r["t_recv"]), "host": h, "kind": r["kind"], "detail": r["rest"][:200], "conn": r["session"]})
                    counts[h][r["kind"]] += 1; continue
                if r["kind"] == "PARTIAL":
                    counts[h]["partial"] += 1
                    events.append({"t_recv": r["t_recv"], "t_recv_ist": vc.ist_str(r["t_recv"]), "host": h, "kind": "PARTIAL", "detail": f"{r['nbytes']} bytes of an unfinished frame", "conn": r["session"]})
                    continue
                if r["truncated"]:
                    counts[h]["truncated"] += 1
                    events.append({"t_recv": r["t_recv"], "t_recv_ist": vc.ist_str(r["t_recv"]), "host": h, "kind": "TRUNCATED_MSG",
                                   "detail": "declared %d bytes, got %d" % (r["nbytes"], len(r["text"].encode())), "conn": r["session"]})
                    continue
                msg = vc.parse_message(r["text"])
                if not msg["ok"]:
                    counts[h]["unparsed_msg"] += 1; unparsed.append({"host": h, "file": os.path.basename(p), "line": r["text"][:100].replace("\n", " ")}); continue
                key = (msg["ctrl_id"], msg["mon7"], msg["mtype"], hashlib.sha1(r["text"].encode()).hexdigest())
                if key in seen:
                    counts[h]["duplicate"] += 1; continue
                seen.add(key)
                chans, nums, _attrs = vc.split_obx(msg)
                cat = msg_category(msg, chans, nums)
                counts[h]["msg_" + cat] += 1
                if vc.ist_day(r["t_recv"]) != day: counts[h]["other_day"] += 1
                res_code = next((c["attrs"]["MDC_ATTR_NU_MSMT_RES"]["code"] for c in chans if "MDC_ATTR_NU_MSMT_RES" in c["attrs"]), None)
                proto = vc.proto_of(msg["mon7"], res_code); proto_counts[(h, proto)] += 1
                stream = "alarm" if cat == "alarm" else "data"
                sess = r["session"] if r.get("conn_no") is not None else r["session"] + "/" + stream
                te = vc.mon_epoch(msg["mon7"])
                if te is not None: meta.append((r["t_recv"], h, te - r["t_recv"]))
                if msg["pid_present"]: pid_rows.append({"t_recv_ist": vc.ist_str(r["t_recv"]), "host": h, "pid_segment": msg.get("pid_seg", "")}); counts[h]["with_pid"] += 1
                if cat != "alarm": data_times[h].append(r["t_recv"])
                if cat == "alarm": alarms.append(alarm_row(msg, r, proto)); continue
                for o in nums:
                    v = vc.to_float(o["val"])
                    numerics.append({"t_recv": r["t_recv"], "t_recv_ist": vc.ist_str(r["t_recv"]), "t_mon": msg["mon7"], "host": h, "conn": sess, "ctrl_id": msg["ctrl_id"],
                                     "proto": proto, "code": o["code"], "name": o["name"], "value": v if v is not None else o["val"], "unit": o["unit"],
                                     "obx_sub_id": o["subid"], "t_obs": o["t_obs"], "valid": vc.numeric_valid(o)})
                if nums:
                    reports.append({"t": r["t_recv"], "host": h, "params": {o["name"]: (o["val"], vc.mon_epoch(o["t_obs"])) for o in nums}})
                for c in chans:
                    ch = c["name"].replace("MDC_", "", 1)
                    w = wf.setdefault(ch, {"samples": [], "t_recv": [], "t_mon": [], "rate": [], "res": [], "inop": [], "host": []})
                    sm = to_ints(c["val"]); w["samples"].append(sm); w["t_recv"].append(r["t_recv"]); w["host"].append(h)
                    obr0 = msg["obr"][0]["t0"] if msg["obr"] else ""
                    w["t_mon"].append(vc.mon_epoch(obr0) or float("nan"))
                    a = c["attrs"]; fl = lambda n: (vc.to_float(a[n]["val"]) if n in a else None)
                    w["rate"].append(fl("MDC_ATTR_SAMP_RATE") or float("nan")); w["res"].append(fl("MDC_ATTR_NU_MSMT_RES") or float("nan"))
                    w["inop"].append(fl("MDC_EVT_INOP") if fl("MDC_EVT_INOP") is not None else float("nan"))
                    wf_blocks[(h, ch)] += 1
        flush_waveforms(wf, outdir, hh)
    # ---- gaps / coverage / boots ----
    gaps, cov = {}, {}
    for h in hosts:
        ts = sorted(data_times[h]); cov[h] = len({vc.ist_hhmm(t) for t in ts})
        gaps[h] = [{"start_ist": vc.ist_str(a), "end_ist": vc.ist_str(b), "dur_s": round(b - a, 1)} for a, b in zip(ts, ts[1:]) if b - a > GAP_S]
    allt = sorted(t for h in hosts for t in data_times[h]); cov["merged"] = len({vc.ist_hhmm(t) for t in allt})
    gaps["merged"] = [{"start_ist": vc.ist_str(a), "end_ist": vc.ist_str(b), "dur_s": round(b - a, 1)} for a, b in zip(allt, allt[1:]) if b - a > GAP_S]
    for g in gaps["merged"]: events.append({"t_recv": None, "t_recv_ist": g["start_ist"], "host": "merged", "kind": "GAP", "detail": f"no data for {g['dur_s']} s until {g['end_ist']}", "conn": ""})
    events.sort(key=lambda e: (e["t_recv"] is None, e["t_recv"] or 0))
    connect_t = [(e["t_recv"], e["host"]) for e in events if e["kind"] == "CONNECT" and e["t_recv"]]
    listen_t = [(e["t_recv"], e["host"]) for e in events if e["kind"] == "LISTEN" and e["t_recv"]]
    boot_starts, closers = find_boots(allt, connect_t, listen_times=listen_t)
    bof = lambda t: boot_of(boot_starts, t)
    # ---- clock offsets per monitor boot (the monitor stamp is its local clock; a boot can step it) ----
    by_boot, by_boot_host = collections.defaultdict(list), collections.defaultdict(list)
    for t, h, d in meta: by_boot[bof(t)].append(d); by_boot_host[(bof(t), h)].append(d)
    off_boot = {}
    for b, xs in sorted(by_boot.items()):
        m, p95 = vc.median_p95(xs)
        off_boot[b] = {"boot": b, "from_ist": vc.ist_str(boot_starts[b]) if b < len(boot_starts) else None, "n": len(xs), "median_mon_minus_recv_s": round(m, 3),
                       "p95_s": round(p95, 3), "min_s": round(min(xs), 3), "max_s": round(max(xs), 3),
                       "per_host_median_s": {h: round(vc.median_p95(v)[0], 3) for (bb, h), v in sorted(by_boot_host.items()) if bb == b}}
    offset_fn = lambda t: off_boot.get(bof(t), {"median_mon_minus_recv_s": 0.0})["median_mon_minus_recv_s"]
    # ---- alarms: start_at_connect, pairing ----
    conn_by_host = {h: sorted(e["t_recv"] for e in events if e["kind"] == "CONNECT" and e["host"] == h) for h in hosts}
    for a in alarms:
        a["boot"] = bof(a["t_recv"])
        a["start_at_connect"] = a["phase"] == "start" and any(0 <= a["t_recv"] - c <= RECONNECT_S for c in conn_by_host[a["host"]])
    numerics.sort(key=lambda r: r["t_recv"]); alarms.sort(key=lambda r: r["t_recv"])
    pairs = pair_alarms(alarms, bof, closers, allt[-1] if allt else None)
    link_t = [e["t_recv"] for e in events if e["kind"] in ("CLOSE", "ERR", "LISTEN") and e["t_recv"]]
    pat, sub = patient_intervals(reports, alarms, link_t, data_end=allt[-1] if allt else None, boot_fn=bof, offset_fn=offset_fn)
    nm = collections.defaultdict(set)
    for n in numerics:
        if n["valid"]: nm[n["name"]].add(n["t_recv_ist"][11:16])
    allnm = {m for n in numerics if n["valid"] for m in [n["t_recv_ist"][11:16]]}
    onsets = [p for p in pairs if p.get("kind") == "onset"]; rean = [p for p in pairs if p.get("kind") == "reannouncement"]
    day_json = {"day": day, "hosts": list(hosts), "counts": {h: dict(c) for h, c in counts.items()}, "protocol_messages": {f"{h}/{p}": n for (h, p), n in sorted(proto_counts.items())},
                "coverage_minutes": cov, "gaps_gt_15s": gaps, "boots": [vc.ist_str(t) for t in boot_starts], "monitor_clock_offset_per_boot": off_boot,
                "numerics_minutes_valid": len(allnm), "numerics_minutes_by_param": {k: len(v) for k, v in sorted(nm.items())},
                "alarm_messages": len(alarms), "alarm_pairs": sum(1 for p in pairs if p.get("closed_reason") == "end" and p.get("t_start")), "alarm_open": sum(1 for p in pairs if p.get("open")),
                "alarm_onsets": len(onsets), "alarm_reannouncements": len(rean), "alarm_open_at_end_of_data": sum(1 for p in pairs if p.get("open_at_end_of_data")),
                "alarm_orphan_ends": sum(1 for p in pairs if p.get("orphan_end")),
                "patient_intervals": len(pat), "valid_slots_outside_intervals": sub, "waveform_blocks": {f"{h}/{c}": n for (h, c), n in sorted(wf_blocks.items())},
                "unparsed": len(unparsed), "unparsed_examples": unparsed[:5], "pid_messages": len(pid_rows)}
    write_jsonl(os.path.join(outdir, "numerics.jsonl"), numerics); write_jsonl(os.path.join(outdir, "alarms.jsonl"), alarms)
    write_jsonl(os.path.join(outdir, "alarm_pairs.jsonl"), pairs); write_jsonl(os.path.join(outdir, "events.jsonl"), events)
    write_jsonl(os.path.join(outdir, "patient.jsonl"), pat)
    if pid_rows:
        write_jsonl(os.path.join(outdir, "pid.admin.jsonl"), pid_rows)
    elif os.path.exists(os.path.join(outdir, "pid.admin.jsonl")): os.remove(os.path.join(outdir, "pid.admin.jsonl"))
    json.dump(day_json, open(os.path.join(outdir, "day.json"), "w"), indent=1)
    open(os.path.join(outdir, "RESULT.md"), "w").write(result_md(day_json, pairs, pat, gaps))
    return day_json


def _t(x): return (x or "?")[11:19]


def result_md(d, pairs, pat, gaps):
    L = [f"# OT3 monitor vitals {d['day']}", "", "Raw -> parsed; receipt epoch is the time base (monitor clock kept as a second field).", "", "## Messages by type per host (after de-dup)"]
    for h in d["hosts"]:
        c = d["counts"].get(h, {})
        L.append(f"- {h}: waveform {c.get('msg_waveform',0)}, numerics {c.get('msg_numerics',0)}, alarm {c.get('msg_alarm',0)}, mixed {c.get('msg_mixed',0)}, other {c.get('msg_other',0)}; "
                 f"dup dropped {c.get('duplicate',0)}, truncated {c.get('truncated',0)}, partial frames {c.get('partial',0)}, clock_unsynced records {c.get('clock_unsynced',0)}, "
                 f"CONNECT {c.get('CONNECT',0)}, CLOSE {c.get('CLOSE',0)}, ERR {c.get('ERR',0)}, LISTEN {c.get('LISTEN',0)}")
    L += ["", "Protocol (by MSH-7 form / resolution code): " + (", ".join(f"{k}={v}" for k, v in d["protocol_messages"].items()) or "none"), "",
          f"## Coverage (minutes with data): " + ", ".join(f"{k} {v}" for k, v in d["coverage_minutes"].items()),
          f"Gaps > 15 s (merged): {len(gaps['merged'])}; " + "; ".join(f"{g['start_ist'][11:19]}-{g['end_ist'][11:19]} ({g['dur_s']:.0f}s)" for g in gaps["merged"][:12]) + (" ..." if len(gaps["merged"]) > 12 else ""),
          "Monitor boots (gap > 60 s + CONNECT): " + ", ".join(t[11:19] for t in d["boots"]), "",
          f"## Numerics: {d['numerics_minutes_valid']} minutes with a valid value; by parameter: " + ", ".join(f"{k} {v}" for k, v in d["numerics_minutes_by_param"].items()), "",
          f"## Alarms: {d['alarm_messages']} messages -> {len(pairs)} episodes: {d['alarm_onsets']} onset(s), {d['alarm_reannouncements']} first seen as a re-announcement at CONNECT; "
          f"{d['alarm_pairs']} ended with an `end`, {d['alarm_open']} never ended ({d['alarm_open_at_end_of_data']} still active at the end of data), {d['alarm_orphan_ends']} orphan end(s)",
          "", "Onsets (a start NOT within 3 s after a CONNECT):"]
    def line(p):
        end = (f"end {_t(p['t_end_ist'])} ({p['duration_s']:.0f}s" + (", lower bound" if p.get("duration_is_lower_bound") else "") + ")") if p.get("closed_reason") == "end" and p.get("t_start") else \
              f"never ended: {p.get('closed_reason')} at {vc.ist_str(p['t_closed'])[11:19]}" if p.get("t_closed") else "ended (no start seen)"
        return f"- {p['event_name']} {p['priority']}/{p['atype']} codes {','.join(p['event_codes'])} ({','.join(p['hosts'])}) start {_t(p['t_start_ist'])} {end}" + (f"; refreshed x{p['repeats']}" if p.get("repeats") else "")
    ons = [p for p in pairs if p.get("kind") == "onset"]; rea = [p for p in pairs if p.get("kind") == "reannouncement"]
    L += [line(p) for p in ons] or ["- none"]
    L += ["", "Re-announcements (the monitor resent an alarm that was already active when the connection came up; true onset unknown, durations are lower bounds):"]
    L += [line(p) for p in rea] or ["- none"]
    L += [line(p) for p in pairs if p.get("orphan_end")]
    L += ["", "## Monitor clock vs receipt (mon - recv, s), per monitor boot"]
    for b, o in d["monitor_clock_offset_per_boot"].items():
        L.append(f"- boot {b} from {(o['from_ist'] or '?')[11:19]}: median {o['median_mon_minus_recv_s']} p95 {o['p95_s']} (n={o['n']}); per host {o['per_host_median_s']}")
    L.append("- No host-to-host clock offset is derived from these (the monitor clock can step at a boot); the hosts are NTP-synced.")
    L += ["", f"## Patient-connected intervals (rule in PATIENT_CFG): {len(pat)}"]
    for i in pat:
        L.append(f"- {i['t_start_ist'][11:19]}-{i['t_end_ist'][11:19]} ({i['duration_s']:.0f}s, {i['n_valid_slots']} valid slots), live {','.join(n.replace('MDC_','') for n in i['params_live'])}, end: {i['end_reason']}, "
                 f"sensor-off alarm near start {i['standby_or_sensor_off_at_start']} / end {i['standby_or_sensor_off_at_end']}")
    L += ["", f"Valid slots not in any interval: {d['valid_slots_outside_intervals']}", f"Unparsed: {d['unparsed']}" + (f" e.g. {d['unparsed_examples'][0]}" if d["unparsed_examples"] else ""),
          f"Messages with patient demographics: {d['pid_messages']} (content only in pid.admin.jsonl)", ""]
    return "\n".join(L)


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--day", required=True); ap.add_argument("--raw-root", default=RAW_ROOT); ap.add_argument("--out-root", default=OUT_ROOT)
    ap.add_argument("--hosts", default=",".join(HOSTS))
    a = ap.parse_args()
    d = run(a.day, a.raw_root, a.out_root, tuple(a.hosts.split(",")))
    print(json.dumps({k: d[k] for k in ("counts", "coverage_minutes", "alarm_pairs", "alarm_open", "alarm_onsets", "alarm_reannouncements", "patient_intervals")}, indent=1))


if __name__ == "__main__":
    main()
