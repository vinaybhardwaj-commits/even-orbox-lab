#!/usr/bin/env python3
"""Read N frames per socket IN MEMORY, print sizes (raw sock JPEG and the 640x360 q80 re-encode). Saves nothing.
Usage (as a user that can read /run/ot-vision, e.g. group ot-vision): measure_sock.py /run/ot-vision/side.sock ..."""
import os
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from ot_frames.archiver import read_one, reencode  # noqa: E402

for p in sys.argv[1:]:
    sizes = []
    for i in range(3):
        j = read_one(p)
        r = reencode(j) if j else None
        sizes.append((len(j) if j else 0, len(r[0]) if r else 0, r[1] if r else None))
        time.sleep(1.2)
    print(p, "raw/reenc/luma:", sizes)
