import datetime as dt
import json
import os
import sys

import numpy as np
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import mm  # noqa: E402
import mm_align  # noqa: E402
import mm_audio as A  # noqa: E402
import mm_baseline as BL  # noqa: E402
import mm_cut  # noqa: E402
import mm_plan as P  # noqa: E402
import mm_score  # noqa: E402
import mm_send as S  # noqa: E402
import scorecard as SC  # noqa: E402

SR = 16000
rng = np.random.default_rng(3)


def speechlike(n):
    x = rng.standard_normal(n).astype(np.float32)
    env = np.abs(np.sin(np.linspace(0, 40 * np.pi, n))) ** 2
    return (x * env * 0.2).astype(np.float32)


# ---- alignment ------------------------------------------------------------------------------------------------------
@pytest.mark.parametrize("lag", [-2.4, -0.37, 0.0, 0.8, 2.9])
def test_find_lag_synthetic_delay(lag):
    ref = speechlike(8 * SR)
    pre = 3 * SR
    other = np.zeros(len(ref) + 2 * pre, np.float32)
    s = pre + int(round(lag * SR))
    other[s:s + len(ref)] = ref
    other += 0.01 * rng.standard_normal(len(other)).astype(np.float32)
    got, z = mm_align.find_lag(ref, other, 3.0)
    assert abs(got - lag) < 0.002 and z > 10


def test_find_lag_unrelated_is_low_z():
    ref = speechlike(8 * SR)
    other = speechlike(14 * SR)
    lag, z = mm_align.find_lag(ref, other, 3.0)
    assert z < mm_cut.Z_MIN


def test_find_lag_too_short():
    assert mm_align.find_lag(speechlike(1000), speechlike(60000), 3.0) == (None, 0.0)


# ---- cut boundaries ---------------------------------------------------------------------------------------------------
def make_labcap(tmp, role, day, start_epoch, x, seg_s=30):
    d = tmp / role / day
    d.mkdir(parents=True, exist_ok=True)
    for i in range(0, len(x), seg_s * SR):
        t = start_epoch + i / SR
        name = dt.datetime.fromtimestamp(t, dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        seg = x[i:i + seg_s * SR]
        A.write_flac(str(d / (name + ".flac")), seg)
        (d / (name + ".json")).write_text(json.dumps({"samples": len(seg), "rate": SR}))


def test_cut_block_boundaries_and_lag(tmp_path):
    T0 = 1_800_000_000.0
    roof = speechlike(120 * SR)
    lag = -0.5  # the mic's file-name clock puts roof time t at nominal t - 0.5
    lab = np.zeros(150 * SR, np.float32)
    off = int(round(lag * SR))
    lab_start = T0 - 10
    # lab sample for roof time t sits at (t + lag - lab_start) * SR
    for i0 in range(0, 120 * SR, SR):
        pass
    j0 = int(round((0 + lag + 10) * SR))
    lab[j0:j0 + len(roof)] = roof
    make_labcap(tmp_path, "o3-mic2", "d1", lab_start, lab)
    idx = {"o3-mic2": A.labcap_index(str(tmp_path), "o3-mic2", ["d1"])}
    blk = {"seg_id": "bc_x_b0", "chunk_id": "bc_x", "chunk_epoch": T0, "block_idx": 0, "block_s": 14.0, "path": "unused", "started_at": "z",
           "day_ist": "d1", "offsets": [[0.0, 8.0, 20.0], [8.0, 14.0, 60.0]]}
    out = tmp_path / "out"
    cache = {"path": "unused", "x": roof}
    st = mm_cut.cut_block(blk, str(out), cache, idx, {}, ["roof", "o3-mic2"])
    assert st == {"roof": "ok", "o3-mic2": "ok"}
    side = json.load(open(out / "bc_x_b0" / "o3-mic2.cut.json"))
    assert abs(side["lag_s"] - lag) < 0.01 and side["z"] > mm_cut.Z_MIN
    assert [len(p["roof_start_utc"]) > 0 for p in side["parts"]] == [True, True]
    a = A.decode(str(out / "bc_x_b0" / "o3-mic2.flac"))
    r = A.decode(str(out / "bc_x_b0" / "roof.flac"))
    assert len(a) == len(r) == int(14.0 * SR) or abs(len(a) - 14 * SR) <= 2
    n = min(len(a), len(r))
    c = np.corrcoef(a[:n], r[:n])[0, 1]
    assert c > 0.95
    # idempotent: a second pass skips both
    assert mm_cut.cut_block(blk, str(out), cache, idx, {}, ["roof", "o3-mic2"]) == {"roof": "skip_existing", "o3-mic2": "skip_existing"}


def test_cut_unaligned_when_no_signal(tmp_path):
    T0 = 1_800_000_000.0
    roof = speechlike(60 * SR)
    make_labcap(tmp_path, "pi-diag", "d1", T0 - 10, speechlike(80 * SR))
    idx = {"pi-diag": A.labcap_index(str(tmp_path), "pi-diag", ["d1"])}
    blk = {"seg_id": "bc_y_b0", "chunk_id": "bc_y", "chunk_epoch": T0, "block_idx": 0, "block_s": 6.0, "path": "u", "started_at": "z",
           "offsets": [[0.0, 6.0, 10.0]]}
    st = mm_cut.cut_block(blk, str(tmp_path / "o"), {"path": "u", "x": roof}, idx, {}, ["pi-diag"])
    assert st == {"pi-diag": "unaligned"}
    assert not (tmp_path / "o" / "bc_y_b0" / "pi-diag.flac").exists()


def test_tracker_fallback_for_tiny_block(tmp_path):
    T0 = 1_800_000_000.0
    tr = mm_cut.Tracker("o3-cam")
    tr.update(T0 - 100, -0.6)
    assert tr.usable(T0)
    c, s = tr.predict(T0)
    assert abs(c + 0.6) < 0.01 and s == mm_cut.SEARCH_S
    cond = mm_cut.Tracker("pi-cond")
    cond.update(T0 - 5000, 1.0)
    assert not cond.usable(T0)
    assert cond.predict(T0) == (mm_cut.COND_CENTER_S, mm_cut.COND_SEARCH_S)


# ---- selection --------------------------------------------------------------------------------------------------------
def blocks_fixture():
    out = []
    base = P.parse_utc("2026-11-07T06:00:00.000Z").timestamp()
    for i in range(12):
        for j in range(3):
            out.append({"seg_id": "c%d_b%d" % (i, j), "chunk_id": "c%d" % i, "chunk_epoch": base + 300 * i, "block_idx": j,
                        "block_s": 25.0, "offsets": [[0.0, 25.0, 10.0]], "roof_words": 100 - i - j})
    out.append({"seg_id": "e_b0", "chunk_id": "e", "chunk_epoch": base, "block_idx": 0, "block_s": 2.0, "offsets": [[0, 2.0, 5.0]], "roof_words": 0})
    return out


def test_select_test_spread_and_exclusion():
    rich, empty = mm.select_test(blocks_fixture(), min_start="2026-11-07T05:00:00.000Z")
    assert len({b["chunk_id"] for b in rich}) >= 5
    assert max(sum(1 for b in rich if b["chunk_id"] == c) for c in {b["chunk_id"] for b in rich}) <= mm.MAX_PER_CHUNK
    assert sum(b["block_s"] for b in rich) <= 300.0
    assert [b["seg_id"] for b in empty] == ["e_b0"]
    # a block inside the 07 Nov 07:16-07:28 IST window (01:46-01:58Z) is excluded
    blk = dict(blocks_fixture()[0], chunk_epoch=P.parse_utc("2026-11-07T01:50:00.000Z").timestamp(), roof_words=999, seg_id="inwin")
    rich2, _ = mm.select_test([blk] + blocks_fixture(), min_start="2026-11-07T00:00:00.000Z")
    assert "inwin" not in {b["seg_id"] for b in rich2}


# ---- ledger, cap, idempotence ---------------------------------------------------------------------------------------
def make_cuts(root, n_segs=3, mics=("roof", "o3-mic2"), block_s=30.0):
    for i in range(n_segs):
        d = root / ("bc_%d_b0" % i)
        d.mkdir(parents=True)
        for m in mics:
            (d / (m + ".flac")).write_bytes(b"fLaC")
            (d / (m + ".cut.json")).write_text(json.dumps({"block_s": block_s, "status": "ok"}))


def test_sarvam_cap_stop_ledger_and_idempotence(tmp_path):
    root, led = tmp_path / "r", tmp_path / "led"
    make_cuts(root)  # 6 cuts x 30 s = 0.245 INR each
    calls = []

    def post(wav):
        calls.append(1)
        return 200, {"transcript": "hello world", "language_code": "en-IN", "language_probability": 0.9}, None

    r = S.run_sarvam(str(root), str(led), "d", 0.5, post, lambda p: b"wav")
    assert r["sent"] == 2 and r["stopped"] and abs(r["spent_inr"] - 0.49) < 1e-6 and len(calls) == 2
    rows = [json.loads(l) for l in open(led / "send.jsonl")]
    assert sum(1 for x in rows if x.get("event") == "daily_cap_stop") == 1
    assert all("hello" not in json.dumps(x) for x in rows)  # no transcript text in the ledger
    assert oct(os.stat(led / "send.jsonl").st_mode & 0o777) == "0o600"
    # raise the cap: only the unsent cuts go; the two done are skipped
    r2 = S.run_sarvam(str(root), str(led), "d", 10.0, post, lambda p: b"wav")
    assert r2["sent"] == 4 and len(calls) == 6
    r3 = S.run_sarvam(str(root), str(led), "d", 10.0, post, lambda p: b"wav")
    assert r3["sent"] == 0 and len(calls) == 6
    # a different IST day has its own cap
    assert S.Ledger(str(led)).spent("other") == 0


def test_sarvam_failures_give_up_after_three_runs(tmp_path):
    root, led = tmp_path / "r", tmp_path / "led"
    make_cuts(root, 1, ("roof",))
    post = lambda w: (500, None, "boom")
    for _ in range(4):
        S.run_sarvam(str(root), str(led), "d", 10, post, lambda p: b"w", sleep=lambda s: None)
    rows = [json.loads(l) for l in open(led / "send.jsonl")]
    assert len([x for x in rows if x.get("ok") is False]) == S.MAX_FAILED_RUNS
    assert not os.path.exists(root / "bc_0_b0" / "roof.sarvam.json")


def test_mini_hour_gate_and_idempotence(tmp_path, monkeypatch):
    root, led = tmp_path / "r", tmp_path / "led"
    make_cuts(root, 1, ("roof",))
    post = lambda w: (200, {"transcript_native": "x y"}, None)
    monkeypatch.setattr(S, "MINI_HOST", "mini")
    day = dt.datetime(2026, 11, 8, 10, 0, tzinfo=P.IST)
    assert S.run_mini(str(root), str(led), "d", post, lambda p: b"w", now=day)["refused"]
    ok = S.run_mini(str(root), str(led), "d", post, lambda p: b"w", now=day.replace(hour=22))
    assert ok["sent"] == 1
    assert S.run_mini(str(root), str(led), "d", post, lambda p: b"w", now=day.replace(hour=22))["sent"] == 0
    monkeypatch.setattr(S, "MINI_HOST", "")  # t4 twin: any hour
    (root / "bc_0_b0" / "roof.mini.json").unlink()
    assert S.run_mini(str(root), str(led), "d", post, lambda p: b"w", now=day)["sent"] == 1


# ---- scoring -----------------------------------------------------------------------------------------------------------
def test_tokens_keep_indic_words_whole():
    assert mm_score.toks("ಊರಿಗೆ ಹೋಗ್ತಾನೆ, bank.") == ["ಊರಿಗೆ", "ಹೋಗ್ತಾನೆ", "bank"]
    assert mm_score.dice(["a", "b"], ["a", "c"]) == 0.5 and mm_score.dice([], []) == 1.0 and mm_score.dice([], ["a"]) == 0.0


def test_loop_guard():
    loop = "ha " * 700 + "end"
    assert mm_score.count_words(loop) == 4 and mm_score.is_loop(loop)
    assert mm_score.count_words("a a b b c") == 5 and not mm_score.is_loop("a a b b c")
    # a phrase loop (not a single repeated token) is caught by the repeated-trigram share; ordinary speech is not
    assert mm_score.is_loop("one two three four five six " * 6)
    normal = " ".join("w%d" % k for k in range(60))
    assert not mm_score.is_loop(normal) and mm_score.ngram_share(normal.split()) == 0.0
    assert not mm_score.is_loop("a b a b")  # below min_words


def test_unpadded_speech_minutes():
    # block of two parts; gate segments cover 1 s of the first part and 2 s of the second, padding (0.3 s each side) is ignored
    offs = [[0.0, 4.0, 10.0], [4.0, 9.0, 50.0]]
    segs = [[10.3, 11.3], [49.0, 50.5], [51.0, 52.0], [60.0, 61.0]]
    assert abs(P.speech_in_block(offs, segs) - (1.0 + 0.5 + 1.0)) < 1e-9
    assert P.speech_in_block(offs, None) == 9.0  # send_all: the whole block
    assert abs(P.speech_in_block([[0, 5, 0]], [[0, 2], [1.5, 3]]) - 3.0) < 1e-9  # overlapping segments merge


def test_confirmed_words_count_capped_and_loops_excluded():
    blk = {"a": "x y y z".split(), "b": "x y q".split(), "c": "y y y y w".split()}
    c = mm_score.confirmed_counts(blk)
    assert c["a"] == 3  # x (in b), y capped at 2 (c has 4 -> min(2,4)), z not confirmed
    assert c["b"] == 2  # x, y (q alone)
    assert c["c"] == 2  # y capped by a's count 2
    assert mm_score.confirmed_counts({"a": "x y".split(), "b": None})["a"] == 0  # a loop/absent mic confirms nothing


def test_sign_test():
    assert mm_score.sign_test(0, 0) == 1.0
    assert mm_score.sign_test(6, 6) == 1.0
    assert abs(mm_score.sign_test(10, 0) - 2 / 1024) < 1e-12
    assert abs(mm_score.sign_test(1, 7) - 2 * (1 + 8) / 256) < 1e-12


def test_score_uses_confirmed_unpadded_and_drops_loops(tmp_path):
    root = tmp_path / "t"
    plan = {"segments": [], "n_rich": 2, "rich_s": 20, "n_empty": 0, "empty_s": 0, "n_chunks_rich": 2}
    texts = [{"roof": "a b c d e f", "o3-mic2": "a b c x y z", "o3-cam": "a b c d q"},
             {"roof": "p q r s " * 20, "o3-mic2": "m n o p", "o3-cam": "m n o"}]  # block 2: roof is a loop
    for i, tx in enumerate(texts):
        sid = "c%d_b0" % i
        plan["segments"].append({"seg_id": sid, "set": "rich", "block_s": 12.0, "speech_s": 6.0, "chunk_id": "c%d" % i, "offsets": [[0, 12, 0]]})
        d = root / sid
        d.mkdir(parents=True)
        for m, t_ in tx.items():
            (d / (m + ".cut.json")).write_text(json.dumps({"block_s": 12.0, "status": "ok", "lag_s": 0.0, "snr_db": 10.0}))
            (d / (m + ".sarvam.json")).write_text(json.dumps({"response": {"transcript": t_}}))
    res = mm_score.score(str(root), plan)
    r = res["per"]["roof"]
    assert r["loops"] == 1 and abs(r["min"] - 0.1) < 1e-9  # the loop block is out of the minutes (6 s = 0.1 min), not padded 12 s
    assert r["raw"] == 6 and r["conf"] == 4  # a b c d confirmed ('e','f' in no other mic)
    assert res["per"]["o3-mic2"]["conf"] == 3 + 3  # block 1: a b c ; block 2: m n o (roof loop does not confirm; 'p' only in the loop)
    assert res["pair"]["w"] + res["pair"]["t"] + res["pair"]["l"] == 1  # block 2 has no roof (loop) so only block 1 is paired
    out = tmp_path / "R.md"
    mm_score.write_result(str(root), dict(plan, total_block_s=24.0), path=str(out))
    txt = out.read_text()
    assert "114" not in txt and "97.5" not in txt and "sign test" in txt and "empty %" in txt


# ---- scorecard ---------------------------------------------------------------------------------------------------------
def test_case_day_rule():
    assert SC.case_day(20.0) and not SC.case_day(19.99)


def test_bootstrap_ci_maths():
    m, lo, hi = SC.bootstrap_ci([10.0] * 6)
    assert m == 10.0 and lo == 10.0 and hi == 10.0
    m, lo, hi = SC.bootstrap_ci([1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0])
    assert m == 4.5 and lo < m < hi and 1 <= lo and hi <= 8
    assert SC.bootstrap_ci([3.0]) == (3.0, None, None) and SC.bootstrap_ci([]) == (None, None, None)
    assert SC.bootstrap_ci([1, 5, 9], seed=1) == SC.bootstrap_ci([1, 5, 9], seed=1)


def synth(day, stream, wpm, speech=30.0, empty=0.2, model="saaras:v4"):
    return SC._row(day, stream, model, speech * 60 * 4, speech * 60, int(wpm * speech), 10, int(empty * 10), speech * 60, [0.9])


def test_history_idempotent_rerun_of_a_day(tmp_path):
    h = str(tmp_path / "h.jsonl")
    a = [synth("2026-11-07", "ot3_roof", 100), synth("2026-11-07", "ot2", 110)]
    SC.write_history(h, a)
    SC.write_history(h, a)
    rows = SC.write_history(h, [synth("2026-11-07", "ot3_roof", 120)])  # corrected re-run replaces, does not duplicate
    assert len(rows) == 2 and [r for r in rows if r["stream"] == "ot3_roof"][0]["words_per_speech_min"] == 120.0
    assert len(P.read_jsonl(h)) == 2


def test_verdict_and_cumulative(tmp_path):
    rows = [synth("2026-11-%02d" % d, "ot3_roof", 100 + d) for d in range(1, 5)] + [synth("2026-11-09", "ot3_roof", 50, speech=5.0)]
    cum = SC.cumulative(rows)
    assert cum["ot3_roof"]["n_days"] == 4  # the 5-min day is not a case day
    assert "Not enough case days" in SC.verdict(cum)
    rows = []
    for d in range(1, 8):
        day = "2026-10-%02d" % d
        rows += [synth(day, "ot3_roof", 150), synth(day, "ot3_old_v3", 60, model="saaras:v3"), synth(day, "ot2", 100)]
    v = SC.verdict(SC.cumulative(rows))
    assert "roof higher than OT3-old" in v and "roof higher than OT2" in v
    p = tmp_path / "latest.md"
    SC.write_latest(rows, str(p))
    assert "saaras:v3" in p.read_text() and "Verdict" in p.read_text()


def test_mics_day_pair(tmp_path):
    root = tmp_path / "2026-11-08"
    for i, (rw, mw) in enumerate([(5, 3), (2, 4), (3, 3), (0, 0)]):
        d = root / ("s%d" % i)
        d.mkdir(parents=True)
        for m, w in (("roof", rw), ("o3-mic2", mw)):
            (d / (m + ".cut.json")).write_text(json.dumps({"block_s": 30.0}))
            (d / (m + ".sarvam.json")).write_text(json.dumps({"response": {"transcript": " ".join("w%d" % k for k in range(w))}}))
    for i in range(4):
        (root / ("s%d" % i) / "o3-mic2.cut.json").write_text(json.dumps({"block_s": 30.0, "offsets": [[0, 30.0, 0]]}))
        (root / ("s%d" % i) / "roof.cut.json").write_text(json.dumps({"block_s": 30.0, "offsets": [[0, 30.0, 0]]}))
    per, pair = SC.mics_day("2026-11-08", str(tmp_path), decisions={})
    # blocks: (5,3) (2,4) (3,3) (0,0) words; confirmed: the shared prefix w0.. is confirmed in both, so 3/3, 2/2, 3/3, 0/0 -> roof wins 0?
    assert pair["segs"] == 4 and pair["roof_empty"] == 1 and per["roof"]["raw"] == 10
    assert pair["w"] + pair["t"] + pair["l"] == 4 and pair["roof_conf"] == 8  # w0..w4 vs w0..w2: confirmed = min counts = 3,2,3,0
    assert per["roof"]["norm"] == 4 * 30.0 or per["roof"]["norm"] > 0


# ---- baseline ----------------------------------------------------------------------------------------------------------
def test_select_day_blocks_spread_and_cap():
    bl = [{"seg_id": "b%d" % i, "chunk_epoch": 1000.0 * i, "block_idx": 0, "block_s": 20.0} for i in range(300)]
    sel = BL.select_day_blocks(bl, 1200.0)
    tot = sum(b["block_s"] for b in sel)
    assert 1000 <= tot <= 1200 and sel[0]["chunk_epoch"] < 40000 and sel[-1]["chunk_epoch"] > 250000
    assert BL.select_day_blocks(bl[:10], 1200.0) == bl[:10]


def test_v3_join_normalises_by_gated_speech_and_reports_unmatched():
    t0 = P.parse_utc("2026-09-21T01:15:00.000Z").timestamp()
    latest = {"a": {"started_at": "2026-09-21T01:15:00.000Z", "raw_s": 300.0, "speech_s": 60.0, "decision": "send_segments"},
              "b": {"started_at": "2026-09-21T01:20:00.000Z", "raw_s": 300.0, "speech_s": 0.0, "decision": "skip"}}
    wins = [{"window": "w1", "t0": t0, "t1": t0 + 900, "words": 120}, {"window": "w2", "t0": t0 + 9000, "t1": t0 + 9900, "words": 5}]
    rows, unmatched = BL.v3_join(latest, wins)
    assert unmatched == ["w2"]
    r = rows["2026-09-21"]
    assert r["speech_s"] == 60.0 and r["recorded_s"] == 600.0 and r["words_per_speech_min"] == 120.0
    per = BL.per_day(dict(latest, **{}))
    assert per["2026-09-21"]["speech_share"] == 0.1
    assert BL.pick_days({"x": {"speech_s": 1}, "y": {"speech_s": 5}, "z": {"speech_s": 3}}, 2) == ["y", "z"]


def test_mics_day_roof_from_drain_transcript(tmp_path, monkeypatch):
    root = tmp_path / "2026-11-08" / "bc_zz_b1"
    root.mkdir(parents=True)
    (root / "o3-mic2.cut.json").write_text(json.dumps({"block_s": 30.0, "offsets": [[0, 30.0, 0]]}))
    (root / "o3-mic2.sarvam.json").write_text(json.dumps({"response": {"transcript": "a b c d"}}))
    tdir = tmp_path / "tr" / "2026-11-08"
    tdir.mkdir(parents=True)
    (tdir / "bc_zz.json").write_text(json.dumps({"blocks": [{"block_idx": 1, "response": {"transcript": "a b c d e f"}}]}))
    monkeypatch.setitem(SC.SRC["ot3_roof"], "transcripts", str(tmp_path / "tr"))
    per, pair = SC.mics_day("2026-11-08", str(tmp_path), decisions={})
    assert pair["segs"] == 1 and pair["t"] == 1 and pair["roof_raw"] == 6 and pair["roof_conf"] == 4


def test_v3_in_gate_counts_inside_unpadded_segments():
    t0 = P.parse_utc("2026-09-21T01:15:00.000Z").timestamp()
    latest = {"a": {"started_at": "2026-09-21T01:15:00.000Z", "raw_s": 300.0, "decision": "send_segments", "segments": [[10.0, 20.0]]}}
    w = {"window": "w", "t0": t0, "t1": t0 + 900, "segs": [(t0 + 12, t0 + 14, "a b c"), (t0 + 100, t0 + 101, "d e")]}
    r = BL.v3_in_gate(latest, [w])
    x = r["2026-09-21"]
    assert x["words"] == 3 and x["speech_s"] == 10.0 and x["windows"] == 1
    assert BL.v3_word_count_in([w], [(t0 + 10, t0 + 20)]) == 3
