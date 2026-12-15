"""Family-v screen styles (layouts 5-10): JS/Python agreement per family, layout JSON vs page geometry, text clear of the
ROIs, letterbox aspect, palette/style variety, cycle coverage, OCR accuracy on synthetic frames, capture_train per family,
and the no-vendor-names rule."""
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
import series
import synth_crops as S
import truth as T

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
HTML = os.path.join(ROOT, "sim", "index.html")
V_LAYOUTS = list(range(T.V_FIRST, T.N_LAYOUTS + 1))


def _js_src():
    src = open(HTML).read()
    a, b = src.index("function h32"), src.index("function truth")
    c, d = src.index("var NLAYOUT="), src.index("var P=new URLSearchParams")
    return src[a:b] + "\n" + src[c:d]


def _node(tmp_path, secs, n):
    node = shutil.which("node")
    if not node:
        pytest.skip("node not installed")
    js = _js_src() + ("\nconst secs=%s;console.log(JSON.stringify(secs.map(s=>{const v=variantAt(s,%d);"
                      "return {idx:v.idx,font:v.font,theme:v.theme,layout:v.layout,code:variantCode(v),style:vStyle(v.font,v.theme,v.layout)};})));"
                      % (json.dumps(secs), n))
    f = tmp_path / "s.js"
    f.write_text(js)
    return json.loads(subprocess.run([node, str(f)], capture_output=True, text=True, check=True).stdout)


def _family_secs(family, n, count):
    """Timestamps whose slot belongs to `family`: slot edges (both sides) + mid-slot + a few far-future ones."""
    secs, k = [], 0
    while len(secs) < count:
        v = T.variant_at(k * n, n)
        if v["family"] == family:
            secs += [k * n - 1, k * n, k * n + 1, k * n + n // 2] if k else [0, 1, n // 2]
        k += 1
    return secs[:count]


@pytest.mark.parametrize("family", ["t", "v"])
def test_js_and_python_agree_on_600_timestamps_per_family_incl_edges(tmp_path, family):
    """>= 600 timestamps whose slot is in `family` (slot edges: last second of the previous slot, first, mid; plus random)."""
    rnd = random.Random(5)
    total = 0
    for n in (7, 30):
        secs = _family_secs(family, n, 330)
        while sum(T.variant_at(s, n)["family"] == family for s in secs) < 330 + 30:
            s = rnd.randrange(0, 2_000_000_000)
            if T.variant_at(s, n)["family"] == family:
                secs.append(s)
        out = _node(tmp_path, secs, n)
        for s, o in zip(secs, out):
            v = T.variant_at(s, n)
            assert (o["idx"], o["font"], o["theme"], o["layout"], o["code"]) == (v["idx"], v["font"], v["theme"], v["layout"], v["code"]), s
            if v["family"] == "v":
                st = T.v_style(v["font"], v["theme"], v["layout"])
                assert o["style"] == st, s
            total += v["family"] == family
    assert total >= 600


def test_every_cell_js_vstyle_equals_python_for_the_whole_v_grid(tmp_path):
    node = shutil.which("node")
    if not node:
        pytest.skip("node not installed")
    cells = [[f, t, l] for l in V_LAYOUTS for t in range(len(T.THEME_KEYS)) for f in range(len(T.FONT_KEYS))]
    js = _js_src() + "\nconsole.log(JSON.stringify(%s.map(c=>vStyle(c[0],c[1],c[2]))));" % json.dumps(cells)
    f = tmp_path / "g.js"
    f.write_text(js)
    got = json.loads(subprocess.run([node, str(f)], capture_output=True, text=True, check=True).stdout)
    assert len(cells) == 6 * 13 * 5
    for c, g in zip(cells, got):
        assert g == T.v_style(*c), c


def test_grid_covers_old_and_new_cells_and_is_a_bijection():
    assert T.GRID_K == 13 * 5 * 10 == 650 and T.N_LAYOUTS == 10
    seen = set()
    for i in range(T.GRID_K):
        v = T.variant_at(i * 3, 3)
        seen.add((v["font"], v["theme"], v["layout"]))
        assert T.slot_of_cell(v["font"], v["theme"], v["layout"]) == i
    assert len(seen) == T.GRID_K
    assert {l for _, _, l in seen} == set(range(1, 11))
    assert {T.variant_at(i, 1)["family"] for i in range(T.GRID_K)} == {"t", "v"}
    assert sum(T.variant_at(i, 1)["family"] == "v" for i in range(T.GRID_K)) == 6 * 13 * 5


def test_style_flags_have_variety_and_distinct_main_colours():
    cols, grid, mono, border, keys = set(), set(), set(), set(), set()
    for l in V_LAYOUTS:
        for t in range(5):
            for f in range(13):
                s = T.v_style(f, t, l)
                assert len({s["col"]["hr"], s["col"]["spo2"], s["col"]["nibp"]}) == 3
                cols |= set(s["col"].values())
                grid.add(s["grid"]); mono.add(s["mono"]); border.add(s["border"]); keys.add(s["keys"])
    assert cols == set(range(8)) and grid == {0, 1} and mono == {0, 1} and border == {0, 1, 2} and keys == {0, 1}
    assert len(T.PALETTE) == 8


def test_url_family_v_style_selects_layouts_5_to_10(sim):
    import capture
    r = sim(1)
    names = r.page.evaluate("SIM.vnames")
    assert names == T.V_STYLE_NAMES
    for i, k in enumerate(T.V_STYLE_KEYS):
        page = r.browser.new_page(viewport={"width": 640, "height": 360})
        for q in ("family=v&style=%s" % k, "family=v&style=%d" % (i + 1), "layout=%d" % (5 + i)):
            page.goto("file://" + HTML + "?t=0&" + q)
            assert page.evaluate("SIM.layout") == 5 + i, q
        page.close()


@pytest.mark.parametrize("lid", V_LAYOUTS)
def test_layout_json_matches_page_geometry_header_aspect_and_clears_text(sim, lid):
    r = sim(lid)
    doc = ocr.load_layout(lid)
    info = r.info()
    assert doc["family"] == "v" and info["family"] == "v" and doc["style"] == T.V_STYLE_NAMES[lid - 5]
    assert set(doc["fields"]) == set(ocr.FIELDS) and set(doc["alarm_boxes"]) == {"hr", "spo2", "nibp", "etco2", "rr", "temp"}
    cx, cy, cw, ch = doc["content"]                       # letterboxed content area, fractions of the 16:9 stage
    assert (cw * 1280) / (ch * 720) == pytest.approx(info["ar"], rel=0.004)
    assert doc["aspect"] == pytest.approx(info["ar"], abs=1e-3) and info["ar"] in (pytest.approx(4 / 3), pytest.approx(1.25), pytest.approx(1.6))
    assert cx > 0.02 and cx + cw < 0.98                    # bars left and right inside the bezel
    hdr = ocr.px(doc["header"])
    for f, spec in doc["fields"].items():
        assert not ocr._hits(ocr.px(spec["roi"]), hdr), f
    rects = r.rects()
    for k, b in rects.items():
        bx, by, bw, bh = [v / 100 for v in b["box"]]
        assert cx - 1e-3 <= bx and bx + bw <= cx + cw + 1e-3 and by >= cy - 1e-3        # tile inside the content area
        for f, (nx, ny, nw, nh) in b["num"].items():
            x, y, w, h = doc["fields"][f]["roi"]
            assert nx / 100 - 0.0051 <= x and x + w <= (nx + nw) / 100 + 0.0051, f
            assert ny / 100 - 1e-3 <= y and y + h <= (ny + nh) / 100 + 1e-3, f
            assert bx <= x and x + w <= bx + bw and by <= y and y + h <= by + bh
            assert nw * 1280 / (nh * 720) >= 1.65, f                                    # room for 3 digits (4 chars for temp)
    # no label / limit / paren / time / NIBP-slash text touches any ROI, for every font (glyph extents, not element boxes)
    js = """() => { const o=[]; document.querySelectorAll('.lbl,.vtxt,#slash').forEach(e=>{ if(!e.textContent.trim())return;
      const g=document.createRange(); g.selectNodeContents(e); const b=g.getBoundingClientRect(); o.push([e.textContent,b.left,b.top,b.right,b.bottom]);}); return o;}"""
    for font in T.FONT_KEYS:
        r.set_variant(font, "classic", lid)
        r.shot(1_760_000_123_000)
        texts = r.page.evaluate(js)
        assert texts
        for f, spec in doc["fields"].items():
            x, y, w, h = [v * s for v, s in zip(spec["roi"], (1280, 720, 1280, 720))]
            for t in texts:
                assert not (t[1] < x + w and x < t[3] and t[2] < y + h and y < t[4]), (lid, font, f, t)


@pytest.mark.parametrize("lid", V_LAYOUTS)
@pytest.mark.parametrize("size", [(1280, 720), (1024, 768), (1600, 900)])
def test_nibp_slash_ink_stays_out_of_every_roi(sim, lid, size):
    """Pixel check (not boxes): hide only the slash and diff the screenshots - zero changed pixels inside any field ROI."""
    r = sim(lid)
    r.page.set_viewport_size({"width": size[0], "height": size[1]})
    doc = ocr.load_layout(lid)
    try:
        for font in ("helv", "serif", "impact", "seg7"):
            r.set_variant(font, "classic", lid)
            r.page.evaluate("document.getElementById('slash').style.visibility='visible'")
            with_s = r.shot(1_760_000_123_000)
            r.page.evaluate("document.getElementById('slash').style.visibility='hidden'")
            without = r.shot(1_760_000_123_000)
            r.page.evaluate("document.getElementById('slash').style.visibility='visible'")
            ink = np.abs(with_s.astype(int) - without.astype(int)).max(axis=2) > 24
            assert ink.sum() > 40, (lid, font, "the slash must actually be drawn")
            for f, spec in doc["fields"].items():
                x, y, w, h = ocr.px(spec["roi"], with_s.shape[1], with_s.shape[0])
                assert not ink[y:y + h, x:x + w].any(), (lid, font, size, f, int(ink[y:y + h, x:x + w].sum()))
    finally:
        r.page.set_viewport_size({"width": 1280, "height": 720})


def test_every_v_style_font_theme_draws_digits_in_every_roi(sim):
    r = sim(5)
    for lid in V_LAYOUTS:
        L = ocr.load_layout(lid)
        for ti, f in enumerate(T.FONT_KEYS):
            for t in T.THEME_KEYS[ti % 5:ti % 5 + 1] + ["contrast"]:
                r.set_variant(f, t, lid)
                shot = r.shot(1_760_000_123_000)
                for fld, spec in L["fields"].items():
                    x, y, w, h = ocr.px(spec["roi"], shot.shape[1], shot.shape[0])
                    assert shot[y:y + h, x:x + w].max() - shot[y:y + h, x:x + w].min() > 60, (lid, f, t, fld)


def test_v_styles_show_their_distinguishing_features(sim):
    """Big numerics has far taller digits than normal; minitrends/multi-lead draw extra non-digit ink; letterbox bars are black."""
    r = sim(5)
    hh = {}
    for lid in V_LAYOUTS:
        r.set_variant("helv", "classic", lid)
        shot = r.shot(1_760_000_123_000)
        L = ocr.load_layout(lid)
        hh[lid] = L["fields"]["hr"]["roi"][3]
        cx, cy, cw, ch = L["content"]
        bar = shot[int(0.4 * 720):int(0.6 * 720), int(1280 * 0.015):int(1280 * (cx - 0.005))]   # left letterbox bar
        assert bar.max() < 12, lid
        assert len(r.page.evaluate("SIM.rects()")) == 6
    assert hh[8] > 1.5 * max(hh[5], hh[6], hh[7])
    r.set_variant("helv", "classic", 9)
    assert r.page.evaluate("LAYOUTS[9].boxes.hr.trend !== undefined && LAYOUTS[9].boxes.nibp.trend !== undefined")
    r.set_variant("helv", "classic", 10)
    assert r.page.evaluate("LAYOUTS[10].wavs.length") == 6
    assert {r.page.evaluate("LAYOUTS[%d].mapPos" % l) for l in V_LAYOUTS} == {"below", "beside"}


@pytest.mark.parametrize("lid", V_LAYOUTS)
def test_accuracy_clean_on_v_styles_for_four_fonts(sim, lid):
    r = sim(lid)
    ok = n = 0
    for font, theme in (("helv", "classic"), ("mono", "navy"), ("verdana", "amber"), ("seg7", "classic")):
        r.set_variant(font, theme, lid)
        pl = ocr.Pipeline(lid)
        for row in series.run_series(r, pl, "clean", length=8):
            tr = T.truth_fields(int(row["ts"]))
            assert row["alarm"] == tr["alarm"], (lid, font, row["ts"])      # red and yellow tile alarms are seen in every style
            for f in ocr.FIELDS:
                n += 1
                ok += row[f] is not None and abs(row[f] - tr[f]) < 1e-9
    assert ok / n >= 0.9, (lid, ok, n)


# ---------------------------------------------------------------- capture_train on v cells
V_CELLS = [(0, 0, 5), (3, 1, 6), (10, 2, 7), (7, 3, 8), (1, 4, 9), (11, 0, 10), (4, 0, 1), (6, 2, 3)]
CYCLE = 20
OFF_TRUE = 4.5


@pytest.fixture(scope="module")
def v_run(tmp_path_factory):
    try:
        import capture
        r = capture.SimRenderer(1, cycle=CYCLE)
    except Exception as e:
        pytest.skip("headless Chromium unusable here: %s" % str(e).splitlines()[0])
    out = str(tmp_path_factory.mktemp("vcap"))
    try:
        summ = C.run(S.frames_for(r, CYCLE, V_CELLS, 5, OFF_TRUE), out, "synth", CYCLE, offset=str(OFF_TRUE))
    finally:
        r.close()
    return out, summ


V_ONLY = [(0, 0, 5), (3, 1, 6), (10, 2, 7), (7, 3, 8), (1, 4, 9), (11, 0, 10)]


@pytest.fixture(scope="module")
def v_auto_run(tmp_path_factory):
    """--offset auto on family-v frames only (the other tests pass the true offset)."""
    try:
        import capture
        r = capture.SimRenderer(1, cycle=CYCLE)
    except Exception as e:
        pytest.skip("headless Chromium unusable here: %s" % str(e).splitlines()[0])
    out = str(tmp_path_factory.mktemp("vauto"))
    try:
        summ = C.run(S.frames_for(r, CYCLE, V_ONLY, 8, OFF_TRUE), out, "synth", CYCLE, offset="auto", calib_frames=40, min_margin_frac=0.03)
    finally:
        r.close()
    return out, summ


def test_auto_offset_is_recovered_on_family_v_frames(v_auto_run):
    out, summ = v_auto_run
    info = summ["offset_info"]
    assert info["mode"] == "auto" and abs(summ["offset"] - OFF_TRUE) <= 0.75, summ
    assert info["score"] - info["best_other"] >= 0.03 * info["max_score"], info          # the margin gate passed on v frames
    layouts = set()
    for line in open(os.path.join(out, "index.jsonl")):
        r = json.loads(line)
        if r["type"] == "frame":
            layouts.add(r["variant"]["layout"])
            assert r["variant"]["idx"] == T.variant_at(int(r["ts"] + OFF_TRUE), CYCLE)["idx"]
    assert layouts == {5, 6, 7, 8, 9, 10}


def test_capture_train_works_on_new_families_and_reports_per_family(v_run):
    out, summ = v_run
    assert summ["stats"]["saved_crops"] > 150
    assert set(summ["by_family"]) == {"t", "v"}
    assert summ["by_family"]["v"]["saved_frames"] > summ["by_family"]["t"]["saved_frames"]
    assert summ["by_family"]["v"]["baseline_agree_pct"] >= 70, summ["by_family"]
    seen = set()
    for line in open(os.path.join(out, "index.jsonl")):
        r = json.loads(line)
        if r["type"] != "frame":
            continue
        seen.add(r["variant"]["layout"])
        v = r["variant"]
        assert v["family"] == T.family_of(v["layout"])
        dev = r["ts"] + OFF_TRUE
        tr = T.truth_fields(int(dev))
        for f, e in r["fields"].items():
            assert float(e["label"]) == pytest.approx(tr[f])
    assert seen >= {5, 6, 7, 8, 9, 10}


def test_train_templates_reports_by_style_family(v_run, tmp_path):
    import train_templates as TT
    out, _ = v_run
    TT.main(["--crops", out, "--out", str(tmp_path / "m"), "--no-font-split"])
    rep = json.load(open(str(tmp_path / "m" / "report.json")))
    assert set(rep["time_split"]["style_family"]) <= {"t", "v"} and "v" in rep["time_split"]["style_family"]
    assert "by style_family" in open(str(tmp_path / "m" / "report.md")).read()


# ---------------------------------------------------------------- hard rule: nothing vendor-specific anywhere
def test_no_vendor_names_in_the_tool_tree():
    banned = ["mind" + "ray", "bene" + "view", "bene" + "vision", "phil" + "ips", "dr" + "ager", "drä" + "ger", "ni" + "hon", "koh" + "den", "space" + "labs",
              "dat" + "ex", "mas" + "imo", "ge health" + "care", "ed" + "an", "co" + "men", "con" + "tec", "mind" + "ray".upper()]
    hits = []
    for dp, dn, fs in os.walk(ROOT):
        dn[:] = [d for d in dn if d not in ("__pycache__", ".pytest_cache")]
        for f in fs:
            if f.endswith((".pyc", ".npz", ".png", ".jpg")):
                continue
            txt = open(os.path.join(dp, f), errors="ignore").read().lower()
            for b in banned:
                if b.lower() in txt:
                    hits.append((os.path.relpath(os.path.join(dp, f), ROOT), b))
    assert not hits, hits
    assert "TEST PATIENT 000" in open(HTML).read()


def test_faces_groups_fonts_that_render_the_same_face_on_this_box(sim):
    r = sim(1)
    faces = r.faces()
    assert set(faces) == set(T.FONT_KEYS) and faces["seg7"] == "seg7"
    assert all(faces[v] == v for v in set(faces.values()))                 # a face is named by a font that renders it
    assert all(faces[k] in T.FONT_KEYS for k in faces)
    # independent check of one grouped pair: same face -> identical pixels of the same digits, different faces -> they differ
    def px(font):
        r.page.set_content('<body style="margin:0;background:#fff"><div style="font:700 48px %s;color:#000;padding:8px">0123456789</div></body>'
                           % r.page.evaluate("f => SIM.fontStacks[SIM.fonts.indexOf(f)]", font).replace('"', "'"))
        return r.page.screenshot()
    grouped = [(k, v) for k, v in faces.items() if k != v]
    for k, v in grouped[:3]:
        assert px(k) == px(v), (k, v)
    for a, b in ((faces["serif"], faces["mono"]), (faces["helv"], faces["serif"])):
        assert a != b and px(a) != px(b)
    r.page.goto("file://" + HTML + "?layout=1&t=0")


def roi_margin(xs, ys, x, y, w, h):
    return [int(xs.min() - x), int(ys.min() - y), int(x + w - 1 - xs.max()), int(y + h - 1 - ys.max())]   # L, T, R, B (px; <0 = ink cut)


WORST = {"hr": "188", "spo2": "100", "nibp_sys": "188", "nibp_dia": "88", "nibp_map": "188", "etco2": "88", "rr": "88", "temp": "38.8"}
# per field, strings that push ink to each edge: widest (188/100/88), right-heavy glyphs (14, 7, 4), left-heavy (2, 6), tall (8, 0)
EDGE = {"hr": ["188", "100", "14", "47", "71", "66", "88"], "spo2": ["100", "99", "14", "47", "71", "88"], "nibp_sys": ["188", "104", "147", "71", "88"],
        "nibp_dia": ["88", "14", "47", "71", "60"], "nibp_map": ["188", "14", "47", "71", "88"], "etco2": ["88", "14", "47", "71", "10"],
        "rr": ["88", "14", "47", "71", "10"], "temp": ["38.8", "36.4", "37.1", "41.7", "34.1"]}
SIZES = [(1280, 720), (1600, 900), (1920, 1080)]   # the page letterboxes its 16:9 stage in other viewports; the layout's own aspect (16:9, 4:3, 5:4, 16:10) is part of the layout


@pytest.mark.parametrize("lid", list(range(1, T.N_LAYOUTS + 1)))
def test_every_number_box_and_its_worst_case_text_lies_inside_its_roi(sim, lid):
    """DEBUG-map root cause 1: the ROI must not be clipped into a number. For every layout (so every aspect: 16:9, 4:3, 5:4, 16:10),
    3 viewport sizes and every font: (a) each number box (rendered element) lies inside its layout-JSON ROI; (b) pixel check, per field in ITS OWN ROI - draw
    the worst-case strings (188 / 100 / 88 / 38.8) in every field, diff against the same frame with the numbers blanked, and
    every changed pixel (digit ink) must fall inside some ROI."""
    r = sim(lid)
    doc = ocr.load_layout(lid)
    boxes = r.page.evaluate("() => { const o = {}; for (const f of Object.keys(els)) { const b = els[f].getBoundingClientRect(); "
                            "o[f] = [b.left, b.top, b.right, b.bottom]; } return [innerWidth, innerHeight, o]; }")
    tol = 1.5 / 1280                      # sub-pixel rounding of the layout normalisation
    BAND_Y = 0.0187                       # vertical: the box may overlap the alarm band the exporter keeps clear of (export_layouts.MY);
    #                                       an 8% clip there costs no digit ink, and unclipping it lets red/yellow border ink in (hr 83.9%).
    #                                       The pixel check below is the strict one: no digit ink outside any ROI.
    try:
        for size in SIZES:
            r.page.set_viewport_size({"width": size[0], "height": size[1]})
            for font in T.FONT_KEYS:
                r.set_variant(font, "classic", lid)
                r.shot(1_760_000_123_000)
                W, H, ext = r.page.evaluate("() => { const o = {}; for (const f of Object.keys(els)) { const b = els[f].getBoundingClientRect(); "
                                            "o[f] = [b.left, b.top, b.right, b.bottom]; } return [innerWidth, innerHeight, o]; }")
                assert set(ext) == set(doc["fields"])
                for f, (l, t, rt, b) in ext.items():
                    x, y, w, h = doc["fields"][f]["roi"]
                    assert x - tol <= l / W and rt / W <= x + w + tol, (lid, size, font, f, "number box horizontal", doc["fields"][f]["roi"])
                    assert y - BAND_Y <= t / H and b / H <= y + h + BAND_Y, (lid, size, font, f, "number box vertical", doc["fields"][f]["roi"])
                r.page.evaluate("() => { for (const f of Object.keys(els)) setNum(f, ''); }")
                min_right = 3 * W / 1280.0           # >= 3 canonical px of ROI past the worst-case ink on the right edge
                for f, spec in doc["fields"].items():
                    x, y, w, h = ocr.px(spec["roi"], W, H)
                    cx, cy = max(0, x - 40), max(0, y - 40)                              # shoot only the field's neighbourhood (speed)
                    clip = {"x": cx, "y": cy, "width": min(W - cx, w + 80), "height": min(H - cy, h + 80)}
                    blank = cv2.imdecode(np.frombuffer(r.page.screenshot(clip=clip), np.uint8), cv2.IMREAD_COLOR).astype(int)
                    for text in EDGE[f] + [WORST[f]]:
                        r.page.evaluate("a => setNum(a[0], a[1])", [f, text])
                        a = cv2.imdecode(np.frombuffer(r.page.screenshot(clip=clip), np.uint8), cv2.IMREAD_COLOR).astype(int)
                        r.page.evaluate("a => setNum(a[0], '')", [f])
                        ink = np.abs(a - blank).max(axis=2) > 24
                        ys, xs = np.nonzero(ink)
                        assert len(xs) > 20, (lid, font, f, text, "the string must actually be drawn")
                        xs, ys = xs + cx, ys + cy
                        # (b) THIS field's ink lies inside THIS field's own ROI, with a right-edge margin
                        assert xs.min() >= x and ys.min() >= y and ys.max() < y + h, (lid, size, font, f, text, "ink outside its own ROI (L/T/B)", roi_margin(xs, ys, x, y, w, h))
                        assert x + w - 1 - xs.max() >= min_right, (lid, size, font, f, text, "right margin < 3 px", roi_margin(xs, ys, x, y, w, h))
    finally:
        r.page.set_viewport_size({"width": 1280, "height": 720})
