"""ORB reference model. The stored reference is keypoint positions + descriptors + scalar stats (npz): never pixels."""
from __future__ import annotations

import json
import math
import os

import numpy as np

W, H, GRID = 640, 360, 4

DEFAULTS = {
    "orb_features": 800, "orb_fast": 12,
    "stable_frac": 0.75, "stable_px": 3.0, "stable_hamming": 64,
    "min_stable": 150, "min_cells": 6, "min_cell_points": 5,
    "ratio": 0.75, "ransac_px": 3.0,
    "dark_luma": 25.0, "tile_std": 6.0, "selflit_delta": 40.0, "dark_tex_frac": 0.15, "selflit_max": 0.15,
    "ok_matched": 0.25, "ok_shift": 6.0,
    "lost_inliers": 30, "lost_matched": 0.10,
    "moved_shift": 12.0, "moved_rot": 2.0, "moved_scale": 0.04,
}


class BaselineError(Exception):
    pass


def _cv2():
    import cv2
    return cv2


def detect(gray, cfg=None):
    c = {**DEFAULTS, **(cfg or {})}
    cv2 = _cv2()
    orb = cv2.ORB_create(nfeatures=c["orb_features"], fastThreshold=c["orb_fast"])
    kps, desc = orb.detectAndCompute(gray, None)
    if not kps or desc is None:
        return np.zeros((0, 2), np.float32), np.zeros((0, 32), np.uint8)
    return np.array([k.pt for k in kps], np.float32), desc


def cell_counts(pts):
    cx = np.clip((pts[:, 0] / (W / GRID)).astype(int), 0, GRID - 1)
    cy = np.clip((pts[:, 1] / (H / GRID)).astype(int), 0, GRID - 1)
    return np.bincount(cy * GRID + cx, minlength=GRID * GRID)


def build_reference(frames, cfg=None):
    """Keep ORB keypoints re-detected (descriptor match + position within 3 px) in >= 75% of frames."""
    c = {**DEFAULTS, **(cfg or {})}
    cv2 = _cv2()
    dets = [detect(f, c) for f in frames]
    k = len(frames)
    a = int(np.argmax([len(d[0]) for d in dets]))
    pts0, desc0 = dets[a]
    if len(pts0) == 0:
        raise BaselineError("no keypoints in any frame")
    count = np.ones(len(pts0), int)
    bf = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=True)
    for i, (p, d) in enumerate(dets):
        if i == a or len(p) == 0:
            continue
        for m in bf.match(desc0, d):
            if m.distance <= c["stable_hamming"] and np.linalg.norm(pts0[m.queryIdx] - p[m.trainIdx]) <= c["stable_px"]:
                count[m.queryIdx] += 1
    keep = count / k >= c["stable_frac"]
    pts, desc = pts0[keep], desc0[keep]
    cells = int((cell_counts(pts) >= c["min_cell_points"]).sum()) if len(pts) else 0
    if len(pts) < c["min_stable"] or cells < c["min_cells"]:
        raise BaselineError(f"baseline too weak: stable={len(pts)} (need {c['min_stable']}) "
                            f"cells={cells} (need {c['min_cells']})")
    luma = float(np.mean([f.mean() for f in frames]))
    luma_med = float(np.mean([np.median(f) for f in frames]))  # DARK rules use the median (robust to a lit monitor)
    return {"pts": pts.astype(np.float32), "desc": desc, "luma": luma, "luma_med": luma_med, "stable": int(len(pts)), "cells": cells,
            "frames": k}


def save_reference(ref, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "wb") as f:
        np.savez(f, pts=ref["pts"], desc=ref["desc"],
                 stats=np.array(json.dumps({k: ref[k] for k in ("luma", "luma_med", "stable", "cells", "frames")})))
    os.replace(tmp, path)


def load_reference(path):
    if not os.path.exists(path):  # no baseline yet. A corrupt npz raises (-> ERROR path, which alerts).
        return None
    z = np.load(path, allow_pickle=False)
    st = json.loads(str(z["stats"]))
    return {"pts": z["pts"], "desc": z["desc"], **st}


def dark_threshold(ref, cfg=None):
    """Night: lights off gives a faint noisy image that is not black. DARK below max(dark_luma, 0.35 * reference luma)."""
    c = {**DEFAULTS, **(cfg or {})}
    return max(c["dark_luma"], c.get("dark_ref_frac", 0.35) * ref_luma(ref))


def ref_luma(ref):
    """Median luma of the reference; an older npz without it falls back to its mean luma."""
    return float(ref.get("luma_med", ref.get("luma", 0.0)))


def is_v1(ref):
    return "luma_med" not in ref


def dark_luma_of(ref, gray):
    """Live luma for the DARK rules, same statistic as the reference: median vs median, or mean vs mean for a v1 npz."""
    return float(gray.mean()) if is_v1(ref) else float(np.median(gray))


def tile_stats(gray, tile_std=6.0, selflit_delta=40.0):
    """32x18 tiles (20 px) of the 5x5-blurred frame. Self-lit tiles (mean > frame median + delta: monitors, lamps) are
    excluded; tex_frac = textured (std > tile_std) / remaining tiles. -> (tex_frac, selflit_frac)."""
    b = _cv2().GaussianBlur(gray, (5, 5), 0).astype(np.float32)
    t = b.reshape(18, H // 18, 32, W // 32).transpose(0, 2, 1, 3).reshape(18, 32, -1)
    mean, std = t.mean(axis=2), t.std(axis=2)
    selflit = mean > float(np.median(gray)) + selflit_delta
    rest = ~selflit
    tex = float(((std > tile_std) & rest).sum() / rest.sum()) if rest.any() else 0.0
    return tex, float(selflit.mean())


def compare(ref, gray, cfg=None, det=None):
    """Metrics of a live frame vs the reference: luma, matched, inliers, shift_px, rot_deg, scale."""
    c = {**DEFAULTS, **(cfg or {})}
    cv2 = _cv2()
    thr = dark_threshold(ref, c)
    out = {"luma": float(gray.mean()), "luma_med": float(np.median(gray)), "luma_dark": dark_luma_of(ref, gray), "dark_thr": thr, "ref_luma": ref_luma(ref),
           "ref_n": int(len(ref["pts"])), "n_live": 0, "inliers": 0, "matched": 0.0,
           "shift_px": None, "rot_deg": None, "scale": None}
    if out["luma_dark"] < thr:
        return out
    out["tex_frac"], out["selflit_frac"] = tile_stats(gray, c["tile_std"], c["selflit_delta"])
    pts, desc = det if det is not None else detect(gray, c)
    out["n_live"] = int(len(pts))
    if len(pts) < 3:
        return out
    knn = cv2.BFMatcher(cv2.NORM_HAMMING).knnMatch(ref["desc"], desc, k=2)
    good = [m[0] for m in knn if len(m) == 2 and m[0].distance < c["ratio"] * m[1].distance]
    if len(good) < 3:
        return out
    src = ref["pts"][[m.queryIdx for m in good]].reshape(-1, 1, 2)
    dst = pts[[m.trainIdx for m in good]].reshape(-1, 1, 2)
    M, mask = cv2.estimateAffinePartial2D(src, dst, method=cv2.RANSAC, ransacReprojThreshold=c["ransac_px"],
                                          maxIters=2000, confidence=0.99)
    if M is None or mask is None:
        return out
    inl = int(mask.sum())
    out["inliers"] = inl
    out["matched"] = inl / len(ref["pts"])
    corners = np.array([[0, 0], [W, 0], [0, H], [W, H]], np.float64)
    moved = corners @ M[:, :2].T + M[:, 2]
    out["shift_px"] = float(np.max(np.linalg.norm(moved - corners, axis=1)))
    out["rot_deg"] = float(math.degrees(math.atan2(M[1, 0], M[0, 0])))
    out["scale"] = float(math.hypot(M[0, 0], M[1, 0]))
    return out


def compare_frames(ref, frames, cfg=None):
    """Use whichever frame has more keypoints."""
    c = {**DEFAULTS, **(cfg or {})}
    best = None
    thr = dark_threshold(ref, c)
    for f in frames:
        if dark_luma_of(ref, f) < thr:
            continue
        d = detect(f, c)
        if best is None or len(d[0]) > len(best[1][0]):
            best = (f, d)
    if best is None:
        return compare(ref, frames[0], c)
    return compare(ref, best[0], c, best[1])


def classify(m, cfg=None):
    c = {**DEFAULTS, **(cfg or {})}
    lm = m.get("luma_dark", m.get("luma_med", m["luma"]))
    if lm < m.get("dark_thr", c["dark_luma"]):
        return "DARK"
    # dim AND nothing of the reference found AND little texture (< 15% textured 20x20 tiles, self-lit tiles excluded; night + 0-3 monitors).
    # If more than selflit_max of the tiles are "self-lit" it is a lit room, not monitors: never soft-DARK (K1).
    # A fallen camera sees a view with >= 30% textured area and ~0 matches and must not read as night (F1, G1, H1).
    if "ref_luma" in m and lm < c.get("dark_soft_frac", 0.6) * m["ref_luma"] and \
            m["inliers"] < c.get("dark_kp_frac", 0.2) * m["ref_n"] and m.get("tex_frac", 1.0) < c["dark_tex_frac"] and \
            m.get("selflit_frac", 0.0) <= c["selflit_max"]:
        return "DARK"
    if m["inliers"] < c["lost_inliers"] or m["matched"] < c["lost_matched"] or m["shift_px"] is None:
        return "LOST"
    if (m["shift_px"] >= c["moved_shift"] or abs(m["rot_deg"]) >= c["moved_rot"]
            or abs(m["scale"] - 1) >= c["moved_scale"]):
        return "MOVED"
    if m["shift_px"] < c["ok_shift"]:
        return "OK" if m["matched"] >= c["ok_matched"] else "PARTIAL"
    return "DRIFT"
