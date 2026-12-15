import numpy as np

from ot_guard import audio

RNG = np.random.RandomState(3)


def tone_noise(db, seconds, hum=True, seed=0):
    """int16 samples with ~db dBFS rms. hum=True adds a low (120 Hz) component like ceiling airflow."""
    r = np.random.RandomState(seed)
    n = int(seconds * audio.RATE)
    t = np.arange(n) / audio.RATE
    x = r.normal(0, 1, n) * 0.4
    if hum:
        x += 3.0 * np.sin(2 * np.pi * 120 * t)
    x *= 10 ** (db / 20) / np.sqrt(np.mean(x * x))
    return (np.clip(x, -1, 1) * 32767).astype(np.int16)


def metrics(db, hum, seed=0, **kw):
    m = audio.analyze(tone_noise(db, 60, hum, seed), 1000.0)
    m.update(kw)
    return m


def feed(obs_list, st=None, step=60.0):
    st = st or audio.new_mic_state()
    out = []
    for i, o in enumerate(obs_list):
        out += [(i, k) for k, _ in audio.update_mic(st, o, 1e6 + i * step)]
    return st, out


def ob(m, size, ref=-30.0, present=True):
    return {"present": present, "size": size, "metrics": m, "ref_floor": ref}


def steady(n, start=0, m=None, ref=-30.0):
    m = m or metrics(-22, True)
    return [ob(m, 1000 * (start + i + 1), ref) for i in range(n)]


def test_analyze_levels_and_band():
    m = audio.analyze(tone_noise(-22, 60, True), 0)
    assert -24 < m["floor_db"] < -20 and m["ratio_db"] > 10 and m["impact_ts"] is None
    m2 = audio.analyze(tone_noise(-40, 60, False), 0)
    assert -42 < m2["floor_db"] < -38 and m2["ratio_db"] < 0


def test_level_shift_after_ten_with_steady_reference():
    low = metrics(-40, False)
    seq = steady(30) + [ob(low, 1000 * (31 + i), ref=-30.0) for i in range(12)]
    _, a = feed(seq)
    assert [k for _, k in a] == ["mic_changed"] and a[0][0] == 30 + 9


def test_level_shift_not_alerted_before_ten():
    low = metrics(-40, False)
    _, a = feed(steady(30) + [ob(low, 1000 * (31 + i)) for i in range(9)])
    assert a == []


def test_reference_also_shifting_no_alert():
    low = metrics(-40, False)
    _, a = feed(steady(30) + [ob(low, 1000 * (31 + i), ref=-45.0) for i in range(20)])
    assert a == []


def test_reference_unavailable_still_alerts():
    low = metrics(-40, False)
    seq = steady(30, ref=None) + [ob(low, 1000 * (31 + i), ref=None) for i in range(10)]
    assert [k for _, k in feed(seq)[1]] == ["mic_changed"]


def test_no_level_alarm_while_baselining():
    low = metrics(-40, False)
    assert feed([ob(low, 1000 * (i + 1)) for i in range(25)])[1] == []


def test_impact_plus_shift_immediate():
    x = tone_noise(-22, 25, True)
    y = tone_noise(-42, 35, False, seed=5)
    y[0:200] = 32000  # impact, then 35 s of quiet (>= 30 s judged in the same tail)
    m = audio.analyze(np.concatenate([x, y]), 1000.0)
    assert m["peak_db"] >= -1 and m["impact_ts"] is not None
    _, a = feed(steady(30) + [ob(m, 31000)])
    assert [k for _, k in a] == ["mic_fall"] and a[0][0] == 30


def test_impact_with_no_level_change_no_alert():
    x = tone_noise(-22, 60, True)
    x[20 * audio.RATE:20 * audio.RATE + 100] = 32000
    m = audio.analyze(x, 1000.0)
    assert m["impact_ts"] is not None
    assert feed(steady(30) + [ob(m, 31000)])[1] == []


def test_impact_late_in_tail_checks_next_sample():
    x = tone_noise(-22, 60, True)
    x[-int(0.5 * audio.RATE):-int(0.5 * audio.RATE) + 100] = 32000  # too few windows after it
    m = audio.analyze(x, 1e6 + 30 * 60)
    assert m["impact_ts"] is not None
    low = audio.analyze(tone_noise(-42, 60, False, 4), 1e6 + 31 * 60)
    _, a = feed(steady(30) + [ob(m, 31000), ob(low, 32000)])
    assert [k for _, k in a] == ["mic_fall"]


def test_tape_stale_three_samples():
    m = metrics(-22, True)
    seq = steady(5) + [ob(m, 5000)] * 3
    _, a = feed(seq)
    assert [k for _, k in a] == ["mic_stopped"] and a[0][0] == 7
    assert feed(steady(5) + [ob(m, 5000)] * 2)[1] == []


def test_mic_disconnected_two_samples_and_recovery():
    m = metrics(-22, True)
    seq = steady(31) + [ob(None, None, present=False)] * 2 + steady(6, start=40)
    _, a = feed(seq)
    assert [k for _, k in a] == ["mic_disconnected", "recovered"]


def test_usb_presence(tmp_path):
    (tmp_path / "3-7:1.0" / "sound").mkdir(parents=True)
    (tmp_path / "3-4:1.0").mkdir()
    assert audio.usb_audio_present("3-7", str(tmp_path)) and not audio.usb_audio_present("3-4", str(tmp_path))
    assert not audio.usb_audio_present("3-5", str(tmp_path))


def test_read_tail_reads_only_last_60s(tmp_path):
    p = tmp_path / "tape.pcm"
    a = tone_noise(-22, 90, True)
    p.write_bytes(a.tobytes())
    tail = audio.read_tail(str(p), 60, sudo=False)
    assert len(tail) == 60 * audio.RATE and (tail == a[-len(tail):]).all()
    assert audio.read_tail(str(tmp_path / "none"), 60, sudo=False) is None


def test_record_ref_busy_returns_none():
    class R:
        returncode, stdout = 1, b""
    assert audio.record_ref("Device_1", runner=lambda *a, **k: R()) is None
    good = tone_noise(-30, 5, False).tobytes()

    class G:
        returncode, stdout = 0, good
    f = audio.floor_of(audio.record_ref("Device_1", runner=lambda *a, **k: G()))
    assert -33 < f < -27


def test_fix2_d4_short_tail_after_impact_waits_then_judges_30s():
    """Clatter at 57 s then 3 s of loud talk: no verdict yet. Next cycle decides over >= 30 s after the impact."""
    x = tone_noise(-22, 60, True)
    i0 = 57 * audio.RATE
    x[i0:i0 + 400] = 32767
    x[i0 + 400:] = tone_noise(-14, 3, False, 1)[: len(x) - i0 - 400]
    m1 = audio.analyze(x, 1e6 + 30 * 60)
    t1, t2 = 1e6 + 30 * 60, 1e6 + 31 * 60
    st, _ = feed(steady(30))
    assert audio.update_mic(st, ob(m1, 31000), t1) == []
    assert isinstance(st["pending_impact"], dict) and len(st["pending_impact"]["post"]) < 120
    again = audio.analyze(tone_noise(-22, 60, True, 9), t2)  # mic still on the ceiling
    assert audio.update_mic(st, ob(again, 32000), t2) == [] and st["pending_impact"] is None
    st, _ = feed(steady(30))  # a real fall: the next cycle is much quieter
    audio.update_mic(st, ob(m1, 31000), t1)
    low = audio.analyze(tone_noise(-42, 60, False, 4), t2)
    assert [k for k, _ in audio.update_mic(st, ob(low, 32000), t2)] == ["mic_fall"]


# ---------------------------------------------------------------- labcap ref source

def _labcap_dir(tmp_path, age_s, with_flac=True):
    import os
    import time
    day = tmp_path / "2026-11-07"
    day.mkdir(parents=True)
    side = day / "20261107T010000Z.json"
    side.write_text("{}")
    if with_flac:
        (day / "20261107T010000Z.flac").write_bytes(b"fLaC")
    t = time.time() - age_s
    os.utime(side, (t, t))
    return str(tmp_path)


class _D:
    def __init__(self, data):
        self.returncode, self.stdout = 0, data


def _pcm():
    import numpy as np
    return (np.random.default_rng(1).normal(0, 300, 16000 * 12)).astype("<i2").tobytes()


def test_labcap_ref_reads_newest_closed_segment(tmp_path):
    import time
    root = _labcap_dir(tmp_path, 30)
    r = audio.read_labcap_ref("labcap:" + root, time.time(), runner=lambda *a, **k: _D(_pcm()))
    assert r is not None and audio.floor_of(r) is not None


def test_labcap_ref_stale_or_unclosed_is_none(tmp_path):
    import time
    root = _labcap_dir(tmp_path, 400)
    assert audio.read_labcap_ref("labcap:" + root, time.time(), runner=lambda *a, **k: _D(_pcm())) is None
    assert audio.read_labcap_ref("labcap:/nonexistent", time.time()) is None
    assert audio.read_labcap_ref("Device_1", time.time()) is None


def test_labcap_ref_without_flac_is_none(tmp_path):
    import time
    root = _labcap_dir(tmp_path, 10, with_flac=False)
    assert audio.read_labcap_ref("labcap:" + root, time.time(), runner=lambda *a, **k: _D(_pcm())) is None


def test_micio_labcap_then_fallback(tmp_path, monkeypatch):
    from ot_guard import main as m
    root = _labcap_dir(tmp_path, 20)
    monkeypatch.setattr(audio, "decode_flac", lambda p, runner=None: __import__("numpy").frombuffer(_pcm(), dtype="<i2"))
    live = []
    monkeypatch.setattr(audio, "record_ref", lambda c, s=5, runner=None: live.append(c))
    mic = {"port": None, "tape": "/nonexistent", "sudo": False, "ref_card": "Device_1", "ref_source": "labcap:" + root}
    out = m.MicIO(mic).observe(0)
    assert out["ref_floor"] is not None and live == []  # labcap used, mic not opened
    mic["ref_source"] = "labcap:" + str(tmp_path / "empty")
    out = m.MicIO(mic).observe(0)
    assert out["ref_floor"] is None and live == []  # with ref_source set the card is never opened live (labcap owns it)
    mic.pop("ref_source")
    out = m.MicIO(mic).observe(0)
    assert live == ["Device_1"]  # no labcap configured: the live reference open remains


def test_decode_flac_real_binary_roundtrip(tmp_path):
    """Real flac (when present): encode 2 s raw, decode with audio.decode_flac -> same samples (flac 1.4 flag names)."""
    import shutil
    import subprocess
    if not shutil.which("flac"):
        import pytest
        pytest.skip("flac not installed")
    pcm = np.random.RandomState(2).randint(-3000, 3000, 32000).astype("<i2")
    out = str(tmp_path / "a.flac")
    subprocess.run(["flac", "-s", "-f", "--force-raw-format", "--endian=little", "--sign=signed", "--channels=1", "--bps=16",
                    "--sample-rate=16000", "-o", out, "-"], input=pcm.tobytes(), check=True, capture_output=True)
    got = audio.decode_flac(out)
    assert got is not None and (got == pcm).all()
