#!/usr/bin/env python3
"""CPU estimate with the fake source: analysis path at the post-ffmpeg size (640x360 rgb) and 5 fps, 60 s of video
generated as fast as possible, no sleeping. Reports CPU-seconds per video-second for this interpreter (no cv2 => frame
differencing). Frame generation is excluded by pre-building two frames. ffmpeg's 1280x720 decode/scale is NOT included
(it is a separate process; measure it on orbox3 with the real camera)."""
import os, sys, time
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from ot_vision.analysis import LightAnalyzer, MotionAnalyzer
from ot_vision.config import DEFAULT_ZONES
from ot_vision.fakecam import synth
from ot_vision.frames import Frame

fps, secs = 5, 60
frames = [synth("moving", 640, 360, i) for i in range(10)]
L, M = LightAnalyzer(DEFAULT_ZONES), MotionAnalyzer(DEFAULT_ZONES, use_cv2=False)
t0 = time.process_time()
for i in range(fps * secs):
    f = Frame(i, i / fps, frames[i % 10])
    L.update(f)
    M.update(f)
cpu = time.process_time() - t0
print(f"{cpu:.2f} CPU-s for {secs} video-s at {fps} fps => {100*cpu/secs:.1f}% of one core (L1+L2, {M.method})")
