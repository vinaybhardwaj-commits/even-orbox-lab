#!/usr/bin/env python3
"""sarvam_corr.py - how well do the free local scores stand in for Sarvam? Joins this lane's per-segment scores with the ot3-6mic lane's Sarvam
blocks (read-only) by absolute UTC time overlap, per (block, mic), and writes sarvam_corr.json next to the day.
   python3 sarvam_corr.py DAY [--out ~/eta-data/ot3-micq]"""
from __future__ import annotations

import argparse
import glob
import json
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import micq_audio as A
import micq_metrics as M

H = os.path.expanduser("~")


def sarvam_blocks(day, root=H + "/eta-data/ot3-6mic"):
    """[(epoch_start, dur_s, mic, sarvam_words)] from <root>/test-YYYYMMDD/<blk>/ and <root>/<day>/<blk>/ (cut.json + sarvam.json pairs)."""
    out = []
    dirs = [os.path.join(root, "test-" + day.replace("-", "")), os.path.join(root, day)]
    for d in dirs:
        for cut in glob.glob(os.path.join(d, "*", "*.cut.json")):
            mic = os.path.basename(cut)[:-len(".cut.json")]
            sv = cut[:-len(".cut.json")] + ".sarvam.json"
            if not os.path.exists(sv):
                continue
            try:
                c, s = json.load(open(cut)), json.load(open(sv))
                if c.get("status") not in (None, "ok") or not c.get("parts"):
                    continue
                words = len(M.words((s.get("response") or {}).get("transcript", "")))
                out.append((A.parse_utc(c["parts"][0]["roof_start_utc"]), float(c["block_s"]), mic, words))
            except Exception:
                continue
    return out


def pairs(segs, blocks):
    """Per (block, mic): my whisper words (segments overlapping the block, prorated by overlap) vs Sarvam words, plus my SNR/OVRL."""
    from datetime import datetime
    out = []
    mine = []
    for s in segs:
        t = A.parse_utc(s["t_utc"] + "Z") if not s["t_utc"].endswith("+00:00") else A.parse_utc(s["t_utc"])
        mine.append((t, t + s["dur_s"], s))
    for bt, bd, mic, sw in blocks:
        w = snr = ovr = lp = 0.0
        cov = 0.0
        n_lp = 0
        for st, se, s in mine:
            ov = min(bt + bd, se) - max(bt, st)
            if ov <= 0 or mic not in s["mics"]:
                continue
            d = s["mics"][mic]
            f = ov / (se - st)
            w += d.get("whisper_words", 0) * f
            cov += ov
            if d.get("snr_db") is not None:
                snr += d["snr_db"] * ov
            if d.get("ovrl") is not None:
                ovr += d["ovrl"] * ov
        if cov >= 0.5 * bd:
            out.append({"mic": mic, "dur": bd, "sarvam_words": sw, "whisper_words": w, "snr_db": snr / cov, "ovrl": ovr / cov, "sarvam_wpm": sw / bd * 60, "whisper_wpm": w / bd * 60})
    return out


def corr_report(prs):
    def c(rows, a, b):
        return M.pearson([r[a] for r in rows], [r[b] for r in rows])
    rep = {"n_pairs": len(prs), "pooled": {"whisper_vs_sarvam_wpm": c(prs, "whisper_wpm", "sarvam_wpm"), "snr_vs_sarvam_wpm": c(prs, "snr_db", "sarvam_wpm"), "ovrl_vs_sarvam_wpm": c(prs, "ovrl", "sarvam_wpm")}, "per_mic": {}}
    for m in sorted({r["mic"] for r in prs}):
        rows = [r for r in prs if r["mic"] == m]
        rep["per_mic"][m] = {"n": len(rows), "whisper_vs_sarvam_wpm": c(rows, "whisper_wpm", "sarvam_wpm"), "snr_vs_sarvam_wpm": c(rows, "snr_db", "sarvam_wpm"), "ovrl_vs_sarvam_wpm": c(rows, "ovrl", "sarvam_wpm"),
                             "sarvam_wpm": sum(r["sarvam_words"] for r in rows) / (sum(r["dur"] for r in rows) / 60), "whisper_wpm": sum(r["whisper_words"] for r in rows) / (sum(r["dur"] for r in rows) / 60)}
    # per-mic totals: do the mic rankings agree (Spearman over mics)?
    ms = list(rep["per_mic"])
    if len(ms) >= 3:
        from scipy.stats import spearmanr
        rep["rank_agreement_spearman"] = float(spearmanr([rep["per_mic"][m]["whisper_wpm"] for m in ms], [rep["per_mic"][m]["sarvam_wpm"] for m in ms])[0])
    return rep


def run(day, out_root=H + "/eta-data/ot3-micq"):
    d = os.path.join(out_root, day)
    segs = [json.loads(l) for l in open(os.path.join(d, "segments.jsonl"))]
    rep = corr_report(pairs(segs, sarvam_blocks(day)))
    rep = {k: v for k, v in rep.items()}
    json.dump(rep, open(os.path.join(d, "sarvam_corr.json"), "w"), indent=1, sort_keys=True, default=lambda x: None)
    return rep


if __name__ == "__main__":
    ap = argparse.ArgumentParser(); ap.add_argument("day"); ap.add_argument("--out", default=H + "/eta-data/ot3-micq")
    a = ap.parse_args()
    print(json.dumps(run(a.day, a.out), indent=1, sort_keys=True, default=str))
