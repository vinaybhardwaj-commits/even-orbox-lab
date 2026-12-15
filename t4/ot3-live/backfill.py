"""Rebuild 5 s history records for the live board from saved raw HL7 (monitor raw-HH.log files and the ventilator capture), for periods the board was not running.
Usage: backfill.py <IST date> <monitor_dir> <vent_raw> [--from HH:MM] [--to HH:MM]   (writes records older than the first existing history record, or all if none)"""
import bisect, datetime, glob, json, os, sys
import parsers
IST = datetime.timezone(datetime.timedelta(hours=5, minutes=30))
HIST = os.path.expanduser("~/eta-data/ot3-live/history")
TABLE = os.path.expanduser("~/eta-data/ot3-table-watch/events.jsonl")

def main():
    day, mdir, vraw = sys.argv[1:4]
    a = sys.argv[4:]
    d0 = datetime.datetime.strptime(day, "%Y-%m-%d").replace(tzinfo=IST)
    def hm(flag, default):
        if flag in a:
            h, m = a[a.index(flag) + 1].split(":"); return (d0 + datetime.timedelta(hours=int(h), minutes=int(m))).timestamp()
        return default
    t_from, t_to = hm("--from", d0.timestamp()), hm("--to", d0.timestamp() + 86400)
    path = os.path.join(HIST, day + ".jsonl")
    existing = []
    if os.path.exists(path):
        existing = [json.loads(l) for l in open(path) if l.strip()]
    live_from = min([r["t"] for r in existing if not r.get("bf")], default=t_to)
    t_to = min(t_to, live_from)
    # monitor events: (t, key, value)
    mon = []
    for f in sorted(glob.glob(os.path.join(mdir, "raw-*.log"))):
        data = open(f, "rb").read()
        for t, msg in parsers.blocks(data):
            if t < t_from - 900 or t > t_to:
                continue
            best = {}
            for code, typ, val, unit in parsers.obx_rows(msg):
                if typ != "NM" or code not in parsers._MON_BY_CODE:
                    continue
                v = parsers._num(val)
                if v is None:
                    continue
                k, rank = parsers._MON_BY_CODE[code]
                if k not in best or rank < best[k][0]:
                    best[k] = (rank, v)
            for k, (r, v) in best.items():
                mon.append((t, k, v))
        del data
    mon.sort()
    vent = []
    data = open(vraw, "rb").read()
    for t, msg in parsers.blocks(data):
        if t < t_from - 60 or t > t_to or b"OBX|" not in msg:
            continue
        p = parsers.parse_vent(b"### 2000-01-01 00:00:00 %f\n" % t + msg)
        vent.append((t, {"state": p["state"], "mode": p["mode"], "t": t, "vals": {k: x["v"] for k, x in p["vals"].items()}}))
    tab = []
    try:
        for l in open(TABLE):
            d = json.loads(l)
            if d.get("to") in ("PATIENT_ON", "TABLE_EMPTY") and d.get("since"):
                tab.append((datetime.datetime.fromisoformat(d["since"]).timestamp(), {"to": d["to"], "since": d["since"]}))
    except Exception:
        pass
    tab.sort()
    out, mi, cur, vts = [], 0, {}, [x[0] for x in vent]
    t = (int(t_from) // 5) * 5
    while t < t_to:
        while mi < len(mon) and mon[mi][0] <= t:
            cur[mon[mi][1]] = [mon[mi][2], round(mon[mi][0], 1)]; mi += 1
        m = {k: v for k, v in cur.items() if t - v[1] <= (900 if k.startswith("nibp") else 60)}
        vi = bisect.bisect_right(vts, t) - 1
        v = vent[vi][1] if vi >= 0 and t - vts[vi] <= 40 else {"state": None, "mode": None, "t": None, "vals": {}}
        ti = bisect.bisect_right([x[0] for x in tab], t) - 1
        if m or v["t"]:
            out.append({"t": float(t), "m": m, "v": v, "table": tab[ti][1] if ti >= 0 else None, "bf": 1})
        t += 5
    keep = [r for r in existing if not r.get("bf")]
    allr = sorted(out + keep, key=lambda r: r["t"])
    tmp = path + ".tmp"
    os.makedirs(HIST, exist_ok=True)
    with open(tmp, "w") as f:
        for r in allr:
            f.write(json.dumps(r, separators=(",", ":")) + "\n")
    os.replace(tmp, path)
    print("backfilled", len(out), "records", "monitor events", len(mon), "vent msgs", len(vent), "kept live", len(keep))

if __name__ == "__main__":
    main()
