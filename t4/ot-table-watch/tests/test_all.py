import json
import os
import sys
import tempfile
from datetime import datetime, timedelta

import cv2
import numpy as np
import pytest

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from ot_table_watch import gate as G, model as M, notify
from ot_table_watch.budget import Budget
from ot_table_watch.common import IST, frame_ts
from ot_table_watch.state import Machine
from ot_table_watch.watcher import Watcher


def jpg(v, noise=0, seed=0):
    img = np.full((360, 640), v, np.uint8)
    if noise:
        img = np.clip(img + np.random.RandomState(seed).randint(-noise, noise + 1, img.shape), 0, 255).astype(np.uint8)
    return cv2.imencode(".jpg", img)[1].tobytes()


def test_frame_ts():
    assert frame_ts("20261109T013000Z.jpg").isoformat() == "2026-11-09T01:30:00+00:00"
    assert frame_ts("index.jsonl") is None


def test_gate_diff_and_rules():
    a, b, c = G.thumb(jpg(100)), G.thumb(jpg(102)), G.thumb(jpg(160))
    assert G.diff(a, b) < G.CHANGE_THR < G.diff(a, c)
    g = G.Gate()
    assert g.should_ask(0, {"x": a}) == (True, "first")
    g.asked(0, {"x": a})
    assert g.should_ask(30, {"x": c})[0] is False        # changed but inside 60 s
    assert g.should_ask(61, {"x": c}) == (True, "changed")
    assert g.should_ask(120, {"x": b}) == (False, "quiet")  # unchanged
    assert g.should_ask(300, {"x": b}) == (True, "max_gap")


def test_state_machine():
    m = Machine()
    assert m.feed("patient_on_table") is None
    assert m.feed("cannot_tell") is None                  # changes nothing, does not reset
    t = m.feed("draped_surgery", tag="t2")
    assert t == ("UNKNOWN", "PATIENT_ON", None) or t[:2] == ("UNKNOWN", "PATIENT_ON")
    assert m.feed("patient_on_table") is None             # already on
    assert m.feed("empty", "e1") is None and m.feed("cleaning_or_setup") is None
    assert m.feed("patient_on_table") is None             # resets the empty run
    assert m.state == "PATIENT_ON"
    for _ in range(2):
        assert m.feed("empty", "s") is None
    assert m.feed("empty", "s") == ("PATIENT_ON", "TABLE_EMPTY", "s")
    assert m.feed("empty") is None


def test_state_run_start_tag():
    m = Machine()
    m.feed("empty", "a")
    m.feed("empty", "b")
    assert m.feed("cleaning_or_setup", "c") == ("UNKNOWN", "TABLE_EMPTY", "a")


GOOD = '{"table":"patient_on_table","people_in_room":4,"patient_lines_visible":"yes","confidence":0.9,"reason":"x"}'


def test_parse_ok_fence_and_prose():
    assert M.parse_look(GOOD)["table"] == "patient_on_table"
    assert M.parse_look("```json\n" + GOOD + "\n```")["people_in_room"] == 4
    assert M.parse_look("Sure! " + GOOD + " done")["confidence"] == 0.9


@pytest.mark.parametrize("bad", ["", "no json", "{not json}", "[1]", '{"table":"asleep"}', '{"people_in_room":2}', None, 5])
def test_parse_bad(bad):
    with pytest.raises(M.ParseError):
        M.parse_look(bad)


def test_parse_clamps_and_defaults():
    o = M.parse_look('{"table":"empty","people_in_room":"many","patient_lines_visible":"maybe","confidence":7,"reason":"' + "r" * 500 + '"}')
    assert o["people_in_room"] is None and o["patient_lines_visible"] == "cannot_tell" and o["confidence"] == 1.0 and len(o["reason"]) == 200
    assert M.parse_look('{"table":"empty","confidence":"NaN"}')["confidence"] == 0.0


def test_budget_cap_and_persist(tmp_path):
    day = {"d": datetime(2026, 11, 9, 8, tzinfo=IST)}
    p = str(tmp_path / "s.json")
    b = Budget(cap=0.05, path=p, now=lambda: day["d"])
    assert b.allow(0.01)
    b.add(0.045)
    assert not b.allow(0.01)
    assert Budget(cap=0.05, path=p, now=lambda: day["d"]).spent() == pytest.approx(0.045)   # survives restart
    day["d"] += timedelta(days=1)
    assert b.allow(0.01)                                  # new IST day


class Fake:
    model = "fake"

    def __init__(self, labels):
        self.labels, self.calls = list(labels), 0

    def look(self, frames):
        self.calls += 1
        l = self.labels.pop(0)
        if l == "BAD":
            raise M.ParseError("bad json")
        if l == "DOWN":
            raise RuntimeError("http 502")
        return M.parse_look(json.dumps({"table": l, "confidence": 0.8})), 1000, 100


def frames(v=100):
    return {"head-diag": ("a.jpg", jpg(v)), "side": ("b.jpg", jpg(v))}


def run(labels, tmp, step=300, shadow=True, cap=3.0, sent=None):
    t0 = datetime(2026, 11, 9, 7, tzinfo=IST)
    w = Watcher(Fake(labels), Budget(cap=cap, path=str(tmp / "sp.json"), now=lambda: t0), outdir=str(tmp), shadow=shadow,
                send=((lambda x: sent.append(x) or True) if sent is not None else lambda s: True))
    for i in range(len(labels)):
        w.tick(t0 + timedelta(seconds=i * step), frames())
    return w


def test_watcher_events_alerts_and_logs(tmp_path):
    sent = []
    w = run(["empty", "empty", "empty", "patient_on_table", "draped_surgery", "empty", "empty", "empty"], tmp_path, shadow=False, sent=sent)
    assert [(e["from"], e["to"]) for e in w.events] == [("UNKNOWN", "TABLE_EMPTY"), ("TABLE_EMPTY", "PATIENT_ON"), ("PATIENT_ON", "TABLE_EMPTY")]
    assert sent == ["OT3 patient on table since 07:15", "OT3 table empty since 07:25"]   # startup UNKNOWN->EMPTY is not announced
    assert len(open(tmp_path / "looks.jsonl").read().splitlines()) == 8
    ev = json.loads(open(tmp_path / "events.jsonl").readline())
    assert ev["ts"].endswith("+05:30") and ev["frames"]["side"] == "b.jpg"


def test_shadow_sends_nothing(tmp_path):
    sent = []
    run(["patient_on_table", "patient_on_table"], tmp_path, shadow=True, sent=sent)
    assert sent == []


def test_bad_and_down_model_do_not_change_state(tmp_path):
    t0 = datetime(2026, 11, 9, 7, tzinfo=IST)
    w = Watcher(Fake(["patient_on_table", "BAD", "DOWN", "patient_on_table"]), Budget(path=str(tmp_path / "sp.json"), now=lambda: t0), outdir=str(tmp_path), use_gate=False)
    for i in range(4):
        w.tick(t0 + timedelta(seconds=i * 200), frames())
    assert w.errors == 2 and w.events[0]["to"] == "PATIENT_ON"   # cannot_tell neither resets nor counts
    assert w.counts["cannot_tell"] == 2


def test_cap_stops_asking_and_logs_once(tmp_path):
    w = run(["empty"] * 6, tmp_path, cap=0.02)       # est 0.01/look -> stops after the cap is nearly spent
    assert w.vision.calls < 6
    capped = [json.loads(l) for l in open(tmp_path / "looks.jsonl") if "cap_reached" in l]
    assert len(capped) == 1


def test_head_down_alone_is_not_enough(tmp_path):
    w = Watcher(Fake(["empty"]), Budget(path=str(tmp_path / "s.json")), outdir=str(tmp_path))
    assert w.tick(datetime(2026, 11, 9, tzinfo=IST), {"head-down": ("b.jpg", jpg(1))}) is None


def test_gate_skips_quiet_scene_in_watcher(tmp_path):
    w = Watcher(Fake(["empty"] * 10), Budget(path=str(tmp_path / "s.json")), outdir=str(tmp_path))
    t0 = datetime(2026, 11, 9, 7, tzinfo=IST)
    for i in range(10):
        w.tick(t0 + timedelta(seconds=i * 30), frames())
    assert w.vision.calls == 1                       # first look at 0 s, next only at 300 s


def test_notify_url_never_leaks(tmp_path, capsys):
    p = tmp_path / "n.env"
    p.write_text("OTHER=1\nNTFY_URL='https://ntfy.example/secret-topic'\n")
    assert notify.load_url(str(p)) == "https://ntfy.example/secret-topic"
    def boom(req, timeout):
        raise OSError("https://ntfy.example/secret-topic")
    assert notify.send("x", url="https://ntfy.example/secret-topic", opener=boom) is False
    assert "secret-topic" not in capsys.readouterr().out
    assert notify.load_url(str(tmp_path / "missing")) is None


def test_parse_salvages_unquoted_reason():
    from ot_table_watch.model import parse_look
    r = parse_look('{"table":"empty","people_in_room":1,"patient_lines_visible":"no","confidence":0.8,"reason":"the "bare" table"}')
    assert r["table"] == "empty" and r["people_in_room"] == 1 and r["confidence"] == 0.8


T0 = datetime(2026, 11, 9, 14, 0, tzinfo=IST)


def mk(tmp, labels, shadow=False, cap=3.0, sent=None, restore=True, send_fn=None):
    sent = sent if sent is not None else []
    w = Watcher(Fake(labels), Budget(cap=cap, path=str(tmp / "sp.json"), now=lambda: T0), outdir=str(tmp), shadow=shadow,
                send=send_fn or (lambda x: sent.append(x) or True), restore=restore)
    return w, sent


def events(tmp):
    return [json.loads(l) for l in open(tmp / "events.jsonl")]


# fix 1: persistence
def test_restart_mid_case_still_alerts_table_empty(tmp_path):
    w, sent = mk(tmp_path, ["patient_on_table", "patient_on_table", "empty", "empty"])
    for i in range(4):
        w.tick(T0 + timedelta(seconds=i * 300), frames())
    assert sent == []                                  # UNKNOWN -> PATIENT_ON on the true first start: silent
    w2, sent2 = mk(tmp_path, ["empty"])                # restart
    assert w2.machine.state == "PATIENT_ON" and w2.machine.off_run == 2
    w2.tick(T0 + timedelta(seconds=1500), frames())
    assert sent2 == ["OT3 table empty since 14:10"]


def test_first_start_unknown_to_x_unalerted_and_state_written(tmp_path):
    w, sent = mk(tmp_path, ["empty"] * 3)
    for i in range(3):
        w.tick(T0 + timedelta(seconds=i * 300), frames())
    assert sent == []
    d = json.load(open(tmp_path / "state.json"))
    assert d["machine"]["state"] == "TABLE_EMPTY" and d["machine"]["since"].startswith("2026-11-09T14:00")


def test_corrupt_state_file_starts_unknown(tmp_path):
    (tmp_path / "state.json").write_text("{nope")
    w, _ = mk(tmp_path, [])
    assert w.machine.state == "UNKNOWN"


# fix 2: blind
def test_blind_alert_once_recovery_once_and_skip_log(tmp_path):
    w, sent = mk(tmp_path, ["empty"] * 3)
    w.tick(T0, frames())
    for i in range(1, 12):                             # head-diag missing from 30 s on, ticks every 30 s
        w.tick(T0 + timedelta(seconds=i * 30), {}, {"head-diag": "ssh_failed"})
    assert sent == ["OT3 table camera: no fresh picture since 14:00"]
    w.tick(T0 + timedelta(seconds=400), frames())
    assert sent[1:] == ["OT3 table camera: picture back 14:06"]
    skips = [json.loads(l) for l in open(tmp_path / "looks.jsonl") if '"skipped"' in l]
    assert len(skips) == 11 and "ssh_failed" in skips[0]["reason"]
    kinds = [e["kind"] for e in events(tmp_path) if e.get("event") == "alert"]
    assert kinds == ["camera_blind", "camera_back"]


def test_side_alone_is_looked_at(tmp_path):
    w, _ = mk(tmp_path, ["empty"])
    r = w.tick(T0, {"side": ("s.jpg", jpg(90))}, {"head-diag": "stale_300s"})
    assert r and list(r["frames"]) == ["side"] and w.vision.calls == 1


# fix 3: cap
def test_cap_alert_once_then_one_look_per_20_min(tmp_path):
    w, sent = mk(tmp_path, ["empty"] * 30, cap=0.02, shadow=False)
    for i in range(0, 8000, 300):
        w.tick(T0 + timedelta(seconds=i), frames())
    paused = [s for s in sent if "paused" in s]
    assert len(paused) == 1 and paused[0].startswith("OT3 table watch paused: daily budget reached")
    reasons = [json.loads(l).get("why") for l in open(tmp_path / "looks.jsonl") if '"why"' in l]
    n_over = reasons.count("over_cap_20min")
    assert 3 <= n_over <= 6                            # about one per 20 min over the ~7000 s after the cap


def test_cap_default_is_six():
    from ot_table_watch import cli
    import argparse
    src = open(cli.__file__).read()
    assert 'default=6.0, help="daily USD cap"' in src


# fix 5: alert record + retry + since time
def test_alert_retry_and_record(tmp_path):
    calls = []
    def flaky(x):
        calls.append(x)
        return len(calls) >= 2
    w, _ = mk(tmp_path, ["empty"] * 3 + ["patient_on_table"] * 2, send_fn=flaky)
    for i in range(5):
        w.tick(T0 + timedelta(seconds=i * 300), frames())
    assert calls == ["OT3 patient on table since 14:15"] * 2
    al = [e for e in events(tmp_path) if e.get("event") == "alert"]
    assert al[0]["ok"] is True and al[0]["text"].endswith("since 14:15")


def test_alert_failure_recorded(tmp_path):
    w, _ = mk(tmp_path, ["empty"] * 3 + ["patient_on_table"] * 2, send_fn=lambda x: False)
    for i in range(5):
        w.tick(T0 + timedelta(seconds=i * 300), frames())
    assert [e["ok"] for e in events(tmp_path) if e.get("event") == "alert"] == [False]


# fix 6
def test_on_looks_must_be_60s_apart():
    m = Machine()
    assert m.feed("patient_on_table", "a", t=0) is None
    assert m.feed("patient_on_table", "b", t=30) is None and m.on_run == 1
    assert m.feed("patient_on_table", "c", t=61)[:2] == ("UNKNOWN", "PATIENT_ON")


def test_cannot_tell_for_10_min_resets_on_run():
    m = Machine()
    m.feed("patient_on_table", "a", t=0)
    for t in range(300, 900, 300):
        m.feed("cannot_tell", t=t)
    assert m.on_run == 0
    assert m.feed("patient_on_table", "b", t=1000) is None
    assert m.feed("patient_on_table", "c", t=1100)[1] == "PATIENT_ON"


def test_short_cannot_tell_does_not_reset():
    m = Machine()
    m.feed("patient_on_table", "a", t=0)
    m.feed("cannot_tell", t=300)
    assert m.feed("patient_on_table", "b", t=400)[1] == "PATIENT_ON"


# fix 7
def test_bad_jpegs_skipped_without_billing(tmp_path):
    assert G.thumb(b"") is None and G.thumb(b"\xff\xd8\xff") is None and G.thumb(b"not a jpeg") is None
    full = jpg(100)
    assert G.thumb(full[: len(full) // 2]) is None or True   # a half-truncated JPEG may decode partially; must not raise
    w, _ = mk(tmp_path, ["empty"])
    assert w.tick(T0, {"head-diag": ("z.jpg", b"")}) is None and w.vision.calls == 0
    assert w.budget.spent() == 0
    assert "undecodable" in open(tmp_path / "looks.jsonl").read()


def test_backtest_survives_zero_byte_frame(tmp_path):
    from ot_table_watch import cli
    d = tmp_path / "fr" / "head-diag" / "2026-11-09"
    d.mkdir(parents=True)
    (d / "20261109T083000Z.jpg").write_bytes(b"")
    (d / "20261109T083500Z.jpg").write_bytes(jpg(100))
    s = tmp_path / "fr" / "side" / "2026-11-09"
    s.mkdir(parents=True)
    (s / "20261109T083000Z.jpg").write_bytes(b"")
    cli.M.PoolVision = lambda: Fake(["empty"] * 4)
    cli.main(["backtest", "--date", "2026-11-09", "--from", "14:00", "--to", "14:10", "--step-s", "300", "--frames", str(tmp_path / "fr"), "--outdir", str(tmp_path / "o")])


# fix 8 / events cmd / cases
def test_unit_file_as_installed():
    u = open(os.path.join(os.path.dirname(__file__), "..", "deploy", "ot-table-watch.service")).read()
    assert "--cap 6 live" in u and "--shadow" not in u and "WorkingDirectory=%h/ot-table-watch" in u


def test_events_cmd_and_cases_file(tmp_path, capsys):
    from ot_table_watch import cli
    w, _ = mk(tmp_path, ["empty"] * 3 + ["patient_on_table"] * 2 + ["empty"] * 3)
    for i in range(8):
        w.tick(T0 + timedelta(seconds=i * 300), frames())
    cases = [json.loads(l) for l in open(tmp_path / "cases.jsonl")]
    assert cases[-1] == {"patient_on": "2026-11-09T14:15:00+05:30", "table_empty": "2026-11-09T14:25:00+05:30"}
    cli.main(["events", "--date", "2026-11-09", "--dir", str(tmp_path)])
    out = capsys.readouterr().out
    assert "PATIENT_ON 14:15 (confirmed 14:20)" in out and "TABLE_EMPTY 14:25 (confirmed 14:35)" in out


def test_fetch_cam_reasons():
    from ot_table_watch import cli
    now = datetime(2026, 11, 9, 14, 0, tzinfo=IST)
    nm = "20261109T083000Z.jpg"          # = 14:00 IST
    assert cli.fetch_cam("h", "/b", "d", now, newest=lambda h, d: None)[1] == "ssh_failed"
    assert cli.fetch_cam("h", "/b", "d", now, newest=lambda h, d: "")[1] == "no_file"
    assert cli.fetch_cam("h", "/b", "d", now + timedelta(seconds=300), newest=lambda h, d: nm)[1].startswith("stale_")
    assert cli.fetch_cam("h", "/b", "d", now, newest=lambda h, d: nm, fetch=lambda h, p: b"x") == ((nm, b"x"), None)
    def boom(h, d):
        raise OSError
    assert cli.fetch_cam("h", "/b", "d", now, newest=boom)[1] == "ssh_exc:OSError"
