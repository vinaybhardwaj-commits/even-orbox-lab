from ot_guard import state


def run(seq, cfg=None, t0=1_000_000.0, step=60.0):
    st = state.new_cam_state()
    alerts = []
    for i, item in enumerate(seq):
        s, m = item if isinstance(item, tuple) else (item, {})
        alerts += [(i, k) for k, _ in state.update_camera(st, s, m, t0 + i * step, cfg)]
    return st, alerts


def kinds(alerts):
    return [k for _, k in alerts]


def test_moved_needs_three_in_a_row_one_alert():
    _, a = run(["OK"] * 3 + ["MOVED"] * 3 + ["MOVED"] * 5)
    assert kinds(a) == ["moved"] and a[0][0] == 5


def test_two_moved_then_ok_no_alert():
    _, a = run(["MOVED", "MOVED", "OK", "MOVED", "MOVED", "OK"])
    assert a == []


def test_lost_15_alert_14_not():
    assert kinds(run(["LOST"] * 14)[1]) == []
    assert kinds(run(["LOST"] * 15)[1]) == ["lost"]


def test_partial_occlusion_never_alarms():
    assert run(["PARTIAL"] * 100)[1] == []


def test_dark_is_neutral():
    assert kinds(run(["LOST"] * 10 + ["DARK"] * 50)[1]) == []
    assert kinds(run(["LOST"] * 10 + ["DARK"] * 20 + ["LOST"] * 5)[1]) == ["lost"]


def test_drift_median_of_30():
    seq = [("DRIFT", {"shift_px": 8.0})] * 29
    assert run(seq)[1] == []
    assert kinds(run(seq + [("DRIFT", {"shift_px": 8.0})])[1]) == ["drift"]
    ok = [("OK", {"shift_px": 2.0})] * 60
    assert run(ok)[1] == []


def test_disconnected_after_two_and_busy_after_ten():
    assert kinds(run(["MISSING"])[1]) == [] and kinds(run(["MISSING"] * 2)[1]) == ["disconnected"]
    assert kinds(run(["BUSY"] * 9)[1]) == [] and kinds(run(["BUSY"] * 10 + ["BUSY"] * 20)[1]) == ["unavailable"]


def test_busy_resets_on_success():
    assert run(["BUSY"] * 9 + ["OK"] + ["BUSY"] * 9)[1] == []


def test_recovery_once_after_three_ok():
    _, a = run(["MOVED"] * 3 + ["OK"] * 2)
    assert kinds(a) == ["moved"]
    _, a = run(["MOVED"] * 3 + ["OK"] * 10)
    assert kinds(a) == ["moved", "recovered"]


def test_hourly_cap_then_reminder():
    _, a = run(["MOVED"] * 130)  # 130 min at 60 s
    assert kinds(a) == ["moved", "moved", "moved"]
    assert [i for i, _ in a] == [2, 62, 122]


def test_new_episode_after_recovery_alerts_again():
    _, a = run(["MOVED"] * 3 + ["OK"] * 3 + ["MOVED"] * 3)
    assert kinds(a) == ["moved", "recovered", "moved"]


def test_drift_does_not_realert_after_recovery():
    seq = [("DRIFT", {"shift_px": 8.0})] * 30 + [("OK", {"shift_px": 1.0})] * 40
    assert kinds(run(seq)[1]) == ["drift", "recovered"]


# ---------------------------------------------------------------- fix2 rulings
def test_d3_moved_lost_alternation_alerts():
    _, a = run(["MOVED", "LOST"] * 10)
    assert kinds(a) == ["moved"] and a[0][0] == 4


def test_d3_ok_resets_window_and_partial_does_not():
    assert run(["MOVED", "MOVED", "OK", "MOVED", "MOVED", "OK"])[1] == []
    assert kinds(run(["MOVED", "PARTIAL", "MOVED", "PARTIAL", "LOST", "MOVED"])[1]) == ["moved"]
    assert run(["MOVED", "LOST", "LOST", "LOST", "LOST", "LOST", "LOST", "MOVED", "LOST", "LOST", "MOVED"])[1] == []


def test_d3_lost_still_needs_15_consecutive():
    assert kinds(run(["LOST"] * 7 + ["PARTIAL"] + ["LOST"] * 14)[1]) == []
    assert kinds(run(["LOST"] * 15)[1]) == ["lost"]


def run2(seq, others, cfg=None):
    st, out = state.new_cam_state(), []
    for i, s in enumerate(seq):
        out += [k for k, _ in state.update_camera(st, s, {"luma": 5.0}, 1e6 + i * 60, cfg, others)]
    return out


def test_d2_covered_lens_while_others_lit_alerts_after_5():
    assert run2(["OK"] * 3 + ["DARK"] * 4, True) == []
    assert run2(["OK"] * 3 + ["DARK"] * 5, True) == ["dark"]
    assert run2(["OK"] * 3 + ["DARK"] * 30, True) == ["dark"]  # hourly cap


def test_d2_all_cameras_dark_is_room_lights_no_alert():
    assert run2(["OK"] * 3 + ["DARK"] * 600, False) == []


def test_d2_needs_previous_lit_ok_view():
    # fix3 (E3): no lit OK view before it -> not the fast 5-sample path, but still "view lost/dark" after 15
    assert run2(["DARK"] * 14, True) == []
    assert run2(["DARK"] * 30, True) == ["dark_lost"]
    assert run2(["LOST"] * 3 + ["DARK"] * 14, True) == []
    assert run2(["LOST"] * 3 + ["DARK"] * 15, True) == ["dark_lost"]


def test_d2_single_camera_alerts_only_after_12h():
    assert run2(["OK"] + ["DARK"] * 719, None) == []
    assert run2(["OK"] + ["DARK"] * 720, None) == ["dark_long"]


def test_d2_dark_does_not_reset_moved_window():
    assert run2(["MOVED", "MOVED", "DARK", "DARK", "MOVED"], True) == ["moved"]


def test_d2_dark_alert_recovers():
    out = run2(["OK"] + ["DARK"] * 5 + ["OK"] * 3, True)
    assert out == ["dark", "recovered"]


def test_d5_error_alert_after_10():
    assert run2(["ERROR"] * 9, None) == []
    assert run2(["ERROR"] * 10 + ["ERROR"] * 5, None) == ["error"]
    assert run2(["ERROR"] * 9 + ["OK"] + ["ERROR"] * 9, None) == []


# ---------------------------------------------------------------- fix3 rulings
def run3(seq, others, luma):
    st, out = state.new_cam_state(), []
    for i, s in enumerate(seq):
        out += [k for k, _ in state.update_camera(st, s, {"luma": luma if s == "DARK" else 120.0}, 1e6 + i * 60,
                                                  None, others)]
    return out


def test_e2_fast_path_only_below_absolute_dark_luma():
    assert run3(["OK"] * 3 + ["DARK"] * 5, True, 18.0) == ["dark"]
    for n, want in ((5, []), (14, []), (15, ["dark_lost"]), (40, ["dark_lost"])):
        assert run3(["OK"] * 3 + ["DARK"] * n, True, 30.0) == want, n


def test_e3_blocked_then_dark_alerts_after_15_with_others_lit():
    assert run3(["LOST"] * 3 + ["DARK"] * 14, True, 18.0) == []
    assert run3(["LOST"] * 3 + ["DARK"] * 15, True, 18.0) == ["dark_lost"]
    assert run3(["LOST"] * 3 + ["DARK"] * 100, False, 18.0) == []  # all dark = room lights


def test_e4_nobaseline_alert_after_10_then_resets():
    assert run2(["NOBASELINE"] * 9, None) == []
    assert run2(["NOBASELINE"] * 10 + ["NOBASELINE"] * 20, None) == ["nobaseline"]
    assert run2(["NOBASELINE"] * 9 + ["OK"] + ["NOBASELINE"] * 9, None) == []


def test_e6_dark_long_once_per_streak():
    assert run3(["OK"] + ["DARK"] * (36 * 60), None, 10.0) == ["dark_long"]
    assert run3(["OK"] + ["DARK"] * 720 + ["OK"] * 3 + ["DARK"] * 720, None, 10.0) == ["dark_long", "recovered", "dark_long"]
