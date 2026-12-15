"""The header (patient name) must never reach the digit reader. Includes a mutant run proving the check bites."""
import numpy as np
import pytest

import ocr
from degrade import camera_frame

SEC = 1_760_000_100


class SpyReader(ocr.Reader):
    def __init__(self):
        super().__init__("glyph")
        self.crops = []

    def read_roi(self, roi_bgr):
        self.crops.append(roi_bgr.copy())
        return super().read_roi(roi_bgr)


def _run(sim, layout, mutate_mask=False, monkeypatch=None):
    r = sim(layout)
    frame = camera_frame(r.shot(SEC * 1000 + 200), seed=1, level="clean")
    p = ocr.Pipeline(layout)
    p.reader = SpyReader()
    seen = {}
    orig = p.process_canonical

    def spy(canon, ts, ok=True):
        x, y, w, h = ocr.px(p.layout["header"])
        seen["header_max"] = int(canon[y:y + h, x:x + w].max())
        seen["canon"] = canon.copy()
        return orig(canon, ts, ok)

    p.process_canonical = spy
    p.process(frame, SEC)
    return p, seen, frame


@pytest.mark.parametrize("layout", [1, 2])
def test_header_pixels_are_zero_before_any_roi_and_no_roi_touches_it(sim, layout):
    p, seen, _ = _run(sim, layout)
    assert seen["header_max"] == 0
    hdr = ocr.px(p.layout["header"])
    for f, spec in p.layout["fields"].items():
        assert not ocr._hits(ocr.px(spec["roi"]), hdr), f
    assert len(p.reader.crops) == len(p.layout["fields"])


def test_mutant_without_mask_is_caught_and_would_read_the_name(sim, monkeypatch):
    # sanity: the sim header really contains legible digits ("000" in the fake name)
    r = sim(1)
    frame = camera_frame(r.shot(SEC * 1000 + 200), seed=1, level="clean")
    p = ocr.Pipeline(1)
    quad, _ = ocr.locate_screen(frame)
    raw = ocr.to_canonical(frame, quad)
    x, y, w, h = ocr.px([0.12, 0.02, 0.1, 0.045])  # the "000" of "TEST PATIENT 000"
    unmasked_text, _ = ocr.Reader("glyph").read_roi(raw[y:y + h, x:x + w])
    masked = ocr.mask_header(raw.copy(), p.layout)
    masked_text, _ = ocr.Reader("glyph").read_roi(masked[y:y + h, x:x + w])
    assert unmasked_text != "" and masked_text == ""
    # mutant: mask_header disabled -> the pipeline-level check must FAIL (header_max > 0)
    monkeypatch.setattr(ocr, "mask_header", lambda canon, layout: canon)
    _, seen, _ = _run(sim, 1)
    assert seen["header_max"] > 0, "mutant survived: header was not masked but the check did not notice"
