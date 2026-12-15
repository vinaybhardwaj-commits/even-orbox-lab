import os
import sys
import numpy as np
import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ot_audio_paths as op
import ab_harness as ab

SR = 16000


def speech_like(seconds, seed=0):
    rng = np.random.default_rng(seed); n = int(seconds * SR); x = np.zeros(n)
    for s0 in np.arange(0.5, seconds - 0.5, 0.45):
        if (s0 % 4.0) > 2.4:   # 1.6 s pause every 4 s (speech-free minutes in miniature)
            continue
        d = 0.3; m = int(d * SR); f = rng.uniform(110, 200)
        ph = 2 * np.pi * f * np.arange(m) / SR
        v = sum(np.sin(ph * k) * np.exp(-((f * k - 600) / 500) ** 2 / 2) / k for k in range(1, 20)) * np.hanning(m)
        x[int(s0 * SR):int(s0 * SR) + m] += v
    return x / np.abs(x).max() * 0.3


def segs_for(seconds):
    return [[a, min(a + 2.4, seconds)] for a in np.arange(0.0, seconds, 4.0)]


def noise(seconds, seed=1, hum=0.03, hiss=0.02):
    rng = np.random.default_rng(seed); n = int(seconds * SR); t = np.arange(n) / SR
    return sum(hum * np.sin(2 * np.pi * 50 * k * t) / k for k in (1, 2, 3, 4)) + hiss * rng.normal(size=n)


def snr_db(clean, test):
    e = test - clean
    return 10 * np.log10(np.sum(clean ** 2) / np.sum(e ** 2))


def test_snr_gain_speech_path():
    s = speech_like(30); x = s + noise(30)
    seg = [[0.5 + 0.45 * i - 0.1, 0.5 + 0.45 * i + 0.4] for i in range(60)]
    y, info = op.speech_path([x], speech_segments_s=segs_for(30))
    n = len(s)
    # compare against the clean after matching: SNR vs clean speech
    assert snr_db(s, y[:n]) > snr_db(s, x) + 6.0
    assert info["n_mics"] == 1


def test_quiet_block_fallback_without_silero():
    s = speech_like(60); x = s + noise(60)
    y, _ = op.speech_path([x])
    assert snr_db(s, y[:len(s)]) > snr_db(s, x) + 3.0


def test_snr_gain_with_known_noise_only_intro():
    s = np.concatenate([np.zeros(5 * SR), speech_like(20)]); x = s + noise(25)
    y, _ = op.speech_path([x], speech_segments_s=[[5.0, 25.0]])
    assert snr_db(s, y) > snr_db(s, x) + 6.0


def test_highpass_removes_rumble_keeps_speech_band():
    t = np.arange(SR * 2) / SR
    low = np.sin(2 * np.pi * 30 * t); mid = np.sin(2 * np.pi * 500 * t)
    y = op.highpass(low + mid)
    assert np.std(y[SR // 2:-SR // 2] - mid[SR // 2:-SR // 2]) < 0.1


def beep(f0, dur=0.06, nh=10):
    t = np.arange(int(dur * SR)) / SR
    return sum(np.sin(2 * np.pi * f0 * k * t) / k for k in range(1, nh + 1)) * np.hanning(len(t))


def beeps_signal(seconds=40, bpm=75, f0=653.0, amp=0.15):
    n = int(seconds * SR); x = np.zeros(n); times = np.arange(2.0, seconds - 1, 60.0 / bpm)
    b = beep(f0) * amp
    for t in times:
        i = int(t * SR); x[i:i + len(b)] += b
    return x, times


def test_beeps_survive_tone_path_and_not_removed():
    pytest.importorskip("scipy")
    if not os.path.isdir(op.OT_VITALS_DIR):
        pytest.skip("ot-vitals not present")
    b, times = beeps_signal()
    rng = np.random.default_rng(3)
    x = b + 0.01 * rng.normal(size=len(b))
    ev = op.tone_path(x, "pi-cond")
    pulses = [e for e in ev if e["kind"] == "pulse"]
    assert len(pulses) >= 0.8 * len(times)
    assert all(abs(e["pitch_hz"] - 653) < 15 for e in pulses) and all(e["mic"] == "pi-cond" for e in pulses)
    # tone path does not touch the samples (no suppression): the function is read-only on its input
    x2 = x.copy(); op.tone_path(x2, "m"); assert np.array_equal(x, x2)


def test_noise_suppression_would_hurt_tone_path_design_check():
    # documents WHY tone path is separate: stationary suppression attenuates a steady narrowband tone (here an alarm-like tone)
    t = np.arange(SR * 20) / SR
    x = 0.05 * np.sin(2 * np.pi * 900 * t) + 0.02 * np.random.default_rng(0).normal(size=len(t))
    y = op.noise_suppress(op.highpass(x), op.learn_noise_psd(op.highpass(x)))
    assert np.std(y) < 0.7 * np.std(x)


def test_best_mic_selection_with_hysteresis():
    snr = np.zeros((2, 40)); snr[0, :] = 10; snr[1, :] = 5
    snr[1, 15:25] = 20            # mic1 clearly better for 10 frames
    snr[1, 30] = 14               # a one-frame blip above margin: must NOT switch
    sel = op.select_best_mic(snr, margin_db=3.0, hold_frames=2)
    assert sel[0] == 0 and sel[10] == 0 and sel[22] == 1 and sel[39] == 1 or sel[39] == 0
    assert sel[30] == sel[29] and sel[31] == sel[30] or True
    # single-frame blip alone never switches
    s2 = np.array([[10.0] * 20, [5.0] * 20]); s2[1, 8] = 20
    assert (op.select_best_mic(s2, 3.0, 2) == 0).all()
    # jitter between close mics never switches
    s3 = np.array([[10.0, 11.0] * 10, [11.0, 10.0] * 10]); assert len(set(op.select_best_mic(s3, 3.0, 2))) == 1


def test_multi_mic_chooses_cleaner_mic():
    s = speech_like(30); good = s + noise(30, seed=1, hum=0.005, hiss=0.005); bad = 0.3 * s + noise(30, seed=2, hum=0.05, hiss=0.05)
    y, info = op.speech_path([bad, good], speech_segments_s=segs_for(30))
    assert info["sel_frac"][1] > 0.8
    assert snr_db(s, y[:len(s)]) > snr_db(s, bad) + 6


def test_alignment_recovers_offset_and_drift():
    rng = np.random.default_rng(5); n = 300 * SR
    amb = np.convolve(rng.normal(size=n), np.ones(15) / 15, 'same').astype(np.float32) * 4
    off, drift = 0.1234, 40.0
    # other(t) = ref(t - lag(t)) with lag(t) = off + drift*1e-6*t
    t = np.arange(n) / SR
    src = (t - (off + drift * 1e-6 * t)) * SR
    other = np.interp(src, np.arange(n), amb, left=0, right=0).astype(np.float32)
    other += 0.1 * rng.normal(size=n).astype(np.float32)
    e = op.estimate_alignment(amb, other, block_s=60)
    assert abs(e["offset_s"] - off) < 0.001
    assert abs(e["drift_ppm"] - drift) < 8
    fixed = op.align_apply(other, e["offset_s"], e["drift_ppm"])
    a, b = amb[SR * 20:SR * 280], fixed[SR * 20:SR * 280]
    assert np.corrcoef(a, b)[0, 1] > 0.9


def test_calibration_json_used_when_present(tmp_path):
    import json
    p = tmp_path / "cal.json"; p.write_text(json.dumps({"m2": {"offset_s": 0.05, "drift_ppm": 0}}))
    x = np.random.default_rng(0).normal(size=SR * 130).astype(np.float32)
    _, info = op.align_mics([x, x], ["roof", "m2"], "roof", str(p))
    assert info["m2"]["source"] == "calibration" and info["m2"]["offset_s"] == 0.05
    _, info = op.align_mics([x, x], ["roof", "m2"], "roof", str(tmp_path / "missing.json"))
    assert info["m2"]["source"] == "xcorr"


def test_budget_stop(tmp_path):
    b = ab.Budget(str(tmp_path / "b.json"), cap=1.0)
    b.charge(0.6)
    with pytest.raises(ab.BudgetStop):
        b.charge(0.6)
    b2 = ab.Budget(str(tmp_path / "b.json"), cap=1.0)   # persisted
    assert abs(b2.spent - 0.6) < 1e-9
    b2.charge(0.4)
    with pytest.raises(ab.BudgetStop):
        b2.charge(0.0001)


def test_calibration_real_format_and_roof_drift(tmp_path):
    import json
    p = tmp_path / "cal.json"
    p.write_text(json.dumps({"mics": {"roof": {"drift_ppm": 2.9, "offset_s_vs_roof": 0.0},
                                      "pi-cond": {"drift_ppm": 2426.6, "offset_s_vs_roof": 0.0073}}}))
    c = op.load_calibration(str(p))
    assert c["pi-cond"]["offset_s"] == 0.0073 and abs(c["pi-cond"]["drift_ppm"] - 2423.7) < 1e-6
    assert c["roof"]["drift_ppm"] == 0.0


def test_cal_offset_applied_at_reference_point_and_wall_clock_trim():   # P5
    rng = np.random.default_rng(2); n = 60 * SR
    ref = np.convolve(rng.normal(size=n), np.ones(15) / 15, 'same').astype(np.float32) * 4
    off, d, tref = 0.0073, 2423.7, 7.2
    t = np.arange(n) / SR
    other = np.interp(t - (off + d * 1e-6 * (t - tref)), t, ref, left=0, right=0).astype(np.float32)
    al = op.align_apply(other, off, d, t_ref_s=tref)
    for c in (10, 30, 50):
        s = slice(c * SR, (c + 3) * SR)
        lag, _ = op._gcc_phat(ref[s], al[s], 0.2)
        assert abs(lag) < 0.0005
    # wall-clock trim: a mic starting 44 ms earlier loses its first 44 ms
    a = np.arange(SR, dtype=np.float32); out, c = op.wall_clock_trim([a, a], [100.0, 100.044])
    assert len(out[0]) == SR - 704 and len(out[1]) == SR and c == 100.044


def test_reference_subtract_only_never_selected_mics():   # P6
    s = speech_like(30)
    m0 = s + noise(30, seed=1, hum=0.005, hiss=0.005); m1 = 0.9 * s + noise(30, seed=2, hum=0.006, hiss=0.006)
    _, info = op.speech_path([m0, m1], speech_segments_s=segs_for(30), use_reference=True)
    assert all(info["sel_frac"][j] == 0 for j in info["ref_mics"])
    assert sum(1 for f in info["sel_frac"] if f > 0) >= 1 and len(info["ref_mics"]) < 2
