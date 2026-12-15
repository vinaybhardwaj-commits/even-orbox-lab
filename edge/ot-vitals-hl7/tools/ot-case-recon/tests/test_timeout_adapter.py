import datetime as dt
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import cr_timeout as T  # noqa: E402

E = 1794190000.0


def regs():
    return [
        {"t0": E, "t1": E + 10, "dur_s": 10, "speech_s_thr": 6, "texts": {"roof": {"sarvam": "hello team"}}},
        {"t0": E + 60, "t1": E + 70, "dur_s": 10, "speech_s_thr": 4, "texts": {"roof": {"sarvam": " ".join(["x y z"] * 12)}}},   # loop -> dropped
        {"t0": E + 120, "t1": E + 130, "dur_s": 10, "speech_s_thr": 2, "texts": {"roof": {"sarvam": "a a a a a a ok"}}},          # run collapsed
        {"t0": E + 200, "t1": E + 210, "dur_s": 10, "speech_s_thr": 2, "texts": {}},                                                 # no text
    ]


def test_segments_filter_clean_and_window():
    r = T.RegionsRoom(regs(), [(E - 100, E + 1000)])
    d = lambda x: dt.datetime.fromtimestamp(E + x, T.UTC)
    s = r.segments(d(-5), d(300))
    assert [x[2] for x in s] == ["hello team", "a a a ok"]
    assert all(x[0].tzinfo is not None and x[3] is None for x in s)
    assert r.segments(d(100), d(125))[0][2] == "a a a ok" and len(r.segments(d(100), d(125))) == 1
    assert r.segments(d(20), d(50)) == []


def test_coverage_counts_tape_and_hole():
    r = T.RegionsRoom(regs(), [(E, E + 600), (E + 1200, E + 1800)])   # 10 min hole in the middle
    d = lambda x: dt.datetime.fromtimestamp(E + x, T.UTC)
    c = r.coverage(d(0), d(1800))
    assert c["total_min"] == 30.0 and c["sent_min"] == 20.0 and c["missing_min"] == 10.0 and c["gated_min"] == 0.0
    assert c["gate_speech_s"] == 14
    assert r.speech_low_in_sent(d(0), d(10)) == 0.0 and r.noise_events(d(0), d(10), "x") == []


def test_parse_window_ist():
    a, b = T.parse_window("2026-11-09", "06:00-07:30")
    assert a.astimezone(T.IST).strftime("%H:%M") == "06:00" and (b - a).total_seconds() == 5400


def test_header_prints_line_span_actually_sent():
    r = T.RegionsRoom(regs(), [(E - 100, E + 1000)])
    d = lambda x: dt.datetime.fromtimestamp(E + x, T.UTC)
    # padded window 10 min wider than the lines: the header must print the first/last LINE time, not the window edges
    rec = {"case_id": "OT3_x", "verdict": "NOT HEARD", "case_start": d(0), "case_end": d(300), "window": [d(-600), d(900)],
           "anchor": {"kind": "unknown", "strength": "none", "t": None}, "n_lines": 2, "coverage": {"scoring_window": {}}, "flags": [], "items": {}}
    assert T.line_span(r, rec) == (d(0), d(120))
    md = T.render_md([rec], ["x"], r)
    first, last = (T.fmt(d(0)), T.fmt(d(120)))
    assert "lines sent to the scorer: 2, %s -> %s IST" % (first, last) in md
    assert "padded scoring window" in md and T.fmt(d(-600)) in md
    empty = dict(rec, window=[d(5000), d(6000)], n_lines=0)
    assert "span unknown" in T.render_md([empty], ["x"], r)
