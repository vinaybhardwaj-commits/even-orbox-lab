#!/usr/bin/env python3
"""Running scorecard (Part D): new OT3 install (roof + 5 labcap mics) vs old OT3 install (Sep side mic) vs OT2, per IST day.
Stdlib only. One history row per (day, stream) in <out>/scorecard/history.jsonl (re-running a day replaces its rows), and
<out>/scorecard/latest.md: cumulative table over CASE days (speech-min >= 20), bootstrap 95% CI over days, roof-vs-mic2 pair series, verdict.

Words/speech-min = words / minutes of the speech blocks actually transcribed (Silero 0.5 gate blocks, 0.3 s padding, same packer as ot-drain).
Streams: ot2, ot3_roof, o3-mic2 o3-cam pi-cond pi-diag pi-down (saaras:v4 via ot-multimic-stt), ot3_old_v3 (Sep, saaras:v3, whole 15-min windows
normalised by the gated speech seconds of the same window; empty = window with 0 words), ot3_old_v4 (Sep, 3 busiest days re-sent with v4).
Case day: >= 20 gated speech minutes (webcam case-on from tools/ot-frames is not wired in yet)."""
import argparse
import collections
import glob
import json
import os
import random
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mm_plan as P  # noqa: E402
from mm_score import (collapse_runs, confirmed_counts, count_words, is_loop, sign_test, toks)  # noqa: E402

H = P.H
CASE_MIN = 20.0
MIN_CASE_DAYS = 5
LABCAP = ["o3-mic2", "o3-cam", "pi-cond", "pi-diag", "pi-down"]
SRC = {
    "ot2": {"decisions": H + "/eta-data/tapes/ot-gate/gate-decisions.jsonl", "transcripts": H + "/eta-data/tapes/ot-gate/transcripts",
            "rooms": ["room_mah3aspr"], "since": "2026-10-29"},
    "ot3_roof": {"decisions": H + "/eta-data/tapes-ot3/ot-gate/gate-decisions.jsonl",
                 "transcripts": H + "/eta-data/tapes-ot3/ot-gate/transcripts", "rooms": ["room_jwyrr4dc", "room_7egw2my6"],
                 "since": "2026-11-06"},
}
OUT = os.path.expanduser(os.environ.get("MM_OUT", H + "/eta-data/ot3-6mic"))
INSTALL = {"ot2": "OT2", "ot3_roof": "OT3-new", "ot3_old_v3": "OT3-old", "ot3_old_v3g": "OT3-old", "ot3_old_v4": "OT3-old"}
INSTALL.update({m: "OT3-new" for m in LABCAP})


def case_day(speech_min):
    return speech_min >= CASE_MIN


def bootstrap_ci(xs, n=2000, seed=7, alpha=0.05):
    """(mean, lo, hi): percentile bootstrap over days. One value -> (x, None, None)."""
    xs = [x for x in xs if x is not None]
    if not xs:
        return None, None, None
    m = sum(xs) / len(xs)
    if len(xs) < 2:
        return m, None, None
    rng = random.Random(seed)
    means = sorted(sum(rng.choice(xs) for _ in xs) / len(xs) for _ in range(n))
    return m, means[int(n * alpha / 2)], means[min(n - 1, int(n * (1 - alpha / 2)))]


def stream_day_from_gate(stream, day, cfg=None):
    """gated numbers + transcribed words for a stream on an IST day, from ot-drain gate decisions + transcripts."""
    c = cfg or SRC[stream]
    latest = {}
    for r in P.read_jsonl(c["decisions"]):
        if r.get("room_id") in c["rooms"] and (r["chunk_id"] not in latest or latest[r["chunk_id"]].get("decision") == "skip"):
            latest[r["chunk_id"]] = r
    day_chunks = {cid: r for cid, r in latest.items() if P.ist_day(P.parse_utc(r["started_at"])) == day}
    rec = sum(float(r.get("raw_s") or 0) for r in day_chunks.values())
    speech = sum(float(r.get("speech_s") or 0) for r in day_chunks.values() if r.get("decision") != "send_rescue")
    words = blocks = empty = loops = 0
    speech_blk = 0.0
    lp = []
    for f in glob.glob(os.path.join(c["transcripts"], "*", "*.json")):
        cid = os.path.basename(f)[:-5]
        if cid not in day_chunks:
            continue
        try:
            d = json.load(open(f))
        except (OSError, ValueError):
            continue
        segs = day_chunks[cid].get("segments") if day_chunks[cid].get("decision") != "send_all" else None
        for b in d.get("blocks") or []:
            resp = b.get("response")
            if not isinstance(resp, dict):
                continue
            txt = resp.get("transcript") or ""
            n = count_words(txt)
            blocks += 1
            empty += 0 if n else 1
            if is_loop(txt):
                loops += 1
                continue
            words += n
            speech_blk += P.speech_in_block(b.get("offsets") or [[0, float(b.get("block_s") or 0), 0]], segs)
            if resp.get("language_probability") is not None:
                lp.append(float(resp["language_probability"]))
    r = _row(day, stream, "saaras:v4", rec, speech, words, blocks, empty, speech_blk, lp)
    r["loop_blocks"] = loops
    return r


def _row(day, stream, model, rec_s, speech_s, words, units, empty, norm_s, lp, unit="block"):
    return {"day_ist": day, "stream": stream, "install": INSTALL.get(stream, stream), "model": model, "recorded_min": round(rec_s / 60, 1),
            "speech_min": round(speech_s / 60, 2), "speech_share": round(speech_s / rec_s, 4) if rec_s else None,
            "words": words, "units": units, "unit": unit, "norm_min": round(norm_s / 60, 2), "norm": "unpadded gated speech of the non-loop blocks",
            "words_per_speech_min": round(words / (norm_s / 60), 1) if norm_s > 0 else None,
            "empty_rate": round(empty / units, 4) if units else None, "conf_lang_prob": round(sum(lp) / len(lp), 4) if lp else None,
            "day_type": "case" if case_day(speech_s / 60) else "no_case"}


def roof_block_resp(chunk_id, block_idx):
    """roof response for a block from the ot-drain transcript (daily runs do not re-send the roof); None if absent."""
    for f in glob.glob(os.path.join(SRC["ot3_roof"]["transcripts"], "*", chunk_id + ".json")):
        try:
            d = json.load(open(f))
        except (OSError, ValueError):
            continue
        for b in d.get("blocks") or []:
            if b.get("block_idx") == block_idx and isinstance(b.get("response"), dict):
                return b["response"]
    return None


def mics_day(day, out=None, decisions=None):
    """per-mic accumulators plus the roof-vs-mic2 pair from <out>/<day>/<seg>/*.sarvam.json. Minutes are UNPADDED gated speech (decisions'
    segments x block parts); loop blocks are counted and excluded; confirmed words need >= 2 mics on the block."""
    root = os.path.join(out or OUT, day)
    dec = decisions if decisions is not None else {r["chunk_id"]: r for r in P.read_jsonl(SRC["ot3_roof"]["decisions"])}
    mk = lambda: {"raw": 0, "conf": 0, "units": 0, "empty": 0, "loops": 0, "norm": 0.0, "lp": []}
    per = {m: mk() for m in ["roof"] + LABCAP}
    pair = {"segs": 0, "roof_raw": 0, "mic2_raw": 0, "roof_conf": 0, "mic2_conf": 0, "w": 0, "t": 0, "l": 0, "roof_empty": 0, "mic2_empty": 0,
            "best_conf": 0, "norm": 0.0}
    for seg in sorted(glob.glob(os.path.join(root, "*"))):
        if not os.path.isdir(seg):
            continue
        sid = os.path.basename(seg)
        cid, _, bi = sid.rpartition("_b")
        info, tok, resp = None, {}, {}
        for m in LABCAP + ["roof"]:
            try:
                s = json.load(open(os.path.join(seg, m + ".sarvam.json")))
                info = info or json.load(open(os.path.join(seg, m + ".cut.json")))
            except (OSError, ValueError, KeyError):
                if m != "roof" or info is None:
                    continue
                rr = roof_block_resp(cid, int(bi)) if bi.isdigit() else None
                if rr is None:
                    continue
                s = {"response": rr}
            resp[m] = s.get("response") or {}
        if not resp or info is None:
            continue
        dd = dec.get(cid) or {}
        segs = dd.get("segments") if dd.get("decision") != "send_all" else None
        speech = P.speech_in_block(info["offsets"], segs)
        for m, r in resp.items():
            txt = r.get("transcript") or ""
            p = per[m]
            p["units"] += 1
            p["empty"] += 0 if count_words(txt) else 1
            if is_loop(txt):
                p["loops"] += 1
                continue
            tok[m] = collapse_runs(toks(txt))
            if r.get("language_probability") is not None:
                p["lp"].append(float(r["language_probability"]))
        conf = confirmed_counts(tok)
        for m, tk in tok.items():
            p = per[m]
            p["raw"] += len(tk)
            p["conf"] += conf.get(m, 0)
            p["norm"] += speech
        if "roof" in tok and "o3-mic2" in tok:
            q = pair
            q["segs"] += 1
            q["norm"] += speech
            q["roof_raw"] += len(tok["roof"])
            q["mic2_raw"] += len(tok["o3-mic2"])
            q["roof_conf"] += conf["roof"]
            q["mic2_conf"] += conf["o3-mic2"]
            q["roof_empty"] += 0 if tok["roof"] else 1
            q["mic2_empty"] += 0 if tok["o3-mic2"] else 1
            q["best_conf"] += max(conf.values())
            a, b = conf["roof"], conf["o3-mic2"]
            q["w" if a > b else "l" if a < b else "t"] += 1
    return per, pair


def build_day(day, out=None):
    """all history rows for one IST day (only streams with data)."""
    rows = []
    for st in ("ot2", "ot3_roof"):
        if day >= SRC[st]["since"]:
            r = stream_day_from_gate(st, day)
            if r["recorded_min"] > 0:
                rows.append(r)
    roof_row = next((r for r in rows if r["stream"] == "ot3_roof"), None)
    per, pair = mics_day(day, out)
    for m in LABCAP:
        p = per[m]
        if p["units"]:
            r = _row(day, m, "saaras:v4", (roof_row or {}).get("recorded_min", 0) * 60, (roof_row or {}).get("speech_min", 0) * 60,
                     p["raw"], p["units"], p["empty"], p["norm"], p["lp"])
            r["confirmed_wpm"] = round(p["conf"] / (p["norm"] / 60), 1) if p["norm"] > 0 else None
            r["loop_blocks"] = p["loops"]
            rows.append(r)
    if pair["segs"]:
        n = pair["norm"] / 60
        rows.append({"day_ist": day, "stream": "pair:roof-vs-mic2", "install": "OT3-new", "model": "saaras:v4", "segs": pair["segs"],
                     "norm_min": round(n, 2), "roof_conf_wpm": round(pair["roof_conf"] / n, 1) if n else None,
                     "mic2_conf_wpm": round(pair["mic2_conf"] / n, 1) if n else None,
                     "roof_raw_wpm": round(pair["roof_raw"] / n, 1) if n else None, "mic2_raw_wpm": round(pair["mic2_raw"] / n, 1) if n else None,
                     "roof_empty_rate": round(pair["roof_empty"] / pair["segs"], 4), "mic2_empty_rate": round(pair["mic2_empty"] / pair["segs"], 4),
                     "roof_wins": pair["w"], "ties": pair["t"], "mic2_wins": pair["l"], "sign_p": round(sign_test(pair["w"], pair["l"]), 4),
                     "best_of_6_conf_wpm": round(pair["best_conf"] / n, 1) if n else None,
                     "roof_over_best": round(pair["roof_conf"] / pair["best_conf"], 3) if pair["best_conf"] else None,
                     "day_type": roof_row["day_type"] if roof_row else None})
    return rows


def write_history(path, new_rows):
    """replace rows with the same (day_ist, stream) key, keep the rest, atomic rewrite. Idempotent."""
    old = P.read_jsonl(path)
    keys = {(r["day_ist"], r["stream"]) for r in new_rows}
    keep = [r for r in old if (r["day_ist"], r["stream"]) not in keys]
    allr = sorted(keep + new_rows, key=lambda r: (r["day_ist"], r["stream"]))
    os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
    tmp = path + ".part"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        for r in allr:
            f.write(json.dumps(r, separators=(",", ":")) + "\n")
    os.rename(tmp, path)
    return allr


def cumulative(rows):
    """{stream: {n_days, wpm (mean, lo, hi), empty (mean, lo, hi)}} over case days only."""
    by = collections.defaultdict(list)
    for r in rows:
        if r.get("day_type") == "case" and not r["stream"].startswith("pair:"):
            by[r["stream"]].append(r)
    return {s: {"n_days": len(v), "wpm": bootstrap_ci([r["words_per_speech_min"] for r in v]),
                "empty": bootstrap_ci([r["empty_rate"] for r in v]), "model": v[0]["model"]} for s, v in sorted(by.items())}


def verdict(cum):
    n = {inst: max([c["n_days"] for s, c in cum.items() if INSTALL.get(s) == inst] or [0]) for inst in ("OT3-new", "OT3-old", "OT2")}
    short = [i for i, k in n.items() if k < MIN_CASE_DAYS]
    if short:
        return "Not enough case days yet (need >= %d per installation; have %s)." % (
            MIN_CASE_DAYS, ", ".join("%s %d" % (i, n[i]) for i in ("OT3-new", "OT3-old", "OT2")))
    r, o, t = cum.get("ot3_roof"), cum.get("ot3_old_v3g") or cum.get("ot3_old_v4") or cum.get("ot3_old_v3"), cum.get("ot2")
    if not (r and o and t):
        return "Enough case days but a stream is missing."
    def cmp(a, b, name):
        if a["wpm"][1] is None or b["wpm"][1] is None:
            return "%s: no CI" % name
        if a["wpm"][1] > b["wpm"][2]:
            return "roof higher than %s (CIs do not overlap)" % name
        if a["wpm"][2] < b["wpm"][1]:
            return "roof lower than %s (CIs do not overlap)" % name
        return "roof not distinguishable from %s (CIs overlap)" % name
    return "Words per speech-min on case days: %s; %s. Population comparison, not same-moment." % (cmp(r, o, "OT3-old"), cmp(r, t, "OT2"))


def fmt(t):
    m, lo, hi = t
    if m is None:
        return "-"
    return "%.1f" % m if lo is None else "%.1f [%.1f, %.1f]" % (m, lo, hi)


def write_latest(rows, path):
    cum = cumulative(rows)
    L = ["# OT3 scorecard (case days: >= %d gated speech-min)" % CASE_MIN, "", "**Verdict:** " + verdict(cum), "",
         "All minutes are UNPADDED gated speech (Silero segments x block parts); loop blocks (repeated-trigram share > 0.5) are excluded from words and minutes "
         "and counted in the daily rows. The empty rate is shown next to every words figure.", "",
         "| stream | install | model | case days | raw words/speech-min mean [95% CI over days] | empty rate mean [95% CI] |", "|---|---|---|---|---|---|"]
    for s, c in cum.items():
        L.append("| %s | %s | %s | %d | %s | %s |" % (s, INSTALL.get(s, s), c["model"], c["n_days"], fmt(c["wpm"]),
                                                   fmt(tuple(None if x is None else x * 100 for x in c["empty"])) + " %"))
    L += ["", "ot3_old_v3 = Sep, saaras:v3, whole ungated windows / gated speech of the same window (inflated: v3 heard speech the 0.5 gate misses). "
          "ot3_old_v3g = v3 words inside the gate segments only. v3 and v4 differ in script (Kannada vs Latin): only COUNTS per speech-minute are "
          "comparable across them, never word strings. Streams are different days, cases and speakers: a population comparison.", "",
          "## Roof vs o3-mic2 (same blocks, same moment; confirmed words per unpadded speech-min)", "",
          "| day | type | blocks | roof conf w/min | mic2 conf w/min | roof raw | mic2 raw | roof empty % | mic2 empty % | roof/tie/mic2 | sign p | best-of-6 conf | roof/best |",
          "|---|---|---|---|---|---|---|---|---|---|---|---|---|"]
    for r in rows:
        if r["stream"] == "pair:roof-vs-mic2":
            L.append("| %s | %s | %d | %s | %s | %s | %s | %.0f | %.0f | %d/%d/%d | %.2f | %s | %s |" % (
                r["day_ist"], r["day_type"], r["segs"], r["roof_conf_wpm"], r["mic2_conf_wpm"], r["roof_raw_wpm"], r["mic2_raw_wpm"],
                100 * r["roof_empty_rate"], 100 * r["mic2_empty_rate"], r["roof_wins"], r["ties"], r["mic2_wins"], r["sign_p"],
                r["best_of_6_conf_wpm"], r["roof_over_best"]))
    L += ["", "## Daily rows (all days)", "",
          "| day | stream | type | speech min | speech share | raw w/speech-min | confirmed w/min | empty % | loop blocks |", "|---|---|---|---|---|---|---|---|---|"]
    for r in rows:
        if not r["stream"].startswith("pair:"):
            L.append("| %s | %s | %s | %s | %s | %s | %s | %s | %s |" % (
                r["day_ist"], r["stream"], r["day_type"], r["speech_min"], "%.1f %%" % (100 * r["speech_share"]) if r["speech_share"] is not None else "-",
                r["words_per_speech_min"], r.get("confirmed_wpm", "-"), "-" if r["empty_rate"] is None else "%.0f" % (100 * r["empty_rate"]),
                r.get("loop_blocks", "-")))
    os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
    with open(path, "w") as f:
        f.write("\n".join(L) + "\n")
    os.chmod(path, 0o600)


def days_between(a, b):
    import datetime as dt
    d, e = dt.date.fromisoformat(a), dt.date.fromisoformat(b)
    while d <= e:
        yield d.isoformat()
        d += dt.timedelta(days=1)


def old_rows(base=None):
    """OT3-old rows from the Part C outputs: <baseline>/v3-per-day.json and <baseline>/v4-per-day.json (written by mm_baseline_run)."""
    b = base or os.path.join(OUT, "baseline-sep")
    rows = []
    for name, stream in (("v3-per-day.json", "ot3_old_v3"), ("v4-per-day.json", "ot3_old_v4")):
        try:
            d = json.load(open(os.path.join(b, name)))
        except (OSError, ValueError):
            continue
        rows += d.get("rows", [])
    return rows


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--day", help="IST day (default: today IST)")
    ap.add_argument("--backfill", action="store_true", help="OT2 from 29 Oct, OT3-new from 6 Nov, OT3-old from the Part C outputs")
    ap.add_argument("--out", default=OUT)
    a = ap.parse_args(argv)
    hist = os.path.join(a.out, "scorecard", "history.jsonl")
    import datetime as dt
    today = dt.datetime.now(P.IST).strftime("%Y-%m-%d")
    days = list(days_between("2026-10-29", today)) if a.backfill else [a.day or today]
    new = []
    for d in days:
        new += build_day(d, a.out)
    if a.backfill:
        new += old_rows(os.path.join(a.out, "baseline-sep"))
    allr = write_history(hist, new)
    write_latest(allr, os.path.join(a.out, "scorecard", "latest.md"))
    print("scorecard: %d rows written, history %d rows" % (len(new), len(allr)))


if __name__ == "__main__":
    main()
