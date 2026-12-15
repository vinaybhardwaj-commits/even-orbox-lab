import os
import sys

import numpy as np
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import cr_core as C  # noqa: E402


def test_timemap_end_aligned_roundtrip():
    tm = C.TimeMap.end_aligned(1000.0, 5000.0)
    assert tm.to_epoch(0) == 4000.0 and tm.to_epoch(1000) == 5000.0
    assert tm.to_file(4500.0) == 500.0
    assert tm.to_epoch(1001) is None and tm.to_file(3999) is None


def test_timemap_gap_and_clip(tmp_path):
    tm = C.TimeMap([(0, 1000, 100), (100, 1200, 50)])   # 100 s hole 1100..1200 (a restart)
    assert tm.gaps() == [(1100.0, 1200.0)]
    assert tm.to_epoch(100) in (1100.0, 1200.0)             # boundary belongs to either side
    assert tm.to_file(1150) is None
    assert tm.clip(1050, 1250) == [(50.0, 1050.0, 50.0), (100.0, 1200.0, 50.0)]
    p = str(tmp_path / "m.json")
    tm.dump(p)
    assert C.TimeMap.load(p).seg == tm.seg


def test_split_at_points():
    assert C.split_at_points((90, 210), [100, 300]) == [(90, 100), (100, 210)]
    assert C.split_at_points((0, 50), [100]) == [(0, 50)]
    assert C.split_at_points((100, 150), [100]) == [(100, 150)]


def test_gaps_ignore_ms_seams_and_file_runs():
    tm = C.TimeMap([(0, 1000, 100), (100.0, 1100.003, 100), (200, 1300, 50)])   # 3 ms seam, then a 100 s hole
    assert tm.gaps() == [(1200.003, 1300.0)]
    assert tm.gap_points() == [200.0]
    assert tm.file_runs(900, 1400) == [(0.0, 250.0)]      # the file is continuous across the hole
    assert tm.file_runs(1050, 1150)[0][0] == 50.0 and abs(tm.file_runs(1050, 1150)[0][1] - 100.0) < 0.01


def test_tape_s():
    tm = C.TimeMap([(0, 1000, 10)], {"tape_byte0": 32000 * 500})
    assert tm.tape_s(4.5) == 504.5 and C.TimeMap([(0, 1, 1)]).tape_s(1) is None


def test_raw_segments_and_merge():
    fs = C.VAD_WIN / C.SR
    probs = np.zeros(1000)
    probs[10:40] = 0.9      # ~1 s
    probs[50:80] = 0.3      # close to the first (gap 10 frames = 0.32 s) -> merges at 0.2
    probs[400:430] = 0.9
    segs = C.raw_segments(probs, 0.2, fs)
    assert len(segs) == 3
    segs02 = C.raw_segments(probs, 0.2, fs)
    segs05 = C.raw_segments(probs, 0.5, fs)
    assert sum(b - a for a, b in segs02) > sum(b - a for a, b in segs05)
    reg = C.merge_regions(segs02, limit=len(probs) * fs)
    assert len(reg) == 2
    assert reg[0][0] == pytest.approx(10 * fs - C.PAD_S, abs=1e-6)


def test_merge_gap_pad_min_max():
    r = C.merge_regions([(10, 12), (12.8, 14)])            # gap 0.8 <= 1 -> one region, padded
    assert [(round(a, 2), round(b, 2)) for a, b in r] == [(9.7, 14.3)]
    r = C.merge_regions([(10, 12), (13.5, 15)])            # gap 1.5 -> two regions, pads (0.3) fit inside the gap
    assert len(r) == 2 and r[0][1] <= r[1][0]
    assert C.merge_regions([(10, 10.3)]) == []              # 0.3 s + 0.6 pad < 1 s
    r = C.merge_regions([(0, 65)], pad=0)                   # > 30 s split into equal pieces
    assert len(r) == 3 and all(b - a <= 30 + 1e-9 for a, b in r) and r[0][1] == pytest.approx(r[1][0])
    r = C.merge_regions([(0.1, 3)])
    assert r[0][0] == 0.0                                   # clamped at the start


def test_pad_split_at_midpoint():
    r = C.merge_regions([(10, 12), (12.4, 14)], gap=0.3)    # gap 0.4 > 0.3 -> two regions; 0.3 pads would overlap -> midpoint 12.2
    assert len(r) == 2 and r[0][1] == pytest.approx(12.2) and r[1][0] == pytest.approx(12.2)


def test_pick_send_mics():
    assert C.pick_send_mics({"roof": 20.0, "o3-mic2": 17.5, "pi-down": 10}) == ["roof", "o3-mic2"]
    assert C.pick_send_mics({"roof": 20.0, "o3-mic2": 16.0}) == ["roof"]
    assert C.pick_send_mics({"roof": 10.0, "o3-mic2": 30.0, "pi-cond": None}) == ["roof", "o3-mic2"]
    assert C.pick_send_mics({"roof": 10.0, "pi-cond": None}) == ["roof"]


def test_loop_guard():
    assert C.clean_text("a a a a a a b")[0] == "a a a b" and C.clean_text("a a a a b")[1]
    assert not C.clean_text("a b a b")[1]
    loop = " ".join(["x y z"] * 12)
    assert C.is_loop(loop) and not C.is_loop("one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twentyone")


def test_band_snr_speechlike_beats_noise():
    rng = np.random.default_rng(0)
    n = 16000 * 6
    noise = rng.normal(0, 0.01, n).astype(np.float32)
    sig = noise.copy()
    t = np.arange(n) / 16000
    sig[16000:32000] += (0.2 * np.sin(2 * np.pi * 800 * t[16000:32000])).astype(np.float32)
    sig[48000:64000] += (0.2 * np.sin(2 * np.pi * 800 * t[48000:64000])).astype(np.float32)
    assert C.band_snr_db(sig) > C.band_snr_db(noise) + 6
    assert C.band_snr_db(np.zeros(100, np.float32)) == 0.0


def test_cap_plan():
    pairs = [(("a", "roof"), 60), (("b", "roof"), 60), (("c", "roof"), 60), (("d", "roof"), 60)]
    est = lambda s: s / 60.0     # 1 INR per minute
    to_send, over, total, proj = C.plan_spend(pairs, set(), 3.0, 0.0, est)
    assert to_send == [("a", "roof"), ("b", "roof"), ("c", "roof")] and over == [("d", "roof")] and total == 4 and proj == 3
    to_send, over, total, proj = C.plan_spend(pairs, {("a", "roof")}, 3.0, 1.0, est)   # already done is free; 1 INR already spent
    assert to_send == [("b", "roof"), ("c", "roof")] and over == [("d", "roof")] and proj == 3
    # a short item after the first over-cap one is NOT sent (order preserved, stop at the first breach)
    to_send, over, _, _ = C.plan_spend([(("a", "r"), 120), (("b", "r"), 30)], set(), 1.5, 0.0, est)
    assert to_send == []
    assert over == [("a", "r"), ("b", "r")]


def test_lag_track_median_of_nearest():
    sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
    import case_reconstruct as R
    anc = [(0, -1.0), (10, -1.1), (20, -1.0), (30, -4.0), (1000, -9.0)]
    lag, age = R.lag_track(anc, 12, k=3)
    assert lag == -1.0 and age == 2
    assert R.lag_track([], 5) == (None, None)


def _R():
    sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
    import case_reconstruct as R
    return R


def test_choose_lag_short_strong_needs_track_agreement():
    R = _R()
    # long region: a strong lock stands alone even if far from the track
    assert R.choose_lag(-0.2, 15, 5.0, 6, -2.0, 100) == (-0.2, "xcorr")
    # short region (1.2 s), strong lock 2-4 s off the track -> the track wins (refuter F7)
    assert R.choose_lag(1.9, 20, 1.2, 9, -2.0, 100) == (-2.0, "track")
    # short region, strong lock that agrees with the track within 0.3 s -> accepted
    assert R.choose_lag(-1.9, 20, 1.2, 9, -2.0, 100) == (-1.9, "xcorr")
    # short region, no track at all -> a strong lock is accepted (nothing to disagree with)
    assert R.choose_lag(0.5, 20, 1.2, 9, None, None) == (0.5, "xcorr")
    # weak lock must agree; stale track is not used
    assert R.choose_lag(1.0, 7, 5.0, 6, -2.0, 100) == (-2.0, "track")
    assert R.choose_lag(1.0, 7, 5.0, 6, -2.0, 5000) == (None, None)
    assert R.choose_lag(None, 0, 5.0, 6, None, None) == (None, None)


def test_recut_aside_moves_only_changed(tmp_path):
    import json as J
    R = _R()
    d = tmp_path / "regions" / "t1"
    d.mkdir(parents=True)
    for m, lag in (("o3-mic2", 1.9), ("pi-down", -2.0)):
        (d / (m + ".cut.json")).write_text(J.dumps({"lag_s": lag}))
        for ext in (".flac", ".sarvam.json", ".mini.json"):
            (d / (m + ext)).write_text("x")
    (d / "roof.sarvam.json").write_text("x")
    moved = R.recut_aside(str(tmp_path), ["t1"], lambda rid, m: -2.0, ["o3-mic2", "pi-down"])
    assert moved == [("t1", "o3-mic2")]
    assert sorted(os.listdir(d / "superseded-1")) == ["o3-mic2.cut.json", "o3-mic2.flac", "o3-mic2.mini.json", "o3-mic2.sarvam.json"]
    assert (d / "pi-down.sarvam.json").exists() and (d / "roof.sarvam.json").exists() and not (d / "o3-mic2.flac").exists()
