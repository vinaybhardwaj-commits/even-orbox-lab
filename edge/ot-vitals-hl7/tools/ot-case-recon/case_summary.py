#!/usr/bin/env python3
"""Case-level roll-up over part*/ (each part = one case_reconstruct run): SUMMARY.md and transcript.admin.md in the case dir. stdlib only.
Usage: case_summary.py CASE_DIR"""
import datetime as dt
import glob
import json
import os
import sys

IST = dt.timezone(dt.timedelta(hours=5, minutes=30))


def jl(p):
    return [json.loads(l) for l in open(p, encoding="utf-8") if l.strip()] if os.path.exists(p) else []


def hm(e):
    return dt.datetime.fromtimestamp(e, IST).strftime("%H:%M:%S")


def main(case_dir):
    parts = sorted(p for p in glob.glob(os.path.join(case_dir, "part[0-9]*")) if "wrongmap" not in p and os.path.isdir(p))
    regs, tot, best = [], {"s02": 0.0, "s05": 0.0}, {}
    gaps, notes = [], []
    cap_stops = 0
    spent = 0.0
    seen = set()
    for p in parts:
        rows = jl(os.path.join(p, "regions.jsonl"))
        if not rows:
            notes.append("%s: no regions.jsonl yet" % os.path.basename(p))
            continue
        regs += rows
        t = json.load(open(os.path.join(p, "vad", "totals.json"))) if os.path.exists(os.path.join(p, "vad", "totals.json")) else {}
        tot["s02"] += t.get("raw_speech_s_thr", 0)
        tot["s05"] += t.get("raw_speech_s_05", 0)
        mp = os.path.join(p, "roof-map.json")
        if os.path.exists(mp):
            m = json.load(open(mp))
            gaps += [(g["wall_end_epoch"], g["wall_next_epoch"]) for g in m.get("gaps", [])]
        for x in jl(os.path.join(p, "ledger", "send.jsonl")):
            key = (x.get("ts_utc"), x.get("seg_id"), x.get("mic"), x.get("engine"))
            if key in seen:
                continue
            seen.add(key)
            if x.get("event") == "daily_cap_stop":
                cap_stops += 1
            elif x.get("ok") and x.get("engine") == "sarvam":
                spent += x.get("est_inr", 0.0)
    regs.sort(key=lambda r: r["t0"])
    for r in regs:
        if r.get("best_snr_mic"):
            best[r["best_snr_mic"]] = best.get(r["best_snr_mic"], 0) + 1
    nosv = [r for r in regs if "roof_not_sent" in r.get("flags", [])]
    loops = [r for r in regs if "loop" in r.get("flags", [])]
    mics = {}
    for m in ("o3-mic2", "pi-cond", "pi-diag", "pi-down"):
        mics[m] = sum(1 for r in regs if (r["mics"].get(m) or {}).get("status") == "ok")
    nb = max(1, sum(best.values()))
    with open(os.path.join(case_dir, "SUMMARY.md"), "w") as f:
        f.write("# OT3 case 9 Nov 2026: roll-up of %d parts\n\n" % len(parts))
        f.write("- span of regions: %s -> %s IST; regions %d (%.1f min of audio); loop regions %d\n" % (hm(regs[0]["t0"]) if regs else "-", hm(regs[-1]["t1"]) if regs else "-", len(regs), sum(r["dur_s"] for r in regs) / 60, len(loops)))
        f.write("- Silero speech minutes: thr 0.2 = %.1f, thr 0.5 = %.1f\n" % (tot["s02"] / 60, tot["s05"] / 60))
        f.write("- Sarvam INR spent (case total, one cumulative ledger): %.2f; cap stops: %d%s\n" % (spent, cap_stops, "  <- REGIONS WERE DROPPED FOR THE CAP" if cap_stops else " (no region dropped for the cap)"))
        f.write("- regions with no roof Sarvam text: %d%s\n" % (len(nosv), " (" + ", ".join(r["rid"] for r in nosv[:15]) + ")" if nosv else ""))
        f.write("- best-SNR mic share: %s\n" % ", ".join("%s %d (%.0f%%)" % (m, n, 100 * n / nb) for m, n in sorted(best.items(), key=lambda x: -x[1])))
        f.write("- labcap cuts: %s of %d regions\n" % (", ".join("%s %d" % kv for kv in mics.items()), len(regs)))
        f.write("- tape holes (wall-clock jumps, no audio): %s\n" % (", ".join("%s-%s" % (hm(a), hm(b)) for a, b in gaps) or "none") + "- parts missing data: %s\n" % ("; ".join(notes) or "none"))
    with open(os.path.join(case_dir, "transcript.admin.md"), "w") as f:
        f.write("# OT3 case 9 Nov 2026, all parts (ADMIN: may contain names)\n\n")
        for p in parts:
            tp = os.path.join(p, "transcript.admin.md")
            if os.path.exists(tp):
                body = open(tp, encoding="utf-8").read().split("\n", 2)[-1]
                f.write("<!-- %s -->\n%s\n" % (os.path.basename(p), body))
    os.chmod(os.path.join(case_dir, "SUMMARY.md"), 0o600)
    os.chmod(os.path.join(case_dir, "transcript.admin.md"), 0o600)
    print("rolled up", len(parts), "parts", len(regs), "regions, INR", round(spent, 2))


if __name__ == "__main__":
    main(sys.argv[1])
