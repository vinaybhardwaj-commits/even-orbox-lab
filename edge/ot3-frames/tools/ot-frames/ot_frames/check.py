"""Validation sheets: N random frames per camera with detections and the table zone drawn, saved to <out>/<role>/."""
from __future__ import annotations

import glob
import os
import random
import sys

from .people import Detector, at_table


def draw_checks(frames_root, out_dir, cfg, detector, n=30, seed=7, roles=("side", "head-diag")):
    import cv2
    import numpy as np
    rng = random.Random(seed)
    made = 0
    for role in roles:
        files = sorted(glob.glob(os.path.join(frames_root, role, "????-??-??", "*.jpg")))
        for p in rng.sample(files, min(n, len(files))):
            img = cv2.imread(p)
            if img is None:
                continue
            h, w = img.shape[:2]
            zone = cfg[role]["zone"]
            cv2.polylines(img, [np.array([[x * w, y * h] for x, y in zone], np.int32)], True, (255, 200, 0), 2)
            for b, c in detector.detect(img):
                inz = at_table(b, zone, cfg[role].get("mode", "foot"))
                cv2.rectangle(img, (int(b[0] * w), int(b[1] * h)), (int(b[2] * w), int(b[3] * h)), (0, 255, 0) if inz else (0, 0, 255), 2)
                cv2.putText(img, f"{c:.2f}", (int(b[0] * w), max(12, int(b[1] * h) - 4)), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1)
            d = os.path.join(out_dir, role)
            os.makedirs(d, exist_ok=True)
            cv2.imwrite(os.path.join(d, os.path.basename(os.path.dirname(p)) + "_" + os.path.basename(p)), img)
            made += 1
    return made
