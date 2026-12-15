#!/usr/bin/env python3
"""Propose a layout JSON from ONE still of the monitor, for a human to confirm.

Method: locate the bezel quad, warp to canonical 1280x720, black out the header, then find digit-like
blobs (tall, not hairline, not a waveform), group them into numbers by row/colour and suggest names from
colour and position (green=hr, cyan=spo2, saturated yellow=etco2, pale yellow=rr, two whites on one row =
nibp sys/dia (+ the next smaller white below = map), lowest white = temp). The result is a PROPOSAL:
it is written with "needs_confirm": true and every name must be checked against the real screen.
"""
import argparse
import hashlib
import json
import sys

import cv2
import numpy as np

import ocr

HEADER = [0, 0, 1, 0.07]


def digit_blobs(canon):
    v = canon.max(axis=2)
    _, b = cv2.threshold(v, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    t = max(_, 90)
    b = (v > t).astype(np.uint8) * 255
    n, lab, st, _c = cv2.connectedComponentsWithStats(b, connectivity=8)
    H, W = v.shape
    out = []
    for i in range(1, n):
        x, y, w, h, a = st[i]
        if not (0.03 * H <= h <= 0.22 * H) or w > 0.25 * W or a / float(w * h) < 0.25 or w < 0.012 * W:
            continue
        mask = lab[y:y + h, x:x + w] == i
        q = max(2, h // 4)
        top_x, bot_x = np.nonzero(mask[:q])[1].mean(), np.nonzero(mask[-q:])[1].mean()
        if top_x - bot_x > 0.4 * w:  # a '/' leans far more than any '7' ('7': ~0.1 w)
            continue
        px_ = canon[y:y + h, x:x + w][mask]
        hsv = cv2.cvtColor(px_.reshape(-1, 1, 3), cv2.COLOR_BGR2HSV).reshape(-1, 3)
        out.append({"x": int(x), "y": int(y), "w": int(w), "h": int(h),
                    "hue": float(np.median(hsv[:, 0])), "sat": float(np.median(hsv[:, 1]))})
    return out


def group_numbers(blobs):
    """Group glyph blobs into numbers: same colour class, similar height, vertical overlap, small gaps."""
    blobs = sorted(blobs, key=lambda b: (b["x"]))
    groups = []
    for b in blobs:
        for g in groups:
            last = g[-1]
            gap = b["x"] - (last["x"] + last["w"])
            same_row = abs((b["y"] + b["h"]) - (last["y"] + last["h"])) < 0.12 * last["h"] and \
                abs(b["h"] - last["h"]) < 0.2 * last["h"]
            if same_row and -0.2 * last["h"] < gap < 0.7 * last["h"] and _cls(b) == _cls(last):
                g.append(b)
                break
        else:
            groups.append([b])
    return groups


def _cls(b):
    if b["sat"] < 60:
        return "white"
    h = b["hue"]
    if h < 12 or h > 168:
        return "red"
    if 12 <= h < 40:
        return "yellow" if b["sat"] > 150 else "paleyellow"
    if 40 <= h < 85:
        return "green"
    if 85 <= h < 110:
        return "cyan"
    return "other"


def propose(canon, header=HEADER):
    canon = canon.copy()
    x, y, w, h = ocr.px(header)
    canon[y:y + h, x:x + w] = 0
    H, W = canon.shape[:2]
    groups = [g for g in group_numbers(digit_blobs(canon)) if len(g) >= 1]
    items = []
    for g in groups:
        x0, y0 = min(b["x"] for b in g), min(b["y"] for b in g)
        x1, y1 = max(b["x"] + b["w"] for b in g), max(b["y"] + b["h"] for b in g)
        items.append({"cls": _cls(g[0]), "bbox": (x0, y0, x1 - x0, y1 - y0), "n": len(g)})
    names = {}
    by = {k: [i for i in items if i["cls"] == k] for k in ("green", "cyan", "yellow", "paleyellow", "white")}
    for k, nm in (("green", "hr"), ("cyan", "spo2"), ("yellow", "etco2"), ("paleyellow", "rr")):
        if by[k]:
            names[nm] = max(by[k], key=lambda i: i["bbox"][3])
    wh = sorted(by["white"], key=lambda i: i["bbox"][1])
    if wh:
        big = [i for i in wh if i["bbox"][3] > 0.75 * max(j["bbox"][3] for j in wh)]
        # nibp pair: two big whites in one row ('/' is dropped as hairline); temp: the lowest big white
        row = sorted([i for i in big if abs(i["bbox"][1] - big[0]["bbox"][1]) < 0.3 * big[0]["bbox"][3]], key=lambda i: i["bbox"][0])
        if len(row) >= 2:
            names["nibp_sys"], names["nibp_dia"] = row[0], row[1]
            smaller = [i for i in wh if i not in big and i["bbox"][1] > row[0]["bbox"][1]]
            smaller = [i for i in smaller if i["bbox"][1] < row[0]["bbox"][1] + 3 * row[0]["bbox"][3]]
            if smaller:
                names["nibp_map"] = smaller[0]
            rest = [i for i in wh if i not in row and i not in smaller]
            if rest:
                names["temp"] = rest[-1]
        elif wh:
            names["temp"] = wh[-1]
    fields = {}
    for nm, it in names.items():
        x, y, w, h = it["bbox"]
        lx = x - 0.7 * h  # room for one more (left) digit when the value grows
        # ...but never reach back over a neighbour on the same row (nibp: the '/' sits right after sys)
        for o in items:
            ox_, oy_, ow_, oh_ = o["bbox"]
            if ox_ + ow_ <= x and oy_ < y + h and oy_ + oh_ > y:
                lx = max(lx, ox_ + ow_ + 0.5 * h)
        ox, oy = max(0, lx - 0.1 * h), max(0, y - 0.1 * h)
        ow, oh = min(W, x + w + 0.12 * h) - ox, min(H, y + h + 0.1 * h) - oy
        fields[nm] = {"roi": [round(ox / W, 4), round(oy / H, 4), round(ow / W, 4), round(oh / H, 4)],
                      "suggested_by": it["cls"]}
    boxes = find_boxes(canon, names)
    doc = {"layout_id": "cal-" + hashlib.sha1(json.dumps(fields, sort_keys=True).encode()).hexdigest()[:6],
           "canonical": [W, H], "header": header, "needs_confirm": True, "fields": fields, "alarm_boxes": boxes}
    return doc


def find_boxes(canon, names):
    """Per number group, the smallest rectangular outline that encloses it (faint edges), else a guess."""
    H, W = canon.shape[:2]
    g = cv2.GaussianBlur(cv2.cvtColor(canon, cv2.COLOR_BGR2GRAY), (3, 3), 0)
    e = cv2.dilate(cv2.Canny(g, 8, 24), np.ones((3, 3), np.uint8))
    cs, _ = cv2.findContours(e, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
    rects = []
    for c in cs:
        x, y, w, h = cv2.boundingRect(c)
        if 0.08 * W < w < 0.6 * W and 0.08 * H < h < 0.4 * H and cv2.contourArea(c) > 0.5 * w * h * 0.0:
            rects.append((x, y, w, h))
    boxes = {}
    for nm, it in names.items():
        x, y, w, h = it["bbox"]
        if nm in ("nibp_dia", "nibp_map"):
            continue
        key = "nibp" if nm == "nibp_sys" else nm
        enc = [r for r in rects if r[0] <= x and r[1] <= y and r[0] + r[2] >= x + w and r[1] + r[3] >= y + h]
        if enc:
            r = min(enc, key=lambda r: r[2] * r[3])
            boxes[key] = [round(r[0] / W, 4), round(r[1] / H, 4), round(r[2] / W, 4), round(r[3] / H, 4)]
        else:
            boxes[key] = [round(max(0, x - 0.5 * w) / W, 4), round(max(0, y - 0.35 * h) / H, 4),
                          round(min(W, 2.2 * w + 0.4 * h) / W, 4), round(min(H, 1.7 * h) / H, 4)]
    return boxes


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("still")
    ap.add_argument("--out", default="-")
    ap.add_argument("--draw", help="write an overlay PNG for review (header is blacked out)")
    a = ap.parse_args(argv)
    img = cv2.imread(a.still)
    quad, ok = ocr.locate_screen(img)
    canon = ocr.to_canonical(img, quad)
    doc = propose(canon)
    doc["screen_found"] = bool(ok)
    txt = json.dumps(doc, indent=1)
    (sys.stdout if a.out == "-" else open(a.out, "w")).write(txt + "\n")
    if a.draw:
        ov = canon.copy()
        x, y, w, h = ocr.px(doc["header"])
        ov[y:y + h, x:x + w] = 0
        for nm, f in doc["fields"].items():
            x, y, w, h = ocr.px(f["roi"])
            cv2.rectangle(ov, (x, y), (x + w, y + h), (0, 0, 255), 2)
            cv2.putText(ov, nm, (x, max(12, y - 4)), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 0, 255), 2)
        cv2.imwrite(a.draw, ov)


if __name__ == "__main__":
    main()
