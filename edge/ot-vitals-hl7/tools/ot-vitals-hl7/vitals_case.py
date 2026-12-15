#!/usr/bin/env python3
"""vitals_case.py --day D --t0 HH:MM --t1 HH:MM [--case-dir ~/eta-data/ot3-case/D]
Per-minute vitals + alarms for one case window (IST, [t0, t1) ), with the ot-case-recon transcript lines interleaved by time.
Reads ~/eta-data/ot3-vitals/<day>/ (vitals_parse.py output). Writes vitals.admin.md and vitals.json into the case dir (or the day dir if none).
Time base: roof = orbox3 (tape.idx). Rows from the pi are shifted by --pi-offset-s (default 0: both hosts are NTP-synced); the monitor-stamp
offsets (per monitor boot) are printed for information only."""
import argparse, glob, json, os, re, statistics, sys
from datetime import datetime
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import vitals_core as vc

HOME = os.path.expanduser("~")
OUT_ROOT = os.path.join(HOME, "eta-data/ot3-vitals")
CASE_ROOT = os.path.join(HOME, "eta-data/ot3-case")
CORE = [("SpO2", "PULS_OXIM_SAT_O2"), ("PR", "PULS_OXIM_PULS_RATE"), ("RR", "RESP_RATE"), ("PI", "BLD_PERF_INDEX")]
TL = re.compile(r"^\*\*(\d\d):(\d\d):(\d\d)\*\* \[([^\]]*)\] ?(.*)$")


def load_jsonl(p):
    return [json.loads(l) for l in open(p)] if os.path.exists(p) else []


def hm_to_min(s):
    h, m = s.split(":"); return int(h) * 60 + int(m)


def day_epoch0(day):
    return datetime.strptime(day, "%Y-%m-%d").replace(tzinfo=vc.IST).timestamp()


def read_transcript(case_dir):
    """-> [(sec_of_day, speaker, text, [sub-lines])]. Top-level transcript.admin.md wins; else part[0-9]*/transcript.admin.md."""
    files = [os.path.join(case_dir, "transcript.admin.md")]
    if not os.path.exists(files[0]): files = sorted(glob.glob(os.path.join(case_dir, "part[0-9]*", "transcript.admin.md")))
    rows = []
    for f in files:
        cur = None
        for line in open(f, encoding="utf-8", errors="replace"):
            m = TL.match(line.rstrip("\n"))
            if m:
                cur = [int(m[1]) * 3600 + int(m[2]) * 60 + int(m[3]), m[4], m[5], []]; rows.append(cur)
            elif cur is not None and line.startswith("  - "): cur[3].append(line.strip()[2:])
    return sorted(rows, key=lambda r: r[0])


def minute_rows(numerics, alarms, day, m0, m1, pi_offset=0.0):
    e0 = day_epoch0(day)
    def tm(r): return int((r["t_recv"] + (pi_offset if r["host"] == "pi" else 0.0) - e0) // 60)
    by = {}
    for r in numerics:
        if not r.get("valid"): continue
        k = tm(r)
        if m0 <= k < m1: by.setdefault(k, {}).setdefault(r["name"].replace("MDC_", ""), []).append(r["value"])
    ab = {}
    for a in alarms:
        k = tm(a)
        if m0 <= k < m1: ab.setdefault(k, []).append(a)
    names = []
    for k in by:
        for n in by[k]:
            if n not in names: names.append(n)
    core_names = {n for _, n in CORE}
    extra = sorted(n for n in names if not any(c in n for c in core_names))
    rows = []
    for k in range(m0, m1):
        v = by.get(k, {})
        def med(sub):
            xs = [x for n, vs in v.items() if sub in n for x in vs]
            return round(statistics.median(xs), 1) if xs else None
        spo2 = [x for n, vs in v.items() if "SAT_O2" in n for x in vs]
        row = {"minute": "%02d:%02d" % divmod(k, 60), **{lab: med(sub) for lab, sub in CORE}, "SpO2_min": min(spo2) if spo2 else None,
               **{n: med(n) for n in extra},
               "alarm_starts": sorted({a["event_name"].replace("MDC_EVT_", "") for a in ab.get(k, []) if a["phase"] == "start" and not a.get("start_at_connect")}),
               "alarm_reannounced": sorted({a["event_name"].replace("MDC_EVT_", "") for a in ab.get(k, []) if a["phase"] == "start" and a.get("start_at_connect")}),
               "alarm_ends": sorted({a["event_name"].replace("MDC_EVT_", "") for a in ab.get(k, []) if a["phase"] == "end"}),
               "n_values": sum(len(x) for x in v.values())}
        rows.append(row)
    return rows, extra


def fmt(x): return "" if x is None else (str(int(x)) if float(x).is_integer() else str(x))


def build(day, t0, t1, case_dir, out_root=OUT_ROOT, pi_offset=0.0):
    dd = os.path.join(out_root, day)
    numerics, alarms = load_jsonl(os.path.join(dd, "numerics.jsonl")), load_jsonl(os.path.join(dd, "alarms.jsonl"))
    patient = load_jsonl(os.path.join(dd, "patient.jsonl"))
    dj = json.load(open(os.path.join(dd, "day.json"))) if os.path.exists(os.path.join(dd, "day.json")) else {}
    m0, m1 = hm_to_min(t0), hm_to_min(t1)
    rows, extra = minute_rows(numerics, alarms, day, m0, m1, pi_offset)
    tr = [r for r in (read_transcript(case_dir) if case_dir and os.path.isdir(case_dir) else []) if m0 * 60 <= r[0] < m1 * 60]
    ob = dj.get("monitor_clock_offset_per_boot", {})
    if ob:
        off_note = ("median (monitor stamp - our receipt time) per monitor boot: " + "; ".join(f"boot {b} from {(o['from_ist'] or '?')[11:19]}: {o['median_mon_minus_recv_s']} s" for b, o in ob.items())
                    + ". The ~8 s is monitor-side (clock or buffering) and common to both hosts; no orbox3-vs-pi offset can be read from it (the monitor clock steps at a boot). "
                    f"Applied to pi rows: {pi_offset:+.3f} s (default 0: both hosts are NTP-synced).")
    else: off_note = "no monitor-stamp offsets available"
    ints = [i for i in patient if i["t_end"] >= day_epoch0(day) + m0 * 60 and i["t_start"] < day_epoch0(day) + m1 * 60]
    L = [f"# Vitals {day} {t0}-{t1} IST (ADMIN: sits next to the transcript)", "",
         "Time base: roof/orbox3 receipt clock. " + off_note, "",
         "Patient-connected (monitor) intervals in window: " + ("; ".join(f"{i['t_start_ist'][11:19]}-{i['t_end_ist'][11:19]}" for i in ints) if ints else "none"), "",
         "Alarm columns: **onset** = a start not within 3 s after a CONNECT; **re-announced** = the monitor resent an already-active alarm when the connection came up (true onset unknown).", "",
         "| min | SpO2 | SpO2 min | PR | RR | PI |" + "".join(f" {n} |" for n in extra) + " alarm onsets | alarms re-announced | alarm ends |",
         "|---|---|---|---|---|---|" + "---|" * len(extra) + "---|---|---|"]
    for r in rows:
        L.append(f"| {r['minute']} | {fmt(r['SpO2'])} | {fmt(r['SpO2_min'])} | {fmt(r['PR'])} | {fmt(r['RR'])} | {fmt(r['PI'])} |" + "".join(f" {fmt(r[n])} |" for n in extra)
                 + f" {', '.join(r['alarm_starts'])} | {', '.join(r['alarm_reannounced'])} | {', '.join(r['alarm_ends'])} |")
    if tr:
        L += ["", "## Timeline (vitals per minute, transcript lines by time)", ""]
        for r in rows:
            k = hm_to_min(r["minute"])
            v = f"SpO2 {fmt(r['SpO2'])} (min {fmt(r['SpO2_min'])}), PR {fmt(r['PR'])}, RR {fmt(r['RR'])}" if r["n_values"] else "no vitals"
            al = (" | alarm onset: " + ", ".join(r["alarm_starts"]) if r["alarm_starts"] else "") + (" | re-announced: " + ", ".join(r["alarm_reannounced"]) if r["alarm_reannounced"] else "") \
                 + (" | end: " + ", ".join(r["alarm_ends"]) if r["alarm_ends"] else "")
            L.append(f"- **{r['minute']}** vitals: {v}{al}")
            for s, spk, txt, subs in (x for x in tr if k * 60 <= x[0] < (k + 1) * 60):
                L.append(f"  - {s//3600:02d}:{s%3600//60:02d}:{s%60:02d} [{spk}] {txt}")
                for sub in subs: L.append(f"      {sub}")
    else:
        L += ["", "(no transcript lines for this window" + (": case dir missing)" if not (case_dir and os.path.isdir(case_dir)) else ")")]
    js = {"day": day, "t0": t0, "t1": t1, "pi_offset_applied_s": pi_offset, "offset_note": off_note, "minutes": rows, "patient_intervals": ints, "transcript_lines": len(tr)}
    return "\n".join(L) + "\n", js


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--day", required=True); ap.add_argument("--t0", required=True); ap.add_argument("--t1", required=True)
    ap.add_argument("--case-dir"); ap.add_argument("--out-root", default=OUT_ROOT); ap.add_argument("--out"); ap.add_argument("--pi-offset-s", type=float, default=0.0)
    a = ap.parse_args()
    cd = a.case_dir or os.path.join(CASE_ROOT, a.day)
    md, js = build(a.day, a.t0, a.t1, cd if os.path.isdir(cd) else None, a.out_root, a.pi_offset_s)
    out = a.out or (cd if os.path.isdir(cd) else os.path.join(a.out_root, a.day))
    os.makedirs(out, exist_ok=True)
    open(os.path.join(out, "vitals.admin.md"), "w").write(md); json.dump(js, open(os.path.join(out, "vitals.json"), "w"), indent=1)
    print("wrote", os.path.join(out, "vitals.admin.md"), "and vitals.json")


if __name__ == "__main__":
    main()
