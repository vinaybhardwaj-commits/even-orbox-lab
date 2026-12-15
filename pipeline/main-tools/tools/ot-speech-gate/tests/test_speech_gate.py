"""Synthetic audio only, generated here. No audio file is read from or written into the repo."""
import glob
import json
import os
import shutil
import subprocess
import sys
import typing

import numpy as np
import pytest
import soundfile as sf

import speech_gate as g

SR = 16000
W = g.WINDOW
PAD = 480  # 30 ms at 16 kHz
HERE = os.path.dirname(os.path.abspath(__file__))
MODULE_DIR = os.path.dirname(HERE)

# Stated bounds (tests below assert them)
GOLDEN_MEAN_PROB = 0.092  # mean window probability of voiced(10) under silero_vad.onnx sha 1a153a22 + onnxruntime 1.31.1
NOISE_FRAC_BOUND = 0.05     # white/pink noise at moderate level: speech_frac must stay below this


def tone(freq, dur, sr=SR, amp=0.3):
    t = np.arange(int(sr * dur)) / sr
    return (amp * np.sin(2 * np.pi * freq * t)).astype(np.float32)


def white(dur, seed=0, amp=0.1):
    return (amp * np.random.default_rng(seed).standard_normal(int(SR * dur))).astype(np.float32)


def pink(dur, seed=0, amp=0.1):
    w = np.random.default_rng(seed).standard_normal(int(SR * dur))
    f = np.fft.rfftfreq(len(w), 1 / SR)
    f[0] = 1
    p = np.fft.irfft(np.fft.rfft(w) / np.sqrt(f), len(w))
    return (amp * p / p.std()).astype(np.float32)


def voiced(dur=10, f0=100, seed=0):
    """Speech-like: glottal harmonic series shaped by three formants, 4 Hz syllable AM, 1.5 s bursts every 2.5 s."""
    n = int(SR * dur)
    t = np.arange(n) / SR
    ph = 2 * np.pi * np.cumsum(f0 * (1 + 0.04 * np.sin(2 * np.pi * 0.7 * t))) / SR
    src = sum(np.cos(k * ph) / k ** 0.8 for k in range(1, 40))
    fr = np.fft.rfftfreq(n, 1 / SR)
    h = sum(np.exp(-0.5 * ((fr - fc) / bw) ** 2) for fc, bw in ((700, 100), (1200, 120), (2600, 200))) + 0.02
    y = np.fft.irfft(np.fft.rfft(src) * h, n)
    y = y * (0.55 + 0.45 * np.sin(2 * np.pi * 4 * t)) * ((t % 2.5) < 1.5)
    y = 0.3 * y / np.abs(y).max()
    return (y + 0.003 * np.random.default_rng(seed).standard_normal(n)).astype(np.float32)


def write_wav(path, x, sr=SR):
    sf.write(str(path), x, sr, subtype="FLOAT")
    return str(path)


def probs_of(*runs):
    """runs of (value, n_windows) -> list of probabilities"""
    out = []
    for v, n in runs:
        out += [v] * n
    return out


def segs(p, n=None, **kw):
    return g.segments_from_probs(p, len(p) * W if n is None else n, **kw)


# ---- segment arithmetic on stubbed probabilities ---------------------------------------------------------------

def test_no_speech_no_segments():
    assert segs(probs_of((0.0, 60))) == []


def test_single_segment_with_padding():
    p = probs_of((0.0, 10), (0.9, 20), (0.0, 30))
    assert segs(p) == [(10 * W - PAD, 30 * W + PAD)]


def test_pad_clipped_at_file_start_and_end():
    p = probs_of((0.9, 20), (0.0, 30))
    assert segs(p)[0][0] == 0
    p = probs_of((0.0, 30), (0.9, 20))
    n = 50 * W - 100  # audio ends mid-window
    assert segs(p, n)[0][1] == n


def test_threshold_is_inclusive():
    p = probs_of((0.0, 5), (0.5, 20), (0.0, 20))
    assert len(segs(p, threshold=0.5)) == 1
    assert segs(p, threshold=0.5000001) == []
    assert segs(probs_of((0.0, 5), (0.49, 20), (0.0, 20)), threshold=0.5) == []


def test_hysteresis_between_neg_and_threshold_stays_in_speech():
    # 0.4 is below 0.5 but not below neg threshold 0.35: not a silence frame, so no split
    p = probs_of((0.0, 5), (0.9, 10), (0.4, 8), (0.9, 10), (0.0, 20))
    assert len(segs(p)) == 1
    # 0.3 is below neg: 8 windows (>100 ms) splits
    p = probs_of((0.0, 5), (0.9, 10), (0.3, 8), (0.9, 10), (0.0, 20))
    assert len(segs(p)) == 2


def test_probability_equal_to_neg_threshold_is_not_silence():
    neg = max(0.5 - g.NEG_THRESHOLD_DELTA, 0.01)
    p = probs_of((0.0, 5), (0.9, 10), (neg, 8), (0.9, 10), (0.0, 20))
    assert len(segs(p)) == 1
    p = probs_of((0.0, 5), (0.9, 10), (neg - 1e-6, 8), (0.9, 10), (0.0, 20))
    assert len(segs(p)) == 2


def test_neg_threshold_floor():
    # threshold 0.1 -> neg = max(-0.05, 0.01) = 0.01; p=0.02 is not silence
    p = probs_of((0.0, 5), (0.9, 10), (0.02, 8), (0.9, 10), (0.0, 20))
    assert len(segs(p, threshold=0.1)) == 1
    p = probs_of((0.0, 5), (0.9, 10), (0.005, 8), (0.9, 10), (0.0, 20))
    assert len(segs(p, threshold=0.1)) == 2


def test_short_gap_merges_long_gap_splits():
    short = probs_of((0.0, 5), (0.9, 10), (0.0, 4), (0.9, 10), (0.0, 20))   # 4 low windows = 128 ms but split needs 5 (>=100 ms seen)
    assert len(segs(short)) == 1
    two = probs_of((0.0, 5), (0.9, 10), (0.0, 2), (0.9, 10), (0.0, 20))
    assert segs(two) == [(5 * W - PAD, 27 * W + PAD)]
    long_ = probs_of((0.0, 5), (0.9, 10), (0.0, 8), (0.9, 10), (0.0, 20))
    assert segs(long_) == [(5 * W - PAD, 15 * W + PAD), (23 * W - PAD, 33 * W + PAD)]


def test_min_silence_boundary_is_inclusive():
    # min_silence_ms=32 -> 512 samples: 2 low windows split (512 >= 512), 1 low window merges
    one = probs_of((0.0, 5), (0.9, 10), (0.0, 1), (0.9, 10), (0.0, 20))
    two = probs_of((0.0, 5), (0.9, 10), (0.0, 2), (0.9, 10), (0.0, 20))
    assert len(segs(one, min_silence_ms=32)) == 1
    assert len(segs(two, min_silence_ms=32)) == 2


def test_min_speech_drops_short_segments():
    assert segs(probs_of((0.0, 5), (0.9, 5), (0.0, 20))) == []                      # 160 ms < 250 ms
    assert len(segs(probs_of((0.0, 5), (0.9, 10), (0.0, 20)))) == 1                  # 320 ms


def test_min_speech_boundary_is_strict():
    p = probs_of((0.0, 5), (0.9, 5), (0.0, 20))     # exactly 2560 samples = 160 ms
    assert segs(p, min_speech_ms=160) == []
    assert len(segs(p, min_speech_ms=159)) == 1


def test_trailing_speech_runs_to_end_and_min_speech_applies():
    p = probs_of((0.0, 5), (0.9, 10))
    assert segs(p) == [(5 * W - PAD, 15 * W)]
    assert segs(probs_of((0.0, 5), (0.9, 4))) == []


def test_adjacent_segments_share_the_gap_when_closer_than_two_pads():
    p = probs_of((0.0, 5), (0.9, 10), (0.0, 2), (0.9, 10), (0.0, 20))
    r = segs(p, min_silence_ms=32, pad_ms=60)       # pad 960; gap 2 windows = 1024 < 1920
    assert len(r) == 2
    assert r[0][1] == 15 * W + 512 and r[1][0] == 17 * W - 512


def test_segments_sorted_and_disjoint_on_random_probs():
    rng = np.random.default_rng(1)
    for _ in range(50):
        p = list(rng.random(200) ** 2)
        r = segs(p)
        for (a, b), (c, d) in zip(r, r[1:]):
            assert a < b <= c < d


def _silero_reference():
    for sp in glob.glob(os.path.join(sys.prefix, "lib/python*/site-packages/silero_vad/utils_vad.py")):
        src = open(sp).read()
        i = src.index("def get_speech_timestamps_from_probs")
        j = src.index("@torch.no_grad()", i)
        ns = {k: getattr(typing, k) for k in ("List", "Callable", "Optional", "Union")}
        ns.update(np=np, warnings=__import__("warnings"), math=__import__("math"))
        exec(src[i:j], ns)
        return ns["get_speech_timestamps_from_probs"]
    return None


def test_matches_silero_reference_post_processing():
    ref = _silero_reference()
    if ref is None:
        pytest.skip("silero-vad source not installed")
    rng = np.random.default_rng(7)
    for k in range(200):
        n = int(rng.integers(5, 300))
        p = list(np.clip(np.cumsum(rng.normal(0, 0.25, n)) % 1.0, 0, 1))
        n_samp = n * W - int(rng.integers(0, W))
        thr = float(rng.choice([0.2, 0.3, 0.5, 0.7]))
        ms = int(rng.choice([100, 250])), int(rng.choice([32, 100, 300]))
        want = [(d["start"], d["end"]) for d in ref(p, sampling_rate=SR, threshold=thr, min_speech_duration_ms=ms[0],
                                                       min_silence_duration_ms=ms[1], audio_length_samples=n_samp)]
        got = g.segments_from_probs(p, n_samp, threshold=thr, min_speech_ms=ms[0], min_silence_ms=ms[1])
        assert got == want, (k, thr, ms)


# ---- the real model on synthetic audio -------------------------------------------------------------------------

@pytest.mark.parametrize("make", [lambda: np.zeros(SR * 10, np.float32), lambda: white(10, amp=1e-4)])
def test_silence_gives_zero_segments(tmp_path, make):
    r = g.gate_file(write_wav(tmp_path / "a.wav", make()))
    assert r["segments"] == [] and r["speech_s"] == 0.0 and r["speech_frac"] == 0.0


@pytest.mark.parametrize("make", [white, pink])
def test_noise_speech_frac_below_bound(tmp_path, make):
    for seed in (0, 1, 2):
        r = g.gate_file(write_wav(tmp_path / "n.wav", make(10, seed=seed)))
        assert r["speech_frac"] < NOISE_FRAC_BOUND, (make.__name__, seed, r["speech_frac"])


def test_speech_like_signal_scores_above_noise_and_is_well_formed(tmp_path):
    x = voiced(10)
    mp = g.verified_model_path()
    assert max(g.speech_probs(x, mp)) > 0.5                       # the detector sees something speech-like
    assert max(g.speech_probs(white(10), mp)) < 0.2               # and not in noise
    r = g.gate_file(write_wav(tmp_path / "v.wav", x), threshold=0.3)
    assert 0 < r["speech_frac"] <= 1
    assert r["segments"], "voiced bursts should yield a segment at threshold 0.3"
    flat = [t for s in r["segments"] for t in s]
    assert flat == sorted(flat) and 0 <= flat[0] and flat[-1] <= r["duration_s"]
    # every segment overlaps a synthetic burst (0..1.5 s of each 2.5 s period), with pad/frame slack
    for a, b in r["segments"]:
        assert any(a < k * 2.5 + 1.5 + 0.2 and b > k * 2.5 - 0.2 for k in range(4))


def test_json_key_order_is_the_documented_order():
    r = g.build_result(SR, [(0, SR // 2)], 0.5, 250, 100)
    assert list(json.loads(g.dumps(r))) == ["model", "model_sha256", "threshold", "min_speech_ms", "min_silence_ms",
                                            "sample_rate", "duration_s", "speech_s", "speech_frac", "segments"]


def test_probs_state_context_and_tail_padding():
    mp = g.verified_model_path()
    x = voiced(10)
    p = g.speech_probs(x, mp)
    assert len(p) == -(-len(x) // W)
    # the recurrent state is carried across windows: the second half in context differs from the second half cold
    h = 100 * W
    cold = g.speech_probs(x[h:], mp)
    assert max(abs(a - b) for a, b in zip(p[100:200], cold[:100])) > 1e-3
    # a short tail is zero-padded to a whole window: same probabilities as explicit padding
    y = x[:20 * W + 100]
    z = np.concatenate([y, np.zeros(W - 100, np.float32)])
    assert g.speech_probs(y, mp) == g.speech_probs(z, mp)
    # golden values for the pinned model + runtime (context of 64 samples is part of the model input)
    assert max(p) == pytest.approx(0.94, abs=0.02)
    assert float(np.mean(p)) == pytest.approx(GOLDEN_MEAN_PROB, abs=0.003)


def test_result_keys_and_fields(tmp_path):
    r = g.gate_file(write_wav(tmp_path / "a.wav", np.zeros(SR * 2, np.float32)))
    assert list(r) == ["model", "model_sha256", "threshold", "min_speech_ms", "min_silence_ms", "sample_rate",
                       "duration_s", "speech_s", "speech_frac", "segments"]
    assert r["model_sha256"] == g.MODEL_SHA256 and r["sample_rate"] == SR and r["duration_s"] == 2.0
    assert r["threshold"] == 0.5 and r["min_speech_ms"] == 250 and r["min_silence_ms"] == 100


def test_threshold_changes_result(tmp_path):
    p = write_wav(tmp_path / "v.wav", voiced(10))
    lo = g.gate_file(p, threshold=0.2)["speech_s"]
    hi = g.gate_file(p, threshold=0.9)["speech_s"]
    assert lo > hi


def test_speech_s_is_sum_of_segments(tmp_path):
    r = g.gate_file(write_wav(tmp_path / "v.wav", voiced(10)), threshold=0.3)
    assert abs(r["speech_s"] - sum(b - a for a, b in r["segments"])) < 0.01 * len(r["segments"]) + 0.002
    assert abs(r["speech_frac"] - r["speech_s"] / r["duration_s"]) < 1e-3


def test_determinism_byte_identical(tmp_path):
    p = write_wav(tmp_path / "v.wav", voiced(10))
    a = g.dumps(g.gate_file(p, threshold=0.3))
    b = g.dumps(g.gate_file(p, threshold=0.3))
    assert a == b and a.endswith("\n")
    # and across processes
    out = subprocess.run([sys.executable, "-m", "speech_gate", p, "--threshold", "0.3"], cwd=MODULE_DIR,
                         capture_output=True, text=True, check=True).stdout
    assert out == a


# ---- decoding, resampling, channels ----------------------------------------------------------------------------

def test_resample_44k_stereo_to_16k_mono(tmp_path):
    x = tone(1000, 2.0, sr=44100)
    p = write_wav(tmp_path / "s.wav", np.stack([x, x], 1), sr=44100)
    y = g.load_audio(p)
    assert y.dtype == np.float32 and y.ndim == 1
    assert abs(len(y) - 2 * SR) <= 64
    # ffmpeg downmix is power-preserving (0.707*L + 0.707*R): identical channels come out +3 dB (rms 0.3 for a 0.3-peak tone)
    assert abs(np.sqrt(np.mean(y[1000:-1000] ** 2)) - 0.3) < 0.01
    spec = np.abs(np.fft.rfft(y[2000:2000 + 8000]))
    assert abs(np.argmax(spec) * SR / 8000 - 1000) < 5                             # still 1 kHz at the new rate


def test_upsample_8k_mono(tmp_path):
    p = write_wav(tmp_path / "m.wav", tone(500, 1.0, sr=8000), sr=8000)
    y = g.load_audio(p)
    assert abs(len(y) - SR) <= 64
    spec = np.abs(np.fft.rfft(y[1000:1000 + 8000]))
    assert abs(np.argmax(spec) * SR / 8000 - 500) < 5


def test_channels_are_downmixed_not_dropped(tmp_path):
    x = tone(1000, 1.0)
    anti = write_wav(tmp_path / "a.wav", np.stack([x, -x], 1))
    left = write_wav(tmp_path / "l.wav", np.stack([x, 0 * x], 1))
    assert np.abs(g.load_audio(anti)).max() < 1e-3          # L and -R cancel: both channels were used
    assert np.abs(g.load_audio(left)).max() > 0.1           # left-only still survives


def test_16k_mono_passthrough_exact_length(tmp_path):
    x = tone(300, 1.0)
    y = g.load_audio(write_wav(tmp_path / "p.wav", x))
    assert len(y) == len(x) and np.abs(y - x).max() < 1e-3


@pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg missing")
def test_webm_opus_chunk_decodes(tmp_path):
    src = write_wav(tmp_path / "src.wav", voiced(6))
    webm = str(tmp_path / "c.webm")
    r = subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", src, "-c:a", "libopus", webm], capture_output=True)
    if r.returncode != 0:
        pytest.skip("ffmpeg has no libopus")
    res = g.gate_file(webm, threshold=0.3)
    assert abs(res["duration_s"] - 6.0) < 0.1 and res["speech_frac"] > 0


def test_undecodable_input_raises(tmp_path):
    bad = tmp_path / "bad.webm"
    bad.write_bytes(b"not audio at all")
    with pytest.raises(RuntimeError):
        g.load_audio(str(bad))


def test_empty_audio_has_zero_duration(tmp_path):
    r = g.gate_file(write_wav(tmp_path / "e.wav", np.zeros(0, np.float32)))
    assert r["duration_s"] == 0.0 and r["speech_frac"] == 0.0 and r["segments"] == []


# ---- model integrity -------------------------------------------------------------------------------------------

def test_installed_model_matches_pinned_sha():
    assert g.sha256_file(g.find_model_path()) == g.MODEL_SHA256


def test_sha_mismatch_refuses(tmp_path):
    bad = tmp_path / "silero_vad.onnx"
    bad.write_bytes(open(g.find_model_path(), "rb").read() + b"\x00")
    with pytest.raises(g.ModelError, match="sha256 mismatch"):
        g.verified_model_path(str(bad))
    with pytest.raises(g.ModelError):
        g.gate_samples(np.zeros(SR, np.float32), model_path=str(bad))


def test_sha_mismatch_refuses_via_env_and_cli(tmp_path):
    bad = tmp_path / "m.onnx"
    bad.write_bytes(b"junk")
    env = dict(os.environ, SPEECH_GATE_MODEL=str(bad))
    p = write_wav(tmp_path / "a.wav", np.zeros(SR, np.float32))
    r = subprocess.run([sys.executable, "-m", "speech_gate", p], cwd=MODULE_DIR, env=env, capture_output=True, text=True)
    assert r.returncode != 0 and r.stdout == "" and "sha256 mismatch" in r.stderr


def test_vendored_copy_with_correct_sha_is_accepted(tmp_path):
    copy = tmp_path / "vendored.onnx"
    shutil.copy(g.find_model_path(), copy)
    assert g.verified_model_path(str(copy)) == str(copy)


def test_missing_model_file_refuses(tmp_path):
    with pytest.raises(g.ModelError, match="not found"):
        g.verified_model_path(str(tmp_path / "nope.onnx"))


def test_no_torch_after_import_and_run(tmp_path):
    code = ("import sys, numpy as np, speech_gate as g;"
            "g.gate_samples(np.zeros(16000, np.float32));"
            "bad=[m for m in sys.modules if m=='torch' or m.startswith('torch.') or m=='silero_vad' or m.startswith('silero_vad.')];"
            "print(bad); sys.exit(1 if bad else 0)")
    r = subprocess.run([sys.executable, "-c", code], cwd=MODULE_DIR, capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr


# ---- CLI -------------------------------------------------------------------------------------------------------

def test_cli_round_trip(tmp_path):
    p = write_wav(tmp_path / "v.wav", voiced(6))
    r = subprocess.run([sys.executable, "-m", "speech_gate", p, "--threshold", "0.3", "--min-speech-ms", "200",
                        "--min-silence-ms", "150"], cwd=MODULE_DIR, capture_output=True, text=True, check=True)
    d = json.loads(r.stdout)
    assert d["threshold"] == 0.3 and d["min_speech_ms"] == 200 and d["min_silence_ms"] == 150
    assert d["segments"] and r.stdout == g.dumps(g.gate_file(p, threshold=0.3, min_speech_ms=200, min_silence_ms=150))


def test_cli_batch(tmp_path):
    a = write_wav(tmp_path / "a.wav", voiced(6))
    b = write_wav(tmp_path / "b.wav", np.zeros(SR * 3, np.float32))
    lst = tmp_path / "list.txt"
    lst.write_text(a + "\n\n" + b + "\n")
    out = tmp_path / "out"
    subprocess.run([sys.executable, "-m", "speech_gate", "--batch", str(lst), "--out", str(out), "--threshold", "0.3"],
                   cwd=MODULE_DIR, capture_output=True, text=True, check=True)
    assert sorted(os.listdir(out)) == ["a.wav.json", "b.wav.json"]
    assert (out / "a.wav.json").read_text() == g.dumps(g.gate_file(a, threshold=0.3))
    assert json.loads((out / "b.wav.json").read_text())["segments"] == []


def test_cli_batch_requires_out_and_rejects_duplicate_names(tmp_path):
    a = write_wav(tmp_path / "a.wav", np.zeros(SR, np.float32))
    (tmp_path / "d").mkdir()
    b = write_wav(tmp_path / "d" / "a.wav", np.zeros(SR, np.float32))
    lst = tmp_path / "l.txt"
    lst.write_text(a + "\n" + b + "\n")
    r1 = subprocess.run([sys.executable, "-m", "speech_gate", "--batch", str(lst)], cwd=MODULE_DIR, capture_output=True, text=True)
    r2 = subprocess.run([sys.executable, "-m", "speech_gate", "--batch", str(lst), "--out", str(tmp_path / "o")],
                        cwd=MODULE_DIR, capture_output=True, text=True)
    assert r1.returncode != 0 and r2.returncode != 0


def test_cli_no_input_is_an_error():
    r = subprocess.run([sys.executable, "-m", "speech_gate"], cwd=MODULE_DIR, capture_output=True, text=True)
    assert r.returncode != 0


# ---- added by the refuter (ot-drain-w11-oref): kills O1, O4, O5, O15-O17 -------------------------------------------

def test_prob_exactly_at_threshold_after_silence_resets_the_gap():
    # 2 low windows, then p == threshold, then 2 low: the gap restarts, so 100 ms of silence is never reached
    p = probs_of((0.0, 5), (0.9, 10), (0.0, 2), (0.5, 1), (0.0, 2), (0.9, 10), (0.0, 20))
    assert segs(p) == [(5 * W - PAD, 30 * W + PAD)]


def test_trailing_min_speech_boundary_is_strict():
    p = probs_of((0.0, 5), (0.9, 8))                  # trailing speech of exactly 4096 samples = 256 ms
    assert segs(p, min_speech_ms=256) == []
    assert len(segs(p, min_speech_ms=255)) == 1


def test_sha_differing_in_last_hex_digit_refuses():
    want = g.MODEL_SHA256[:-1] + ("0" if g.MODEL_SHA256[-1] != "0" else "1")
    with pytest.raises(g.ModelError, match="sha256 mismatch"):
        g.verified_model_path(g.find_model_path(), expected_sha=want)


def test_json_rounding_is_the_documented_rounding():
    r = g.build_result(160123, [(1234, 56789), (60001, 99999)], 0.5, 250, 100)
    assert g.dumps(r) == ('{"model":"silero_vad.onnx","model_sha256":"%s","threshold":0.5,"min_speech_ms":250,'
                          '"min_silence_ms":100,"sample_rate":16000,"duration_s":10.008,"speech_s":5.972,"speech_frac":0.5967,'
                          '"segments":[[0.077,3.549],[3.75,6.25]]}\n' % g.MODEL_SHA256)


def test_matches_silero_reference_on_discrete_levels():
    ref = _silero_reference()
    if ref is None:
        pytest.skip("silero-vad source not installed")
    rng = np.random.default_rng(29)
    levels = [0.0, 0.005, 0.01, 0.2, 0.35, 0.4, 0.5, 0.7, 1.0]
    for k in range(400):
        p = []
        while len(p) < 120:
            p += [float(rng.choice(levels))] * int(rng.integers(1, 12))
        p = p[:int(rng.integers(1, 120))]
        n_samp = len(p) * W - int(rng.integers(0, W))
        thr = float(rng.choice([0.2, 0.5, 0.7]))
        ms = int(rng.choice([0, 32, 64, 250])), int(rng.choice([0, 32, 64, 100]))
        want = [(d["start"], d["end"]) for d in ref(p, sampling_rate=SR, threshold=thr, min_speech_duration_ms=ms[0],
                                                       min_silence_duration_ms=ms[1], audio_length_samples=n_samp)]
        assert g.segments_from_probs(p, n_samp, threshold=thr, min_speech_ms=ms[0], min_silence_ms=ms[1]) == want, k
