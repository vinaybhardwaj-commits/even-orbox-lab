#!/usr/bin/env python3
"""Build digit templates from capture_train.py crops and report before/after accuracy.

  python3 train_templates.py --crops ~/ot3-train/yoga ~/ot3-train/ipad --out ~/ot3-train/model

Templates: the shipped fonts (layouts/templates.npz) + glyphs cut from the labelled crops (a crop is used only when
the number of segmented glyphs equals the number of label digits). Outputs in --out: templates_pooled.npz (all fonts,
the deployable one: ocr.py --templates ...), templates_<font>.npz (one font family each, an oracle that needs the font
to be known), report.json, report.md.

Evaluation (exact % = parse_value(read(crop)) == label, same segmentation/classifier/range rules as ocr.py):
  * block split: per variant (font x theme x layout x camera) the frames are cut into contiguous time BLOCKS: a visit (frames
    with no gap > 30 s) is one block; a visit longer than 240 s is cut into contiguous pieces of >= 120 s. Visits are never
    merged, so a block is one stretch of time (a short visit is a short block). Blocks are held out, latest first, variant by
    variant in hash order, until ~20% of the frames are held out (a multi-block variant always keeps a block in train; a
    single-block variant is held out whole). The actual share is in the report (split.held_out_frame_share). Then every training sample with the same variant,
    field and label value within 30 s of a held-out sample is dropped, so no (variant, field, value) is seen on both sides
    of the split. Known font, new moment/cell - not unseen fonts; the number to quote for those is the face split.
  * face split (--no-font-split to skip): for each distinct FACE, templates from all OTHER faces, test on every font that
    renders that face. --faces faces.json (sim/faces.py) maps fonts to faces; without it every font is its own face and the
    report says so (several stacks fall back to one installed face, so per-font leave-out leaks the face).
"""
import argparse
import collections
import json
import os
import random
import sys
import zlib

import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import ocr  # noqa: E402

HOLDOUT = 0.2
BLOCK_S = 120.0     # a held-out block spans at least this many seconds (when the variant was shown that long)
GAP_S = 30.0        # frames of one variant closer than this are one visit (never cut into two blocks)
LEAK_S = 30.0       # no (variant, field, value) within this many seconds across the split


# ------------------------------------------------------------------ data
def load_index(dirs):
    """-> list of crop samples {path, field, label, font, theme, layout, cam, ts, frame}."""
    out = []
    for d in dirs:
        p = os.path.join(d, "index.jsonl")
        with open(p) as f:
            for line in f:
                if not line.strip():
                    continue
                r = json.loads(line)
                if r.get("type") != "frame":
                    continue
                v = r["variant"]
                for fld, e in r["fields"].items():
                    if "file" not in e:
                        continue
                    out.append({"path": os.path.join(d, e["file"]), "field": fld, "label": e["label"],
                                "font": v["font_key"], "theme": v["theme_key"], "layout": v["layout"],
                                "style_family": v.get("family") or ("v" if v["layout"] >= 5 else "t"),
                                "cam": r.get("cam", "?"), "ts": r["ts"], "frame": (d, r["ts"]),
                                "frame_agree": r.get("frame_agree", len(r["fields"]))})
    return out


def _blocks(frames, block_s=BLOCK_S, gap_s=GAP_S):
    """frames: sorted [(d, ts)] of one variant -> contiguous blocks. A VISIT is a run of frames with no gap > gap_s; a block is a
    visit, or a contiguous piece of a visit longer than 2*block_s (pieces span >= block_s, cut between frames). Visits are never
    merged: a block never contains a gap > gap_s, so it is one stretch of time."""
    visits, cur = [], []
    for fr in frames:
        if cur and fr[1] - cur[-1][1] > gap_s:
            visits.append(cur)
            cur = []
        cur.append(fr)
    if cur:
        visits.append(cur)
    out = []
    for v in visits:
        piece = []
        for fr in v:
            piece.append(fr)
            if fr[1] - piece[0][1] >= block_s and v[-1][1] - fr[1] >= block_s:
                out.append(piece)
                piece = []
        if piece:
            out.append(piece)
    return out


def time_split(samples, frac=HOLDOUT, block_s=BLOCK_S, leak_s=LEAK_S, gap_s=GAP_S, info=None):
    """Block split (see module doc). Returns (train, test); `info` (dict) receives the split statistics."""
    byv = collections.defaultdict(set)
    for s in samples:
        byv[(s["font"], s["theme"], s["layout"], s["cam"])].add(s["frame"])
    n_blocks, short, spans = 0, 0, []
    units = []       # (variant hash, variant, [blocks later-first], n_blocks)
    for v, frames in sorted(byv.items()):
        bl = _blocks(sorted(frames, key=lambda x: x[1]), block_s, gap_s)
        n_blocks += len(bl)
        spans += [b[-1][1] - b[0][1] for b in bl]
        short += sum(1 for b in bl if b[-1][1] - b[0][1] < block_s)
        units.append((zlib.crc32(repr(v).encode()), v, bl[::-1], len(bl)))
    total = sum(len(b) for u in units for b in u[2])
    target = frac * total
    test_frames, held, whole = set(), 0, 0
    for _, v, rev, nb in sorted(units, key=lambda u: u[0]):
        took = 0
        for b in rev:
            if held >= target:
                break
            if nb > 1 and took >= nb - 1:        # a multi-block variant always keeps a block in train
                break
            if held and held + len(b) > 1.25 * target:
                continue
            if held + len(b) >= total:            # never the whole data set
                continue
            test_frames.update(b)
            held += len(b)
            took += 1
            if nb == 1:
                whole += 1
    test = [s for s in samples if s["frame"] in test_frames]
    # leak guard: same (variant, field, label) within leak_s of a held-out sample is not allowed in train
    tt = collections.defaultdict(list)
    for s in test:
        tt[(s["font"], s["theme"], s["layout"], s["cam"], s["field"], s["label"])].append(s["ts"])
    train, dropped = [], 0
    for s in samples:
        if s["frame"] in test_frames:
            continue
        ts = tt.get((s["font"], s["theme"], s["layout"], s["cam"], s["field"], s["label"]))
        if ts and any(abs(s["ts"] - t) < leak_s for t in ts):
            dropped += 1
            continue
        train.append(s)
    if info is not None:
        info.update(blocks=n_blocks, blocks_shorter_than_block_s=short, single_block_variants_held_out_whole=whole,
                    block_s=block_s, leak_s=leak_s, train_dropped_for_leak=dropped,
                    held_out_frames=held, total_frames=total, held_out_frame_share=round(held / total, 3) if total else None,
                    held_out_sample_share=round(len(test) / len(samples), 3) if samples else None,
                    block_span_s={"min": round(min(spans), 1), "median": round(float(np.median(spans)), 1), "max": round(max(spans), 1)} if spans else None)
    return train, test


def leave_face_out(gs, excl):
    """Glyph samples without any glyph cut from a font in `excl` (every font that renders the left-out face)."""
    excl = set(excl)
    return [g for g in gs if g[3] not in excl]


def faces_of(fonts, mapping=None):
    """-> {font: face}; fonts missing from `mapping` (or no mapping) are their own face."""
    mapping = mapping or {}
    return {f: mapping.get(f, f) for f in fonts}


def load_crop(s):
    return cv2.imread(s["path"], cv2.IMREAD_COLOR)


# ------------------------------------------------------------------ glyph cache
def glyphs_of(s):
    """Segment a crop once: -> (list of binary glyph images). Cached on the sample."""
    if "_g" not in s:
        img = load_crop(s)
        s["_g"] = ocr.segment_digits(img)[0] if img is not None else []
    return s["_g"]


def glyph_samples(samples):
    """-> list of (vec, aspect, digit, font) for crops whose glyph count equals the label digit count."""
    out, used, skipped = [], 0, 0
    for s in samples:
        digits = [c for c in s["label"] if c.isdigit()]
        g = glyphs_of(s)
        if len(g) != len(digits):
            skipped += 1
            continue
        used += 1
        for img, d in zip(g, digits):
            r = ocr._norm_glyph(img)
            if r is not None:
                out.append((r[0], r[1], int(d), s["font"]))
    return out, used, skipped


def build_set(base_path, gs, cap, seed=0):
    """base templates + crop glyphs (<= cap per (font, digit)) -> arrays dict."""
    z = np.load(base_path)
    v, a, l = [z["v"]], [z["a"]], [z["l"]]
    fam = [np.array(["base"] * len(z["l"]))]
    by = collections.defaultdict(list)
    for g in gs:
        by[(g[3], g[2])].append(g)
    rnd = random.Random(seed)
    vv, aa, ll, ff = [], [], [], []
    for (f, d), lst in sorted(by.items()):
        if len(lst) > cap:
            lst = rnd.sample(lst, cap)
        for x in lst:
            vv.append(np.round(x[0] * 255).astype(np.uint8)); aa.append(x[1]); ll.append(d); ff.append(f)
    if vv:
        v.append(np.array(vv)); a.append(np.array(aa, np.float32)); l.append(np.array(ll, np.int8)); fam.append(np.array(ff))
    return {"v": np.concatenate(v), "a": np.concatenate(a).astype(np.float32), "l": np.concatenate(l).astype(np.int8),
            "fam": np.concatenate(fam)}


def save_set(path, arrs):
    np.savez_compressed(path, **arrs)
    return path


# ------------------------------------------------------------------ evaluation
class Clf:
    def __init__(self, path):
        self.c = ocr.GlyphClassifier(path)


def seg_of(s):
    if "_seg" not in s:
        img = load_crop(s)
        s["_seg"] = ocr.seg7_read(img) if img is not None else None
    return s["_seg"]


def read_with(clf, s, seg7=True):
    """Mirror of Reader.read_roi + Pipeline._read_field for a crop (no smoothing)."""
    text = ""
    r = seg_of(s) if seg7 else None
    if r:
        text = r[0]
    else:
        for g in glyphs_of(s):
            d, _ = clf.c.classify(g)
            if d is not None:
                text += str(d)
    v = ocr.parse_value(s["field"], text)
    if v is None:
        return None
    lo, hi = ocr.RANGES[s["field"]]
    return v if lo <= v <= hi else None


def correct(clf, s, seg7=True):
    v = read_with(clf, s, seg7)
    return v is not None and abs(v - float(s["label"])) < 1e-9


def pct(flags):
    return round(100.0 * sum(flags) / len(flags), 1) if flags else None


def table(test, flagsets, dims=("style_family", "face", "font", "theme", "layout", "cam")):
    """flagsets: {name: [bool per test sample]} -> {dim: {value: {n, name: pct}}} and per-field."""
    out = {}
    for d in dims:
        g = collections.defaultdict(list)
        for i, s in enumerate(test):
            g[str(s[d])].append(i)
        out[d] = {k: {"n": len(ix), **{n: pct([f[i] for i in ix]) for n, f in flagsets.items()}} for k, ix in sorted(g.items())}
    g = collections.defaultdict(list)
    for i, s in enumerate(test):
        g[s["field"]].append(i)
    out["field"] = {k: {"n": len(ix), **{n: pct([f[i] for i in ix]) for n, f in flagsets.items()}} for k, ix in sorted(g.items())}
    g = collections.defaultdict(list)
    for i, s in enumerate(test):
        g[(s["font"], s["field"])].append(i)
    out["font_x_field"] = {"%s/%s" % k: {"n": len(ix), **{n: pct([f[i] for i in ix]) for n, f in flagsets.items()}}
                           for k, ix in sorted(g.items())}
    out["all"] = {"n": len(test), **{n: pct(f) for n, f in flagsets.items()}}
    return out


def md_table(title, rows, cols):
    lines = ["### " + title, "| | n | " + " | ".join(cols) + " |", "|---|---|" + "---|" * len(cols)]
    for k, v in rows.items():
        lines.append("| %s | %d | %s |" % (k, v["n"], " | ".join(str(v[c]) for c in cols)))
    return "\n".join(lines)


# ------------------------------------------------------------------ main
def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--crops", nargs="+", required=True, help="capture_train.py --out directories")
    ap.add_argument("--out", required=True)
    ap.add_argument("--base", default=ocr.TEMPLATE_NPZ)
    ap.add_argument("--cap", type=int, default=40, help="max crop glyphs kept per (font, digit)")
    ap.add_argument("--min-agree", type=int, default=0, help="drop training frames where the baseline reader agreed on fewer fields")
    ap.add_argument("--no-font-split", action="store_true", help="skip the unseen-face split")
    ap.add_argument("--faces", help="JSON {font: face} from sim/faces.py (fonts that render the same face on the display box); "
                                    "default: every font is its own face")
    a = ap.parse_args(argv)
    os.makedirs(a.out, exist_ok=True)
    samples = load_index(a.crops)
    if not samples:
        sys.exit("no labelled crops found")
    faces = faces_of(sorted({s["font"] for s in samples}), json.load(open(a.faces)) if a.faces else None)
    for s in samples:
        s["face"] = faces[s["font"]]
    split_info = {}
    train, test = time_split(samples, info=split_info)
    n_low = 0
    if a.min_agree > 0:
        keep = [s for s in train if s["frame_agree"] >= a.min_agree]
        n_low, train = len(train) - len(keep), keep
    if not test or not train:
        sys.exit("empty train or held-out set after the split (train %d, held-out %d)" % (len(train), len(test)))
    base = Clf(a.base)
    gs, used, skipped = glyph_samples(train)
    pooled_path = save_set(os.path.join(a.out, "templates_pooled.npz"), build_set(a.base, gs, a.cap))
    pooled = Clf(pooled_path)
    fams = sorted({s["font"] for s in train})
    fam_clf = {}
    for f in fams:
        p = save_set(os.path.join(a.out, "templates_%s.npz" % f), build_set(a.base, [g for g in gs if g[3] == f], a.cap))
        fam_clf[f] = Clf(p)
    flags = {"before_noseg": [correct(base, s, False) for s in test],
             "before": [correct(base, s) for s in test],
             "pooled": [correct(pooled, s) for s in test],
             "family": [correct(fam_clf[s["font"]], s) if s["font"] in fam_clf else None for s in test]}
    flags["family"] = [bool(x) if x is not None else False for x in flags["family"]]
    rep = {"n_crops": len(samples), "n_train": len(train), "n_test": len(test), "glyph_crops_used": used,
           "glyph_crops_skipped_count_mismatch": skipped, "split": split_info, "min_agree": a.min_agree,
           "train_dropped_min_agree": n_low, "faces": faces, "n_faces": len(set(faces.values())),
           "faces_from": a.faces or "none (every font its own face)", "time_split": table(test, flags)}
    md = ["# train_templates report", "crops %d (train %d / held-out %d); glyph-usable train crops %d, skipped %d" %
          (len(samples), len(train), len(test), used, skipped),
          "split: %s" % json.dumps(split_info),
          "train samples dropped by --min-agree %d: %d" % (a.min_agree, n_low),
          "faces (%d distinct from %d fonts; %s): %s" % (len(set(faces.values())), len(faces), rep["faces_from"],
                                                         "; ".join("%s=%s" % (k, v) for k, v in sorted(faces.items()))),
          "", "## Block split (~20%% of frames held out as contiguous blocks, actual share %s; leak guard 30 s)" % split_info.get("held_out_frame_share") + " - exact %; family = per-font oracle", ""]
    cols = ["before_noseg", "before", "pooled", "family"]
    md.append("all: " + json.dumps(rep["time_split"]["all"]))
    for d in ("style_family", "face", "font", "theme", "layout", "cam", "field"):
        md += ["", md_table("by " + d, rep["time_split"][d], cols)]
    if not a.no_font_split:
        flags2 = {"before_noseg": [], "before": [], "unseen": []}
        tests2, left_out, loo_fonts = [], {}, {}
        gs_all, _, _ = glyph_samples(samples)
        face_fonts = collections.defaultdict(set)
        for f, fc in faces.items():
            face_fonts[fc].add(f)
        for fc in sorted(face_fonts):
            tf = [s for s in samples if s["face"] == fc]
            excl = left_out[fc] = sorted(face_fonts[fc])
            # leave the whole FACE out: every font that renders it on the box (a per-font leave-out leaks the twin fonts)
            loo_gs = leave_face_out(gs_all, excl)
            loo_fonts[fc] = sorted({g[3] for g in loo_gs})
            p = save_set(os.path.join(a.out, "_loo_%s.npz" % fc), build_set(a.base, loo_gs, a.cap))
            c = Clf(p)
            os.remove(p)
            for s in tf:
                flags2["before_noseg"].append(correct(base, s, False))
                flags2["before"].append(correct(base, s))
                flags2["unseen"].append(correct(c, s))
                tests2.append(s)
        rep["font_split_left_out"] = left_out
        rep["font_split_template_fonts"] = loo_fonts
        rep["font_split"] = table(tests2, flags2, dims=("style_family", "face", "font", "theme", "layout", "cam"))
        md += ["", "## Unseen-face split (templates from all fonts of all OTHER faces; test = every crop of the face)", "",
               "all: " + json.dumps(rep["font_split"]["all"])]
        for d in ("style_family", "face", "font", "layout", "field"):
            md += ["", md_table("by " + d, rep["font_split"][d], ["before_noseg", "before", "unseen"])]
    with open(os.path.join(a.out, "report.json"), "w") as f:
        json.dump(rep, f, indent=1)
    with open(os.path.join(a.out, "report.md"), "w") as f:
        f.write("\n".join(md) + "\n")
    print("\n".join(md[:6]))
    print("wrote", a.out)


if __name__ == "__main__":
    main()
