#!/usr/bin/env python3
"""Score OCR rows (ocr.py output) against the simulator's ground truth (sim/truth.py).

Per field: coverage (non-null %), exact-match % over all rows, exact-match % over answered rows,
MAE over answered rows, and latency (seconds from a true change of that field until the first row
that shows the new value; only when rows are ~consecutive). Also alarm exact match.
`--offset auto` searches -5..+5 s for the clock offset between row ts and the simulator's display
second (camera/pipeline delay + the iPad clock vs the Pi clock) and reports the best one.
"""
import argparse
import json
import os
import statistics
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "sim"))
import truth as T  # noqa: E402

NUM = ["hr", "spo2", "nibp_sys", "nibp_dia", "nibp_map", "etco2", "rr", "temp"]


def load_rows(path):
    with open(path) as f:
        return [json.loads(l) for l in f if l.strip()]


def _truth_at(ts, offset):
    return T.truth_fields(int(ts - offset) // 1)


def evaluate(rows, offset=0.0):
    rows = sorted(rows, key=lambda r: r["ts"])
    out = {"n_rows": len(rows), "offset_s": offset, "fields": {}}
    for f in NUM + ["alarm"]:
        n = ok = ans = 0
        err = []
        for r in rows:
            t = _truth_at(r["ts"], offset)[f]
            v = r.get(f)
            n += 1
            if f == "alarm":
                ans += 1
                ok += v == t
                continue
            if v is not None:
                ans += 1
                err.append(abs(v - t))
            ok += v is not None and abs(v - t) < 1e-9
        d = {"exact_pct": round(100.0 * ok / max(n, 1), 1),
             "exact_pct_answered": round(100.0 * ok / max(ans, 1), 1)}
        if f != "alarm":
            d["coverage_pct"] = round(100.0 * ans / max(n, 1), 1)
            d["mae"] = round(sum(err) / len(err), 3) if err else None
            d["latency_s"] = _latency(rows, f, offset)
        out["fields"][f] = d
    # finding 7: misreads cluster at alarm onset, and smoothing re-emits a wrong value flagged in "held"
    al = [r for r in rows if _truth_at(r["ts"], offset)["alarm"] != "none"]
    out["hr_in_alarm"] = {"n": len(al), "exact_pct": round(100.0 * sum(
        r.get("hr") is not None and abs(r["hr"] - _truth_at(r["ts"], offset)["hr"]) < 1e-9 for r in al) / max(len(al), 1), 1)}
    held = [(r, f) for r in rows for f in r.get("held", [])]
    out["held"] = {"n": len(held), "wrong": sum(
        r.get(f) is None or abs(r[f] - _truth_at(r["ts"], offset)[f]) > 1e-9 for r, f in held)}
    return out


def _latency(rows, f, offset):
    """Median seconds from a true change to the first row showing the new value (consecutive rows only)."""
    lats = []
    for prev, cur in zip(rows, rows[1:]):
        if cur["ts"] - prev["ts"] > 2.0:
            continue
        a, b = _truth_at(prev["ts"], offset)[f], _truth_at(cur["ts"], offset)[f]
        if a == b:
            continue
        t_change = float(int(cur["ts"] - offset)) + offset  # row-clock time at which the display changed
        for r in rows:
            if r["ts"] >= t_change and r.get(f) is not None and abs(r[f] - b) < 1e-9:
                lats.append(r["ts"] - t_change)
                break
        else:
            lats.append(float("inf"))
    fin = [x for x in lats if x != float("inf")]
    if not lats:
        return None
    return {"n_changes": len(lats), "median": round(statistics.median(fin), 2) if fin else None,
            "missed": len(lats) - len(fin)}


def best_offset(rows, lo=-5, hi=5):
    best = None
    for o in range(lo, hi + 1):
        e = evaluate(rows, float(o))
        score = sum(e["fields"][f]["exact_pct"] for f in NUM)
        if best is None or score > best[0]:
            best = (score, float(o))
    return best[1]


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("rows", help="OCR rows JSONL")
    ap.add_argument("--offset", default="0", help="seconds, or 'auto'")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args(argv)
    rows = load_rows(a.rows)
    off = best_offset(rows) if a.offset == "auto" else float(a.offset)
    e = evaluate(rows, off)
    if a.json:
        print(json.dumps(e, indent=1))
        return
    print("rows=%d offset=%+.0fs" % (e["n_rows"], off))
    print("hr in alarm: %(exact_pct)s%% of %(n)d rows; held values: %(n2)d, wrong %(w)d" % {**e["hr_in_alarm"], "n2": e["held"]["n"], "w": e["held"]["wrong"]})
    print("%-9s %7s %7s %7s %7s  latency" % ("field", "exact%", "exact%a", "cover%", "MAE"))
    for f, d in e["fields"].items():
        print("%-9s %7s %7s %7s %7s  %s" % (f, d["exact_pct"], d["exact_pct_answered"], d.get("coverage_pct", "-"),
                                          d.get("mae", "-"), d.get("latency_s", "")))


if __name__ == "__main__":
    main()
