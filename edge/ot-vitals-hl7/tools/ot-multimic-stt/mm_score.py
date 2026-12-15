"""Score a 6-mic same-moment test and write RESULT.md. Stdlib only."""
import json
import os
import re
import statistics

import mm_plan as P

MICS = ["roof", "o3-mic2", "o3-cam", "pi-cond", "pi-diag", "pi-down"]
TOK = re.compile(r"[^\s.,;:!?\"'()\[\]{}।॥|/\\-]+")  # whitespace words; \w would split Indic combining marks


def toks(text):
    return [t.lower() for t in TOK.findall(text or "")]


def collapse_runs(tk, keep=3):
    """Hallucination guard: a token repeated more than `keep` times in a row (Sarvam loops on noise) counts `keep` times."""
    out, run = [], 0
    for t in tk:
        run = run + 1 if out and out[-1] == t else 1
        if run <= keep:
            out.append(t)
    return out


def count_words(text):
    return len(collapse_runs(toks(text)))


def ngram_share(tk, n=3):
    """share of tokens that lie inside a repeated n-gram (an n-gram occurring >= 2 times in the block, every occurrence counted)."""
    if len(tk) < n:
        return 0.0
    from collections import Counter
    grams = [tuple(tk[k:k + n]) for k in range(len(tk) - n + 1)]
    c = Counter(grams)
    cov = [False] * len(tk)
    for k, g in enumerate(grams):
        if c[g] >= 2:
            for m in range(k, k + n):
                cov[m] = True
    return sum(cov) / len(tk)


def is_loop(text, min_words=20, thr=0.5):
    """A block is a hallucination "loop" when more than `thr` of its (raw, uncollapsed) tokens sit in repeated trigrams."""
    t = toks(text)
    return len(t) >= min_words and ngram_share(t) > thr


def confirmed_counts(block):
    """block = {mic: collapsed token list or None (loop / no response)}. -> {mic: confirmed word count}: tokens of the mic whose type
    appears (count-capped) in >= 1 OTHER mic of the same block. Loop blocks neither count nor confirm (they are passed as None)."""
    from collections import Counter
    cnt = {m: Counter(t) for m, t in block.items() if t is not None}
    out = {}
    for m, c in cnt.items():
        best = Counter()
        for o, co in cnt.items():
            if o != m:
                for w, k in co.items():
                    if k > best[w]:
                        best[w] = k
        out[m] = sum(min(k, best[w]) for w, k in c.items())
    return out


def sign_test(wins, losses):
    """two-sided exact binomial p of wins vs losses (ties dropped)."""
    from math import comb
    n = wins + losses
    if n == 0:
        return 1.0
    k = min(wins, losses)
    return min(1.0, 2.0 * sum(comb(n, i) for i in range(k + 1)) / 2 ** n)


def sarvam_text(d):
    r = (d or {}).get("response") or {}
    return r.get("transcript") or ""


def mini_text(d):
    r = (d or {}).get("response") or {}
    t = r.get("transcript_native")
    if not t:
        t = " ".join((s.get("text") or "").strip() for s in r.get("segments") or [])
    return t or ""


def dice(a, b):
    """multiset Dice of two token lists; 1.0 when both empty."""
    if not a and not b:
        return 1.0
    if not a or not b:
        return 0.0
    from collections import Counter
    ca, cb = Counter(a), Counter(b)
    inter = sum((ca & cb).values())
    return 2.0 * inter / (len(a) + len(b))


def load_seg(seg_dir):
    out = {}
    for mic in MICS:
        side = _j(os.path.join(seg_dir, mic + ".cut.json"))
        if side is None:
            continue
        out[mic] = {"side": side, "sarvam": _j(os.path.join(seg_dir, mic + ".sarvam.json")),
                    "mini": _j(os.path.join(seg_dir, mic + ".mini.json"))}
    return out


def _j(p):
    try:
        with open(p, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def block_stats(d, speech_s):
    """per-mic stats for one block: {mic: {raw, conf, loop, empty, snr, lp, mini_raw, tokens}}, confirmed words computed across mics."""
    st = {}
    for m in d:
        if not d[m]["sarvam"]:
            continue
        txt = sarvam_text(d[m]["sarvam"])
        tk = collapse_runs(toks(txt))
        loop = is_loop(txt)
        r = d[m]["sarvam"].get("response") or {}
        st[m] = {"raw": len(tk), "loop": loop, "empty": not tk, "tokens": tk, "snr": d[m]["side"].get("snr_db") or 0.0,
                 "lp": r.get("language_probability"), "mini": (collapse_runs(toks(mini_text(d[m]["mini"]))) if d[m]["mini"] else None)}
    conf = confirmed_counts({m: (None if v["loop"] else v["tokens"]) for m, v in st.items()})
    for m, v in st.items():
        v["conf"] = conf.get(m, 0)
    return st


def score(root, plan):
    """Unpadded-speech-minute metrics. plan segments need "speech_s" (unpadded gated speech seconds of the block).
    wpm = words / unpadded speech minutes of the non-loop blocks; confirmed words are the primary column."""
    segs = [(s, load_seg(os.path.join(root, s["seg_id"]))) for s in plan["segments"]]
    keys = ("min", "raw", "conf", "n", "empty", "loops", "uniq", "mini_w", "mini_n")
    per = {m: {k: 0 for k in keys} for m in MICS}
    for m in MICS:
        per[m].update(pair=[], agree=[], lp=[], snr=[], wins=0, unaligned=0, lag=[], rich=dict(min=0.0, raw=0, conf=0),
                      emp=dict(min=0.0, raw=0, conf=0))
    orc = {"min": 0.0, "conf": 0, "roof_conf": 0}
    pair = {"w": 0, "t": 0, "l": 0, "w_rich": 0, "t_rich": 0, "l_rich": 0}
    for s, d in segs:
        mins = s["speech_s"] / 60.0
        st = block_stats(d, s["speech_s"])
        for m in d:
            if d[m]["side"].get("status") != "ok":
                per[m]["unaligned"] += 1
            elif d[m]["side"].get("lag_s") is not None:
                per[m]["lag"].append(d[m]["side"]["lag_s"])
        good = {m: v for m, v in st.items() if not v["loop"]}
        bucket = "rich" if s["set"] == "rich" else "emp"
        for m, v in st.items():
            p = per[m]
            p["n"] += 1
            p["empty"] += 1 if v["empty"] else 0
            p["loops"] += 1 if v["loop"] else 0
            if v["lp"] is not None:
                p["lp"].append(float(v["lp"]))
            p["snr"].append(v["snr"])
            if v["mini"] is not None:
                p["mini_n"] += 1
                p["mini_w"] += len(v["mini"])
                if not v["loop"]:
                    p["agree"].append(dice(v["tokens"], v["mini"]))
            if v["loop"]:
                continue
            p["min"] += mins
            p["raw"] += v["raw"]
            p["conf"] += v["conf"]
            p[bucket]["min"] += mins
            p[bucket]["raw"] += v["raw"]
            p[bucket]["conf"] += v["conf"]
            roof_t = good.get("roof", {}).get("tokens", [])
            if m != "roof":
                p["uniq"] += len(set(v["tokens"]) - set(roof_t))
            others = [dice(v["tokens"], o["tokens"]) for om, o in good.items() if om != m]
            if others:
                p["pair"].append(sum(others) / len(others))
        if good:
            best = max(good, key=lambda m: (good[m]["conf"], good[m]["snr"]))
            if good[best]["conf"] > 0:
                per[best]["wins"] += 1
            orc["min"] += mins
            orc["conf"] += good[best]["conf"]
            orc["roof_conf"] += good.get("roof", {}).get("conf", 0)
        if "roof" in good and "o3-mic2" in good:
            a, b = good["roof"]["conf"], good["o3-mic2"]["conf"]
            k = "w" if a > b else "l" if a < b else "t"
            pair[k] += 1
            if bucket == "rich":
                pair[k + "_rich"] += 1
    return {"per": per, "oracle": orc, "pair": pair, "segs": segs}


def wpm(w, mi):
    return "%.1f" % (w / mi) if mi else "-"


def mean(x):
    return sum(x) / len(x) if x else 0.0


def table(res):
    rows = ["| mic | blocks | confirmed w/min (primary) | raw w/min | empty % | loop blocks (excluded) | confirmed w/min rich | confirmed w/min roof-empty set | unique vs roof | pairwise Dice | Sarvam-vs-router Dice | router raw w/min | mean lang prob | best-mic wins | mean SNR dB | unaligned |",
            "|" + "---|" * 16]
    for m in MICS:
        p = res["per"][m]
        if not p["n"]:
            rows.append("| %s | 0 |" % m + " - |" * 14)
            continue
        rows.append("| %s | %d | %s | %s | %.0f | %d | %s | %s | %d | %.2f | %s | %s | %s | %d | %.1f | %d |" % (
            m, p["n"], wpm(p["conf"], p["min"]), wpm(p["raw"], p["min"]), 100.0 * p["empty"] / p["n"], p["loops"],
            wpm(p["rich"]["conf"], p["rich"]["min"]), wpm(p["emp"]["conf"], p["emp"]["min"]), p["uniq"], mean(p["pair"]),
            "%.2f" % mean(p["agree"]) if p["agree"] else "-", wpm(p["mini_w"], p["min"]) if p["mini_n"] else "-",
            "%.3f" % mean(p["lp"]) if p["lp"] else "-", p["wins"], mean(p["snr"]), p["unaligned"]))
    return "\n".join(rows)


def write_result(root, plan, path=None, context=None):
    res = score(root, plan)
    per, orc, pr = res["per"], res["oracle"], res["pair"]
    roof = per["roof"]
    L = ["# OT3 same-moment 6-mic test, 7 Nov 2026 (IST) - v2 (fix1 rules)", "",
         "%d blocks: %d rich (%.1f gate-speech min, most roof words, spread over %d chunks) + %d roof-empty (%.1f min)." % (
             len(plan["segments"]), plan["n_rich"], plan["rich_s"] / 60.0, plan["n_chunks_rich"], plan["n_empty"], plan["empty_s"] / 60.0),
         "**Definitions.** Minutes = UNPADDED gated speech (Silero segments intersected with the block parts), never padded block seconds. "
         "Raw words = Sarvam saaras:v4 codemix tokens with runs >3 of one token collapsed. Blocks whose repeated-trigram share is > 0.5 are 'loop' "
         "blocks: counted, reported, excluded from words and minutes. **Confirmed words** (primary) = a mic's tokens whose type is present "
         "(count-capped) in >= 1 other mic of the same block. Empty rate is always shown next to words. Best-of-6 and wins use confirmed words (ties: higher SNR).", "",
         table(res), "",
         "Best-of-6 oracle (per block the mic with most confirmed words): **%s confirmed words/min** vs roof alone **%s** on the same blocks." % (
             wpm(orc["conf"], orc["min"]), wpm(orc["roof_conf"], orc["min"])), ""]
    for lab, sfx in (("all blocks", ""), ("rich set", "_rich")):
        w, t, l = pr["w" + sfx], pr["t" + sfx], pr["l" + sfx]
        L.append("Roof vs o3-mic2 per block (confirmed words), %s: roof wins %d, ties %d, mic2 wins %d, two-sided sign test p = %.2f (n=%d non-tied)." % (
            lab, w, t, l, sign_test(w, l), w + l))
    L += ["", "Unaligned cuts (z below threshold, not cut or sent) are in the last column. Loop blocks per mic are in the 'loop blocks' column."]
    if context:
        L += [""] + context
    L += ["", "## Lags (s, mic = roof + lag), block anchors"]
    for m in MICS[1:]:
        lg = per[m]["lag"]
        if lg:
            L.append("- %s: min %.2f, median %.2f, max %.2f (n=%d)" % (m, min(lg), statistics.median(lg), max(lg), len(lg)))
    L += ["", "## Example blocks (Sarvam text per mic)"]
    ex = sorted([x for x in res["segs"] if x[0]["set"] == "rich"], key=lambda x: -x[0].get("roof_words_prior", 0))[:3]
    ex += [x for x in res["segs"] if x[0]["set"] == "roof_empty"][:2]
    for s, d in ex:
        L += ["", "### %s (%s, %.1f s speech)" % (s["seg_id"], s["set"], s["speech_s"])]
        for m in MICS:
            if m in d and d[m]["sarvam"]:
                L.append("- **%s** (%d w, router %d w): %s" % (m, len(collapse_runs(toks(sarvam_text(d[m]["sarvam"])))),
                                                             len(toks(mini_text(d[m]["mini"]))) if d[m]["mini"] else -1,
                                                             sarvam_text(d[m]["sarvam"])[:700] or "(empty)"))
    out = path or os.path.join(root, "RESULT.md")
    with open(out, "w", encoding="utf-8") as f:
        f.write("\n".join(L) + "\n")
    os.chmod(out, 0o600)
    return res
