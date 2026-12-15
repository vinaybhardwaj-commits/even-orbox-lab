import numpy as np
import pytest

import ocr


def test_parse_value_and_ranges():
    assert ocr.parse_value("hr", "072") == 72
    assert ocr.parse_value("temp", "368") == 36.8
    assert ocr.parse_value("temp", "8") is None
    assert ocr.parse_value("hr", "") is None


def test_consistency_drops_inverted_nibp():
    v = {"nibp_sys": 80, "nibp_dia": 90, "nibp_map": 85}
    c = {"nibp_sys": 1, "nibp_dia": 1, "nibp_map": 1}
    ocr.Pipeline._consistency(v, c)
    assert v == {"nibp_sys": None, "nibp_dia": None, "nibp_map": None}
    v = {"nibp_sys": 120, "nibp_dia": 80, "nibp_map": 130}
    ocr.Pipeline._consistency(v, c)
    assert v["nibp_map"] is None and v["nibp_sys"] == 120


def test_blank_frame_gives_no_values_and_no_alarm():
    p = ocr.Pipeline(1)
    row = p.process(np.zeros((720, 1280, 3), np.uint8), 100.0)
    assert all(row[f] is None for f in ocr.FIELDS)
    assert row["alarm"] == "none" and row["screen_ok"] is False


def test_roi_overlapping_header_is_refused():
    L = ocr.load_layout(1)
    L = {**L, "fields": {**L["fields"], "hr": {"roi": [0.1, 0.01, 0.2, 0.04]}}}
    with pytest.raises(ValueError):
        ocr.Pipeline(L).process_canonical(np.zeros((720, 1280, 3), np.uint8), 0.0)


# ---- plausibility ranges (spec L5): just-inside accepted, just-outside dropped, per field
BOUNDS = {  # field: (lo_text, hi_text, below_lo_text, above_hi_text)
    "hr": ("20", "250", "19", "251"), "spo2": ("50", "100", "49", "101"),
    "nibp_sys": ("40", "260", "39", "261"), "nibp_dia": ("20", "160", "19", "161"),
    "nibp_map": ("20", "250", "19", "251"), "etco2": ("0", "100", "-1", "101"),
    "rr": ("0", "60", "-1", "61"), "temp": ("300", "430", "299", "431"),
}


class _Fixed(ocr.Reader):
    def __init__(self, text):
        super().__init__("glyph")
        self.text = text

    def read_roi(self, roi):
        return self.text, 0.9


def _read(field, text):
    p = ocr.Pipeline(1)
    p.reader = _Fixed(text)
    return p._read_field(np.zeros((720, 1280, 3), np.uint8), field, p.layout["fields"][field])


def test_range_table_matches_spec():
    assert ocr.RANGES == {"hr": (20, 250), "spo2": (50, 100), "nibp_sys": (40, 260), "nibp_dia": (20, 160),
                          "nibp_map": (20, 250), "etco2": (0, 100), "rr": (0, 60), "temp": (30.0, 43.0)}


@pytest.mark.parametrize("field", ocr.FIELDS)
def test_range_boundaries(field):
    lo, hi, below, above = BOUNDS[field]
    for t in (lo, hi):
        v, c = _read(field, t)
        assert v is not None and c == 0.9, (field, t)
    for t in (below, above):
        # "-1" has no minus in a digit reader; the glyph text would be "1" -> only test texts a reader can emit
        if t.startswith("-"):
            continue
        assert _read(field, t) == (None, 0.0), (field, t)
    assert _read("temp", "30.0")[0] == 30.0 and _read("temp", "43.0")[0] == 43.0
    assert _read("temp", "29.9")[0] is None and _read("temp", "43.1")[0] is None


# ---- alarm threshold: red needs more than half of the border band (ALARM_FRAC), glare-tinted edges must not trip it
def _boxed(sides, color=(0, 0, 255)):
    canon = np.full((720, 1280, 3), 20, np.uint8)
    box = [0.1, 0.1, 0.3, 0.3]
    x, y, w, h = ocr.px(box)
    # paint exactly the 3..9 px band alarm_state probes, edge by edge, leaving the corners out
    if "top" in sides:
        canon[y + 3:y + 9, x + 9:x + w - 9] = color
    if "bottom" in sides:
        canon[y + h - 9:y + h - 3, x + 9:x + w - 9] = color
    if "left" in sides:
        canon[y + 9:y + h - 9, x + 3:x + 9] = color
    if "right" in sides:
        canon[y + 9:y + h - 9, x + w - 9:x + w - 3] = color
    return canon, box


def test_alarm_threshold_is_pinned():
    assert ocr.ALARM_FRAC == 0.5
    c, b = _boxed(["top", "left", "bottom", "right"])
    assert ocr.alarm_state(c, b) == "red"
    c, b = _boxed(["top", "left", "bottom"])  # 3/4 of the band
    assert ocr.alarm_state(c, b) == "red"
    c, b = _boxed(["top", "left"])  # just under half of the band (corners unpainted)
    assert ocr.alarm_state(c, b) == "none"
    c, b = _boxed(["top"])  # one lit edge (e.g. a glare tint)
    assert ocr.alarm_state(c, b) == "none"
    c, b = _boxed(["top", "left", "bottom"], color=(0, 220, 255))  # yellow (BGR)
    assert ocr.alarm_state(c, b) == "yellow"
    # a glare-tinted border: saturation below the S>140 gate in all four edges
    c, b = _boxed(["top", "left", "bottom", "right"], color=(150, 150, 255))
    assert ocr.alarm_state(c, b) == "none"


# ---- finding 6: no trusted screen -> nulls, never a whole-frame read
def test_no_screen_and_no_quad_emits_nulls_without_reading():
    p = ocr.Pipeline(1)
    p.reader = _Fixed("120")  # would produce values if anything were read
    rng = np.random.RandomState(0)
    row = p.process((rng.rand(720, 1280, 3) * 255).astype(np.uint8), 5.0)
    assert row["screen_ok"] is False and row["alarm"] == "none" and row["held"] == []
    assert all(row[f] is None for f in ocr.FIELDS) and set(row["conf_per_field"].values()) == {0.0}


def test_stale_quad_is_dropped_after_max_stale(monkeypatch):
    p = ocr.Pipeline(1)
    quad = np.array([[100, 50], [1180, 50], [1180, 660], [100, 660]], np.float32)
    seq = [(quad, True)] + [(None, False)] * (ocr.MAX_STALE + 1)
    monkeypatch.setattr(ocr, "locate_screen", lambda img: seq.pop(0))
    img = np.zeros((720, 1280, 3), np.uint8)
    assert p.canonical(img)[0] is not None  # good frame
    for _ in range(ocr.MAX_STALE):  # lost bezel: old quad reused, screen_ok False
        canon, ok = p.canonical(img)
        assert canon is not None and ok is False
    assert p.canonical(img) == (None, False) and p.last_quad is None


def test_held_values_are_listed_and_low_conf():
    p = ocr.Pipeline(1)
    good = np.zeros((720, 1280, 3), np.uint8)
    p.reader = _Fixed("77")
    p.process_canonical(good, 1.0)
    p.reader = _Fixed("")  # unreadable now -> value is re-emitted from history
    row = p.process_canonical(good, 2.0)
    assert row["hr"] == 77 and "hr" in row["held"] and row["conf_per_field"]["hr"] <= ocr.HELD_CONF


class _ByField:
    """Reader whose answer depends on which ROI is read (rois are read in ocr.FIELDS order): [(text, conf)] per field."""
    def __init__(self, per_field):
        self.per_field, self.i = per_field, 0

    def read_roi(self, roi):
        f = ocr.FIELDS[self.i % len(ocr.FIELDS)]
        self.i += 1
        return self.per_field.get(f, ("50", 0.9))


def _row(per_field):
    p = ocr.Pipeline(1)
    p.reader = _ByField(per_field)
    return p.process_canonical(np.zeros((720, 1280, 3), np.uint8), 1.0)


def test_low_template_score_map_is_flagged_low_conf_and_other_fields_are_not():
    row = _row({"nibp_sys": ("120", 0.9), "nibp_dia": ("80", 0.9), "nibp_map": ("93", 0.05)})
    assert row["low_conf"] == ["nibp_map"]                       # MAP read below conf_min (0.12): flagged, per field
    assert row["map_implausible"] is False and "nibp_map" in row["held"] and row["conf_per_field"]["nibp_map"] <= ocr.HELD_CONF
    row = _row({"nibp_sys": ("120", 0.9), "nibp_dia": ("80", 0.9), "nibp_map": ("93", 0.9)})
    assert row["low_conf"] == [] and row["nibp_map"] == 93


def test_map_outside_dia_sys_is_flagged_and_never_replaced_by_a_computed_value():
    row = _row({"nibp_sys": ("120", 0.9), "nibp_dia": ("80", 0.9), "nibp_map": ("130", 0.9)})
    assert row["map_implausible"] is True
    assert row["nibp_map"] is None and row["nibp_sys"] == 120 and row["nibp_dia"] == 80       # dropped, not (s + 2d + 1) // 3 = 94
    row = _row({"nibp_sys": ("120", 0.9), "nibp_dia": ("80", 0.9), "nibp_map": ("79", 0.9)})
    assert row["map_implausible"] is True and row["nibp_map"] is None
    for m in ("80", "100", "120"):                                  # the bounds are inclusive
        assert _row({"nibp_sys": ("120", 0.9), "nibp_dia": ("80", 0.9), "nibp_map": (m, 0.9)})["map_implausible"] is False
    assert _row({"nibp_map": ("130", 0.9), "nibp_sys": ("", 0.0)})["map_implausible"] is False   # no sys -> nothing to check against


BAD_READS = [("temp", "36..7"), ("temp", "36.7."), ("temp", "3.6.7"), ("temp", "1..2"), ("temp", "."), ("temp", ".."),
             ("hr", ".."), ("hr", "."), ("nibp_sys", ".."), ("hr", "7.2.1"), ("spo2", "9a"), ("temp", "-"), ("hr", " ")]


@pytest.mark.parametrize("field,text", BAD_READS)
def test_parse_value_returns_none_on_a_malformed_read_instead_of_raising(field, text):
    assert ocr.parse_value(field, text) is None


def test_parse_value_still_reads_wellformed_strings():
    assert ocr.parse_value("temp", "36.7") == 36.7 and ocr.parse_value("temp", "367") == 36.7
    assert ocr.parse_value("hr", "72") == 72 and ocr.parse_value("hr", "7.2") == 72      # a stray dot between digits is dropped, as before


class _BadReader:
    """Reader stand-in: every ROI reads '1' except the n-th call, which returns text."""
    def __init__(self, text, at=0):
        self.text, self.at, self.n = text, at, 0

    def read_roi(self, roi):
        self.n += 1
        return (self.text if self.n == self.at else "1"), 1.0


def test_pipeline_read_field_survives_a_malformed_read():
    p = ocr.Pipeline(1)
    p.reader = _BadReader("36..7", at=1)
    canon = np.zeros((ocr.CANON_H, ocr.CANON_W, 3), np.uint8)
    spec = p.layout["fields"]["temp"]
    assert p._read_field(canon, "temp", spec) == (None, 0.0)
    p.reader = _BadReader("..", at=1)
    assert p._read_field(canon, "hr", p.layout["fields"]["hr"]) == (None, 0.0)
    row = ocr.Pipeline(1)
    row.reader = _BadReader("..", at=3)
    assert row.process_canonical(canon, 1.0)["screen_ok"] is True                     # a whole frame with one bad read still yields a row


def test_low_score_non_map_fields_are_flagged_low_conf_too():
    """VERDICT-oref5 F4: low_conf is per field, not MAP-only."""
    row = _row({"hr": ("72", 0.05), "temp": ("36.7", 0.05), "nibp_sys": ("120", 0.9), "nibp_dia": ("80", 0.9), "nibp_map": ("93", 0.9)})
    assert set(row["low_conf"]) == {"hr", "temp"}
    assert "nibp_map" not in row["low_conf"] and "spo2" not in row["low_conf"]
