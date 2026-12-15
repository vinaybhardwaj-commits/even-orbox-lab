"""sim/truth.py must mirror the JS truth() in sim/index.html exactly (JS run under node)."""
import json
import os
import random
import re
import shutil
import subprocess

import pytest

import truth

HTML = os.path.join(os.path.dirname(__file__), "..", "sim", "index.html")


def _edge_secs(blocks):
    """Both sides of every event-window edge: step windows pe in [100,140) and [200,260) of 420 s blocks,
    alarm windows p in [100,160) and [300,360) of 600 s blocks, plus the NIBP 150 s edges."""
    secs = []
    for k in range(1, blocks + 1):
        for pe in (99, 100, 139, 140, 199, 200, 259, 260):
            secs.append(420 * k + pe)
        for p in (99, 100, 159, 160, 299, 300, 359, 360):
            secs.append(600 * k + p)
        secs += [150 * k - 1, 150 * k, 150 * k + 1]
    return secs


def _js_model():
    src = open(HTML).read()
    a = src.index("function h32")
    b = src.index("// ---- layouts")
    return src[a:b]


def test_js_and_python_agree_on_1000_timestamps(tmp_path):
    node = shutil.which("node")
    if not node:
        pytest.skip("node not installed")
    rnd = random.Random(7)
    secs = [rnd.randrange(0, 2_000_000_000) for _ in range(600)]
    secs += [1_760_000_000 + i for i in range(200)]  # consecutive
    secs += _edge_secs(8)
    for k in range(1, 9):  # NIBP 150 s edges
        secs += [150 * k - 1, 150 * k, 150 * k + 1]
    secs = secs + [rnd.randrange(10**9) for _ in range(1000 - len(secs))] if len(secs) < 1000 else secs[:1000]
    js = _js_model() + "\nconst secs=%s;console.log(JSON.stringify(secs.map(truth)));" % json.dumps(secs)
    f = tmp_path / "m.js"
    f.write_text(js)
    out = subprocess.run([node, str(f)], capture_output=True, text=True, check=True).stdout
    got = json.loads(out)
    assert len(got) == 1000
    for s, g in zip(secs, got):
        assert truth.truth(s) == g, s


def test_truth_has_alarms_and_plausible_ranges():
    seen = set()
    for s in range(1_760_000_000, 1_760_000_000 + 6000):
        t = truth.truth(s)
        seen.add(t["alarm"])
        assert 40 <= t["hr"] <= 140 and 80 <= t["spo2"] <= 100 and t["nibp_dia"] < t["nibp_map"] < t["nibp_sys"]
    assert seen == {"none", "red", "yellow"}


@pytest.mark.parametrize("layout", [1, 2])
def test_python_truth_matches_the_page_sim_truth(sim, layout):
    """Same check through the real page (Chromium SIM.truth), not node: random + window-edge seconds."""
    r = sim(layout)
    rnd = random.Random(11)
    secs = [rnd.randrange(0, 2_000_000_000) for _ in range(60)]
    secs += _edge_secs(3)
    got = r.page.evaluate("secs => secs.map(s => SIM.truth(s))", secs)
    for s, g in zip(secs, got):
        assert truth.truth(s) == g, s
