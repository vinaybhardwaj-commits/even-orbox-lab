#!/usr/bin/env python3
"""ot-multimic-stt CLI. Two interpreters: `plan`/`cut` need numpy (system python3); `send`/`score` are stdlib + the ot-drain Sarvam client
(~/.venv-sarvam/bin/python). See README.md and run_daily.sh."""
import argparse
import datetime as dt
import fcntl
import json
import os
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mm_plan as P  # noqa: E402

TEST_DAY = "2026-11-07"
LABCAP_START_UTC = "2026-11-07T05:26:30.000Z"
TEST_RICH_S, TEST_EMPTY_S, MAX_PER_CHUNK = 300.0, 60.0, 2


def select_test(blocks, rich_s=TEST_RICH_S, empty_s=TEST_EMPTY_S, max_per_chunk=MAX_PER_CHUNK, min_start=LABCAP_START_UTC):
    """blocks with roof_words. Rich: most roof words first, at most max_per_chunk per chunk (spread), until rich_s of speech; empty:
    blocks where the roof returned nothing, longest first, until empty_s. Test windows and pre-labcap blocks are excluded."""
    lo = P.parse_utc(min_start).timestamp()
    ok = []
    for b in blocks:
        if b["chunk_epoch"] < lo:
            continue
        t0, t1 = P.block_window(b)
        if P.excluded(t0, t1):
            continue
        ok.append(b)
    rich, per_chunk, tot = [], {}, 0.0
    for b in sorted([x for x in ok if (x.get("roof_words") or 0) > 0], key=lambda x: (-x["roof_words"], x["seg_id"])):
        if per_chunk.get(b["chunk_id"], 0) >= max_per_chunk or tot + b["block_s"] > rich_s + 1e-9:
            continue
        rich.append(dict(b, set="rich"))
        per_chunk[b["chunk_id"]] = per_chunk.get(b["chunk_id"], 0) + 1
        tot += b["block_s"]
    empty, te = [], 0.0
    for b in sorted([x for x in ok if x.get("roof_words") == 0], key=lambda x: (-x["block_s"], x["seg_id"])):
        if te + b["block_s"] > empty_s + 1e-9:
            continue
        empty.append(dict(b, set="roof_empty"))
        te += b["block_s"]
    return rich, empty


def labcap_indexes(day, mics):
    import mm_audio as A
    d0 = dt.datetime.strptime(day, "%Y-%m-%d")
    days = [(d0 + dt.timedelta(days=k)).strftime("%Y-%m-%d") for k in (-1, 0, 1)]
    return {m: A.labcap_index(P.CONF["labcap"], m, days) for m in mics}


def cut_blocks(blocks, root, day, mics=None, supersede=False):
    import mm_audio as A
    import mm_cut
    idx = labcap_indexes(day, A.LABCAP_MICS)
    trackers, cache, summary = {}, {}, {}
    for b in sorted(blocks, key=lambda x: (x["chunk_epoch"], x["block_idx"])):
        summary[b["seg_id"]] = mm_cut.cut_block(b, root, cache, idx, trackers, mics, supersede)
    return summary


def lock(path):
    os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
    fd = os.open(path, os.O_CREAT | os.O_RDWR, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return None
    return fd


def cmd_plan(a):
    blocks = P.day_blocks(TEST_DAY, with_words=True)
    rich, empty = select_test(blocks)
    segs = [{"seg_id": b["seg_id"], "chunk_id": b["chunk_id"], "set": b["set"], "block_s": b["block_s"],
             "roof_words_prior": b["roof_words"], "started_at": b["started_at"], "offsets": b["offsets"], "block_idx": b["block_idx"],
             "chunk_epoch": b["chunk_epoch"], "path": b["path"], "day_ist": TEST_DAY} for b in rich + empty]
    plan = {"day_ist": TEST_DAY, "segments": segs, "total_block_s": sum(s["block_s"] for s in segs),
            "n_rich": len(rich), "rich_s": sum(b["block_s"] for b in rich), "n_empty": len(empty),
            "empty_s": sum(b["block_s"] for b in empty), "n_chunks_rich": len({b["chunk_id"] for b in rich})}
    os.makedirs(a.root, mode=0o700, exist_ok=True)
    with open(os.path.join(a.root, "plan.json"), "w") as f:
        json.dump(plan, f, indent=1)
    os.chmod(os.path.join(a.root, "plan.json"), 0o600)
    print("plan: %d blocks, rich %d (%.1f s, %d chunks), roof-empty %d (%.1f s)" % (
        len(segs), plan["n_rich"], plan["rich_s"], plan["n_chunks_rich"], plan["n_empty"], plan["empty_s"]))


def cmd_cut(a):
    if a.plan:
        with open(a.plan) as f:
            blocks = json.load(f)["segments"]
        day = TEST_DAY
    else:
        day = a.day
        blocks = P.day_blocks(day)
        if not a.mics:  # daily: the roof already goes to Sarvam through ot-drain; cut only the 5 labcap mics
            a.mics = "o3-mic2,o3-cam,pi-cond,pi-diag,pi-down"
    lk = lock(os.path.join(a.root, ".cut.lock"))
    if lk is None:
        print("lock_busy")
        return 0
    summ = cut_blocks(blocks, a.root, day, a.mics.split(",") if a.mics else None, a.supersede)
    n = {}
    for st in summ.values():
        for m, s in st.items():
            n[s] = n.get(s, 0) + 1
    print("cut %s: %d blocks, %s" % (day, len(summ), json.dumps(n)))


def cmd_send(a):
    import mm_send as S
    lk = lock(os.path.join(a.ledger, ".send.lock"))
    if lk is None:
        print("lock_busy")
        return 0
    only = None
    if a.plan:
        with open(a.plan) as f:
            only = {s["seg_id"] for s in json.load(f)["segments"]}
    mics = a.mics.split(",") if a.mics else None
    if a.engine == "sarvam":
        from ot_sarvam import Gateway
        r = S.run_sarvam(a.root, a.ledger, a.day, a.cap, (lambda w, g=Gateway(): g.post_stt(w, S.ot_send.STT_MODEL, S.ot_send.STT_MODE_DEFAULT)), S.flac_to_wav_bytes, mics, only_segs=only)
    else:
        r = S.run_mini(a.root, a.ledger, a.day, S.mini_post, S.flac_to_wav_bytes, mics=mics, force_hours=a.force_hours, only_segs=only, limit=a.limit)
    print("send %s %s: %s" % (a.engine, a.day, json.dumps(r)))


def cmd_score(a):
    import shutil
    import mm_score
    import scorecard as SC
    pp = os.path.join(a.root, "plan.json")
    with open(pp) as f:
        plan = json.load(f)
    dec = P.latest_decisions()
    for s in plan["segments"]:
        s["speech_s"] = P.speech_in_block(s["offsets"], (dec.get(s["chunk_id"]) or {}).get("segments"))
    plan["speech_s_total"] = round(sum(s["speech_s"] for s in plan["segments"]), 2)
    with open(pp, "w") as f:
        json.dump(plan, f, indent=1)
    rp = os.path.join(a.root, "RESULT.md")
    if os.path.exists(rp) and not os.path.exists(os.path.join(a.root, "RESULT.v1.md")):
        shutil.copy2(rp, os.path.join(a.root, "RESULT.v1.md"))
    ctx = ["Context, computed from the data with the same rules (unpadded gated speech-min, loop blocks excluded, raw words; one mic so no confirmation):"]
    for st, lab in (("ot3_roof", "OT3 roof, whole day 7 Nov"), ("ot2", "OT2, whole day 7 Nov")):
        r = SC.stream_day_from_gate(st, "2026-11-07")
        ctx.append("- %s: %s raw words/speech-min over %s speech-min (%d blocks, %d loop blocks excluded), empty rate %.1f %%" % (
            lab, r["words_per_speech_min"], r["norm_min"], r["units"], r.get("loop_blocks", 0), 100 * r["empty_rate"]))
    mm_score.write_result(a.root, plan, context=ctx)
    print("wrote", rp)


def cmd_bsummary(a):
    """Part C steps 1+3 (free): gate speech per day, v3 track listing and join. Writes into <baseline>/gate/ and <baseline>/v3-per-day.json."""
    import mm_baseline as BL
    import scorecard as SC
    latest = BL.gate_rows()
    pd = BL.per_day(latest)
    g = os.path.join(BL.BASE, "gate")
    with open(os.path.join(g, "speech-per-day.tsv"), "w") as f:
        f.write("ist_day\tchunks\trecorded_min\tspeech_min\tspeech_share\trescue_extra_s\tgate_errors\n")
        for d, x in pd.items():
            f.write("%s\t%d\t%.1f\t%.2f\t%.4f\t%.1f\t%d\n" % (d, x["chunks"], x["recorded_min"], x["speech_min"], x["speech_share"], x["rescue_extra_s"], x["gate_errors"]))
    wins = BL.v3_windows()
    joined, unmatched = BL.v3_join(latest, wins)
    with open(os.path.join(g, "v3-tracks.tsv"), "w") as f:
        f.write("window\tstatus\twords\tsegments\tmatched_gate\n")
        um = set(unmatched)
        for w in wins:
            f.write("%s\t%s\t%d\t%d\t%s\n" % (w["window"], w["status"], w["words"], w["n_seg"], "no" if w["window"] in um else "yes"))
    rows = []
    for d, x in joined.items():
        if not BL.in_sep(d) or d not in pd:
            continue
        full = pd[d]
        r = SC._row(d, "ot3_old_v3", "saaras:v3", x["recorded_s"], full["speech_s"], x["words"], x["matched_windows"], x["empty_windows"],
                    x["speech_s"], [], unit="window")
        r["speech_min"], r["speech_share"] = full["speech_min"], full["speech_share"]
        r["recorded_min"] = full["recorded_min"]
        r["day_type"] = "case" if SC.case_day(full["speech_min"]) else "no_case"
        r["v3_windows"] = x["matched_windows"]
        r["v3_matched_speech_min"] = round(x["speech_s"] / 60, 2)
        rows.append(r)
    ing = BL.v3_in_gate(latest, wins)
    for d, x in sorted(ing.items()):
        if not BL.in_sep(d) or d not in pd:
            continue
        full = pd[d]
        r = SC._row(d, "ot3_old_v3g", "saaras:v3", 0, full["speech_s"], x["words"], x["windows"], x["empty_windows"], x["speech_s"], [], unit="window")
        r["speech_min"], r["speech_share"], r["recorded_min"] = full["speech_min"], full["speech_share"], full["recorded_min"]
        r["day_type"] = "case" if SC.case_day(full["speech_min"]) else "no_case"
        r["note"] = "v3 words inside the gate segments / unpadded gated speech seconds (like-for-like with v4)"
        rows.append(r)
    with open(os.path.join(BL.BASE, "v3-per-day.json"), "w") as f:
        json.dump({"rows": rows, "unmatched_windows": unmatched, "n_v3_windows": len(wins), "busiest_days": BL.pick_days(pd)}, f, indent=1)
    print("baseline summary: %d gated days, %d v3 windows, %d unmatched, busiest %s" % (len(pd), len(wins), len(unmatched), BL.pick_days(pd)))


def cmd_bplan(a):
    import mm_baseline as BL
    latest = BL.gate_rows()
    days = BL.pick_days(BL.per_day(latest))
    man = P.manifest_paths({"manifest": BL.BASE + "/manifest-sep.jsonl", "rooms": [BL.ROOM]})
    conf = dict(P.CONF, decisions=None)
    segs = []
    for d in days:
        # day_blocks reads the decisions file; the baseline decisions are merged shards, so build blocks from `latest` here
        lo, hi = P.day_bounds_utc(d)
        blocks = []
        for cid, dec in latest.items():
            if dec.get("decision") not in ("send_segments", "send_rescue") or not dec.get("segments") or cid not in man:
                continue
            st = P.parse_utc(dec["started_at"])
            if not (lo <= st < hi):
                continue
            eff, bl = P.ot_send.plan_chunk(dec, "send_segments", False)
            for i, b in enumerate(bl):
                blocks.append({"seg_id": "%s_b%d" % (cid, i), "chunk_id": cid, "day_ist": d, "started_at": dec["started_at"],
                               "chunk_epoch": st.timestamp(), "block_idx": i, "block_s": b["block_s"], "offsets": b["offsets"],
                               "speech_s": P.speech_in_block(b["offsets"], dec.get("segments")),
                               "path": os.path.join(P.CONF["tapes"], man[cid]["path"]), "set": "baseline"})
        segs += BL.select_day_blocks(blocks, a.minutes * 60.0)
    plan = {"days": days, "segments": segs, "total_block_s": sum(s["block_s"] for s in segs)}
    with open(os.path.join(BL.BASE, "plan.json"), "w") as f:
        json.dump(plan, f, indent=1)
    print("baseline plan: days %s, %d blocks, %.1f min" % (days, len(segs), plan["total_block_s"] / 60))


def cmd_bcut(a):
    import mm_baseline as BL
    plan = json.load(open(os.path.join(BL.BASE, "plan.json")))
    n = 0
    for d in plan["days"]:
        n += BL.cut_baseline([s for s in plan["segments"] if s["day_ist"] == d], os.path.join(BL.BASE, d))
    print("baseline cut: %d new" % n)


def cmd_bscore(a):
    """Part C scoring (v2): unpadded gate minutes, loop blocks excluded, v3 vs v4 as COUNTS per speech-minute only (script differs)."""
    import shutil
    import mm_baseline as BL
    import mm_score as M
    import scorecard as SC
    plan = json.load(open(os.path.join(BL.BASE, "plan.json")))
    latest = BL.gate_rows()
    v3 = BL.v3_windows()
    pdy = BL.per_day(latest)
    rows = []
    T = {"w": 0, "min": 0.0, "n": 0, "empty": 0, "loops": 0, "lp": [], "mini_w": 0, "mini_min": 0.0, "v3_w": 0, "v4_w": 0, "cmp_min": 0.0}
    for d in plan["days"]:
        x = {"w": 0, "min": 0.0, "n": 0, "empty": 0, "loops": 0, "lp": [], "mini_w": 0, "mini_min": 0.0, "v3_w": 0, "v4_w": 0, "cmp_min": 0.0}
        for sg in [s for s in plan["segments"] if s["day_ist"] == d]:
            sd = os.path.join(BL.BASE, d, sg["seg_id"])
            sv = M._j(os.path.join(sd, "side.sarvam.json"))
            if not sv:
                continue
            segs = (latest.get(sg["chunk_id"]) or {}).get("segments")
            sp = P.speech_in_block(sg["offsets"], segs)
            txt = M.sarvam_text(sv)
            tk = M.collapse_runs(M.toks(txt))
            x["n"] += 1
            x["empty"] += 0 if tk else 1
            if M.is_loop(txt):
                x["loops"] += 1
                continue
            x["w"] += len(tk); x["min"] += sp / 60
            lp = (sv.get("response") or {}).get("language_probability")
            if lp is not None:
                x["lp"].append(float(lp))
            mi = M._j(os.path.join(sd, "side.mini.json"))
            if mi:
                x["mini_w"] += len(M.collapse_runs(M.toks(M.mini_text(mi)))); x["mini_min"] += sp / 60
            iv = BL.speech_intervals(sg, segs)
            if any(w["t0"] <= iv[0][0] and iv[-1][1] <= w["t1"] for w in v3) and iv:
                x["v3_w"] += BL.v3_word_count_in(v3, iv); x["v4_w"] += len(tk); x["cmp_min"] += sp / 60
        full = pdy[d]
        r = SC._row(d, "ot3_old_v4", "saaras:v4", 0, full["speech_s"], x["w"], x["n"], x["empty"], x["min"] * 60, x["lp"])
        r["speech_min"], r["speech_share"], r["recorded_min"] = full["speech_min"], full["speech_share"], full["recorded_min"]
        r["day_type"] = "case" if SC.case_day(full["speech_min"]) else "no_case"
        r["loop_blocks"] = x["loops"]
        r["router_raw_wpm"] = round(x["mini_w"] / x["mini_min"], 1) if x["mini_min"] else None
        r["v3_wpm_same_blocks"] = round(x["v3_w"] / x["cmp_min"], 1) if x["cmp_min"] else None
        r["v4_wpm_same_blocks"] = round(x["v4_w"] / x["cmp_min"], 1) if x["cmp_min"] else None
        rows.append(r)
        for k in ("w", "min", "n", "empty", "loops", "mini_w", "mini_min", "v3_w", "v4_w", "cmp_min"):
            T[k] += x[k]
        T["lp"] += x["lp"]
    with open(os.path.join(BL.BASE, "v4-per-day.json"), "w") as f:
        json.dump({"rows": rows}, f, indent=1)
    test_root = os.path.join(P.CONF["out"], "test-20261107")
    tplan = json.load(open(os.path.join(test_root, "plan.json")))
    res = M.score(test_root, tplan)
    per, orc, pr = res["per"], res["oracle"], res["pair"]
    v3j = json.load(open(os.path.join(BL.BASE, "v3-per-day.json")))

    def agg(stream):
        rr = [r for r in v3j["rows"] if r["stream"] == stream and r["day_type"] == "case"]
        w = sum(r["words"] for r in rr); n = sum(r["norm_min"] for r in rr)
        e = sum(r["empty_rate"] * r["units"] for r in rr if r["empty_rate"] is not None); u = sum(r["units"] for r in rr)
        return len(rr), (w / n if n else None), (100 * e / u if u else None)
    f1 = lambda v: "-" if v is None else "%.1f" % v
    L = ["", "## Part C (v2, fix1 rules) - old OT3 single side mic (Sep) as a baseline", "",
         "**Population comparison, not same-moment:** the days, the cases and the speakers differ between Sep (old install, one TONOR off to the side), "
         "the 7 Nov test (new install) and OT2. **Minutes are unpadded gated speech.** v3 and v4 write different scripts (v3 mostly Kannada script, v4 mostly "
         "Latin), so v3 is compared with v4 by COUNTS per speech-minute only, never by word overlap.", "",
         "| source | model | n | words / unpadded speech-min | empty % | note |", "|---|---|---|---|---|---|"]
    n_, w_, e_ = agg("ot3_old_v3")
    L.append("| OT3-old side, Sep case days, whole ungated windows / main-gate speech of the same window | saaras:v3 | %d days | %s | %s (windows) | inflated: v3 transcribed audio the 0.5 gate calls silence |" % (n_, f1(w_), f1(e_)))
    n_, w_, e_ = agg("ot3_old_v3g")
    L.append("| OT3-old side, Sep case days, v3 words inside the gate segments only | saaras:v3 | %d days | %s | %s (windows) | like-for-like with v4 |" % (n_, f1(w_), f1(e_)))
    L.append("| OT3-old side, 24/22/23 Sep re-send (up to 20 min each) | saaras:v4 | %d blocks (%d loop excluded) | %s | %s | conf (lang prob) %.3f; one mic, no confirmation |" % (
        T["n"], T["loops"], f1(T["w"] / T["min"] if T["min"] else None), f1(100 * T["empty"] / T["n"] if T["n"] else None), M.mean(T["lp"])))
    for m, lab in (("o3-mic2", "mic2 now (same spot as the old mic)"), ("roof", "roof now")):
        p = per[m]
        L.append("| %s, 7 Nov test, rich set | saaras:v4 | %d blocks | confirmed %s / raw %s | %.0f (whole 39-block set) | loop blocks %d |" % (
            lab, tplan["n_rich"], wpm_(p["rich"]["conf"], p["rich"]["min"]), wpm_(p["rich"]["raw"], p["rich"]["min"]), 100.0 * p["empty"] / p["n"], p["loops"]))
    L.append("| best-of-6 now (oracle by confirmed words, whole test set) | saaras:v4 | %d blocks | confirmed %s (roof alone %s) | - | upper bound |" % (
        len(tplan["segments"]), wpm_(orc["conf"], orc["min"]), wpm_(orc["roof_conf"], orc["min"])))
    for st, lab in (("ot3_roof", "roof now, whole day 7 Nov"), ("ot2", "OT2, whole day 7 Nov")):
        r = SC.stream_day_from_gate(st, "2026-11-07")
        L.append("| %s | saaras:v4 | %d blocks (%d loop excluded) | %s raw | %s | conf %s; one mic |" % (
            lab, r["units"], r.get("loop_blocks", 0), f1(r["words_per_speech_min"]), f1(100 * r["empty_rate"]), r["conf_lang_prob"]))
    L += ["", "Roof vs mic2 on the 7 Nov test blocks (confirmed words): roof %d, ties %d, mic2 %d, sign-test p = %.2f." % (
        pr["w"], pr["t"], pr["l"], M.sign_test(pr["w"], pr["l"])),
        "Share of recorded time that was speech (Silero 0.5), Sep days: " + ", ".join("%s %.1f %%" % (d[5:], 100 * x["speech_share"]) for d, x in pdy.items()),
        "v3 vs v4 on the same audio, counts only (blocks fully inside a v3 window, %.1f unpadded speech-min): v3 %s vs v4 %s words/speech-min. No string comparison." % (
            T["cmp_min"], f1(T["v3_w"] / T["cmp_min"] if T["cmp_min"] else None), f1(T["v4_w"] / T["cmp_min"] if T["cmp_min"] else None)),
        "Router twin on the old audio: %s raw words/speech-min over %.1f min (script may differ from Sarvam; counts only)." % (
            f1(T["mini_w"] / T["mini_min"] if T["mini_min"] else None), T["mini_min"]),
        "Unmatched v3 tracks: %d of %d (%s). Days with no v3 track: %s." % (
            len(v3j["unmatched_windows"]), v3j["n_v3_windows"], ", ".join(v3j["unmatched_windows"]),
            ", ".join(d for d in pdy if d not in {r["day_ist"] for r in v3j["rows"]}))]
    sec = "\n".join(L) + "\n"
    rp = os.path.join(test_root, "RESULT.md")
    body = open(rp).read().split("\n## Part C")[0].rstrip("\n") + "\n"
    with open(rp, "w") as f:
        f.write(body + sec)
    bp = os.path.join(BL.BASE, "BASELINE.md")
    if os.path.exists(bp) and not os.path.exists(os.path.join(BL.BASE, "BASELINE.v1.md")):
        shutil.copy2(bp, os.path.join(BL.BASE, "BASELINE.v1.md"))
    with open(bp, "w") as f:
        f.write("# Part C baseline (v2)" + sec)
    print(sec)


def wpm_(w, mi):
    return "%.1f" % (w / mi) if mi else "-"


def main(argv=None):
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("plan"); p.add_argument("--root", required=True); p.set_defaults(f=cmd_plan)
    p = sub.add_parser("cut"); p.add_argument("--root", required=True); p.add_argument("--plan"); p.add_argument("--day")
    p.add_argument("--mics"); p.add_argument("--supersede", action="store_true"); p.set_defaults(f=cmd_cut)
    p = sub.add_parser("send"); p.add_argument("--root", required=True); p.add_argument("--ledger", required=True)
    p.add_argument("--engine", choices=["sarvam", "mini"], required=True); p.add_argument("--day", required=True)
    p.add_argument("--cap", type=float, default=50.0); p.add_argument("--mics"); p.add_argument("--plan")
    p.add_argument("--force-hours", action="store_true"); p.add_argument("--limit", type=int); p.set_defaults(f=cmd_send)
    sub.add_parser("baseline-summary").set_defaults(f=cmd_bsummary)
    p = sub.add_parser("baseline-plan"); p.add_argument("--minutes", type=float, default=20.0); p.set_defaults(f=cmd_bplan)
    sub.add_parser("baseline-cut").set_defaults(f=cmd_bcut)
    sub.add_parser("baseline-score").set_defaults(f=cmd_bscore)
    p = sub.add_parser("score"); p.add_argument("--root", required=True); p.set_defaults(f=cmd_score)
    a = ap.parse_args(argv)
    return a.f(a) or 0


if __name__ == "__main__":
    sys.exit(main())
