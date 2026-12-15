import math
import vitals_parse as vp, vitals_core as vc
from conftest import DAY, EPOCH0, msg_ev, numerics_msg, write_raw

OFF = -8.1          # monitor-minus-receipt used by the tests

def rep(t, spo2=None, pr=None, extra=None, tobs=None):
    """A numerics report at receipt time 1000+t. Values carry OBX-14 = receipt - 8.1 s (the real lag) unless `tobs` says otherwise."""
    to = 1000.0 + t + OFF if tobs is None else tobs
    p = {}
    if spo2 is not None: p["MDC_PULS_OXIM_SAT_O2"] = (str(spo2), to)
    if pr is not None: p["MDC_PULS_OXIM_PULS_RATE"] = (str(pr), to)
    for k, v in (extra or {}).items(): p[k] = (v[0], v[1]) if isinstance(v, tuple) else (v, to)
    return {"t": 1000.0 + t, "host": "pi", "params": p}

def alarm(t, name, phase="start"): return {"t_recv": 1000.0 + t, "event_name": name, "phase": phase, "priority": "PN"}
def ivs(r, al=(), link=(), end=99999, off=OFF): return vp.patient_intervals(r, list(al), list(link), data_end=end, offset_fn=lambda t: off)

def good(n, start=0, step=10): return [rep(start + i * step, 97, 90) for i in range(n)]

def test_f4_four_readings_30s_apart_are_not_a_patient():
    r = [rep(i * 30, 97, 90) for i in range(4)]                         # 4 arrivals within 90 s but only 4 of 10 slots
    iv, sub = ivs(r); assert iv == [] and sub == 4

def test_f4_sparse_trickle_cannot_start_or_outlive_an_interval():
    # one reading every 130 s: never 4 of 6 slots, so never connected
    assert ivs([rep(130 * i, 97, 90) for i in range(30)])[0] == []
    # connected, then one reading every 130 s (> 12 empty slots between): the interval ends at the last dense report
    r = good(6) + [rep(50 + 130 * (i + 1), 97, 90) for i in range(10)]
    iv, _ = ivs(r); assert len(iv) == 1 and iv[0]["t_end"] == 1050.0 and iv[0]["end_reason"] == "no_valid_120s"
    # KNOWN LIMIT of the ruled rule (ends after 12 empty slots): a trickle every 115 s (11 empty slots) keeps an already-connected interval open
    r = good(6) + [rep(50 + 115 * (i + 1), 97, 90) for i in range(10)]
    assert len(ivs(r)[0]) == 1 and ivs(r)[0][0]["t_end"] > 2000

def test_connects_after_4_of_last_6_slots_and_start_is_first_valid_slot():
    r = [rep(0, 97, 90), rep(10), rep(20, 97, 90), rep(30), rep(40, 97, 90), rep(50, 96, 91)]      # empty slots: reports present but no value
    iv, _ = ivs(r)
    assert len(iv) == 1 and iv[0]["t_start"] == 1000.0 and iv[0]["t_end"] == 1050.0 and iv[0]["n_valid_slots"] == 4

def test_missing_slots_are_invalid_not_skipped():
    r = good(3) + good(3, start=60)               # 3 valid, 3 missing slots, 3 valid: never 4 of any 6 consecutive slots
    assert ivs(r)[0] == []
    r = good(4) + good(4, start=60)               # 4 consecutive valid -> connected
    assert len(ivs(r)[0]) == 1

def test_ends_after_12_empty_slots_not_11():
    r = good(6) + good(6, start=50 + 120)         # last valid at 50; next valid at 170 = 11 empty slots between -> same interval
    iv, _ = ivs(r); assert len(iv) == 1 and iv[0]["t_end"] == 1220.0
    r = good(6) + good(6, start=50 + 130)         # 12 empty slots -> two intervals
    iv, _ = ivs(r); assert len(iv) == 2 and iv[0]["t_end"] == 1050.0 and iv[1]["t_start"] == 1180.0

def test_f5_sentinels_and_implausible_values_do_not_count():
    for kw in (dict(spo2=32767, pr=80), dict(spo2=97, pr=8388607), dict(spo2=1, pr=80), dict(spo2=49, pr=80), dict(spo2=101, pr=80), dict(spo2=None, pr=19), dict(spo2=None, pr=301)):
        r = [rep(i * 10, **kw) for i in range(8)]
        got = ivs(r)[0]
        # SpO2 97 with a sentinel PR still counts (spo2 is the anchor); every other row is invalid or has no anchor
        assert (len(got) == 1) == (kw.get("spo2") == 97 and kw.get("pr") == 8388607), kw
    assert not vc.numeric_valid({"name": "MDC_PULS_OXIM_PULS_RATE", "val": "8388607"}) and not vc.numeric_valid({"name": "MDC_PULS_OXIM_SAT_O2", "val": "1"})   # one shared function

def test_f5_pr_alone_is_not_enough_but_etco2_and_nibp_and_ecghr_anchor():
    assert ivs([rep(i * 10, None, 80) for i in range(8)])[0] == []
    assert ivs([rep(i * 10, None, 80, {"MDC_RESP_RATE": "14"}) for i in range(8)])[0] == []
    assert len(ivs([rep(i * 10, None, None, {"MDC_AWAY_CO2_ET": "35"}) for i in range(8)])[0]) == 1
    assert ivs([rep(i * 10, None, None, {"MDC_AWAY_CO2_ET": "1"}) for i in range(8)])[0] == []                    # room air with a CO2 module
    assert len(ivs([rep(i * 10, None, None, {"MDC_ECG_CARD_BEAT_RATE": "70"}) for i in range(8)])[0]) == 1
    assert len(ivs([rep(i * 10, None, None, {"MDC_PRESS_CUFF_SYS": "120"}) for i in range(8)])[0]) == 1
    assert ivs([rep(i * 10, None, None, {"MDC_PRESS_CUFF_SYS": "20"}) for i in range(8)])[0] == []

def test_f5_stale_values_never_count():
    # NIBP resent every 10 s with its original OBX-14 (an hour old) must not hold or create an interval
    r = [rep(i * 10, None, None, {"MDC_PRESS_CUFF_SYS": ("120", 1000.0 - 3600)}) for i in range(400)]
    assert ivs(r)[0] == []
    # a real interval followed by 1 h of stale NIBP ends at the last fresh slot
    r = good(6) + [rep(60 + i * 10, None, None, {"MDC_PRESS_CUFF_SYS": ("120", 1000.0)}) for i in range(360)]
    iv, _ = ivs(r); assert len(iv) == 1 and iv[0]["t_end"] == 1050.0
    # freshness is judged with the per-boot offset: tobs = recv - 8.1 is fresh with the right offset, stale (-100 s) is not
    assert len(ivs([rep(i * 10, 97, 90, tobs=1000.0 + i * 10 - 100) for i in range(8)], off=0.0)[0]) == 0
    assert len(ivs([rep(i * 10, 97, 90, tobs=1000.0 + i * 10 - 100) for i in range(8)], off=-100.0)[0]) == 1

def test_slot_grid_survives_jitter_around_a_boundary():
    # reports 10 s apart whose receipt jitter straddles a multiple of 10 s: a fixed grid would leave empty slots
    r = [{"t": 1009.99 + 10 * i + (0.03 if i % 2 else 0), "host": "pi", "params": {"MDC_PULS_OXIM_SAT_O2": ("97", 1009.99 + 10 * i + OFF)}} for i in range(12)]
    iv, _ = ivs(r); assert len(iv) == 1 and iv[0]["n_valid_slots"] == 12

def test_end_reason_link_and_end_of_data_and_edge_alarms():
    r = good(6)
    al = [alarm(-20, "MDC_EVT_STAT_OFF"), alarm(80, "MDC_EVT_LEAD_OFF", "end"), alarm(400, "MDC_EVT_OTHER")]
    iv, _ = ivs(r, al, [1100.0])
    i = iv[0]; assert i["end_reason"] == "link_or_monitor_off" and i["standby_or_sensor_off_at_start"] and i["standby_or_sensor_off_at_end"]
    assert [a["name"] for a in i["edge_alarms_start"]] == ["MDC_EVT_STAT_OFF"]
    assert ivs(r, end=1100)[0][0]["end_reason"] == "end_of_data"
    assert not ivs(r, [alarm(400, "MDC_EVT_LEAD_OFF")])[0][0]["standby_or_sensor_off_at_end"]

def test_other_patient_params_and_live_list():
    r = [rep(i * 10, 97, 80, {"MDC_RESP_RATE": "14"}) for i in range(6)]
    iv, _ = ivs(r); assert set(iv[0]["params_live"]) == {"MDC_PULS_OXIM_SAT_O2", "MDC_PULS_OXIM_PULS_RATE", "MDC_RESP_RATE"}

def test_real_fixture_gives_intervals(parsed):
    from conftest import jl, DAY
    out, d = parsed; iv = jl(f"{out}/{DAY}/patient.jsonl")
    assert len(iv) == 1 and iv[0]["t_start_ist"].endswith("13:55:24") and iv[0]["params_live"]    # orbox3 fixture: 3 reports, a 20 s restart gap, then 3 more: never 4 of 6 slots
    assert d["valid_slots_outside_intervals"] >= 3

# ---- fix2 N5: a value without OBX-14 is never fresh (no fallback to OBR-7 / MSH-7)
def test_n5_value_without_obx14_is_not_fresh_and_makes_no_interval(tmp_path):
    raw = str(tmp_path / "raw"); t = EPOCH0 + 13 * 3600
    ev = [(t, "CONNECT", "192.168.50.2 conn=1-1", "")]
    for i in range(1, 40):
        m = numerics_msg(i, t + 10 * i, 97, 80)
        m = "\n".join(l if not l.startswith("OBX|") else l.rsplit("|", 1)[0] + "|" for l in m.split("\n"))          # blank OBX-14, OBR-7 and MSH-7 stay
        ev.append(msg_ev(t + 10 * i, m, "1-1"))
    write_raw(raw, "pi", DAY, ev)
    d = vp.run(DAY, raw_root=raw, out_root=str(tmp_path / "o"), hosts=("pi",))
    assert d["patient_intervals"] == 0
