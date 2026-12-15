#!/usr/bin/env python3
"""CPU time per frame of the OCR pipeline on synthetic camera frames (single thread, process_time)."""
import os
import sys
import time

import cv2

sys.path[:0] = [os.path.dirname(os.path.abspath(__file__)), os.path.join(os.path.dirname(os.path.abspath(__file__)), "sim")]
import ocr  # noqa: E402


def main(n=30):
    from capture import SimRenderer
    from degrade import camera_frame
    cv2.setNumThreads(1)
    r = SimRenderer(1)
    frames = [camera_frame(r.shot((1_760_000_000 + i) * 1000 + 250), seed=i, level="degraded") for i in range(n)]
    r.close()
    p = ocr.Pipeline(1)
    p.process(frames[0], 0.0)  # warm-up (templates load)
    t = {"locate": 0.0, "warp+mask": 0.0, "read+alarm": 0.0}
    c0 = time.process_time()
    for i, f in enumerate(frames):
        a = time.process_time()
        quad, ok = ocr.locate_screen(f)
        b = time.process_time()
        canon = ocr.mask_header(ocr.to_canonical(f, quad), p.layout)
        c = time.process_time()
        p.process_canonical(canon, float(i), ok)
        d = time.process_time()
        t["locate"] += b - a
        t["warp+mask"] += c - b
        t["read+alarm"] += d - c
    tot = time.process_time() - c0
    print("frames=%d cpu_total=%.1f ms/frame" % (n, 1000 * tot / n))
    for k, v in t.items():
        print("  %-11s %.1f ms/frame" % (k, 1000 * v / n))


if __name__ == "__main__":
    main()
