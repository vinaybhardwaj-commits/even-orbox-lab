#!/usr/bin/env python3
"""peska-bench stage 3 (CPU): rules R0..R5 x crops on bench/emb.pt + bench/sets.json.
Writes bench/item_scores.json, bench/results.json, bench/table.md."""
import json, math, sys
from pathlib import Path
import numpy as np
import torch

BENCH = Path.home() / "eta-data/orbox-staging/film/peska/bench"
NEG = ["open laparotomy with hand retractors and exposed bowel",
       "chest radiograph showing bilateral lung fields on a light box",
       "dermatology close-up of skin on a patient's forearm",
       "arthroscopic view of knee joint articular cartilage",
       "robotic surgical console screens and hand controls in the OR"]
CROPS = ["centre", "pad", "circle"]
SETS = ["P-qwen", "P-gem", "N1", "N2", "N3", "N4"]
NSETS = ["N1", "N2", "N3", "N4"]
SEED = 7


def grid(t, dur):
    return min(max(round(t * 2) / 2, 0.0), math.floor((dur - 0.5) * 2) / 2)


def times5(s, e, dur):
    if e - s < 3:
        m = (s + e) / 2
        s, e = m - 1.5, m + 1.5
    if s < 0:
        e -= s; s = 0
    if e > dur - 0.5:
        s -= e - (dur - 0.5); e = dur - 0.5
        s = max(s, 0)
    return [grid(s + (k + 0.5) * (e - s) / 5, dur) for k in range(5)]


def times1(s, e, dur):  # the scorer's own-range rule, 1 frame per second
    if e - s < 3:
        s, e = s - 2, e + 2
    s, e = max(0.0, s), min(dur - 0.5, e)
    ts, t = [], math.floor(s + 0.5)
    while t <= e:
        ts.append(float(t)); t += 1
    if len(ts) < 3:
        ts = [s + (e - s) * i / 2 for i in range(3)]
    return [grid(t, dur) for t in ts]


def auc(pos, neg):
    pos, neg = np.asarray(pos), np.asarray(neg)
    allv = np.concatenate([pos, neg])
    order = allv.argsort(kind="mergesort")
    ranks = np.empty(len(allv)); i = 0
    sv = allv[order]
    while i < len(sv):
        j = i
        while j + 1 < len(sv) and sv[j + 1] == sv[i]:
            j += 1
        ranks[order[i:j + 1]] = (i + j) / 2 + 1
        i = j + 1
    return float((ranks[:len(pos)].sum() - len(pos) * (len(pos) + 1) / 2) / (len(pos) * len(neg)))


def main():
    S = json.load(open(BENCH / "sets.json"))
    E = torch.load(BENCH / "emb.pt")
    items, cf, clips = S["items"], S["cf"], S["clips"]
    kidx = {k: i for i, k in enumerate(map(tuple, E["keys"]))}
    tidx = {t: i for i, t in enumerate(E["texts"])}
    TE, IMG = E["temb"], E["img"]
    NEGM = TE[[tidx[t] for t in NEG]]
    rng = np.random.RandomState(SEED)
    ref = rng.choice(len(E["keys"]), 200, replace=False)  # 200 frames from the whole film, fixed
    REF = {c: IMG[c][ref] for c in CROPS}

    sc = {}  # (rule, crop) -> {item id: score}
    def put(rule, crop, iid, v):
        sc.setdefault((rule, crop), {})[iid] = float(v)

    for it in items:
        dur = clips[it["clip"]]
        t5 = times5(it["t0"], it["t1"], dur)
        t1 = times1(it["t0"], it["t1"], dur)
        T = TE[tidx[it["text"]]]
        CF = TE[[tidx[t] for t in cf[it["text"]]]]
        for crop in CROPS:
            F = IMG[crop][[kidx[(it["clip"], t)] for t in t5]]
            p = (100 * F @ torch.cat([T[None], NEGM]).T).softmax(-1)[:, 0]
            put("R1", crop, it["id"], p.mean())
            put("R2", crop, it["id"], (p >= 0.5).float().mean())
            p3 = (100 * F @ torch.cat([T[None], CF, NEGM]).T).softmax(-1)
            put("R3a", crop, it["id"], (p3.argmax(-1) == 0).float().mean())
            put("R3b", crop, it["id"], p3[:, 0].mean())
            s = 100 * F @ T
            r = 100 * REF[crop] @ T
            put("R4", crop, it["id"], (s.mean() - r.mean()) / r.std())
            if crop == "centre":
                put("R0-5f", crop, it["id"], max(float(p.mean()) / 0.05, float(p.max()) / 0.4))
                F1 = IMG[crop][[kidx[(it["clip"], t)] for t in t1]]
                q = (100 * F1 @ torch.cat([T[None], NEGM]).T).softmax(-1)[:, 0]
                put("R0-1fps", crop, it["id"], max(float(q.mean()) / 0.05, float(q.max()) / 0.4))
    ids = [i["id"] for i in items]
    # mean of the three crops for R1..R4
    for rule in ["R1", "R2", "R3a", "R3b", "R4"]:
        sc[(rule, "mean3")] = {i: float(np.mean([sc[(rule, c)][i] for c in CROPS])) for i in ids}
    # R5: both R3b and R4 must pass at the same pooled quantile; scalar = min of the two percentile ranks
    for crop in CROPS + ["mean3"]:
        def pct(rule):
            v = np.array([sc[(rule, crop)][i] for i in ids])
            r = v.argsort().argsort() / (len(v) - 1)
            return dict(zip(ids, r))
        a, b = pct("R3b"), pct("R4")
        sc[("R5", crop)] = {i: min(a[i], b[i]) for i in ids}

    setof = {i["id"]: i["set"] for i in items}
    res, lines = [], []
    for (rule, crop), d in sorted(sc.items()):
        by = {s: np.array([d[i] for i in ids if setof[i] == s]) for s in SETS}
        row = dict(rule=rule, crop=crop)
        for ps in ("P-qwen", "P-gem"):
            for ns in NSETS:
                row[f"auc {ps}|{ns}"] = round(auc(by[ps], by[ns]), 3)
        thr = float(np.quantile(by["N1"], 0.95, method="higher"))
        row["thr_at_N1_5pct"] = round(thr, 4)
        for ns in NSETS:
            row[f"wp {ns}"] = round(float((by[ns] > thr).mean()), 3)
        for ps in ("P-qwen", "P-gem"):
            row[f"kept {ps}"] = round(float((by[ps] > thr).mean()), 3)
        if rule.startswith("R0"):  # current rule at its own fixed thresholds (support verdict)
            for ns in NSETS:
                row[f"R0fixed wp {ns}"] = round(float((by[ns] >= 1.0).mean()), 3)
            for ps in ("P-qwen", "P-gem"):
                row[f"R0fixed kept {ps}"] = round(float((by[ps] >= 1.0).mean()), 3)
        res.append(row)
    json.dump({f"{r}|{c}": d for (r, c), d in sc.items()}, open(BENCH / "item_scores.json", "w"))
    json.dump(res, open(BENCH / "results.json", "w"), indent=1)
    hdr = ["rule", "crop", "AUC Pq|N1", "Pq|N2", "Pq|N3", "Pq|N4", "Pg|N3", "wpN1", "wpN2", "wpN3", "wpN4", "keptPq", "keptPg"]
    out = ["| " + " | ".join(hdr) + " |", "|" + "---|" * len(hdr)]
    for r in res:
        out.append("| %s | %s | %.3f | %.3f | %.3f | %.3f | %.3f | %.2f | %.2f | %.2f | %.2f | %.2f | %.2f |" % (
            r["rule"], r["crop"], r["auc P-qwen|N1"], r["auc P-qwen|N2"], r["auc P-qwen|N3"], r["auc P-qwen|N4"],
            r["auc P-gem|N3"], r["wp N1"], r["wp N2"], r["wp N3"], r["wp N4"], r["kept P-qwen"], r["kept P-gem"]))
    (BENCH / "table.md").write_text("\n".join(out) + "\n")
    print("\n".join(out))
    for r in res:
        if r["rule"].startswith("R0"):
            print(r["rule"], {k: v for k, v in r.items() if k.startswith("R0fixed")})
    # named rule: lowest N3 wrong-pass with P-qwen kept >= 0.02 (nothing keeps 0.20 at N1 <= 5%), then higher AUC on N3
    cand = [r for r in res if not r["rule"].startswith("R0") and r["kept P-qwen"] >= 0.02]
    cand.sort(key=lambda r: (r["wp N3"], -r["auc P-qwen|N3"]))
    print("NAMED:", cand[0]["rule"], cand[0]["crop"], cand[0])
    json.dump(dict(named=[cand[0]["rule"], cand[0]["crop"]], row=cand[0], top5=cand[:5]), open(BENCH / "named.json", "w"), indent=1)


if __name__ == "__main__":
    main()
