#!/usr/bin/env python3
"""Compare a peska_score run with the September per-clip score files, claim by claim.
  peska_compare.py <run.json> <sept-dir>      (sept-dir has <clip>.json files)
Prints a markdown table of verdict counts and the largest differences."""
import json, sys
from pathlib import Path
from collections import Counter

run = json.load(open(sys.argv[1]))
sept = {}
for f in Path(sys.argv[2]).glob("[0-9][0-9]-*.json"):
    d = json.load(open(f))
    for c in d["claims"]:
        sept[(f.stem, c["claim"])] = c
rows, miss = [], 0
for r in run["rows"]:
    s = sept.get((r["clip"], r["text"]))
    if not s:
        miss += 1
        continue
    rows.append((r, s))
print(f"matched {len(rows)} of {len(run['rows'])} (unmatched {miss})")
dm = [(abs(r["peska"]["score_mean"] - s["score_mean"]), r, s) for r, s in rows]
dx = [(abs(r["peska"]["score_max"] - s["score_max"]), r, s) for r, s in rows]
print("largest |mean diff|: %.4f   largest |max diff|: %.4f" % (max(x[0] for x in dm), max(x[0] for x in dx)))
def v(m, x):
    return "support" if m >= .05 or x >= .4 else ("reject" if m < .005 and x < .05 else "uncertain")
chg = [(r, s) for r, s in rows if r["peska"]["verdict"] != v(s["score_mean"], s["score_max"])]
print("verdict changes vs September (lab thresholds on September numbers): %d" % len(chg))
for r, s in chg:
    print(f"  {r['clip']} | {r['text'][:60]} | sept m={s['score_mean']:.4f} x={s['score_max']:.4f} -> t4 m={r['peska']['score_mean']:.4f} x={r['peska']['score_max']:.4f} {r['peska']['verdict']}")
print("top 5 mean diffs:")
for d, r, s in sorted(dm, key=lambda x: -x[0])[:5]:
    print(f"  {d:.4f} {r['clip']} | {r['text'][:60]} | sept {s['score_mean']:.4f} t4 {r['peska']['score_mean']:.4f}")
for lab, flt in (("claims", lambda r: not r["is_decoy"]), ("decoys", lambda r: r["is_decoy"])):
    print(lab, "t4", dict(Counter(r["peska"]["verdict"] for r, s in rows if flt(r))),
          "sept", dict(Counter(v(s["score_mean"], s["score_max"]) for r, s in rows if flt(r))))
