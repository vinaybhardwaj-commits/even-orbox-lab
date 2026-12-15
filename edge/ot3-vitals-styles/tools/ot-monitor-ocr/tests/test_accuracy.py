"""End-to-end: simulator -> synthetic camera (warp/blur/glare/noise/JPEG) -> ocr.py -> evaluate.py.
Thresholds are set below the measured values (see .bc/REPORT-ocr1.md) and are an honest floor, not a target."""
import json

import pytest

pytestmark = pytest.mark.load_sensitive   # VERDICT-oref5 F6: accuracy thresholds flake under CPU load; on failure rerun at low load (`pytest -m load_sensitive -n 0`)

import calibrate
import evaluate
import ocr
import series
from degrade import camera_frame

FIELDS = ocr.FIELDS
SERIES_LEN = 14  # frames per segment, same as the report (4 segments -> 56 frames per layout per level)
# honest floors at SERIES_LEN, below the measured values (degraded worst: L1 map 89.3, L1 hr 94.6)
FLOORS = {"clean": 98.0, "degraded": 85.0}  # exact-match % per numeric field


def _check(rows, level):
    e = evaluate.evaluate(rows)
    bad = {f: e["fields"][f]["exact_pct"] for f in FIELDS if e["fields"][f]["exact_pct"] < FLOORS[level]}
    assert not bad, (level, bad, e["fields"])
    assert e["fields"]["alarm"]["exact_pct"] >= FLOORS[level], e["fields"]["alarm"]
    return e


@pytest.mark.parametrize("level", ["clean", "degraded"])
@pytest.mark.parametrize("layout", [1, 2])
def test_accuracy(sim, layout, level):
    rows = series.run_series(sim(layout), ocr.Pipeline(layout), level, length=SERIES_LEN)
    assert {r["alarm"] for r in rows} >= {"none", "red", "yellow"}  # the series really exercises alarms
    _check(rows, level)


def test_calibrated_layout_reads_the_sim(sim):
    """calibrate.py proposal (no alarm boxes used) must read the numbers on a held-out set of times."""
    r = sim(1)
    still = camera_frame(r.shot(1_760_000_500_500), seed=5, level="clean")
    quad, ok = ocr.locate_screen(still)
    doc = calibrate.propose(ocr.to_canonical(still, quad))
    assert doc["needs_confirm"] is True
    assert set(doc["fields"]) == set(FIELDS)
    doc["alarm_boxes"] = {}
    rows = series.run_series(r, ocr.Pipeline(doc), "clean", starts=[1_760_000_700], length=10)
    e = evaluate.evaluate(rows)
    for f in FIELDS:
        assert e["fields"][f]["exact_pct"] >= 90, (f, e["fields"][f])


def test_cli_and_evaluate_round_trip(sim, tmp_path):
    import cv2
    r = sim(2)
    for i in range(6):
        ms = (1_760_001_000 + i) * 1000 + 300
        cv2.imwrite(str(tmp_path / ("frame_%d.jpg" % ms)), camera_frame(r.shot(ms), seed=i, level="degraded"))
    out = tmp_path / "rows.jsonl"
    ocr.main(["--glob", str(tmp_path / "frame_*.jpg"), "--layout", "2", "--out", str(out)])
    rows = evaluate.load_rows(str(out))
    assert len(rows) == 6 and rows[0]["layout_id"] == "sim-2"
    assert set(rows[0]) >= {"ts", "alarm", "conf_per_field", "layout_id", *FIELDS}
    assert abs(rows[1]["ts"] - rows[0]["ts"] - 1.0) < 1e-6
    e = evaluate.evaluate(rows)
    assert e["fields"]["hr"]["exact_pct"] >= 80
    assert evaluate.best_offset(rows) == 0.0
    json.dumps(e)


def test_unseen_font_clean(sim):
    """DejaVu Serif is not among the template fonts: clean frames must still read (degraded is reported, not asserted)."""
    rows = series.run_series(sim(1, '"DejaVu Serif"'), ocr.Pipeline(1), "clean", length=8)
    e = evaluate.evaluate(rows)
    for f in FIELDS:
        assert e["fields"][f]["exact_pct"] >= 93, (f, e["fields"][f])
