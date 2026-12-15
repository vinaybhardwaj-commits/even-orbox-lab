import json, os
from conftest import DAY, EPOCH0, FIX, alarm_msg, msg_ev, numerics_msg, write_raw, jl
import vitals_core as vc, vitals_parse as vp

def row(t, key, phase, filler, parent="", host="pi", code="1", start_at_connect=False, boot=0):
    return {"t_recv": float(t), "t_recv_ist": "x", "host": host, "event_name": key, "alarm_key": key, "event_code": code, "phase": phase, "filler": filler, "parent_filler": parent,
            "ctrl_id": filler, "priority": "PN", "atype": "SA", "start_at_connect": start_at_connect}

# ---- F1: the parent reference is parsed from OBR-29 and matched against OBR-3
def test_f1_obr_filler_and_parent_are_parsed_from_the_real_end_message():
    t = [r for r in vc.read_records(os.path.join(FIX, "raw/pi", DAY, "raw-13.log"), "pi") if r["kind"] == "MSG" and "ORU^R40" in r["text"]]
    end = vc.parse_message(next(r for r in t if "|end|" in r["text"] or "\nOBX|3|ST|68481^MDC_ATTR_EVENT_PHASE^MDC|1.3.1.202834.3|end" in r["text"])["text"])
    assert end["obr"][0]["filler"] == "5" and end["obr"][0]["parent_filler"] == "2"
    assert vc.parse_message(t[0]["text"])["obr"][0]["parent_filler"] == ""           # a start has no parent

def test_f1_pairing_uses_the_parent_reference_not_just_the_code(parsed):
    out, _ = parsed; pairs = jl(f"{out}/{DAY}/alarm_pairs.jsonl")
    st = next(p for p in pairs if p["event_name"] == "MDC_EVT_STAT_OFF")
    assert "2" in st["fillers"] and st["closed_reason"] == "end"

# ---- F2
def test_f2_end_with_parent_closes_only_the_named_start():
    rows = [row(10, "A", "start", "1"), row(20, "B", "start", "2"), row(30, "B", "end", "3", parent="2"), row(40, "A", "end", "4", parent="1")]
    p = vp.pair_alarms(rows)
    a, b = [x for x in p if x.get("alarm_key") == "A"], [x for x in p if x.get("alarm_key") == "B"]
    assert a[0]["duration_s"] == 30 and b[0]["duration_s"] == 10 and not any(x.get("orphan_end") for x in p)
    # since fix2 (N1) an end whose parent names a start of ANOTHER alarm_key is an orphan and closes nothing
    p = vp.pair_alarms([row(10, "A", "start", "1"), row(30, "B", "end", "3", parent="1")], data_end=100)
    assert any(x.get("orphan_end") for x in p) and next(x for x in p if x.get("t_start"))["open"] is True

def test_f2_parent_naming_nothing_is_an_orphan_and_closes_nothing():
    p = vp.pair_alarms([row(10, "A", "start", "1"), row(20, "A", "end", "7", parent="99")], data_end=100)
    assert any(x.get("orphan_end") for x in p) and next(x for x in p if x.get("t_start"))["open"] is True

def test_f2_protocol_independent_key_and_cross_host_pairing():
    rows = [row(10, "MDC_EVT_LEAD_OFF", "start", "1", host="pi", code="196680"), row(50, "MDC_EVT_LEAD_OFF", "end", "9", host="orbox3", code="196880")]    # 1.0 start on pi, 1.2 end on orbox3, no parent
    p = vp.pair_alarms(rows)
    assert len(p) == 1 and p[0]["open"] is False and p[0]["event_codes"] == ["196680", "196880"] and p[0]["hosts"] == ["pi", "orbox3"] and p[0]["duration_s"] == 40

def test_f2_same_filler_after_reconnect_matches_the_most_recent_open_start():
    rows = [row(10, "A", "start", "1"), row(20, "B", "start", "2"), row(30, "A", "end", "5", parent="1"), row(40, "C", "start", "1"), row(50, "C", "end", "6", parent="1")]
    p = {x["alarm_key"]: x for x in vp.pair_alarms(rows)}
    assert p["A"]["duration_s"] == 20 and p["C"]["duration_s"] == 10 and p["B"]["open"]

def test_f2_open_start_closed_at_next_gap_and_never_into_next_boot():
    rows = [row(10, "A", "start", "1"), row(5000, "A", "start", "1")]
    closers = [(100.0, 4000.0, True)]
    boot = lambda t: 0 if t < 4000 else 1
    p = vp.pair_alarms(rows, boot, closers, data_end=6000)
    assert len(p) == 2                                           # the second boot's start is a new episode, not a "repeat" of the first
    assert p[0]["closed_reason"] == "monitor_off" and p[0]["t_closed"] == 100.0 and p[0]["observed_s"] == 90.0 and p[0]["open"] is True
    assert p[1]["closed_reason"] == "end_of_data" and p[1]["open_at_end_of_data"] is True
    p = vp.pair_alarms(rows[:1], boot, [(100.0, 400.0, False)], data_end=6000); assert p[0]["closed_reason"] == "link_lost"

def test_f2_alarm_open_at_end_of_day_is_not_carried_into_the_next_day(tmp_path):
    raw = str(tmp_path / "raw"); t = EPOCH0 + 23 * 3600 + 3500
    write_raw(raw, "pi", DAY, [(t, "CONNECT", "192.168.50.2", ""), msg_ev(t + 10, alarm_msg(1, "MDC_EVT_LEAD_OFF", 196680, "start", 1, t=t + 10)), msg_ev(t + 20, numerics_msg(2, t + 20, 97, 80))])
    d = vp.run(DAY, raw_root=raw, out_root=str(tmp_path / "o"), hosts=("pi",)); p = jl(f"{tmp_path}/o/{DAY}/alarm_pairs.jsonl")
    assert p[0]["open_at_end_of_data"] and p[0]["closed_reason"] == "end_of_data" and d["alarm_open_at_end_of_data"] == 1

# ---- F3
def test_f3_start_at_connect_is_a_reannouncement_not_an_onset(tmp_path):
    raw = str(tmp_path / "raw"); t = EPOCH0 + 13 * 3600 + 100
    ev = [(t, "CONNECT", "192.168.50.2 conn=1-1", ""), msg_ev(t + 1, alarm_msg(1, "MDC_EVT_LEAD_OFF", 196680, "start", 1, t=t + 1), "1-1"),          # 1 s after CONNECT
          msg_ev(t + 5, numerics_msg(2, t + 5, 97, 80), "1-1")]
    ev += [msg_ev(t + 60, alarm_msg(2, "MDC_EVT_STAT_OFF", 202834, "start", 2, t=t + 60), "1-1")]                                                        # 60 s later: a real onset
    write_raw(raw, "pi", DAY, ev)
    d = vp.run(DAY, raw_root=raw, out_root=str(tmp_path / "o"), hosts=("pi",)); rows = jl(f"{tmp_path}/o/{DAY}/alarms.jsonl"); pairs = {p["event_name"]: p for p in jl(f"{tmp_path}/o/{DAY}/alarm_pairs.jsonl")}
    assert [r["start_at_connect"] for r in rows] == [True, False]
    assert pairs["MDC_EVT_LEAD_OFF"]["kind"] == "reannouncement" and pairs["MDC_EVT_STAT_OFF"]["kind"] == "onset" and d["alarm_onsets"] == 1 and d["alarm_reannouncements"] == 1
    res = open(f"{tmp_path}/o/{DAY}/RESULT.md").read()
    on, re_ = res.index("Onsets"), res.index("Re-announcements")
    assert "STAT_OFF" in res[on:re_] and "LEAD_OFF" not in res[on:re_] and "LEAD_OFF" in res[re_:]                                                   # listed separately

def test_f3_end_of_an_alarm_whose_onset_was_a_reannouncement_is_a_lower_bound():
    rows = [row(10, "A", "start", "1", start_at_connect=True), row(50, "A", "end", "2", parent="1")]
    p = vp.pair_alarms(rows)[0]; assert p["kind"] == "reannouncement" and p["duration_is_lower_bound"] is True

def test_f3_fixture_alarms_without_a_nearby_connect_are_onsets(parsed):
    out, d = parsed
    pairs = jl(f"{out}/{DAY}/alarm_pairs.jsonl")
    assert all(p["start_at_connect"] is False for p in pairs) and d["alarm_onsets"] == len(pairs)    # the fixture's CONNECT lines are not within 3 s of its alarms

# ---- fix2 N1: filler ids restart per connection; pair on (connection, filler) AND the same alarm_key
def crow(t, key, phase, filler, conn, parent=""):
    r = row(t, key, phase, filler, parent); r["conn"] = conn; return r

def test_n1_reconnect_reusing_filler_ids_closes_the_right_alarm():
    rows = [crow(10, "X", "start", "1", "c1"), crow(11, "Y", "start", "2", "c1"),
            crow(20, "Y", "start", "1", "c2"), crow(21, "X", "start", "2", "c2"),            # reconnect re-announces with the ids swapped
            crow(30, "X", "end", "7", "c2", parent="2")]                                      # X ends: parent 2 on c2 is X, which a bare filler match would give to Y
    p = {x["alarm_key"]: x for x in vp.pair_alarms(rows, data_end=100)}
    assert p["X"]["open"] is False and p["X"]["duration_s"] == 20 and p["Y"]["open"] is True

def test_n1_parent_needs_the_same_alarm_key_and_prefers_the_same_connection():
    p = vp.pair_alarms([crow(10, "X", "start", "1", "c1"), crow(20, "Z", "end", "5", "c1", parent="1")], data_end=100)       # same connection and filler, different alarm
    assert any(x.get("orphan_end") for x in p) and next(x for x in p if x.get("t_start"))["open"] is True
    p = vp.pair_alarms([crow(10, "X", "start", "1", "c1"), crow(11, "X", "start", "1", "c2"), crow(15, "X", "end", "5", "c2", parent="1")], data_end=100)
    assert len([x for x in p if x.get("t_start")]) == 1                                                                      # same alarm re-announced on c2: one pair
    rows = [crow(10, "X", "start", "1", "c1"), crow(12, "W", "start", "1", "c2"), crow(15, "W", "end", "5", "c2", parent="1")]
    p = {x["alarm_key"]: x for x in vp.pair_alarms(rows, data_end=100)}; assert p["W"]["duration_s"] == 3 and p["X"]["open"] is True        # W's end never touches X (same filler number)

def test_n1_real_reconnect_end_still_names_the_original_filler():
    rows = [crow(10, "S", "start", "2", "s4"), crow(100, "S", "start", "4", "s5"), crow(103, "S", "end", "5", "s5", parent="2")]       # 10 Nov 13:52:54 / 13:55:15 / 13:55:18
    p = vp.pair_alarms(rows); assert len(p) == 1 and p[0]["open"] is False and p[0]["duration_s"] == 93 and not p[0].get("orphan_end")
