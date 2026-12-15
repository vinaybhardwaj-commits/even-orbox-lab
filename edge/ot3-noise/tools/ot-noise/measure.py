"""measure.py - independent checks of a finished catalogue (numbers only; fix3 R3/S4).
  vitals  : beeps/alarms vs ot-vitals (separate comb extractor) in a UTC window: precision and recall (after oref's c2_vitals.py)
  proxy   : fresh-seed listening-proxy precision for esu and clatter (after oref's c8_judge.py): esu = 4-8 kHz lift >= 6 dB over the 3 s
            before during 07-22 IST; clatter = >= 3 crest peaks (>= 10 dB over the median 10 ms energy) and not a clocked beep train.
A class whose precision is < 0.8 is reported "not measured" (it is NOT tuned on the same sample).
Usage: python3 measure.py vitals EVENTS.jsonl [LO HI]     |    python3 measure.py proxy EVENTS.jsonl PIECES.jsonl TAPE_DIR N SEED"""
import datetime as dt, glob, json, os, random, sys
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ot_noise as on

H = os.path.expanduser("~")


def ep(s):
    return dt.datetime.strptime(s, "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=dt.timezone.utc).timestamp()


def _anyin(arr, a, b):
    i = np.searchsorted(arr, a)
    return i < len(arr) and arr[i] <= b


def vitals(events_path, lo="2026-11-03T18:00:00.000Z", hi="2026-11-04T19:00:00.000Z"):
    lo, hi = ep(lo), ep(hi)
    rd = lambda name: np.array(sorted(ep(json.loads(l)["t_wall"]) for p in glob.glob(H + "/eta-data/ot-vitals/*/*/%s.jsonl" % name) for l in open(p)))
    va, vb = rd("alarms"), rd("beats")
    va, vb = va[(va >= lo) & (va < hi)], vb[(vb >= lo) & (vb < hi)]
    al, bt = [], []
    for l in open(events_path):
        r = json.loads(l)
        a = ep(r["start_utc"])
        if lo <= a < hi:
            if r["class"] == "monitor_alarm":
                al.append((a, ep(r["end_utc"])))
            elif r["class"] == "monitor_beep":
                bt.append(a)
    bt = np.array(sorted(bt))
    out = {"vitals_alarms": len(va), "vitals_beats": len(vb), "alarms": len(al), "beeps": len(bt)}
    hit = [_anyin(va, a - 2, b + 2) for a, b in al]
    out["alarm_precision"] = round(float(np.mean(hit)), 3) if al else None
    alc = sorted(al)
    out["alarm_recall"] = round(float(np.mean([any(a - 2 <= v <= b + 2 for a, b in alc) for v in va])), 3) if len(va) else None
    out["beep_precision"] = round(float(np.mean([_anyin(vb, a - 0.15, a + 0.15) for a in bt])), 3) if len(bt) else None
    out["beep_recall"] = round(float(np.mean([_anyin(bt, v - 0.15, v + 0.15) for v in vb])), 3) if len(vb) else None
    return out


def _bands(y):
    S = np.abs(np.fft.rfft(y * np.hanning(len(y)))) ** 2
    fr = np.fft.rfftfreq(len(y), 1 / on.SR)
    return [float(10 * np.log10(max(S[(fr >= lo) & (fr < lo + 1000)].sum() / len(y), 1e-12))) for lo in range(0, 8000, 1000)]


def _crest_peaks(y, k=160, thr=10.0):
    m = len(y) // k
    if m < 3:
        return 0
    e = 10 * np.log10(np.maximum((y[:m * k].astype(np.float64).reshape(m, k) ** 2).mean(1), 1e-12))
    pk = np.flatnonzero((e - np.median(e) >= thr) & (e >= np.r_[e[1:], -1e9]) & (e >= np.r_[-1e9, e[:-1]]))
    return len([p for i, p in enumerate(pk) if i == 0 or p - pk[i - 1] > 5])


def _clocked_beeps(ctx):
    tr = [t for t in on.tone_tracks(ctx) if 0.04 <= t[1] <= 0.4 and t[3] >= on.ONOFF_DB]
    best = 0
    for t in tr:
        same = sorted(u[0] for u in tr if abs(u[2] - t[2]) <= 15)
        if len(same) >= 4:
            d = np.diff(same)
            if d.mean() > 0.3 and d.std() / d.mean() < 0.25:
                best = max(best, len(same))
    return best >= 4


def proxy(events_path, pieces_path, tape_dir, n=40, seed=20261110):
    pcs = {}
    for l in open(pieces_path):
        m = json.loads(l)
        if m.get("dur_s", 0) > 10:
            pcs[ep(m["t0"])] = m["file"]
    starts = np.array(sorted(pcs))
    paths = {os.path.basename(p): p for p in glob.glob(os.path.join(tape_dir, "*", "*.webm")) + glob.glob(os.path.join(tape_dir, "**", "*.flac"), recursive=True)}
    ev = [json.loads(l) for l in open(events_path)]
    res = {}
    rnd = random.Random(seed)
    for cls in ("esu", "clatter", "impact"):
        cand = [e for e in ev if e["class"] == cls]
        rnd.shuffle(cand)
        ok = tot = 0
        for e in cand:
            if tot >= n:
                break
            a = ep(e["start_utc"])
            i = np.searchsorted(starts, a, side="right") - 1
            if i < 0 or pcs[starts[i]] not in paths:
                continue
            x = on.decode(paths[pcs[starts[i]]])
            ea, eb = a - starts[i], ep(e["end_utc"]) - starts[i]
            seg = x[int(ea * on.SR):int(eb * on.SR) + 1]
            ctx = x[int(max(0, ea - 3) * on.SR):int(min(len(x) / on.SR, eb + 3) * on.SR)]
            if len(seg) < 800:
                continue
            tot += 1
            if cls == "esu":
                pre = x[int(max(0, ea - 3) * on.SR):int(ea * on.SR)]
                b, bp = _bands(seg), (_bands(pre) if len(pre) > on.SR else _bands(seg))
                ist = int(((a + 19800) % 86400) // 3600)
                ok += (np.mean(b[4:8]) - np.mean(bp[4:8]) >= 6) and 7 <= ist < 22
            elif cls == "impact":
                ctxp = x[int(max(0, ea - 3) * on.SR):int(min(len(x) / on.SR, eb + 3) * on.SR)]
                e_ = 10 * np.log10(np.maximum((ctxp[:len(ctxp) // 160 * 160].astype(np.float64).reshape(-1, 160) ** 2).mean(1), 1e-12))
                ok += (e_.max() - np.median(e_) >= 10) and not _clocked_beeps(ctx)
            else:
                ok += _crest_peaks(seg) >= 3 and not _clocked_beeps(ctx)
        res[cls] = {"ok": int(ok), "n": tot, "precision": round(ok / tot, 3) if tot else None,
                    "verdict": "measured" if tot and ok / tot >= 0.8 else ("borderline (0.7 <= precision < 0.8)" if tot and ok / tot >= 0.7 else "not measured (precision < 0.8)")}
    return res


def write(out_dir, mic, events_path, pieces_path, tape_dir, n=40, seed=20261110, with_vitals=True):
    """measure-<mic>.json + measure-<mic>.md in out_dir; the summary generator reads the json (fix4 T1)."""
    res = {"mic": mic, "proxy": proxy(events_path, pieces_path, tape_dir, n, seed), "proxy_n": n, "proxy_seed": seed}
    res["vitals"] = vitals(events_path) if with_vitals else None
    json.dump(res, open(os.path.join(out_dir, "measure-%s.json" % mic), "w"), indent=1)
    L = ["# measure %s (fix4 T1; numbers only)" % mic, "", "Proxy = reviewer-style listening proxy recomputed from the tape (nobody listened), fresh seed %d, n <= %d per class." % (seed, n), "",
         "| class | ok/n | precision | status |", "|---|---|---|---|"]
    for c, r in res["proxy"].items():
        L.append("| %s | %d/%d | %s | %s |" % (c, r["ok"], r["n"], r["precision"], r["verdict"]))
    if res["vitals"]:
        v = res["vitals"]
        L += ["", "ot-vitals window 2026-11-03T18:00Z to 2026-11-04T19:00Z: %d vitals alarms, %d beats; catalogue %d alarms, %d beeps." % (v["vitals_alarms"], v["vitals_beats"], v["alarms"], v["beeps"]),
              "- alarms: precision %s, recall %s -> %s" % (v["alarm_precision"], v["alarm_recall"], "not measured (precision < 0.8)" if (v["alarm_precision"] or 0) < 0.8 else "measured"),
              "- beeps: precision %s, recall %s -> %s" % (v["beep_precision"], v["beep_recall"], "borderline" if (v["beep_precision"] or 0) < 0.8 else "measured")]
    open(os.path.join(out_dir, "measure-%s.md" % mic), "w").write("\n".join(L) + "\n")
    return res


if __name__ == "__main__":
    if sys.argv[1] == "write":
        print(json.dumps(write(sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5], sys.argv[6], with_vitals=sys.argv[3] == "ot2")))
        sys.exit(0)
    if sys.argv[1] == "vitals":
        print(json.dumps(vitals(*sys.argv[2:])))
    else:
        print(json.dumps(proxy(sys.argv[2], sys.argv[3], sys.argv[4], int(sys.argv[5]), int(sys.argv[6]))))
