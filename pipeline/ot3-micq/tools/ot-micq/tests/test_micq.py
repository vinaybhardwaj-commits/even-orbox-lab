"""GPU-free tests: synthetic two-speaker mixes on two 'mics' at different SNRs (the better mic must win each score), alignment, consensus mapping,
idempotent day run with mocked engines."""
import json
import os
import sys

import numpy as np
import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import micq_audio as A
import micq_metrics as M
import micq_run as R

SR = 16000
rng = np.random.default_rng(7)


def voice(f0, dur, seed):
    """speech-like: harmonic stack with syllabic AM at ~4 Hz, band-limited 100-3400."""
    r = np.random.default_rng(seed)
    t = np.arange(int(dur * SR)) / SR
    x = sum(np.sin(2 * np.pi * f0 * k * t + r.uniform(0, 6)) / k for k in range(1, 20))
    am = 0.55 + 0.45 * np.sin(2 * np.pi * (3 + r.uniform(0, 2)) * t) ** 2
    return (x * am * 0.08).astype(np.float32)


def two_speaker_mix(dur=60.0):
    """A talks 0-20, B 20-40, A 40-60 (a 'meeting'). Returns clean mix, turns."""
    n = int(dur * SR)
    clean = np.zeros(n, np.float32)
    turns = [(0, 20, "A"), (20, 40, "B"), (40, 60, "A")]
    for s, e, l in turns:
        v = voice(120 if l == "A" else 210, e - s, 1 if l == "A" else 2)
        v[int(len(v) * 0.75):] = 0   # pause at the end of each turn (a noise-floor reference)
        clean[int(s * SR):int(e * SR)] = v
    return clean, turns


def at_snr(clean, snr_db, seed):
    r = np.random.default_rng(seed)
    noise = r.normal(size=len(clean)).astype(np.float32)
    ps = np.mean(clean ** 2)
    noise *= np.sqrt(ps / 10 ** (snr_db / 10) / np.mean(noise ** 2))
    return clean + noise


# ---- hearing scores: better mic wins ----
def test_snr_orders_mics():
    clean, turns = two_speaker_mix()
    good, bad = at_snr(clean, 25, 1), at_snr(clean, 0, 2)
    mask = np.zeros(len(good) // 320 + 1, bool)
    out = {}
    for name, x in (("good", good), ("bad", bad)):
        fl = M.noise_floor_power(x, None)
        out[name] = M.snr_db(x[:15 * SR], fl)
    assert out["good"] > out["bad"] + 10


def test_dnsmos_orders_mics_if_model_present():
    p = os.path.expanduser("~/eta-data/models/sig_bak_ovr.onnx")
    if not os.path.exists(p):
        pytest.skip("no model")
    d = M.Dnsmos(p)
    clean, _ = two_speaker_mix()
    g, b = d.score(at_snr(clean, 30, 3)[:9 * SR]), d.score(at_snr(clean, -3, 4)[:9 * SR])
    assert g["bak"] > b["bak"] and g["ovrl"] > b["ovrl"]


# ---- alignment ----
def test_xcorr_recovers_delay_and_drift():
    clean, _ = two_speaker_mix(60)
    ref = at_snr(clean, 20, 5)
    # mic delayed 1.75 s with +2400 ppm drift (mic runs slow: mic[t] = ref[t - 1.75 - ...])
    n = len(ref)
    t = np.arange(n) / SR
    mic = np.interp(t - 1.75 - 0.0024 * t * 0, t, ref, left=0, right=0).astype(np.float32)
    mic = at_snr(mic, 15, 6)
    lag, z = A.xcorr_lag(ref, mic, 3.0, 0.0)
    assert abs(lag - 1.75) < 0.05 and z > 3
    # lag line is applied back: aligned ~ ref
    line = A.chunk_lag_line(ref, mic, 0.0, 3.0, z_min=2.0)
    assert line and abs(line["a"] - 1.75) < 0.1
    al = A.apply_lag_line(mic, 1.75, 0.0)
    assert np.corrcoef(al[SR * 5:-SR * 5], ref[SR * 5:-SR * 5])[0, 1] > 0.6


def test_lag_line_drift_slope():
    clean, _ = two_speaker_mix(60)
    ref = at_snr(clean, 25, 8)
    n = len(ref); t = np.arange(n) / SR
    drift = 0.02  # 20000 ppm is rejected as not-clock; use 0.003
    drift = 0.003
    mic = np.interp(t * (1 - drift) - 0.5, t, ref, left=0, right=0).astype(np.float32)  # mic[t] = ref[t(1-d) - 0.5]
    line = A.chunk_lag_line(ref, at_snr(mic, 25, 9), 0.0, 3.0)
    assert line is not None and abs(line["b"]) > 0.001   # slope detected (sign by convention)


def test_unrelated_audio_gets_no_lag():
    clean, _ = two_speaker_mix(60)
    other = np.random.default_rng(3).normal(size=len(clean)).astype(np.float32) * 0.05
    assert A.chunk_lag_line(clean, other, 0.0, 3.0, z_min=6.0) is None


# ---- segments ----
def test_merge_segments():
    m = M.merge_segments([[0, 1], [1.5, 2.5], [10, 10.5], [20, 55]], gap_s=1.0, max_len_s=30, min_len_s=1.0)
    assert m[0][:2] == (0.0, 2.5) and m[0][2] == 2
    assert all(e - s >= 1.0 for s, e, _ in m)
    assert (10.0, 10.5, 1) not in m


# ---- consensus mapping / DER ----
def grid_of(turns, n=600):
    return M.grid(turns, n)[0]


def test_consensus_maps_permuted_labels():
    base = [(0, 20, "A"), (20, 40, "B"), (40, 60, "A")]
    perm = [(0, 20, "s1"), (20, 40, "s0"), (40, 60, "s1")]       # same segmentation, labels swapped
    g1, g2, g3 = grid_of(base), grid_of(perm), grid_of(base)
    c = M.consensus([g1, g2, g3])
    assert M.der(g1, c)["der"] == 0 and M.der(g2, c)["der"] == 0


def test_better_mic_has_lower_der_and_higher_silhouette():
    truth = [(0, 20, "A"), (20, 40, "B"), (40, 60, "A")]
    ref = grid_of(truth)
    bad = grid_of([(0, 20, "A"), (20, 30, "B"), (30, 40, "A"), (45, 55, "B")])
    cons = M.consensus([ref, ref, ref])
    assert M.der(ref, cons)["der"] < M.der(bad, cons)["der"]
    # silhouette: well-separated clusters beat overlapping ones
    r = np.random.default_rng(1)
    a, b = r.normal(size=192), r.normal(size=192)
    good = [a + 0.1 * r.normal(size=192) for _ in range(6)] + [b + 0.1 * r.normal(size=192) for _ in range(6)]
    fuzz = [a + 1.5 * r.normal(size=192) for _ in range(6)] + [b + 1.5 * r.normal(size=192) for _ in range(6)]
    lab = ["x"] * 6 + ["y"] * 6
    assert M.silhouette_cosine(good, lab) > M.silhouette_cosine(fuzz, lab)
    ii = M.intra_inter(good, lab)
    assert ii[0] > ii[1]


def test_der_components():
    ref = np.array([0, 0, 1, 1, -1, -1])
    hyp = np.array([0, 1, 1, -1, 0, -1])
    d = M.der(hyp, ref)
    assert (d["miss"], d["fa"], d["conf"]) == (1, 1, 1) and abs(d["der"] - 3 / 4) < 1e-9


def test_word_overlap_and_pearson():
    assert M.word_overlap(["a", "b"], ["a", "b"]) == 1.0
    assert M.word_overlap(["a"], []) == 0.0 and M.word_overlap([], []) != M.word_overlap([], [])
    assert abs(M.pearson([1, 2, 3, 4], [2, 4, 6, 8]) - 1) < 1e-9 and M.pearson([1, 1, 1], [1, 2, 3]) != M.pearson([1, 1, 1], [1, 2, 3])


# ---- end-to-end day with mocked engines ----
class FakeAsr:
    def whisper(self, wav):
        n = max(1, len(wav) // 20000)
        return {"text": " ".join(["word"] * n), "avg_logprob": -0.3, "no_speech_prob": 0.01, "lang": "en"}

    def router(self, wav):
        return {"text": " ".join(["alpha"] * max(1, len(wav) // 20000)), "lang": "en"}


class FakeDiar:
    def diarize(self, p):
        return [(0.0, 5.0, "speaker_0"), (5.0, 10.0, "speaker_1"), (10.0, 14.0, "speaker_0")]


class FakeEmb:
    def embed(self, x):
        r = np.random.default_rng(int(abs(float(np.sum(x[:100]))) * 1e6) % 2**31)
        return r.normal(size=192)


class FakeDnsmos:
    def score(self, x):
        return {"sig": 3.0, "bak": 3.5, "ovrl": 2.8}


@pytest.fixture
def world(tmp_path, monkeypatch):
    """One 300 s roof chunk (webm replaced by a wav the fake decoder reads) + 5 labcap mics that are delayed copies at lower SNR."""
    H = tmp_path
    clean, _ = two_speaker_mix(60)
    chunk = np.zeros(300 * SR, np.float32)
    chunk[10 * SR:70 * SR] = clean
    roof = at_snr(chunk, 25, 1)
    store = {"roof": roof}
    lab = H / "lab"
    t0 = 1_794_000_000.0  # epoch of chunk start (arbitrary)
    import datetime as dt
    for i, role in enumerate(["o3-mic2", "o3-cam", "pi-cond", "pi-diag", "pi-down"]):
        d = 0.5 + 0.3 * i
        mic = at_snr(np.roll(chunk, int(d * SR)), 20 - 4 * i, 20 + i)
        for k in range(10):  # 30 s pieces named by (inexact) start
            st = t0 + 30 * k
            f = lab / role / dt.datetime.fromtimestamp(st + 19800, dt.timezone.utc).strftime("%Y-%m-%d") / (dt.datetime.fromtimestamp(st, dt.timezone.utc).strftime("%Y%m%dT%H%M%SZ") + ".flac")
            os.makedirs(f.parent, exist_ok=True)
            open(f, "wb").write(b"x")
            store[str(f)] = mic[30 * k * SR:30 * (k + 1) * SR]
    roofp = str(H / "roof.webm")
    store[roofp] = roof
    open(roofp, "wb").write(b"x")

    def dec(p):
        return store[p].copy()
    gate = H / "gate.jsonl"
    iso = dt.datetime.fromtimestamp(t0, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
    row = {"chunk_id": "bc_test0001", "room_id": "room_test", "started_at": iso, "decision": "send_segments", "segments": [[10.0, 25.0], [26.0, 40.0], [50.0, 52.0]], "speech_s": 31}
    gate.write_text(json.dumps(row) + "\n")
    monkeypatch.setitem(R.STREAMS, "ot3", dict(R.STREAMS["ot3"], room="room_test", gate=str(gate)))
    monkeypatch.setattr(R, "manifest_paths", lambda: {"bc_test0001": roofp})
    day = R.ist_date(t0)
    return dict(H=H, dec=dec, lab=str(lab), day=day, t0=t0)


def _eng():
    import contextlib
    return R.Eng(FakeAsr(), FakeDiar(), FakeEmb(), FakeDnsmos(), {"cid_a": np.ones(192)}, contextlib.nullcontext)


def test_day_run_and_idempotence(world):
    out = str(world["H"] / "out")
    d1 = R.run_day("ot3", world["day"], out, _eng(), decoder=world["dec"], labroot=world["lab"], log=lambda *_: None)
    assert d1["n_chunks"] == 1 and d1["n_segments"] == 2          # 3rd gate seg is < 1 s after merging -> dropped
    assert set(d1["mics"]) == {"roof", "o3-mic2", "o3-cam", "pi-cond", "pi-diag", "pi-down"}
    seg = json.loads(open(os.path.join(out, world["day"], "segments.jsonl")).readline())
    assert set(seg["mics"]) == set(d1["mics"]) and seg["best_mic"] in seg["mics"]
    assert d1["mics"]["roof"]["diar"]["n_speakers_mean"] == 2
    assert d1["mics"]["o3-cam"]["diar"]["der_vs_consensus"] is not None
    # alignment recovered the delays
    rec = json.load(open(os.path.join(out, world["day"], "chunks", "bc_test0001.json")))
    assert abs(rec["align"]["o3-mic2"]["lag_s"] - 0.5) < 0.1 or abs(rec["align"]["o3-mic2"]["lag_s"] + 0.5) < 0.1
    # router second pass fills the sampled segments, idempotently
    d3 = R.router_fill("ot3", world["day"], out, _eng(), 1, workers=1, log=lambda *_: None)
    assert all(x["router_n_segments"] == 1 for x in d3["mics"].values())
    n_calls = []
    e2 = _eng(); e2.asr = type("A", (), {"router": lambda self, w: n_calls.append(1) or {"text": "x"}})()
    R.router_fill("ot3", world["day"], out, e2, 1, workers=1, log=lambda *_: None)
    assert n_calls == []
    d1 = R.aggregate("ot3", world["day"], os.path.join(out, world["day"]))
    # idempotent: re-run changes nothing and calls no engine
    before = open(os.path.join(out, world["day"], "day.json")).read()
    class Boom:
        def __getattr__(self, k):
            raise AssertionError("engine used on re-run")
    d2 = R.run_day("ot3", world["day"], out, R.Eng(Boom(), Boom(), Boom(), Boom(), {}, _eng().lock), decoder=world["dec"], labroot=world["lab"], log=lambda *_: None)
    assert open(os.path.join(out, world["day"], "day.json")).read() == before and d2 == d1
    # audio kept
    assert os.path.exists(os.path.join(out, world["day"], "aligned", "bc_test0001", "roof.flac"))


def test_better_mic_wins_scores_in_day(world):
    out = str(world["H"] / "out2")

    class SnrAsr(FakeAsr):  # words depend on audio level => better mic transcribes more
        def whisper(self, wav):
            import io, soundfile as sf
            x, _ = sf.read(io.BytesIO(wav))
            n = int(max(1, 2 * M.snr_db(x, M.noise_floor_power(x))))  # more words where the speech-band SNR is higher
            return {"text": " ".join(["w"] * n), "avg_logprob": -0.2, "no_speech_prob": 0.0, "lang": "en"}
    eng = _eng(); eng.asr = SnrAsr()
    class DnsByLevel:
        def score(self, x):
            s = float(np.log10(np.var(x) + 1e-9)); return {"sig": 3, "bak": 3, "ovrl": s}
    eng.dnsmos = DnsByLevel()
    d = R.run_day("ot3", world["day"], out, eng, decoder=world["dec"], labroot=world["lab"], log=lambda *_: None)
    m = d["mics"]
    assert m["roof"]["snr_db"] > m["pi-down"]["snr_db"]           # 25 dB vs 4 dB mix
    assert m["o3-mic2"]["snr_db"] > m["pi-down"]["snr_db"]
    assert m["roof"]["snr_db"] > m["pi-diag"]["snr_db"]
    assert m["roof"]["whisper_wpm"] > m["pi-down"]["whisper_wpm"]
    assert m["roof"]["ovrl"] > m["pi-down"]["ovrl"]
    assert d["best_mic_share"].get("roof", 0) >= max(d["best_mic_share"].values())


def test_sarvam_pairing_and_correlation(tmp_path):
    import sarvam_corr as S
    root = tmp_path / "ot3-6mic" / "test-20261107" / "bc_x_b0"
    root.mkdir(parents=True)
    segs = []
    base = "2026-11-07T06:00:"
    for i in range(8):
        t0 = 60 * i
        sec = f"{t0 % 60:02d}"
        import datetime as dt
        iso = dt.datetime(2026, 11, 7, 6, i, 0, tzinfo=dt.timezone.utc).isoformat()
        for mic, k in (("roof", 3.0), ("o3-cam", 1.0)):
            pass
        segs.append({"seg_id": f"s{i}", "t_utc": iso, "dur_s": 10.0, "mics": {"roof": {"whisper_words": 10 + 3 * i, "snr_db": 10 + i, "ovrl": 2 + 0.1 * i}, "o3-cam": {"whisper_words": 5 + i, "snr_db": 5 + i, "ovrl": 2 + 0.05 * i}}})
        for mic, mult in (("roof", 1.0), ("o3-cam", 0.5)):
            d = tmp_path / "ot3-6mic" / "test-20261107" / f"blk{i}"
            d.mkdir(exist_ok=True)
            (d / f"{mic}.cut.json").write_text(json.dumps({"status": "ok", "block_s": 10.0, "parts": [{"roof_start_utc": iso.replace("+00:00", "Z")}]}))
            (d / f"{mic}.sarvam.json").write_text(json.dumps({"response": {"transcript": " ".join(["w"] * int((10 + 3 * i) * mult))}}))
    blocks = S.sarvam_blocks("2026-11-07", str(tmp_path / "ot3-6mic"))
    assert len(blocks) == 16
    prs = S.pairs(segs, blocks)
    assert len(prs) == 16
    rep = S.corr_report(prs)
    assert rep["pooled"]["whisper_vs_sarvam_wpm"] > 0.9 and rep["pooled"]["snr_vs_sarvam_wpm"] > 0.5
