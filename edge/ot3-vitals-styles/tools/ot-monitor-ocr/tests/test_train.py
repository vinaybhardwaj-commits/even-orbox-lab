"""Variant grid (JS vs Python), capture_train on synthetic camera frames, train_templates. No camera needed."""
import json
import os
import random
import shutil
import subprocess

import cv2
import numpy as np
import pytest

import capture_train as C
import ocr
import synth_crops as S
import train_templates as TT
import truth as T

HTML = os.path.join(os.path.dirname(__file__), "..", "sim", "index.html")


def _js_grid():
    src = open(HTML).read()
    return src[src.index("var NLAYOUT=10;"):src.index("var P=new URLSearchParams")]


def _node_variants(tmp_path, secs, n):
    node = shutil.which("node")
    if not node:
        pytest.skip("node not installed")
    js = _js_grid() + ("\nconst secs=%s;console.log(JSON.stringify({fonts:FONTS.map(f=>f[0]),themes:THEMES.map(t=>t[0]),"
                       "v:secs.map(s=>{const v=variantAt(s,%d);return [v.idx,v.font,v.theme,v.layout,variantCode(v)];})}));" % (json.dumps(secs), n))
    f = tmp_path / "v.js"
    f.write_text(js)
    return json.loads(subprocess.run([node, str(f)], capture_output=True, text=True, check=True).stdout)


@pytest.mark.parametrize("n", [1, 7, 30, 120])
def test_cycle_js_and_python_agree_on_600_timestamps(tmp_path, n):
    rnd = random.Random(n)
    secs = [rnd.randrange(0, 2_000_000_000) for _ in range(300)]
    secs += [1_760_000_000 + i for i in range(120)]
    for k in range(1, 61):  # slot boundaries, both sides
        secs += [n * k * 13 - 1, n * k * 13, n * k * 13 + 1]
    secs += [n * T.GRID_K * m + d for m in (1, 2, 5) for d in (-1, 0, 1)]
    assert len(secs) >= 500
    out = _node_variants(tmp_path, secs, n)
    assert out["fonts"] == T.FONT_KEYS and out["themes"] == T.THEME_KEYS
    for s, (idx, f, t, l, code) in zip(secs, out["v"]):
        v = T.variant_at(s, n)
        assert (v["idx"], v["font"], v["theme"], v["layout"], v["code"]) == (idx, f, t, l, code), s


def test_grid_is_a_bijection_and_slot_of_cell_inverts_it():
    assert T.GRID_K == 650 and T.N_LAYOUTS >= 4 and len(T.FONT_KEYS) >= 10 and len(T.THEME_KEYS) >= 4
    seen = set()
    for i in range(T.GRID_K):
        v = T.variant_at(i * 5, 5)
        seen.add((v["font"], v["theme"], v["layout"]))
        assert T.slot_of_cell(v["font"], v["theme"], v["layout"]) == i
    assert len(seen) == T.GRID_K
    assert T.variant_at(T.GRID_K * 5, 5)["idx"] == 0


def test_page_cycle_mode_matches_python_and_shows_the_code(sim):
    import capture
    r = capture.SimRenderer(1, cycle=9)
    try:
        rnd = random.Random(3)
        for _ in range(12):
            ms = rnd.randrange(10**12, 2 * 10**12)
            r.shot(ms)
            v = T.variant_at(ms // 1000, 9)
            assert r.page.evaluate("document.getElementById('vcode').textContent") == v["code"] + " K%d" % T.GRID_K
            assert r.page.evaluate("SIM.current()") == {"font": v["font"], "theme": v["theme"], "layout": v["layout"], "idx": v["idx"]}
        secs = [rnd.randrange(0, 2 * 10**9) for _ in range(150)]
        got = r.page.evaluate("s => s.map(x => SIM.variantAt(x, 9))", secs)
        for s, g in zip(secs, got):
            v = T.variant_at(s, 9)
            assert (g["idx"], g["font"], g["theme"], g["layout"]) == (v["idx"], v["font"], v["theme"], v["layout"])
    finally:
        r.close()


@pytest.mark.parametrize("lid", [3, 4])
def test_new_layout_json_matches_page_geometry_and_clears_header(sim, lid):
    r = sim(lid)
    rects = r.rects()
    doc = ocr.load_layout(lid)
    assert set(doc["fields"]) == set(ocr.FIELDS)
    for k, b in rects.items():
        for f, (nx, ny, nw, nh) in b["num"].items():
            x, y, w, h = doc["fields"][f]["roi"]
            assert nx / 100 - 0.0051 <= x and x + w <= (nx + nw) / 100 + 0.0051, (f, doc["fields"][f])
            assert ny / 100 - 0.0051 <= y and y + h <= (ny + nh) / 100 + 0.0051, (f, doc["fields"][f])     # box +- PAD (an unclipped ROI)
            bx, by, bw, bh = [v / 100 for v in b["box"]]
            pad = 0.0051      # fix4: an ROI that had to be unclipped to hold its number may reach PAD past the tile edge
            assert bx - pad <= x and x + w <= bx + bw + pad and by - pad <= y and y + h <= by + bh + pad
    hdr = ocr.px(doc["header"])
    for f, spec in doc["fields"].items():
        assert not ocr._hits(ocr.px(spec["roi"]), hdr), f


def test_every_font_theme_layout_renders_digits(sim):
    """Each of the 13 fonts, 5 themes, the 4 original layouts draws something in every numeric ROI (non-blank), no exceptions."""
    r = sim(1)
    ms = 1_760_000_123_000
    for lid in range(1, 5):
        L = ocr.load_layout(lid)
        for ti, f in enumerate(T.FONT_KEYS):
            t = T.THEME_KEYS[ti % len(T.THEME_KEYS)]
            r.set_variant(f, t, lid)
            shot = r.shot(ms)
            for fld, spec in L["fields"].items():
                x, y, w, h = ocr.px(spec["roi"], shot.shape[1], shot.shape[0])
                roi = shot[y:y + h, x:x + w]
                assert roi.max() - roi.min() > 60, (lid, f, t, fld)
    for t in T.THEME_KEYS:  # every theme at least once on every layout
        for lid in range(1, 5):
            r.set_variant("sans", t, lid)
            r.shot(ms)


# ---------------------------------------------------------------- capture_train
def test_find_video_device_through_a_fake_sysfs(tmp_path):
    root = tmp_path / "usb"
    for name, idx in (("video3", 0), ("video4", 1), ("video0", 0)):
        d = root / "1-1.1" / "1-1.1:1.0" / "video4linux" / name
        d.mkdir(parents=True)
        (d / "index").write_text("%d\n" % idx)
    other = root / "1-1.2" / "1-1.2:1.0" / "video4linux" / "video7"
    other.mkdir(parents=True)
    (other / "index").write_text("0\n")
    assert C.find_video_device("1-1.1", str(root)) == "/dev/video0"
    assert C.find_video_device("1-1.2", str(root)) == "/dev/video7"
    with pytest.raises(RuntimeError):
        C.find_video_device("1-1.9", str(root))


def test_set_controls_reports_failure_and_success():
    calls = []

    class R:
        def __init__(self, rc):
            self.returncode, self.stdout, self.stderr = rc, "", "boom" if rc else ""

    ok = C.set_controls("/dev/video0", lambda *a, **k: calls.append(a[0]) or R(0))
    assert ok["ok"] and calls[0] == ["v4l2-ctl", "-d", "/dev/video0", "-c", "exposure_dynamic_framerate=0"]
    assert not C.set_controls("/dev/video0", lambda *a, **k: R(1))["ok"]

    def missing(*a, **k):
        raise FileNotFoundError("v4l2-ctl")
    assert not C.set_controls("/dev/video0", missing)["ok"]


def test_label_gate_drops_ambiguous_fields_and_variant_edges():
    n = 20
    mid = 20 * 5000 + 10.5                     # mid slot, 0.5 s from a second edge -> some fields may change
    var, labels, alarm = C.label_for(mid, n, 0.6)
    assert var is not None and var["idx"] == T.variant_at(int(mid), n)["idx"]
    for f, lab in labels.items():              # surviving labels equal the truth of every second in the window
        for s in C.window_cells(mid, 0.6):
            t = T.truth_fields(s)[f]
            assert (("%.1f" % t) if f == "temp" else str(t)) == lab
    assert C.label_for(20 * 5001 + 0.2, n, 0.6)[0] is None   # 0.2 s after a variant edge: window straddles it
    assert C.label_for(20 * 5001 - 0.2, n, 0.6)[0] is None
    assert C.label_for(20 * 5001 + 1.0, n, 0.6)[0] is not None
    # a wider window can only drop labels, never add
    assert set(C.label_for(mid, n, 1.5)[1]) <= set(labels)


CELLS = [(0, 0, 1), (10, 1, 2), (7, 2, 3), (1, 0, 4), (4, 4, 1), (2, 1, 3), (9, 0, 4), (11, 2, 2), (3, 0, 1), (6, 3, 3)]
CYCLE = 20
OFF_TRUE = -13.25   # device clock = Pi clock + OFF_TRUE


@pytest.fixture(scope="module")
def capture_run(tmp_path_factory):
    try:
        import capture
        r = capture.SimRenderer(1, cycle=CYCLE)
    except Exception as e:
        pytest.skip("headless Chromium unusable here: %s" % str(e).splitlines()[0])
    out = str(tmp_path_factory.mktemp("cap"))
    try:
        src = S.frames_for(r, CYCLE, CELLS, 6, OFF_TRUE)  # Pi ts = device time - OFF_TRUE
        summ = C.run(src, out, "synth", CYCLE, offset="auto", calib_frames=40, min_margin_frac=0.02)
    finally:
        r.close()
    return out, summ


def test_auto_offset_is_recovered_within_a_second(capture_run):
    out, summ = capture_run
    assert abs(summ["offset"] - OFF_TRUE) <= 0.75, summ
    assert summ["offset_info"]["score"] > summ["offset_info"]["best_other"]
    assert summ["stats"]["saved_crops"] > 200


def test_saved_labels_equal_the_truth_at_the_true_device_time(capture_run):
    out, summ = capture_run
    n = 0
    for line in open(os.path.join(out, "index.jsonl")):
        r = json.loads(line)
        if r["type"] != "frame":
            continue
        dev = r["ts"] + OFF_TRUE
        tr = T.truth_fields(int(dev))
        assert r["variant"]["idx"] == T.variant_at(int(dev), CYCLE)["idx"]
        for f, e in r["fields"].items():
            assert float(e["label"]) == pytest.approx(tr[f]), (f, r["ts"])
            n += 1
    assert n > 200


def test_only_small_roi_crops_are_written_and_never_the_header(capture_run):
    out, _ = capture_run
    files = [os.path.join(dp, f) for dp, _, fs in os.walk(out) for f in fs]
    pngs = [f for f in files if f.endswith(".png")]
    assert pngs and {os.path.basename(f) for f in files if not f.endswith(".png")} == {"index.jsonl"}
    for f in pngs:
        h, w = cv2.imread(f).shape[:2]
        assert h <= 200 and w <= 420, (f, h, w)  # an ROI, not a 1280x720 frame
    for lid in range(1, 5):
        L = ocr.load_layout(lid)
        assert not any(ocr._hits(ocr.px(s["roi"]), ocr.px(L["header"])) for s in L["fields"].values())


def test_capture_refuses_an_unreadable_screen_and_an_ended_source():
    rng = np.random.RandomState(0)
    noise = [(1000.0 + i, rng.randint(0, 255, (720, 1280, 3), np.uint8)) for i in range(45)]
    with pytest.raises(RuntimeError):
        C.run(iter(noise), "/tmp/_nope_cap", "x", CYCLE, offset="auto", calib_frames=40)
    shutil.rmtree("/tmp/_nope_cap", ignore_errors=True)


def test_wrong_fixed_offset_is_visible_as_label_noise_in_the_agreement(capture_run):
    """Negative control: relabel the same crops 0.75-2 s off and the agreement of EVERY field that moves in that time drops.
    An agreed crop has reader == old label, so after the relabel it still agrees only if the label did not change."""
    out, summ = capture_run
    good = summ["baseline_agree_pct"]
    assert all(good[f] >= 70 for f in ("hr", "spo2", "etco2", "rr")), good
    frames = [json.loads(l) for l in open(os.path.join(out, "index.jsonl"))]
    frames = [r for r in frames if r["type"] == "frame"]
    lost = {}
    for shift in (0.75, 1.0, 1.5, 2.0, -1.0):
        agree = {f: [0, 0] for f in ocr.FIELDS}      # [still agreeing after relabel, agreed before]
        pooled = [0, 0]
        for r in frames:
            for f, e in r["fields"].items():
                if not e["agree"]:
                    continue
                var, labels, _ = C.label_for(r["ts"] + OFF_TRUE + shift, CYCLE, 0.6)
                same = var is not None and r["variant"]["idx"] == var["idx"] and labels.get(f) == e["label"]
                agree[f][0] += same
                agree[f][1] += 1
                pooled[0] += same
                pooled[1] += 1
        # every field: the shifted-label agreement is predicted by the truth alone (the same labels, recomputed independently)
        for f in ocr.FIELDS:
            exp = sum(1 for r in frames if f in r["fields"] and r["fields"][f]["agree"] and
                      all(T.truth_fields(s)[f] == T.truth_fields(int(r["ts"] + OFF_TRUE))[f]
                          for s in C.window_cells(r["ts"] + OFF_TRUE + shift, 0.6)) and
                      C.label_for(r["ts"] + OFF_TRUE + shift, CYCLE, 0.6)[0] is not None and
                      C.label_for(r["ts"] + OFF_TRUE + shift, CYCLE, 0.6)[0]["idx"] == r["variant"]["idx"])
            assert agree[f][0] == exp, (f, shift, agree[f], exp)
        lost[shift] = 1 - pooled[0] / pooled[1]
        fast = [f for f in ("hr", "etco2", "rr", "spo2") if agree[f][1]]
        flost = 1 - sum(agree[f][0] for f in fast) / sum(agree[f][1] for f in fast)
        assert lost[shift] > 0.01 and flost > 0.02, (shift, lost[shift], flost)           # pooled and fast-field agreement both drop
        assert agree["hr"][0] < agree["hr"][1], (shift, agree["hr"])                      # hr moves almost every second: always visible
        if abs(shift) >= 2.0:
            assert all(agree[f][0] < agree[f][1] for f in ("hr", "etco2", "rr")), (shift, agree)
    assert lost[2.0] > lost[0.75]                      # the larger the clock error, the more labels are wrong


# ---------------------------------------------------------------- train_templates
def _sample(v, ts, field="hr", label="1", frame_agree=8):
    return {"font": v, "theme": "t", "layout": 1, "cam": "c", "field": field, "label": label, "ts": float(ts),
            "frame": ("d", float(ts)), "frame_agree": frame_agree}


def test_split_holds_out_whole_contiguous_blocks_of_at_least_120_s():
    # variant a: three visits, each 130 s of frames 5 s apart, hours apart -> three blocks; the LAST block is held out whole
    samples = [_sample("a", base + 5 * i) for base in (0, 4000, 9000) for i in range(27)]
    info = {}
    train, test = TT.time_split(samples, info=info)
    assert info["blocks"] == 3 and info["blocks_shorter_than_block_s"] == 0 and info["block_span_s"]["min"] >= 120
    assert {s["ts"] for s in test} == {9000.0 + 5 * i for i in range(27)}            # the whole last block, nothing else
    assert not ({s["frame"] for s in train} & {s["frame"] for s in test})
    # a 130 s visit with a 20 s hole in it is still ONE block (never cut a visit); a short visit is a SHORT block, never merged
    # into a far-away one
    s2 = [_sample("b", t) for t in list(range(0, 60, 5)) + list(range(80, 140, 5)) + list(range(5000, 5100, 10)) + list(range(9000, 9140, 10))]
    info2 = {}
    TT.time_split(s2, info=info2)
    assert info2["blocks"] == 3 and info2["blocks_shorter_than_block_s"] == 1          # 135 s, 90 s, 130 s - three separate visits
    assert info2["block_span_s"]["min"] == 90.0


def _multipass(variants=6, passes=6, base=0.0):
    """Adversarial multi-pass capture: each variant is shown for 2 s (1 fps) once per pass, passes ~1300 s apart."""
    return [_sample("v%d" % i, base + p * 1300 + 10 * i + k) for i in range(variants) for p in range(passes) for k in (0, 1)]


def test_blocks_are_contiguous_in_time_and_held_out_share_is_about_a_fifth_on_a_multi_pass_capture():
    samples = _multipass(variants=10, passes=6)
    # every block is one stretch of time: no gap inside it larger than the visit gap
    byv = {}
    for s_ in samples:
        byv.setdefault(s_["font"], set()).add(s_["frame"])
    for fr in byv.values():
        for b in TT._blocks(sorted(fr, key=lambda x: x[1])):
            assert all(b[i + 1][1] - b[i][1] <= TT.GAP_S for i in range(len(b) - 1)), b
            assert b[-1][1] - b[0][1] < 5
    info = {}
    train, test = TT.time_split(samples, info=info)
    assert info["blocks"] == 60 and info["block_span_s"]["max"] < 5            # 60 two-second visits, none merged into a 1300 s block
    assert 0.15 <= info["held_out_frame_share"] <= 0.25, info
    assert abs(len(test) / len(samples) - info["held_out_sample_share"]) < 0.001
    # a held-out block is one visit (2 s), never two far-apart ones
    tt_by_v = {}
    for s_ in test:
        tt_by_v.setdefault(s_["font"], []).append(s_["ts"])
    for ts in tt_by_v.values():
        ts.sort()
        runs = 1 + sum(1 for i in range(len(ts) - 1) if ts[i + 1] - ts[i] > TT.GAP_S)
        assert runs == len(ts) // 2                                              # each run is a whole 2-frame visit
    # no leak across the split within the leak window, and every multi-block variant keeps a block in train
    for t in test:
        for s_ in train:
            if (s_["font"], s_["label"]) == (t["font"], t["label"]):
                assert abs(s_["ts"] - t["ts"]) >= TT.LEAK_S
    assert {s_["font"] for s_ in train} == {"v%d" % i for i in range(10)}


def test_split_leak_guard_removes_train_samples_with_the_same_variant_field_value_near_the_test_block():
    samples = [_sample("a", t) for t in range(0, 130, 5)] + [_sample("a", t) for t in range(170, 300, 5)]    # 2 blocks, 40 s apart
    samples += [_sample("a", t, label="2") for t in range(0, 130, 5)]                                         # other value: not a leak
    info = {}
    train, test = TT.time_split(samples, leak_s=100, info=info)       # leak window wider than the gap between the blocks
    assert test and min(s["ts"] for s in test) >= 170 and info["train_dropped_for_leak"] > 0
    for t in test:
        for s in train:
            if (s["font"], s["field"], s["label"]) == (t["font"], t["field"], t["label"]):
                assert abs(s["ts"] - t["ts"]) >= 100, (s["ts"], t["ts"])
    assert any(s["label"] == "2" and s["ts"] > 100 - 1e-9 for s in train)                                    # other values stay
    assert TT.time_split(samples, leak_s=0.0001)[0] and len(TT.time_split(samples, leak_s=0.0001)[0]) > len(train)


def test_single_block_variants_are_held_out_whole_for_about_a_fifth():
    samples = [_sample("v%d" % i, 100 * i + 5 * j) for i in range(10) for j in range(6)]
    info = {}
    train, test = TT.time_split(samples, info=info)
    assert info["single_block_variants_held_out_whole"] == 2 and len({s["font"] for s in test}) == 2
    assert not ({s["font"] for s in test} & {s["font"] for s in train})


def test_leave_face_out_removes_every_glyph_of_every_font_of_the_face():
    gs = [("img", "1", "x", f) for f in ("a", "b", "c", "d") for _ in range(2)]
    out = TT.leave_face_out(gs, ["a", "b"])                                      # the face renders on two fonts: both go
    assert {g[3] for g in out} == {"c", "d"} and len(out) == 4
    assert TT.leave_face_out(gs, []) == gs


def test_faces_of_maps_fonts_and_defaults_to_one_face_per_font():
    assert TT.faces_of(["a", "b", "c"], {"b": "a"}) == {"a": "a", "b": "a", "c": "c"}
    assert TT.faces_of(["a", "b"]) == {"a": "a", "b": "b"}


def test_min_agree_drops_training_frames_the_baseline_reader_mostly_missed(capture_run, tmp_path):
    out, _ = capture_run
    samples = TT.load_index([out])
    assert {s["frame_agree"] for s in samples} - {8}                  # the fixture really has frames below full agreement
    train, test = TT.time_split(samples)
    want = sum(1 for s in train if s["frame_agree"] < 6)
    assert want > 0
    m0, m1 = str(tmp_path / "m0"), str(tmp_path / "m1")
    TT.main(["--crops", out, "--out", m0, "--no-font-split"])
    TT.main(["--crops", out, "--out", m1, "--no-font-split", "--min-agree", "6"])
    r0, r1 = (json.load(open(os.path.join(m, "report.json"))) for m in (m0, m1))
    assert r0["train_dropped_min_agree"] == 0 and r1["train_dropped_min_agree"] == want
    assert r1["n_train"] == r0["n_train"] - want and r1["n_test"] == r0["n_test"]


def test_face_split_leaves_out_every_font_of_a_face_and_reports_the_mapping(capture_run, tmp_path):
    out, _ = capture_run
    fonts = sorted({T.FONT_KEYS[c[0]] for c in CELLS})
    mapping = {f: ("twin" if f in fonts[:2] else f) for f in fonts}
    fj = tmp_path / "faces.json"
    fj.write_text(json.dumps(mapping))
    TT.main(["--crops", out, "--out", str(tmp_path / "m"), "--faces", str(fj)])
    rep = json.load(open(str(tmp_path / "m" / "report.json")))
    assert rep["faces"] == TT.faces_of(fonts, mapping) and rep["n_faces"] == len(fonts) - 1
    assert set(rep["font_split"]["face"]) == set(mapping.values())
    assert rep["font_split_left_out"]["twin"] == fonts[:2]                       # both fonts of the face were left out of the templates
    for fc, left in rep["font_split_left_out"].items():                          # the template set that was built holds no glyph of the left-out face
        have = set(rep["font_split_template_fonts"][fc])
        assert have and not (have & set(left)), (fc, have, left)
    assert not (set(rep["font_split_template_fonts"]["twin"]) & set(fonts[:2]))
    assert all(rep["font_split_left_out"][f] == [f] for f in fonts[2:])
    assert rep["font_split"]["face"]["twin"]["n"] == rep["font_split"]["font"][fonts[0]]["n"] + rep["font_split"]["font"][fonts[1]]["n"]
    md = open(str(tmp_path / "m" / "report.md")).read()
    assert "faces (%d distinct" % (len(fonts) - 1) in md and "twin" in md and "by face" in md


def test_train_templates_end_to_end_and_pooled_templates_load_in_ocr(capture_run, tmp_path):
    out, _ = capture_run
    model = str(tmp_path / "model")
    TT.main(["--crops", out, "--out", model, "--no-font-split"])
    rep = json.load(open(os.path.join(model, "report.json")))
    allr = rep["time_split"]["all"]
    assert rep["n_test"] > 20 and rep["glyph_crops_used"] > 50
    assert allr["pooled"] >= allr["before"] - 2.0, allr   # templates from real crops must not make held-out reads worse
    z = np.load(os.path.join(model, "templates_pooled.npz"))
    base = np.load(ocr.TEMPLATE_NPZ)
    assert len(z["l"]) > len(base["l"]) and "base" in set(z["fam"])
    p = ocr.Pipeline(1, templates=os.path.join(model, "templates_pooled.npz"))
    assert p.reader.clf.v.shape[0] == len(z["l"])
    assert os.path.exists(os.path.join(model, "report.md"))


def test_font_split_reports_unseen_fonts(capture_run, tmp_path):
    out, _ = capture_run
    model = str(tmp_path / "m2")
    TT.main(["--crops", out, "--out", model])
    rep = json.load(open(os.path.join(model, "report.json")))
    assert set(rep["font_split"]["font"]) >= {T.FONT_KEYS[c[0]] for c in CELLS}
    assert not [f for f in os.listdir(model) if f.startswith("_loo")]


# ---------------------------------------------------------------- seven-segment reader
def _crops(r, font, layout, field, secs):
    L = ocr.load_layout(layout)
    r.set_variant(font, "classic", layout)
    out = []
    for s in secs:
        shot = r.shot(s * 1000 + 100)
        x, y, w, h = ocr.px(L["fields"][field]["roi"], shot.shape[1], shot.shape[0])
        out.append((s, shot[y:y + h, x:x + w].copy()))
    return out


SECS = [1_760_000_000 + 37 * i for i in range(16)]


@pytest.mark.parametrize("layout", [1, 4])
def test_seg7_reader_reads_segment_digits(sim, layout):
    r = sim(layout)
    ok = n = 0
    for field in ("hr", "spo2", "etco2", "rr", "temp"):
        for s, crop in _crops(r, "seg7", layout, field, SECS):
            res = ocr.seg7_read(crop)
            tr = T.truth_fields(s)[field]
            n += 1
            ok += res is not None and ocr.parse_value(field, res[0]) == tr
    assert ok / n >= 0.9, (ok, n)


def test_seg7_gate_rejects_other_fonts_and_the_gate_bites(sim, monkeypatch):
    r = sim(1)
    crops = [c for f in ("sans", "serif", "mono", "impact", "courier", "verdana") for _, c in _crops(r, f, 1, "hr", SECS[:8])]
    # a fixed-pitch font may pass the gate, but then its reading must be right (never accepted-and-wrong)
    wrong0 = 0
    for f in ("sans", "serif", "mono", "impact", "courier", "verdana"):
        for s, c in _crops(r, f, 1, "hr", SECS[:8]):
            res = ocr.seg7_read(c)
            wrong0 += res is not None and ocr.parse_value("hr", res[0]) != T.truth_fields(s)["hr"]
    assert wrong0 == 0 and crops
    # mutant: a wide-open gate lets ordinary fonts through, and then the readings are wrong - the gate is what protects them
    monkeypatch.setattr(ocr, "SEG7_GATE", 99.0)
    monkeypatch.setattr(ocr, "SEG7_CONF", 0.0)
    wrong = 0
    for f in ("sans", "serif", "mono", "impact", "courier", "verdana"):
        for s, c in _crops(r, f, 1, "hr", SECS[:8]):
            res = ocr.seg7_read(c)
            wrong += res is not None and ocr.parse_value("hr", res[0]) != T.truth_fields(s)["hr"]
    assert wrong >= 10


def test_pipeline_reads_a_seg7_screen_end_to_end(sim):
    import evaluate
    import series
    rows = series.run_series(sim(1), ocr.Pipeline(1), "clean", starts=[1_760_000_011], length=10)
    r = sim(1)
    r.set_variant("seg7", "classic", 1)
    rows = series.run_series(r, ocr.Pipeline(1), "clean", starts=[1_760_000_011], length=10)
    e = evaluate.evaluate(rows)
    for f in ("hr", "spo2", "etco2", "rr", "temp", "nibp_dia"):
        assert e["fields"][f]["exact_pct"] >= 80, (f, e["fields"][f])


# ---------------------------------------------------------------- grid handshake + rolling-agreement floor (fix1)
class _FakeProc:
    """Stands in for FrameProcessor: every frame 'saved', baseline agreement chosen by the test."""
    def __init__(self, agree_of):
        self.agree_of = agree_of
        self.n = 0

    def raw_canonical(self, img):
        return img

    def process(self, img, ts, offset, canon=None):
        self.n += 1
        ok = self.agree_of(self.n)
        rec = {"type": "frame", "ts": ts, "dev": ts, "variant": {"idx": 0, "font": 0, "theme": 0, "layout": 1, "font_key": "helv",
                                                                   "theme_key": "classic", "family": "t"},
               "alarm": None, "fields": {f: {"label": "1", "agree": ok} for f in ("hr", "spo2")}}
        return rec, [], True


def _frames(n):
    return ((1000.0 + i, np.zeros((4, 4, 3), np.uint8)) for i in range(n))


def test_capture_refuses_a_page_with_a_different_grid(tmp_path):
    with pytest.raises(C.GridMismatch) as e:
        C.run(_frames(5), str(tmp_path / "o"), "x", 30, offset="0", grid=260, processor=_FakeProc(lambda n: True))
    assert "260" in str(e.value) and str(T.GRID_K) in str(e.value)
    assert not os.path.exists(str(tmp_path / "o" / "index.jsonl"))          # refused before anything was written
    s = C.run(_frames(5), str(tmp_path / "ok"), "x", 30, offset="0", grid=T.GRID_K, processor=_FakeProc(lambda n: True))
    assert s["stats"]["saved_frames"] == 5
    head = json.loads(open(str(tmp_path / "ok" / "index.jsonl")).readline())
    assert head["type"] == "session" and head["grid"] == T.GRID_K


def test_cli_requires_the_grid_and_refuses_a_wrong_one(tmp_path):
    with pytest.raises(SystemExit):
        C.main(["--device", "/dev/null", "--cam", "x", "--cycle", "30", "--out", str(tmp_path / "a")])
    with pytest.raises(SystemExit) as e:
        C.main(["--device", "/dev/null", "--cam", "x", "--cycle", "30", "--out", str(tmp_path / "b"), "--grid", "260"])
    assert "grid mismatch" in str(e.value)


def test_capture_stops_when_rolling_baseline_agreement_is_below_the_floor(tmp_path):
    # healthy for 120 frames, then the labels go wrong (e.g. wrong grid / offset): must stop within the 200-frame window logic
    out = str(tmp_path / "o")
    with pytest.raises(C.LowAgreement) as e:
        C.run(_frames(1000), out, "x", 30, offset="0", grid=T.GRID_K, roll_frames=200, min_agree_pct=50.0,
              processor=_FakeProc(lambda n: n <= 120))
    assert "below the 50% floor" in str(e.value)
    last = json.loads(open(os.path.join(out, "index.jsonl")).read().strip().splitlines()[-1])
    assert last["type"] == "session_end" and "aborted" in last
    assert 200 < last["stats"]["saved_frames"] < 400            # stopped once the window was full of bad frames, not at the end
    # a healthy run (80% agreement) is not stopped, and --min-baseline-agree 0 disables the check
    s = C.run(_frames(400), str(tmp_path / "h"), "x", 30, offset="0", grid=T.GRID_K, processor=_FakeProc(lambda n: n % 5 != 0))
    assert s["stats"]["saved_frames"] == 400
    s = C.run(_frames(400), str(tmp_path / "z"), "x", 30, offset="0", grid=T.GRID_K, min_agree_pct=0, processor=_FakeProc(lambda n: False))
    assert s["stats"]["saved_frames"] == 400


def test_page_shows_k_in_the_corner_code_and_flags_a_different_grid(sim):
    r = sim(1)
    r.page.goto("file://" + HTML + "?t=0&cycle=30")
    assert r.page.evaluate("SIM.gridOk") is True
    r.page.evaluate("SIM.render(1760000123000)")
    code = r.page.evaluate("document.getElementById('vcode').textContent")
    assert code.endswith(" K%d" % T.GRID_K) and r.page.evaluate("SIM.grid.K") == T.GRID_K
    r.page.goto("file://" + HTML + "?t=0&cycle=30&grid=%d" % T.GRID_K)
    assert r.page.evaluate("SIM.gridOk") is True
    r.page.goto("file://" + HTML + "?t=0&cycle=30&grid=260")
    assert r.page.evaluate("SIM.gridOk") is False
    r.page.evaluate("SIM.render(1760000123000)")
    assert "GRID?" in r.page.evaluate("document.getElementById('vcode').textContent")
    r.page.goto("file://" + HTML + "?t=0&layout=1")      # leave the shared page as it was for the following tests


# ---------------------------------------------------------------- offset gate margin (perfect reader, no browser)
class _PerfectReader(C.FrameProcessor):
    """canon = the device second the frame shows; the 'reader' returns that second's truth, so only the offset scoring is under test."""
    def __init__(self):
        self.cycle, self.layouts = 30, {}

    def raw_canonical(self, img):
        return img

    def read_fields(self, canon, lid):
        return T.truth_fields(int(canon)), None


def _window(base, fps, n=40, off_true=-0.375):
    return [(base + i / fps - off_true, int(base + i / fps)) for i in range(n)]


def test_offset_gate_refuses_a_flat_window_that_picks_an_offset_2_s_off_and_accepts_a_healthy_one():
    p = _PerfectReader()
    off, sc, mx, far = p.estimate_offset(_window(1003430, 2.0), 30.0)           # found by search: the winner is 1.75 s from the truth
    assert 1.0 < abs(off + 0.375) < 2.05 and (sc - far) / mx < 0.03, (off, sc, far, mx)
    with pytest.raises(RuntimeError, match="margin"):
        C.run(((t, c) for t, c in _window(1003430, 2.0)), "/tmp/_nope_gate", "x", 30, offset="auto", calib_frames=40, processor=p)
    shutil.rmtree("/tmp/_nope_gate", ignore_errors=True)
    off, sc, mx, far = p.estimate_offset(_window(2_000_000, 1.0), 30.0)         # healthy
    assert abs(off + 0.375) <= 0.75 and (sc - far) / mx >= 0.03, (off, sc, far, mx)


def test_offset_gate_compares_offsets_06_to_2_s_away_and_the_margin_flag_bites():
    p = _PerfectReader()
    win = _window(2_000_000, 1.0)
    off, sc, mx, far = p.estimate_offset(win, 30.0)
    # independent scoring: perfect reader, so a frame scores a field when truth(floor(ts+o)) equals truth of the second it shows
    offs = np.arange(-30, 30 + 1e-9, 0.25)
    score = np.array([sum(sum(1 for f in ocr.FIELDS if T.truth_fields(int(np.floor(ts + o)))[f] == T.truth_fields(d)[f]) for ts, d in win)
                      for o in offs])
    plateau = offs[score >= score.max() - 1e-9]
    assert score.max() == sc
    band = score[((offs < plateau[0] - 0.6 + 1e-9) | (offs > plateau[-1] + 0.6 - 1e-9))]
    assert far == band.max()                                            # the 0.6-2 s band is included in the comparison
    old = score[np.abs(offs - off) > 2.0].max()                         # what the old gate compared against
    assert far > old, (far, old)                                        # the old gate would have seen a lower, easier competitor
    ok = lambda frac: C.run(((t, c) for t, c in win), "/tmp/_nope_gate2", "x", 30, offset="auto", calib_frames=40,
                            processor=_PerfectReader(), min_margin_frac=frac, min_agree_pct=0)
    try:
        shutil.rmtree("/tmp/_nope_gate2", ignore_errors=True)
        with pytest.raises(RuntimeError, match="margin"):
            ok((sc - far) / mx + 0.05)                                  # asking for more margin than the window has -> refused
    finally:
        shutil.rmtree("/tmp/_nope_gate2", ignore_errors=True)


def _non_seg7_crops(out):
    for line in open(os.path.join(out, "index.jsonl")):
        r = json.loads(line)
        if r["type"] != "frame" or r["variant"]["font_key"] == "seg7":
            continue
        for f, e in r["fields"].items():
            if "file" in e:
                yield cv2.imread(os.path.join(out, e["file"])), f, e["label"]


def test_seg7_gate_false_accept_rate_on_ordinary_fonts_is_under_1_percent(capture_run, monkeypatch):
    out, _ = capture_run
    crops = list(_non_seg7_crops(out))
    assert len(crops) > 300
    acc = lambda: sum(1 for img, f, lab in crops if ocr.seg7_read(img) is not None)
    new = acc()
    assert new / len(crops) < 0.01, (new, len(crops))
    monkeypatch.setattr(ocr, "SEG7_GATE", 0.9)         # the gate before this fix: cost <= 0.9, no confidence floor
    monkeypatch.setattr(ocr, "SEG7_CONF", 0.0)
    old = acc()
    assert old / len(crops) > 0.01 and old > new, (old, new, len(crops))


# ---------------------------------------------------------------- one malformed read must not end a capture (fix2)
def _legacy_parse_value(field, text):
    """parse_value as it was before fix2 (raises on '36..7'), to prove the capture guard works even if a reader bug comes back."""
    if not text:
        return None
    if field == "temp":
        d = text.replace(".", "")
        if len(d) < 2:
            return None
        return int(d[:-1]) + int(d[-1]) / 10.0 if "." not in text else float(text)
    return int(text.replace(".", ""))


class _OnceBadProc(C.FrameProcessor):
    """The real FrameProcessor.process/read_fields on a blank canonical screen; the reader returns '36..7' once (all ROIs of
    the 5th frame it is asked about), '1' otherwise."""
    def __init__(self, text="36..7"):
        super().__init__(30)
        self.reader = type("R", (), {"calls": 0, "text": text, "read_roi": None})()
        outer = self

        def read_roi(roi):
            outer.reader.calls += 1
            n = len(C.FIELDS)      # every ROI of the 5th frame read reads the bad text (only temp can raise on it)
            return (outer.reader.text if 4 * n < outer.reader.calls <= 5 * n else "1"), 1.0
        self.reader.read_roi = read_roi

    def raw_canonical(self, img):
        return np.zeros((ocr.CANON_H, ocr.CANON_W, 3), np.uint8)


def _span_frames(n):
    return ((1000.0 + 10.0 * i, np.zeros((4, 4, 3), np.uint8)) for i in range(n))


def test_run_completes_and_counts_a_frame_whose_processing_raised(tmp_path, monkeypatch):
    monkeypatch.setattr(ocr, "parse_value", _legacy_parse_value)          # the reader bug is back: '36..7' raises ValueError
    out = str(tmp_path / "o")
    s = C.run(_span_frames(30), out, "x", 30, offset="0", grid=T.GRID_K, min_agree_pct=0, processor=_OnceBadProc())
    rows = [json.loads(l) for l in open(os.path.join(out, "index.jsonl"))]
    assert rows[-1]["type"] == "session_end" and rows[-1]["stats"]["frame_errors"] == 1 and s["stats"]["frame_errors"] == 1
    assert s["stats"]["saved_frames"] >= 5 and s["stats"]["frames_in"] == 30          # the frames after the bad one were still processed


def test_run_with_the_fixed_parse_value_reads_the_malformed_text_as_a_miss(tmp_path):
    out = str(tmp_path / "o")
    s = C.run(_span_frames(30), out, "x", 30, offset="0", grid=T.GRID_K, min_agree_pct=0, processor=_OnceBadProc("36..7"))
    assert s["stats"]["frame_errors"] == 0 and s["stats"]["saved_frames"] >= 5


class _AlwaysRaises(_FakeProc):
    def process(self, img, ts, offset, canon=None):
        raise ValueError("boom")


def test_run_stops_after_the_frame_error_cap_and_still_writes_session_end(tmp_path):
    out = str(tmp_path / "o")
    with pytest.raises(C.TooManyFrameErrors, match="frame errors"):
        C.run(_frames(50), out, "x", 30, offset="0", grid=T.GRID_K, max_frame_errors=10, processor=_AlwaysRaises(lambda n: True))
    last = json.loads(open(os.path.join(out, "index.jsonl")).read().splitlines()[-1])
    assert last["type"] == "session_end" and last["stats"]["frame_errors"] == 11 and "frame errors" in last["aborted"]
    # cap 0 = no cap: all 50 frames are counted, the run completes
    s = C.run(_frames(50), str(tmp_path / "n"), "x", 30, offset="0", grid=T.GRID_K, max_frame_errors=0, processor=_AlwaysRaises(lambda n: True))
    assert s["stats"]["frame_errors"] == 50


# ---------------------------------------------------------------- ?faces=1 page mode (display-device font sheet)
def test_faces_page_mode_lists_every_font_stack_and_is_absent_by_default():
    try:
        import capture
        r = capture.SimRenderer(1)
    except Exception as e:
        pytest.skip("headless Chromium unusable here: %s" % str(e).splitlines()[0])
    try:
        html = os.path.join(os.path.dirname(C.__file__), "sim", "index.html")
        r.page.goto("file://" + html + "?t=0")
        assert r.page.evaluate("document.getElementById('faces')") is None
        r.page.goto("file://" + html + "?t=0&faces=1")
        rows = r.page.evaluate("Array.from(document.querySelectorAll('#faces .facerow')).map(e => e.dataset.font)")
        assert rows == r.page.evaluate("SIM.fonts") and len(rows) == 13
        box = r.page.evaluate("Array.from(document.querySelectorAll('#faces .facedigits')).map(e => { const b = e.getBoundingClientRect(); return [b.width, b.height]; })")
        assert all(w > 100 and h > 8 for w, h in box)
        assert r.page.evaluate("document.querySelector('#faces .facedigits').textContent").startswith("0123456789")
    finally:
        r.close()


# ---------------------------------------------------------------- fix3: oref3 findings 1, 2, 3, 5
def test_face_split_build_set_input_holds_no_glyph_of_the_left_out_face(capture_run, tmp_path, monkeypatch):
    out, _ = capture_run
    fonts = sorted({T.FONT_KEYS[c[0]] for c in CELLS})
    fj = tmp_path / "faces.json"
    fj.write_text(json.dumps({f: ("twin" if f in fonts[:2] else f) for f in fonts}))
    calls = []
    real = TT.build_set

    def spy(base, gs, cap, seed=0):
        calls.append({g[3] for g in gs})
        return real(base, gs, cap, seed)
    monkeypatch.setattr(TT, "build_set", spy)
    TT.main(["--crops", out, "--out", str(tmp_path / "m"), "--faces", str(fj)])
    rep = json.load(open(str(tmp_path / "m" / "report.json")))
    for fc, left in rep["font_split_left_out"].items():          # what build_set actually received, not what the report says
        want = set(fonts) - set(left)
        assert any(c == want for c in calls), (fc, left, calls)


def test_main_forwards_max_frame_errors_and_the_rolling_flags_to_run(tmp_path, monkeypatch):
    got = {}

    def fake_run(src, out, cam, cycle, offset, unc, calib, **kw):
        got.update(kw)
        return {"type": "session_end"}
    monkeypatch.setattr(C, "run", fake_run)
    monkeypatch.setattr(C, "find_video_device", lambda port: "/dev/video0")
    monkeypatch.setattr(C, "set_controls", lambda dev: {"ok": True, "msg": ""})
    monkeypatch.setattr(C, "camera_source", lambda dev, minutes, fps: iter(()))
    base = ["--device", "/dev/null", "--cam", "x", "--cycle", "30", "--out", str(tmp_path / "o"), "--grid", str(T.GRID_K)]
    C.main(base + ["--max-frame-errors", "7", "--min-baseline-agree", "63"])
    assert got["max_frame_errors"] == 7 and got["min_agree_pct"] == 63.0 and got["roll_no_screen"] is True
    C.main(base + ["--max-frame-errors", "0", "--no-roll-no-screen"])
    assert got["max_frame_errors"] == 0 and got["roll_no_screen"] is False


class _NoScreenProc(_FakeProc):
    """Healthy reads until frame `lost`, then the screen is not found (process returns no record)."""
    def __init__(self, lost):
        super().__init__(lambda n: True)
        self.lost = lost

    def process(self, img, ts, offset, canon=None):
        if self.n >= self.lost:
            self.n += 1
            return None, [], False
        return super().process(img, ts, offset, canon)


def test_rolling_floor_counts_frames_where_the_screen_was_not_found(tmp_path):
    out = str(tmp_path / "o")
    with pytest.raises(C.LowAgreement) as e:
        C.run(_frames(1000), out, "x", 30, offset="0", grid=T.GRID_K, roll_frames=200, min_agree_pct=50.0, processor=_NoScreenProc(150))
    assert "below the 50% floor" in str(e.value) and "lost the screen" in str(e.value)
    last = json.loads(open(os.path.join(out, "index.jsonl")).read().splitlines()[-1])
    assert last["type"] == "session_end" and "aborted" in last
    assert last["stats"]["no_screen"] > 0 and last["stats"]["frames_in"] < 400          # tripped soon after the loss, not at the end
    # flag off = saved frames only: the same capture runs to the end
    s = C.run(_frames(1000), str(tmp_path / "q"), "x", 30, offset="0", grid=T.GRID_K, roll_frames=200, min_agree_pct=50.0,
              roll_no_screen=False, processor=_NoScreenProc(150))
    assert s["stats"]["frames_in"] == 1000 and s["stats"]["no_screen"] == 850
    # a few lost frames (a hand in front of the camera) do not trip it
    s = C.run(_frames(400), str(tmp_path / "r"), "x", 30, offset="0", grid=T.GRID_K, processor=_FakeProc(lambda n: True))
    assert s["stats"]["no_screen"] == 0


class _PatternProc(_FakeProc):
    """Healthy reads, except frame n gets `kind(n)`: None = ok, 'lost' = screen not found, 'ambiguous' = screen seen, no label."""
    def __init__(self, kind):
        super().__init__(lambda n: True)
        self.kind = kind

    def process(self, img, ts, offset, canon=None):
        k = self.kind(self.n)
        if k is None:
            return super().process(img, ts, offset, canon)
        self.n += 1
        return None, [], k == "ambiguous"


def test_ambiguous_frames_are_counted_as_ambiguous_and_never_enter_the_rolling_floor(tmp_path):
    # every other frame is ambiguous (a --cycle 2 capture sits near a slot edge half the time): healthy reads, must not abort
    s = C.run(_frames(1000), str(tmp_path / "a"), "x", 30, offset="0", grid=T.GRID_K, roll_frames=200, min_agree_pct=50.0,
              processor=_PatternProc(lambda n: "ambiguous" if n % 2 else None))
    assert s["stats"]["frames_in"] == 1000 and s["stats"]["ambiguous"] == 500 and s["stats"]["no_screen"] == 0
    assert s["stats"]["saved_frames"] == 500


def test_rolling_floor_trips_on_a_partial_screen_loss(tmp_path):
    # 3 of every 5 frames lose the screen, the other 2 read perfectly: 40% of the window agrees -> below the 50% floor
    out = str(tmp_path / "o")
    with pytest.raises(C.LowAgreement) as e:
        C.run(_frames(2000), out, "x", 30, offset="0", grid=T.GRID_K, roll_frames=200, min_agree_pct=50.0,
              processor=_PatternProc(lambda n: "lost" if n % 5 < 3 else None))
    assert "lost the screen" in str(e.value)
    assert json.loads(open(os.path.join(out, "index.jsonl")).read().splitlines()[-1])["stats"]["frames_in"] < 400
    # 1 of every 5 lost is fine (80% agree)
    s = C.run(_frames(600), str(tmp_path / "ok"), "x", 30, offset="0", grid=T.GRID_K, roll_frames=200, min_agree_pct=50.0,
              processor=_PatternProc(lambda n: "lost" if n % 5 == 0 else None))
    assert s["stats"]["frames_in"] == 600 and s["stats"]["no_screen"] == 120


def test_a_600_s_visit_is_cut_into_blocks_of_at_least_block_s_and_never_the_last_piece_short():
    fr = [("d", float(t)) for t in range(0, 601)]                                   # one visit, 1 fps, 600 s
    bl = TT._blocks(fr)
    assert len(bl) > 1 and sum(len(b) for b in bl) == 601                          # cut, and no frame lost or doubled
    assert all(b[-1][1] - b[0][1] >= TT.BLOCK_S for b in bl)                       # every piece spans >= block_s (incl. the tail)
    assert all(b[i + 1][1] - b[i][1] == 1 for b in bl for i in range(len(b) - 1))   # contiguous
    assert [b[0] for b in bl[1:]] == [fr[sum(len(x) for x in bl[:i + 1])] for i in range(len(bl) - 1)]   # pieces abut in order
    assert max(b[-1][1] - b[0][1] for b in bl) < 2 * TT.BLOCK_S + 1
    samples = [_sample("a", t) for t in range(0, 601)] + [_sample("b", 5000 + t) for t in range(0, 601)]
    info = {}
    train, test = TT.time_split(samples, info=info)
    assert info["blocks"] == len(bl) * 2 and info["block_span_s"]["max"] < 2 * TT.BLOCK_S + 1
    assert {s["font"] for s in train} == {"a", "b"}                                 # a cut visit keeps train data


def test_split_never_holds_out_more_than_1_25x_the_target_when_a_block_would_overshoot():
    # one variant: blocks of 10 / 10 / 10 / 100 frames (hours apart); target 20% of 130 = 26. Held-out walks later-first:
    # the two latest 10-frame blocks are taken (20 < 26); the 100-frame block would overshoot the 1.25x cap, so it is skipped
    # (a big block that fits no cap stays in train); the earliest 10-frame block still fits and is taken.
    def visit(base, n):
        return [_sample("a", base + i) for i in range(n)]
    samples = visit(0, 10) + visit(5000, 100) + visit(10000, 10) + visit(15000, 10)
    info = {}
    train, test = TT.time_split(samples, info=info)
    # later-first: 10 (15000) and 10 (10000) taken (20 < 26); the 100 block would reach 120 > 1.25*26 -> skipped; the 10 block at 0
    # fits (30 <= 32.5) and is taken (3 of 4 blocks, one stays in train)
    assert {s["ts"] for s in test} == {float(t) for t in list(range(15000, 15010)) + list(range(10000, 10010)) + list(range(0, 10))}
    assert len(test) == 30 and sum(1 for s in train if 5000 <= s["ts"] < 5100) == 100
    assert 1.25 * 0.2 * len(samples) < 120                                           # the skipped block really was over the cap


def test_split_never_holds_out_the_whole_data_set():
    samples = [_sample("a", t) for t in range(0, 130, 5)]                           # a single variant, a single block
    info = {}
    train, test = TT.time_split(samples, info=info)
    assert test == [] and len(train) == len(samples)
    two = samples + [_sample("b", 5000 + t) for t in range(0, 130, 5)]
    train, test = TT.time_split(two, info={})
    assert test and train and {s["font"] for s in test} != {"a", "b"}


def test_real_process_returns_screen_found_true_for_an_ambiguous_frame_and_false_for_a_lost_one():
    """VERDICT-oref5 F3: the floor tests use fake processors; this runs the real FrameProcessor.process()."""
    p = C.FrameProcessor(30)
    canon = np.zeros((720, 1280, 3), np.uint8)
    rec, crops, found = p.process(None, 29.4, 0, canon)              # dev 29.4 +- unc straddles the cycle-30 slot edge: ambiguous
    assert rec is None and crops == [] and found is True            # screen seen, no label: NOT a lost screen
    rec, crops, found = p.process(np.zeros((720, 1280, 3), np.uint8), 5.0, 0, None)   # a black frame: no screen to find
    assert rec is None and crops == [] and found is False
