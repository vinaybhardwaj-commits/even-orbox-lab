"""Refuter tests (oref-labcap, vs 6ca21ae4) for L3: IMPACT must be judged while a regime baseline is still empty."""


# ---------------------------------------------------------------- (d) first night: IMPACT blind while the off baseline builds
def test_first_night_real_fall_missed_while_off_baseline_builds():
    """State has a day (vent-on) baseline. First night after deploy, ref floor -45 < vent_split -35 -> regime 'off',
    whose baseline is empty -> update_mic returns BEFORE _impact_track for 30 cycles: a real roof-mic fall (click,
    floor -45 -> -10, reference unchanged) is not alerted. Base cf9c7bd judged IMPACT against the one baseline."""
    from . import test_night as tn
    T0 = tn.T0
    st, a = tn.run(lambda t: -26, lambda t: -26, 31)
    assert st["base"] is not None
    k = 33
    imp = T0 + 60 * k - 40
    roof = lambda t: -10 if t >= imp else -45  # base cf9c7bd alerts this (k=33); HEAD does not
    st, a = tn.run(roof, lambda t: -45, 8, impacts=[imp], st=st, k0=31)
    assert st["regime"] == "off"
    assert any(kind == "mic_fall" for _, kind in a), f"real fall on night 1 not alerted: {a}"


def test_control_real_fall_after_off_baseline_built():
    from . import test_night as tn
    T0 = tn.T0
    st, _ = tn.run(lambda t: -26, lambda t: -26, 31)
    st, _ = tn.run(lambda t: -45, lambda t: -45, 32, st=st, k0=31)
    assert st["off"]["base"] is not None
    k = 66
    imp = T0 + 60 * k - 40
    st, a = tn.run(lambda t: -20 if t >= imp else -45, lambda t: -45, 8, impacts=[imp], st=st, k0=63)
    assert any(kind == "mic_fall" for _, kind in a), a
