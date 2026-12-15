"""Seven-segment digit reader (no templates): locate digit cells by column runs, sample the 7 segment positions.

Cell geometry is the simulator's (and typical LCD) proportions in "units": a digit cell is 10 wide x 18 high, cells are
13 apart, the decimal point is a 2.4 unit square at the bottom. A digit run is a group of ink columns; every digit has a
right-hand segment (b or c), so the run's right edge is the cell's right edge. Vertical scale is unknown when the string
has no top/bottom bar (all 1s and 4s), so the four top/bottom hypotheses are tried and the best-fitting one is kept.
read() returns (text, conf, cost): cost = worst per-digit mismatch over the 7 segments (0 = perfect 7-seg), used by
ocr.Reader to decide whether the ROI is seven-segment style at all.
"""
import cv2
import numpy as np

PATTERNS = {0: "abcdef", 1: "bc", 2: "abdeg", 3: "abcdg", 4: "bcfg", 5: "acdfg", 6: "acdefg", 7: "abc", 8: "abcdefg", 9: "abcdfg"}
# segment sample boxes (x0, x1, y0, y1) in cell units
BOX = {"a": (2.6, 7.4, 0.45, 1.55), "g": (2.6, 7.4, 8.45, 9.55), "d": (2.6, 7.4, 16.45, 17.55),
       "f": (0.45, 1.55, 2.6, 7.4), "b": (8.45, 9.55, 2.6, 7.4), "e": (0.45, 1.55, 10.6, 15.4), "c": (8.45, 9.55, 10.6, 15.4)}
ORDER = "abcdefg"
EXPECT = np.array([[1.0 if s in PATTERNS[d] else 0.0 for s in ORDER] for d in range(10)])


def _binary(v):
    t, b = cv2.threshold(v, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
    if (b > 0).mean() > 0.5:
        b = 255 - b
        v = 255 - v
    t2 = t + 0.35 * (np.percentile(v, 99.5) - t)
    return (v > t2).astype(np.uint8), v


def _runs(cols):
    runs, start = [], None
    for i, c in enumerate(cols):
        if c and start is None:
            start = i
        elif not c and start is not None:
            runs.append((start, i))
            start = None
    if start is not None:
        runs.append((start, len(cols)))
    return runs


def _fractions(v, lo, hi, xr, top, u):
    """-> 7 segment intensities (0..1) of the cell whose right edge is xr and top edge `top`, unit u px."""
    x0 = xr - 10 * u
    out = []
    for s in ORDER:
        bx0, bx1, by0, by1 = BOX[s]
        xa, xb = int(round(x0 + bx0 * u)), int(round(x0 + bx1 * u))
        ya, yb = int(round(top + by0 * u)), int(round(top + by1 * u))
        xa, ya = min(max(xa, 0), v.shape[1] - 1), min(max(ya, 0), v.shape[0] - 1)
        xb, yb = max(min(xb, v.shape[1]), xa + 1), max(min(yb, v.shape[0]), ya + 1)
        m = float(v[ya:yb, xa:xb].mean())
        out.append(min(max((m - lo) / max(hi - lo, 1.0), 0.0), 1.0))
    return np.array(out)


def read(roi_bgr, up=3):
    """-> (text, conf, cost). text may contain '.'; ("", 0, inf) when nothing digit-like is found."""
    v0 = roi_bgr.max(axis=2) if roi_bgr.ndim == 3 else roi_bgr
    if v0.max() - v0.min() < 40:
        return "", 0.0, float("inf")
    v0 = cv2.resize(v0, None, fx=up, fy=up, interpolation=cv2.INTER_CUBIC)
    v0 = cv2.GaussianBlur(v0, (0, 0), 0.25 * up)
    b, v = _binary(v0)
    ys, xs = np.nonzero(b)
    if len(xs) < 20:
        return "", 0.0, float("inf")
    y_top, y_bot = ys.min(), ys.max() + 1
    H = float(y_bot - y_top)
    if H < 8 * up:
        return "", 0.0, float("inf")
    lo, hi = float(np.percentile(v, 20)), float(np.percentile(v[b > 0], 60))
    runs = _runs(b.any(axis=0))
    # drop specks narrower than a stroke
    runs = [r for r in runs if r[1] - r[0] >= 0.1 * H / 2]
    if not runs:
        return "", 0.0, float("inf")
    best = None
    for top_off, bot_off in ((0.0, 0.0), (1.3, 0.0), (0.0, 1.3), (1.3, 1.3)):
        u = H / (18.0 - top_off - bot_off)
        top = y_top - top_off * u
        cells, dots, total, worst, confs = [], 0, 0.0, 0.0, []
        text = ""
        ok = True
        for (xa, xb) in runs:
            w = (xb - xa) / u
            sub = b[:, xa:xb]
            rows = np.nonzero(sub.any(axis=1))[0]
            h_run = (rows.max() - rows.min() + 1) / u
            if w < 4.5 and h_run < 4.5 and rows.min() > y_top + 0.5 * H:
                text += "."
                dots += 1
                continue
            k = max(1, int(round((w + 3) / 13.0))) if w > 12.5 else 1
            for j in range(k):
                xr = xb - (k - 1 - j) * (xb - xa) / k if k > 1 else xb
                if k > 1:
                    xr = xa + (j + 1) * (xb - xa) / k
                f = _fractions(v, lo, hi, xr, top, u)
                cost = np.abs(EXPECT - f).sum(axis=1)
                order = np.argsort(cost)
                d = int(order[0])
                total += cost[d]
                worst = max(worst, cost[d])
                confs.append(float(np.clip(1.0 - cost[d] / max(cost[order[1]], 1e-6), 0, 1)))
                text += str(d)
        text = text.strip(".")  # a dot before the first / after the last digit is a neighbour (slash edge), not a point
        n_dig = len(text.replace(".", ""))
        if n_dig == 0:
            ok = False
        if ok and (best is None or total / n_dig < best[0]):
            best = (total / n_dig, text, min(confs), worst)
    if best is None:
        return "", 0.0, float("inf")
    return best[1], best[2], best[3]
