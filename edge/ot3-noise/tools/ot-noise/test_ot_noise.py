"""Synthetic-signal tests for ot_noise. Run: ~/venvs/ot-drain/bin/python -m pytest tools/ot-noise -q"""
import json, os, sys, tempfile
import numpy as np
import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ot_noise as on
import ot_noise_summary as sm

SR = 16000
T0 = 1_790_000_000.0
rng = np.random.default_rng(7)


def noise(dur, level_db=-55.0):
    """room floor: low-passed-ish noise (1/f like) at level_db RMS."""
    n = int(dur * SR)
    w = rng.standard_normal(n).astype(np.float32)
    S = np.fft.rfft(w)
    f = np.maximum(np.fft.rfftfreq(n, 1 / SR), 20)
    S /= np.sqrt(f / 200.0)
    x = np.fft.irfft(S, n).astype(np.float32)
    return x / np.sqrt(np.mean(x ** 2)) * 10 ** (level_db / 20)


def put(x, y, t):
    i = int(t * SR)
    x[i:i + len(y)] += y[:len(x) - i]
    return x


def bandnoise(dur, lo, hi, level_db):
    n = int(dur * SR)
    S = np.fft.rfft(rng.standard_normal(n))
    f = np.fft.rfftfreq(n, 1 / SR)
    S[(f < lo) | (f > hi)] = 0
    y = np.fft.irfft(S, n).astype(np.float32)
    return y / np.sqrt(np.mean(y ** 2)) * 10 ** (level_db / 20)


def beep(f0, dur=0.1, amp=0.05):
    t = np.arange(int(dur * SR)) / SR
    y = sum(amp / k * np.sin(2 * np.pi * f0 * k * t) for k in (1, 2, 3))
    return (y * np.hanning(len(t)) ** 0.3).astype(np.float32)


def voice(dur, f0=120.0, amp=0.05, syl=4.0):
    """speech-like: glottal pulse harmonics shaped by 3 formants, 4 Hz syllable amplitude modulation."""
    t = np.arange(int(dur * SR)) / SR
    f0t = f0 * (1 + 0.05 * np.sin(2 * np.pi * 0.7 * t))
    ph = 2 * np.pi * np.cumsum(f0t) / SR
    y = np.zeros_like(t)
    for k in range(1, 40):
        fk = k * f0
        g = sum(np.exp(-0.5 * ((fk - c) / bw) ** 2) for c, bw in ((700, 150), (1200, 200), (2500, 300)))
        y += g / k ** 0.5 * np.sin(k * ph)
    y *= 0.5 * (1 + np.sin(2 * np.pi * syl * t)) ** 0.7
    return (y / np.abs(y).max() * amp).astype(np.float32)


def classes(events, cls):
    return [e for e in events if e["class"] == cls]


def overlaps(e, a, b):
    s = e["start_utc"], e["end_utc"]
    ep = lambda z: sm._ep(z) - T0
    return ep(s[1]) > a and ep(s[0]) < b


def analyze(x, vad="heuristic"):
    return on.analyze_signal(x.astype(np.float32), T0, "t", vad)


def test_mains_hum_detected_and_absent_in_clean():
    x = noise(60)
    t = np.arange(len(x)) / SR
    hum = sum(0.003 / h * np.sin(2 * np.pi * 50 * h * t) for h in range(1, 6)).astype(np.float32)
    ev, _ = analyze(x + hum)
    h = classes(ev, "mains_hum")
    assert h and sum(1 for e in h if "harmonics" in e) and h[0]["confidence"] >= 0.5
    ev0, _ = analyze(noise(60))
    assert not classes(ev0, "mains_hum")


def test_hum_not_triggered_by_voice():
    x = noise(40) + voice(40, f0=100.0)
    ev, _ = analyze(x)
    assert not classes(ev, "mains_hum")


def test_ventilation_step_found_with_size_and_time():
    x = np.concatenate([noise(120, -26), noise(120, -45)])
    ev, _ = analyze(x)
    st = classes(ev, "ventilation_onoff")
    assert len(st) == 1
    t = sm._ep(st[0]["start_utc"]) - T0
    assert abs(t - 120) < 12 and st[0]["delta_db"] < -15
    vent = classes(ev, "floor")
    assert len(vent) == 2 and vent[0]["level_dbfs"] > vent[1]["level_dbfs"] + 10
    assert not [e for e in analyze(noise(240, -40))[0] if e["class"] in ("ventilation_onoff", "floor_step")]


def test_vent_step_late_in_piece_like_ot3():
    """OT3 6 Nov 18:03:53: -26 -> -45 dBFS, 234 s into a 300 s piece."""
    x = np.concatenate([noise(234, -26), noise(66, -45)])
    st = classes(analyze(x)[0], "ventilation_onoff")
    assert len(st) == 1 and abs(sm._ep(st[0]["start_utc"]) - T0 - 234) < 6 and -24 < st[0]["delta_db"] < -15


def test_pulsed_noise_is_not_a_monitor():
    """3 pitches of 8 Hz pulsed tone = 24 tones/s: not a monitor."""
    x = noise(40, -55)
    for k in range(int(38 * 8)):
        for f0 in (770.0, 810.0, 820.0):
            x = put(x, beep(f0, dur=0.06, amp=0.03), 1 + k * 0.125 + (f0 - 770) / 1e4)
    assert len(classes(analyze(x)[0], "monitor_beep")) < 20


def test_suction_hiss_burst():
    x = noise(90, -55)
    x = put(x, bandnoise(12, 2000, 7500, -38), 40)
    ev, _ = analyze(x)
    s = classes(ev, "suction")
    assert len(s) == 1 and overlaps(s[0], 40, 52)
    assert not classes(analyze(noise(90, -55))[0], "suction")


def test_impacts_and_clatter():
    x = noise(60, -55)
    for tt in (10.0,):                              # one click
        x = put(x, (bandnoise(0.02, 800, 7800, -15) * np.hanning(320)).astype(np.float32), tt)
    for tt in (30.0, 30.5, 31.0, 31.6):             # instrument clatter
        x = put(x, (bandnoise(0.02, 800, 7800, -15) * np.hanning(320)).astype(np.float32), tt)
    ev, _ = analyze(x)
    imp, cl = classes(ev, "impact"), classes(ev, "clatter")
    assert len(imp) == 1 and overlaps(imp[0], 9.9, 10.2)
    assert len(cl) == 1 and cl[0]["n_impacts"] >= 3 and overlaps(cl[0], 30, 32)


def test_thump_is_low_and_not_an_impact():
    x = noise(40, -55)
    t = np.arange(int(0.2 * SR)) / SR
    x = put(x, (0.2 * np.sin(2 * np.pi * 60 * t) * np.exp(-t * 20)).astype(np.float32), 15)
    ev, _ = analyze(x)
    th = classes(ev, "thump")
    assert len(th) == 1 and overlaps(th[0], 14.9, 15.4)
    assert not classes(ev, "impact")


def test_esu_buzz_with_harmonics():
    x = noise(60, -55)
    n = int(3 * SR)
    t = np.arange(n) / SR
    buzz = sum(0.02 * np.sin(2 * np.pi * 150 * k * t) for k in range(10, 50)).astype(np.float32)   # 1.5-7.5 kHz comb, 150 Hz spacing
    buzz *= (np.sign(np.sin(2 * np.pi * 150 * t)) > -2)
    x = put(x, buzz, 20)
    ev, _ = analyze(x)
    e = classes(ev, "esu")
    assert len(e) == 1 and overlaps(e[0], 20, 23)
    # steady random hiss of the same level is suction territory, not ESU
    y = put(noise(60, -55), bandnoise(3, 1500, 7500, -25), 20)
    assert not classes(analyze(y)[0], "esu")


def test_monitor_beeps_pitch_and_rate():
    x = noise(40, -55)
    for k in range(20):
        x = put(x, beep(655.0), 2 + k * 1.0)
    ev, _ = analyze(x)
    b = classes(ev, "monitor_beep")
    assert len(b) >= 17
    assert abs(np.median([e["f0_hz"] for e in b]) - 655) < 6
    gaps = np.diff([sm._ep(e["start_utc"]) for e in b])
    assert abs(np.median(gaps) - 1.0) < 0.1
    # random single clicks are not a beep chain
    y = noise(40, -55)
    for tt in (5, 13, 29):
        y = put(y, beep(655.0), tt)
    assert not classes(analyze(y)[0], "monitor_beep")


def test_alarm_pattern():
    """a burst of 4 tones, repeated 6 s later: one alarm per burst (N2)."""
    x = noise(40, -55)
    for b0 in (3.0, 9.0):
        for k in range(4):
            x = put(x, beep(880.0, dur=0.5, amp=0.06), b0 + k * 1.0)
    al = classes(analyze(x)[0], "monitor_alarm")
    assert len(al) == 2 and all(sm._ep(e["end_utc"]) - sm._ep(e["start_utc"]) < 5 for e in al)
    y = noise(40, -55)
    for k in range(4):                       # a lone burst never repeats: not an alarm pattern
        y = put(y, beep(880.0, dur=0.5, amp=0.06), 3 + k * 1.0)
    assert not classes(analyze(y)[0], "monitor_alarm")


def test_N1_flickering_whine_is_not_a_beep_or_alarm():
    """560 Hz tone at -60 dBFS-ish that only dips 6 dB between irregular pulses (duty 0.6): steady_tone, never beep/alarm."""
    x = noise(60, -58)
    t = np.arange(len(x)) / SR
    r = np.random.default_rng(3)
    env = np.ones(len(x), np.float32)
    pos = 0.5
    while pos < 58:
        on = float(r.uniform(0.08, 0.3)); off = float(r.uniform(0.05, 0.25))
        env[int((pos + on) * SR):int((pos + on + off) * SR)] = 0.5
        pos += on + off
    x = x + (0.01 * env * np.sin(2 * np.pi * 560 * t)).astype(np.float32)
    ev, _ = analyze(x)
    assert not classes(ev, "monitor_beep") and not classes(ev, "monitor_alarm")
    assert classes(ev, "steady_tone")


def test_N2_alarm_never_runs_long():
    x = noise(70, -55)
    for k in range(60):
        x = put(x, beep(880.0, dur=0.5, amp=0.06), 3 + k * 1.0)
    al = classes(analyze(x)[0], "monitor_alarm")
    assert len(al) >= 4
    assert max(sm._ep(e["end_utc"]) - sm._ep(e["start_utc"]) for e in al) < 12 and all(e["n_tones"] <= 10 for e in al)


def test_N3_square_beep_train_is_not_esu_clatter_music():
    x = noise(50, -55)
    t = np.arange(int(0.1 * SR)) / SR
    sq = sum(0.02 / k * np.sin(2 * np.pi * 655 * k * t) for k in range(1, 12, 2)).astype(np.float32)   # square-ish, harmonics to 7.2 kHz
    sq = (sq * 3).astype(np.float32)
    for k in range(40):
        x = put(x, sq, 3 + k * 1.0)
    ev, _ = analyze(x)
    assert len(classes(ev, "monitor_beep")) >= 30
    for c in ("esu", "clatter", "impact", "music"):
        assert not classes(ev, c), c


def test_N4_tone_step_is_steady_tone_not_a_step():
    x = noise(120, -55)
    t = np.arange(len(x)) / SR
    x[int(20 * SR):int(100 * SR)] += (0.05 * np.sin(2 * np.pi * 375 * t[int(20 * SR):int(100 * SR)])).astype(np.float32)
    ev, _ = analyze(x)
    assert not [e for e in ev if e["class"] in ("floor_step", "ventilation_onoff")]
    assert classes(ev, "steady_tone")


def test_N5_floor_is_not_called_ventilation():
    ev, _ = analyze(noise(60, -50))
    assert classes(ev, "floor") and not classes(ev, "ventilation")
    # a broadband step is the only thing that earns the ventilation label; a narrowband change of floor is not
    ev2, _ = analyze(np.concatenate([noise(120, -26), noise(120, -45)]))
    assert classes(ev2, "ventilation_onoff")


class _StubGate:
    """Silero stand-in: probability 0.4 over 10-20 s (speech only at the low threshold)."""
    @staticmethod
    def verified_model_path():
        return "x"

    @staticmethod
    def speech_probs(x, mp):
        p = np.zeros(len(x) // 512, np.float32)
        p[int(10 * SR / 512):int(20 * SR / 512)] = 0.4
        return p

    @staticmethod
    def segments_from_probs(probs, n, th):
        idx = np.flatnonzero(probs >= th)
        return [(int(idx[0] * 512), int((idx[-1] + 1) * 512))] if len(idx) else []


def test_N6_speech_at_two_thresholds(monkeypatch):
    monkeypatch.setattr(on, "_SG", _StubGate)
    ev, meta = on.analyze_signal(noise(40, -55), T0, "t", "silero")
    assert not classes(ev, "speech") and classes(ev, "speech_low")
    assert meta["speech_s"] == 0 and meta["speech_s_03"] > 9


def test_steady_tone_not_hum_multiple():
    x = noise(30, -55)
    t = np.arange(int(12 * SR)) / SR
    x = put(x, (0.01 * np.sin(2 * np.pi * 1237.0 * t)).astype(np.float32), 5)
    ev, _ = analyze(x)
    assert classes(ev, "steady_tone")
    assert not classes(ev, "monitor_beep")


def test_speech_heuristic_and_overlap_flag():
    x = noise(40, -55)
    x = put(x, voice(10), 10)
    ev, m = analyze(x)
    sp = classes(ev, "speech")
    assert sp and any(overlaps(e, 10, 20) for e in sp)
    assert m["speech_source"] == "heuristic"
    assert not classes(analyze(noise(40, -55))[0], "speech")


def test_music_changing_chords():
    x = noise(30, -55)
    t = np.arange(int(2 * SR)) / SR
    for j, root in enumerate((220, 262, 294, 330, 262)):
        ch = sum(0.01 * np.sin(2 * np.pi * root * m * t) for m in (1, 2, 3, 4, 5, 6)).astype(np.float32)
        x = put(x, ch, 5 + 2 * j)
    ev, _ = analyze(x)
    mu = classes(ev, "music")
    assert mu and mu[0]["confidence"] <= 0.5
    # a steady machine tone set must not be music
    y = noise(30, -55)
    t2 = np.arange(int(12 * SR)) / SR
    y = put(y, sum(0.01 * np.sin(2 * np.pi * 220 * m * t2) for m in (1, 2, 3, 4, 5, 6)).astype(np.float32), 5)
    assert not classes(analyze(y)[0], "music")


def test_precision_recall_on_mixture():
    """a 3 min room: voice, beeps at 1 Hz, 2 clatters, 1 thump, 1 suction, ventilation step. Every planted event is found; every
    detected noise event overlaps a planted one (precision), ignoring the floor classes."""
    x = noise(180, -50)
    x[int(100 * SR):] = noise(80, -62)[:len(x) - int(100 * SR)]
    truth = []
    x = put(x, voice(8), 20); truth.append(("speech", 20, 28))
    for k in range(40):
        x = put(x, beep(655.0), 40 + k)
    truth.append(("monitor_beep", 40, 80))
    for tt in (50.4, 50.7, 51.35):
        x = put(x, (bandnoise(0.02, 800, 7800, -15) * np.hanning(320)).astype(np.float32), tt)
    truth.append(("clatter", 50.3, 51.5))
    tt_ = np.arange(int(0.2 * SR)) / SR
    x = put(x, (0.2 * np.sin(2 * np.pi * 60 * tt_) * np.exp(-tt_ * 20)).astype(np.float32), 90); truth.append(("thump", 90, 90.5))
    x = put(x, bandnoise(10, 2000, 7500, -42), 130); truth.append(("suction", 130, 140))
    ev, _ = analyze(x)
    for cls, a, b in truth:
        assert any(overlaps(e, a - 1, b + 1) for e in classes(ev, cls)), cls
    noise_classes = ("clatter", "impact", "thump", "suction", "esu", "mains_hum")
    fp = [e for e in ev if e["class"] in noise_classes and not any(overlaps(e, a - 2, b + 2) for c, a, b in truth)]
    assert not fp, [(e["class"], e["start_utc"]) for e in fp]
    st = classes(ev, "ventilation_onoff")
    assert len(st) == 1 and abs(sm._ep(st[0]["start_utc"]) - T0 - 100) < 12


def test_row_schema_and_bands():
    ev, _ = analyze(noise(30, -50))
    for e in ev:
        assert set(("start_utc", "end_utc", "source", "mic", "class", "confidence", "band_db", "level_dbfs")) <= set(e)
        assert len(e["band_db"]) == 8 and e["start_utc"] <= e["end_utc"]
    v = classes(ev, "floor")
    assert v and abs(v[0]["level_dbfs"] + 50) < 4


def test_unknown_clustering_is_deterministic():
    ev = [{"class": "unknown", "band_db": [-50 + i % 3, -60, -55, -50, -45, -60, -70, -80]} for i in range(5)] + \
         [{"class": "unknown", "band_db": [-80, -70, -60, -50, -45, -50, -55, -60]} for _ in range(5)]
    a = [e["cluster"] for e in on.cluster_unknown([dict(e) for e in ev], k=2)]
    b = [e["cluster"] for e in on.cluster_unknown([dict(e) for e in ev], k=2)]
    assert a == b and len(set(a[:5])) == 1 and len(set(a[5:])) == 1 and a[0] != a[9]


def test_stitch_step_across_pieces():
    m1 = {"t0": on.iso(T0), "dur_s": 300.0, "floor_head": -26.0, "floor_tail": -26.0, "floor_bands": [-40] * 8}
    m2 = {"t0": on.iso(T0 + 300), "dur_s": 300.0, "floor_head": -45.0, "floor_tail": -45.0, "floor_bands": [-50] * 8}
    st = on.stitch_steps([m2, m1], "t")
    assert len(st) == 1 and st[0]["delta_db"] == -19.0
    m2["t0"] = on.iso(T0 + 400)
    assert not on.stitch_steps([m1, m2], "t")


def test_snippets_kept_and_capped(tmp_path):
    """V ruling: data is kept. Clips are cut per event, FLAC, within the cap, rows still carry no transcript keys."""
    import soundfile as sf
    x = put(noise(40, -50), voice(6), 10)
    src = tmp_path / "src"; src.mkdir()
    path = src / "20261101T100000_i0_x.wav"
    sf.write(str(path), x, SR)
    pcs = on.list_pieces(str(src))
    on.run(pcs, "t", str(tmp_path / "o"), jobs=1, vad="heuristic", log=lambda s: None)
    fin, events, metas = on.finalize(str(tmp_path / "o"), "t")
    w, tot = on.export_snippets(events, pcs, str(tmp_path / "snip"), cap_gb=1.0, log=lambda s: None)
    assert w >= 2 and tot > 0
    fl = [f for r, _, fs in os.walk(tmp_path / "snip") for f in fs]
    assert fl and all(f.endswith(".flac") for f in fl)
    assert on.export_snippets(events, pcs, str(tmp_path / "snip"), cap_gb=1.0, log=lambda s: None)[0] == 0   # idempotent
    w2, tot2 = on.export_snippets(events, pcs, str(tmp_path / "snip2"), cap_gb=1e-9, log=lambda s: None)
    assert w2 <= 1
    for l in open(fin):
        assert not (set(json.loads(l)) & {"text", "transcript", "words", "speaker"})


def test_N7_per_day_mean_table():
    ev = [{"start_utc": on.iso(T0), "end_utc": on.iso(T0 + 1800), "source": "s", "mic": "t", "class": "floor", "confidence": .9,
           "band_db": [-50] * 8, "level_dbfs": -40.0, "keep": False}]
    md = sm.summarize(ev, [{"t0": on.iso(T0), "dur_s": 3600.0, "speech_source": "silero", "speech_s": 60.0, "speech_s_03": 120.0}], "t")
    assert "Mean minutes per hour" in md and "**1.0 to 2.0 min**" in md


def test_R1_busy_room_does_not_kill_real_beeps():
    """beeps at 655 Hz, 1 Hz, in a room with 6 other-pitch blips per second: the density cap is same-pitch only."""
    x = noise(40, -55)
    for k in range(30):
        x = put(x, beep(655.0), 3 + k * 1.0)
    r = np.random.default_rng(5)
    for tt in np.sort(r.uniform(2, 36, 200)):
        x = put(x, beep(float(r.choice([420.0, 910.0, 1240.0, 1800.0])) + float(r.uniform(-20, 20)), dur=0.06, amp=0.03), float(tt))
    b = [e for e in classes(analyze(x)[0], "monitor_beep") if abs(e["f0_hz"] - 655) < 10]
    assert len(b) >= 24


def test_R2_wobbling_steady_tone_is_not_music():
    """a 820-836 Hz tone whose pitch wanders +-8 Hz for 40 s: steady_tone (wobble), never music."""
    x = noise(60, -55)
    n = int(40 * SR)
    t = np.arange(n) / SR
    f = 828 + 8 * np.sin(2 * np.pi * 0.37 * t) + 3 * np.sin(2 * np.pi * 1.9 * t)
    y = (0.01 * np.sin(2 * np.pi * np.cumsum(f) / SR)).astype(np.float32)
    y = y + 0.005 * np.sin(2 * np.pi * np.cumsum(2 * f) / SR).astype(np.float32)
    ev, _ = analyze(put(x, y, 10))
    assert classes(ev, "steady_tone") and not classes(ev, "music")


def test_R2b_hopping_partials_machine_tone_is_steady_tone():
    """3 partials whose relative level swaps every ~1.3 s, so the loudest peak hops between 830/1250/1660 Hz: still one steady tone, no music."""
    x = noise(60, -55)
    n = int(40 * SR)
    t = np.arange(n) / SR
    y = np.zeros(n, np.float32)
    for k, f in enumerate((830.0, 1245.0, 1660.0)):
        amp = 0.008 * (1.0 + 0.8 * np.sin(2 * np.pi * 0.37 * t + k * 2.1))
        y += (amp * np.sin(2 * np.pi * f * t)).astype(np.float32)
    ev, _ = analyze(put(x, y, 10))
    assert classes(ev, "steady_tone") and not classes(ev, "music")


def test_beep_train_is_not_a_steady_line():
    x = noise(60, -55)
    for k in range(50):
        x = put(x, beep(655.0), 3 + k * 1.0)
    ev, _ = analyze(x)
    assert not classes(ev, "steady_tone") and len(classes(ev, "monitor_beep")) >= 40


def test_R4_low_alarm_tone_is_tracked():
    x = noise(40, -55)
    for b0 in (3.0, 10.0):
        for k in range(4):
            x = put(x, beep(260.0, dur=0.5, amp=0.06), b0 + k * 1.0)
    al = classes(analyze(x)[0], "monitor_alarm")
    assert len(al) == 2 and abs(np.median([e["f0_hz"] for e in al]) - 260) < 10


def _step(ts, db=-6.0, mic="t", cross=False, n=1):
    e = {"start_utc": on.iso(T0 + ts), "end_utc": on.iso(T0 + ts + .001), "source": "floor", "mic": mic, "class": "floor_step", "confidence": .5,
         "band_db": [-50] * 8, "level_dbfs": -50.0, "keep": False, "delta_db": db}
    if cross:
        e["across_pieces"] = True
    return e


def test_R6_flapping_coalesced_and_double_count_dropped():
    flaps = [_step(60 * k) for k in range(7)]
    out = on.coalesce_flaps(flaps + [_step(2000), _step(2030, cross=True)])
    assert len(classes(out, "floor_flap")) == 1 and classes(out, "floor_flap")[0]["n_steps"] == 7
    assert len(classes(out, "floor_step")) == 1           # the in-piece one; its cross-piece twin is dropped
    md = sm.summarize([], [{"t0": on.iso(T0), "dur_s": 300.0, "speech_source": "silero"},
                           {"t0": on.iso(T0 + 2 * 86400), "dur_s": 300.0, "speech_source": "silero"}], "t")
    assert "no audio" in md


def test_R7_test_windows_cut_and_labelled(tmp_path):
    ev = [_step(10), _step(500)]
    ev[0]["class"] = "monitor_beep"; ev[0]["start_utc"] = on.iso(T0 + 100); ev[0]["end_utc"] = on.iso(T0 + 100.1)
    ev[1]["class"] = "steady_tone"; ev[1]["start_utc"] = on.iso(T0 + 160); ev[1]["end_utc"] = on.iso(T0 + 200)
    ev.append(_step(900))
    out = on.apply_test_windows(ev, [(T0 + 50, T0 + 300)], "t")
    ts = classes(out, "test_signal")
    assert len(ts) == 1 and ts[0]["n_events_removed"] == 2 and not classes(out, "monitor_beep") and not classes(out, "steady_tone")
    assert len(classes(out, "floor_step")) == 1           # the one outside the window survives
    assert on.parse_window("2026-11-06T11:00:00/2026-11-06T11:35:00") == (1793962800.0, 1793964900.0)
    md = sm.summarize(out, [{"t0": on.iso(T0), "dur_s": 1000.0, "speech_source": "silero"}], "t")
    assert "test_signal" in md and "Known test windows" in md


def test_S1_steady_line_does_not_hide_clicks():
    """a 40 s machine line (835/1250 Hz) with 6 broadband clicks inside: the clicks are still impacts/clatter (steady_tone masked them before)."""
    x = noise(60, -55)
    t = np.arange(int(40 * SR)) / SR
    y = (0.01 * np.sin(2 * np.pi * 835 * t) + 0.007 * np.sin(2 * np.pi * 1250 * t)).astype(np.float32)
    x = put(x, y, 10)
    for tt in (15.0, 15.4, 15.9, 30.0):
        x = put(x, (bandnoise(0.02, 800, 7800, -12) * np.hanning(320)).astype(np.float32), tt)
    ev, _ = analyze(x)
    assert classes(ev, "steady_tone")
    assert classes(ev, "clatter") or len(classes(ev, "impact")) >= 2
    assert any(overlaps(e, 29.9, 30.2) for e in classes(ev, "impact") + classes(ev, "clatter"))


def test_S2_ladder_beeps_survive_a_nearby_line():
    """650 Hz pulse-ox beeps at 1 Hz beside a weak 645 Hz machine line (5 Hz apart): kept. (Beeps riding on a line louder than ~15 dB over the floor merge into its track: known limit.)"""
    x = noise(50, -55)
    t = np.arange(int(46 * SR)) / SR
    x = put(x, (0.0004 * np.sin(2 * np.pi * 645 * t)).astype(np.float32), 2)
    for k in range(40):
        x = put(x, beep(650.0), 3 + k * 1.0)
    b = classes(analyze(x)[0], "monitor_beep")
    assert len(b) >= 30


def test_S4_single_long_tone_alarm():
    """isolated 0.45 s tones at 300 Hz: single-tone alarms; a lone 0.45 s tone at 800 Hz (outside 200-450) is not one."""
    x = noise(40, -55)
    for tt in (5.0, 17.0, 29.0):
        x = put(x, beep(320.0, dur=0.45, amp=0.06), tt)
    al = classes(analyze(x)[0], "monitor_alarm")
    assert len(al) == 3 and all(e.get("single") for e in al) and abs(np.median([e["f0_hz"] for e in al]) - 320) < 15
    y = put(noise(40, -55), beep(800.0, dur=0.45, amp=0.06), 10)
    assert not classes(analyze(y)[0], "monitor_alarm")


def test_S5_speech_is_a_range_never_one_number():
    md = sm.summarize([], [{"t0": on.iso(T0), "dur_s": 3600.0, "speech_source": "silero", "speech_s": 120.0, "speech_s_03": 300.0}], "t")
    assert "**2.0 to 5.0 min**" in md


def test_summary_overlap_numbers():
    ev = [
        {"start_utc": on.iso(T0), "end_utc": on.iso(T0 + 10), "source": "s", "mic": "t", "class": "speech", "confidence": .9,
         "band_db": [-50] * 8, "level_dbfs": -30.0, "keep": True},
        {"start_utc": on.iso(T0 + 5), "end_utc": on.iso(T0 + 15), "source": "s", "mic": "t", "class": "suction", "confidence": .9,
         "band_db": [-50] * 8, "level_dbfs": -40.0, "keep": False},
        {"start_utc": on.iso(T0 + 12), "end_utc": on.iso(T0 + 12.1), "source": "s", "mic": "t", "class": "monitor_beep", "confidence": .9,
         "band_db": [-50] * 8, "level_dbfs": -40.0, "keep": True, "f0_hz": 655.0},
    ]
    md = sm.summarize(ev, [{"t0": on.iso(T0), "dur_s": 300.0, "speech_source": "heuristic"}], "t")
    row = [l for l in md.splitlines() if l.startswith("| suction")][0].split("|")
    assert float(row[6]) == pytest.approx(50, abs=2) and float(row[7]) == pytest.approx(100, abs=1)


# ---------------------------------------------------------------- cross-room (S3 / addendum)
import cross_room as cr


def test_cross_room_lag_found_from_shared_broadband_events():
    r = np.random.default_rng(11)
    base = noise(120, -55)
    for tt in np.sort(r.uniform(2, 100, 60)):
        base = put(base, (bandnoise(0.03, 1000, 6000, -15) * np.hanning(480)).astype(np.float32), float(tt))
    other = np.concatenate([np.zeros(int(7.3 * SR), np.float32), base])[:len(base) + 20 * SR] + noise(len(base) / SR + 7.3, -50)[:len(base) + int(7.3 * SR)].mean() * 0
    other = other + noise(len(other) / SR, -52)
    ea, eb = cr.envelope(base[:90 * SR]), cr.envelope(other)
    k, z = cr.xcorr_lag(ea, eb, 50 * 30)
    assert abs(k / 50.0 - 7.3) < 0.1 and z > 8
    # unrelated rooms: no lock
    k2, z2 = cr.xcorr_lag(cr.envelope(noise(90, -50)), cr.envelope(noise(120, -50)), 50 * 30)
    assert z2 < 6


def test_cross_room_shared_vs_own_lines_and_beep_dedupe():
    win = {"a": [(10.0 * i, [820.0, 1500.0], [-50.0, -60.0], [20.0, 12.0]) for i in range(30)],
           "b": [(10.0 * i, [822.0], [-58.0], [18.0]) for i in range(30)]}
    rep = cr.line_report(win, 0, 300, (("a", "b"),))
    sh = rep["pairs"]["a~b"]
    assert len(sh) == 1 and abs(sh[0]["hz"] - 820) <= 4 and sh[0]["level_a"] > sh[0]["level_b"]
    assert [r["hz"] for r in rep["own_lines"]["a"]] == [1500]
    assert rep["coverage"]["b"]["windows_with_own_line"] == 0 and rep["coverage"]["a"]["windows_with_own_line"] == 30
    ev = {"a": [{"class": "monitor_beep", "start_utc": on.iso(T0 + k), "f0_hz": 655.0, "level_dbfs": -40.0} for k in range(10)],
          "b": [{"class": "monitor_beep", "start_utc": on.iso(T0 + k + 5.0 + 0.1), "f0_hz": 650.0, "level_dbfs": -55.0} for k in range(10)]}
    cnt, rem, pairs = cr.dedupe_beeps(ev, {("a", "b"): lambda t: 5.0})
    assert rem == {"b": 10} and pairs["a~b"] == 10
    cnt2, rem2, _ = cr.dedupe_beeps(ev, {("a", "b"): lambda t: -20.0})        # wrong lag: no coincidences
    assert not rem2


def test_T3_weak_stream_line_shared_by_cotiming():
    """roof holds a line in only 10 % of windows (under the old 20 % gate) but exactly when pi-cond has it: shared. A line at a different time is not."""
    nwin = 100
    pi = [(10.0 * i, [248.0, 700.0], [-50.0, -50.0], [20.0, 20.0]) for i in range(nwin)]
    roof = [(10.0 * i, [248.0] if i % 10 == 0 else [], [-60.0] * (i % 10 == 0), [15.0] * (i % 10 == 0)) for i in range(nwin)]
    rep = cr.line_report({"pi": pi, "roof": roof}, 0, 1000, (("roof", "pi"),))
    rows = rep["pairs"]["roof~pi"]
    assert [r["hz"] for r in rows] == [248]
    roof_off = [(10.0 * i, [248.0] if i % 10 == 5 else [], [-60.0] * (i % 10 == 5), [15.0] * (i % 10 == 5)) for i in range(nwin)]
    pi_sparse = [(10.0 * i, [248.0] if i % 10 == 0 else [], [-50.0] * (i % 10 == 0), [20.0] * (i % 10 == 0)) for i in range(nwin)]
    assert not cr.line_report({"pi": pi_sparse, "roof": roof_off}, 0, 1000, (("roof", "pi"),))["pairs"]["roof~pi"]


def test_T4_pi_cond_beeps_on_another_streams_line_are_dropped_rest_flagged():
    win = {"ot3": [(10.0 * i, [1672.0], [-40.0], [25.0]) for i in range(60)], "pi-cond": []}
    ev = [{"class": "monitor_beep", "start_utc": on.iso(30 + 10 * k), "f0_hz": 1660.0, "level_dbfs": -40.0} for k in range(5)] + \
         [{"class": "monitor_beep", "start_utc": on.iso(30 + 10 * k + 1), "f0_hz": 655.0, "level_dbfs": -40.0} for k in range(3)] + \
         [{"class": "speech", "start_utc": on.iso(40), "f0_hz": 0, "level_dbfs": -40.0}]
    kept, dropped = cr.pi_cond_filter(ev, win, lo=0, hi=1e12)
    assert dropped == 5
    b = [e for e in kept if e["class"] == "monitor_beep"]
    assert len(b) == 3 and all(e["unvalidated"] and e["f0_hz"] == 655.0 for e in b)
    assert any(e["class"] == "speech" for e in kept)


def test_T1_status_block_and_T5_beep_caveat():
    measure = {"proxy": {"esu": {"ok": 3, "n": 40, "precision": 0.075}, "clatter": {"ok": 11, "n": 40, "precision": 0.275},
                         "impact": {"ok": 29, "n": 40, "precision": 0.725}}, "vitals": {"alarm_precision": 0.151, "alarm_recall": 0.268, "beep_precision": 0.775, "beep_recall": 0.525}}
    ev = [{"start_utc": on.iso(T0 + k), "end_utc": on.iso(T0 + k + .1), "source": "tone", "mic": "t", "class": "monitor_beep", "confidence": .8,
           "band_db": [-50] * 8, "level_dbfs": -40.0, "keep": True, "f0_hz": 1000.0} for k in range(10)]
    md = sm.summarize(ev, [{"t0": on.iso(T0), "dur_s": 600.0, "speech_source": "silero"}], "t", measure)
    assert "esu: not measured (precision < 0.8)" in md and "clatter: not measured (precision < 0.8)" in md
    assert "monitor_alarm" in md and "not measured (precision < 0.8)" in md and "impact: borderline (0.74-0.76)" in md
    assert "Caveat (S3)" in md and "unvalidated" in md
