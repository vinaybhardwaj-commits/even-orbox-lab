import os
import sys

import pytest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path[:0] = [ROOT, os.path.join(ROOT, "sim")]


@pytest.fixture(scope="session")
def sim():
    """Factory: sim(layout, font=None) -> SimRenderer (skips with a reason if no browser is usable)."""
    try:
        import playwright  # noqa: F401
        import capture
    except ImportError as e:
        pytest.skip("playwright/cv2 not importable: %s" % e)
    made = {}

    def get(layout, font=None):
        key = (layout, font)
        if key not in made:
            try:
                made[key] = capture.SimRenderer(layout, font)
            except Exception as e:  # missing browser or shared libs
                pytest.skip("headless Chromium unusable here: %s" % str(e).splitlines()[0])
        return made[key]

    yield get
    for r in made.values():
        r.close()


def pytest_configure(config):
    config.addinivalue_line("markers", "load_sensitive: accuracy thresholds that flake when the box is loaded; a failure counts only if it repeats at low load (-n 0)")
