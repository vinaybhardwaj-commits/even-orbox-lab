"""Tests for ot3_health parsers. Fixtures are SYNTHETIC (see fixtures/README.md)."""
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "common"))
import ot3_health as h  # noqa: E402

FX = pathlib.Path(__file__).parent / "fixtures"


def fx(name):
    return (FX / name).read_text()


def test_tracking_ok():
    t = h.parse_chrony_tracking(fx("synthetic_tracking_ok.csv"))
    assert t["stratum"] == 3 and t["ref_name"] == "192.168.1.1"
    assert abs(t["offset_ms"] - 0.012345) < 1e-9
    assert t["leap_status"] == "Normal"


def test_tracking_garbage_and_empty():
    assert h.parse_chrony_tracking("") is None
    assert h.parse_chrony_tracking("506 Cannot talk to daemon") is None


def test_tracking_unsync_has_stratum0():
    t = h.parse_chrony_tracking(fx("synthetic_tracking_unsync.csv"))
    assert t["stratum"] == 0 and t["leap_status"] == "Not synchronised"


def test_sources_selected():
    s = h.parse_chrony_sources(fx("synthetic_sources.csv"))
    assert len(s) == 3
    assert h.selected_source(s) == "10.77.0.1"
    assert h.selected_source(s[1:]) is None


def test_bt_show():
    d = h.parse_bt_kv(fx("synthetic_bt_show.txt"))
    assert d["Powered"] is True and d["Discoverable"] is False and d["Pairable"] is False
    assert d["_available"] is True and d["Name"] == "orbox3"


def test_bt_info():
    d = h.parse_bt_kv(fx("synthetic_bt_info_connected.txt"))
    assert d["Paired"] and d["Trusted"] and d["Connected"]
    m = h.parse_bt_kv(fx("synthetic_bt_info_missing.txt"))
    assert m["_available"] is False and "Paired" not in m
    assert h.parse_bt_kv("")["_available"] is False


def test_ping():
    assert h.parse_ping(fx("synthetic_ping_ok.txt")) == 18.4
    assert h.parse_ping(fx("synthetic_ping_loss.txt")) is None
    assert h.parse_ping("64 bytes from x: time=3.5 ms") == 3.5


def test_state_reconnects():
    s = h.update_state({}, False, 100)
    assert s["link_down_since"] == 100 and s["reconnect_count"] == 0
    s = h.update_state(s, False, 160)
    assert s["link_down_since"] == 100
    s = h.update_state(s, True, 220)
    assert s["link_down_since"] is None and s["reconnect_count"] == 1
    s = h.update_state(s, True, 280)
    assert s["reconnect_count"] == 1


def test_alarm():
    ok = h.parse_chrony_tracking(fx("synthetic_tracking_ok.csv"))
    big = h.parse_chrony_tracking(fx("synthetic_tracking_big_offset.csv"))
    assert not h.compute_alarm(True, None, 1000, ok)["active"]
    assert h.compute_alarm(False, 0, 700, ok)["reasons"] == ["link_down_gt_10min"]
    assert not h.compute_alarm(False, 0, 500, ok)["active"]
    assert h.compute_alarm(True, None, 0, big)["reasons"] == ["offset_gt_50ms"]
    assert "chrony_unavailable" in h.compute_alarm(True, None, 0, None)["reasons"]


def test_snapshot_end_to_end():
    outs = {
        "ping": fx("synthetic_ping_ok.txt"),
        "tracking": fx("synthetic_tracking_ok.csv"),
        "sources": fx("synthetic_sources.csv"),
        "show": fx("synthetic_bt_show.txt"),
        "info": fx("synthetic_bt_info_connected.txt"),
    }

    def runner(cmd, timeout=8):
        if cmd[0] == "ping":
            return outs["ping"]
        if cmd[:3] == ["chronyc", "-c", "tracking"]:
            return outs["tracking"]
        if cmd[:3] == ["chronyc", "-c", "sources"]:
            return outs["sources"]
        if cmd[:2] == ["bluetoothctl", "show"]:
            return outs["show"]
        return outs["info"]

    snap, st = h.snapshot("pi", "10.77.0.1", "11:22:33:44:55:66", {}, now=1000, runner=runner)
    assert snap["link_up"] and snap["ping_rtt_ms"] == 18.4
    assert snap["chrony"]["selected_source"] == "10.77.0.1"
    assert snap["bt_peer"]["connected"] is True
    assert snap["alarm"]["active"] is False
    assert st["reconnect_count"] == 0


def test_stand_in_info(tmp_path):
    import ot3_health as h
    assert h.stand_in_info(str(tmp_path / "none")) is None
    p = tmp_path / "STAND-IN"
    p.write_text("stand_in=Asus-Ubuntu\ndate=2026-01-01T00:00:00Z\nuser=root\n")
    assert h.stand_in_info(str(p)).startswith("stand_in=Asus-Ubuntu; date=")
