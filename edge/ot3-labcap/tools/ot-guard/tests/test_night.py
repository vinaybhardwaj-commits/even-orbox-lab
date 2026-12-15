"""Night false 'possible roof-mic fall' fixes: pre-impact floor, reference-mic agreement, ventilation-on/off baselines."""
import numpy as np

from ot_guard import audio

T0 = 1_800_000_000.0 - 1_800_000_000.0 % 60  # a minute boundary
RATE = audio.RATE
_r = np.random.RandomState(11)
_N = _r.normal(0, 1, 60 * RATE) * 0.4
_T = np.arange(60 * RATE) / RATE
_BASE = _N + 3.0 * np.sin(2 * np.pi * 120 * _T)
_BASE /= np.sqrt(np.mean(_BASE ** 2))
_W = _N / np.sqrt(np.mean(_N ** 2))


def tail(level_fn, end, impact_at=None):
    """60 s of int16 ending at `end`; level_fn(t) -> dBFS rms at absolute time t; optional full-scale click at impact_at."""
    secs = np.array([level_fn(float(end - 60 + i)) for i in range(60)])
    gain = 10 ** (np.repeat(secs, RATE) / 20)
    hum = np.repeat(secs > -35, RATE)  # ventilation hum (low band) only when loud; quiet seconds are broadband
    x = np.clip(np.where(hum, _BASE, _W) * gain, -1, 1)
    if impact_at is not None:
        i = int((impact_at - (end - 60)) * RATE)
        x[i:i + 100] = 0.98
    return (x * 32767).astype(np.int16)


def ref_obs(ref_fn, now):
    """Latest closed 60 s labcap segment (ends on a minute boundary at least 5 s ago); constant level per second."""
    end = (int(now - 5) // 60) * 60
    x = tail(ref_fn, float(end))
    return {"ref_floor": audio.floor_of(x), "ref_start_ts": float(end - 60), "ref_end_ts": float(end)}


def run(roof_fn, ref_fn, cycles, impacts=(), st=None, k0=0, cfg=None):
    st = st or audio.new_mic_state()
    alerts = []
    for k in range(k0, k0 + cycles):
        now = T0 + 60 * k
        imp = next((t for t in impacts if now - 60 <= t < now), None)
        m = audio.analyze(tail(roof_fn, now, imp), now)
        obs = {"present": True, "size": 1000 * (k + 1), "metrics": m}
        obs.update(ref_obs(ref_fn, now) if ref_fn else {"ref_floor": None})
        alerts += [(k, kind) for kind, _ in audio.update_mic(st, obs, now, cfg)]
    return st, alerts


def test_impact_judged_against_floor_before_not_baseline():
    # day baseline -26; at night (no reference mic) the floor was already -45; a clatter leaves it at -43.
    day = lambda t: -26
    st, a = run(day, None, 30)
    assert st["base"]["floor_db"] > -28
    k = 32
    imp = T0 + 60 * k - 40

    def night(t):
        return -43 if t >= imp else -45
    st, a = run(night, None, 3, impacts=[imp], st=st, k0=30)
    assert not any(kind == "mic_fall" for _, kind in a), a  # old code: -43 vs -26 = 17 dB => false fall
    assert st["pending_impact"] is None


def test_real_fall_still_alerts_against_pre_floor():
    st, _ = run(lambda t: -26, None, 30)
    imp = T0 + 60 * 31 - 40
    st, a = run(lambda t: -45 if t >= imp else -26, None, 3, impacts=[imp], st=st, k0=30)
    assert [kind for _, kind in a] == ["mic_fall"]


def test_impact_not_a_fall_when_reference_shows_same_change():
    st, _ = run(lambda t: -26, lambda t: -26, 30)
    imp = T0 + 60 * 31 - 40
    both = lambda t: -45 if t >= imp else -26  # room-wide: the reference drops by the same amount
    st2, a = run(both, both, 6, impacts=[imp], st=st, k0=30, cfg={"vent_split_db": -99})
    assert not any(kind == "mic_fall" for _, kind in a), a
    # control: the reference stays put => a roof-mic fall
    st3, _ = run(lambda t: -26, lambda t: -26, 30)
    st3, a = run(lambda t: -45 if t >= imp else -26, lambda t: -26, 6, impacts=[imp], st=st3, k0=30)
    assert [kind for _, kind in a] == ["mic_fall"]


def test_impact_waits_for_the_reference_after_the_impact():
    st, _ = run(lambda t: -26, lambda t: -26, 30)
    imp = T0 + 60 * 31 - 40
    fall = lambda t: -45 if t >= imp else -26
    ref_late = lambda t: -26
    _, a = run(fall, ref_late, 2, impacts=[imp], st=st, k0=30)  # reference has no segment after the impact yet
    assert a == [] and st["pending_impact"] is not None


def test_level_shift_requires_reference_not_to_show_same_change():
    cfg = {"vent_split_db": -99}  # single regime: isolate the reference rule
    st, _ = run(lambda t: -22, lambda t: -30, 30, cfg=cfg)
    _, a = run(lambda t: -42, lambda t: -31, 14, st=st, k0=30, cfg=cfg)  # ref -1 vs roof -20
    assert [kind for _, kind in a] == ["mic_changed"]
    st, _ = run(lambda t: -22, lambda t: -30, 30, cfg=cfg)
    _, a = run(lambda t: -42, lambda t: -48, 14, st=st, k0=30, cfg=cfg)  # ref -18 vs roof -20: within 3 dB => room-wide
    assert a == []


def test_two_baselines_picked_by_reference_floor():
    st, _ = run(lambda t: -26, lambda t: -26, 30)
    assert abs(st["base"]["floor_db"] + 26) < 2 and st["off"]["base"] is None
    st, _ = run(lambda t: -45, lambda t: -45, 34, st=st, k0=30)
    assert st["regime"] == "off" and abs(st["off"]["base"]["floor_db"] + 45) < 2
    assert abs(st["base"]["floor_db"] + 26) < 2  # day baseline untouched by the night samples


def test_night_clatter_after_1803_ventilation_step_no_false_alerts():
    # day: 30 cycles at -26; 18:03 ventilation off => both mics -45; night baseline builds; then clatter
    step = T0 + 60 * 30
    lvl = lambda t: -26 if t < step else -45
    clatter = T0 + 60 * 75 + 20  # a loud clatter at night; room-wide, lasts 90 s at -30, reference hears it too
    room = lambda t: -30 if clatter <= t < clatter + 90 else lvl(t)
    allalerts = []
    st, a = run(room, room, 30)
    allalerts += a
    st, a = run(room, room, 60, st=st, k0=30, impacts=[clatter])
    allalerts += a
    assert allalerts == [], allalerts
    assert st["regime"] == "off" and st["off"]["base"] is not None
    # control: a real roof-mic fall at night (roof drops, reference steady) is still caught
    fall = T0 + 60 * 95 + 20
    roof = lambda t: -62 if t >= fall else room(t)
    _, a = run(roof, room, 10, st=st, k0=90, impacts=[fall])
    assert any(kind == "mic_fall" for _, kind in a)
