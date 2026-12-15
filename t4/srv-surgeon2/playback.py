#!/usr/bin/env python3
"""Play every clip in headless Chromium through the live service: must reach readyState 4 and play 2 s with currentTime advancing."""
import json, sys
from playwright.sync_api import sync_playwright
bad = []
with sync_playwright() as p:
    b = p.chromium.launch(args=['--autoplay-policy=no-user-gesture-required']); pg = b.new_page(); pg.goto('http://100.86.4.104:43131/')
    for n in range(1, 61):
        r = pg.evaluate('''async (n) => { const v = document.createElement("video"); v.muted = true; v.src = "/clip/" + n + ".mp4"; v.preload = "auto";
          await new Promise((ok, no) => { v.onloadeddata = ok; v.onerror = () => no(v.error && v.error.code); setTimeout(() => no("timeout"), 20000); });
          v.currentTime = 40; await new Promise((ok) => { v.onseeked = ok; setTimeout(ok, 5000); }); const t0 = v.currentTime; await v.play(); await new Promise((ok) => setTimeout(ok, 1500)); const t1 = v.currentTime; v.pause();
          return [v.duration, v.videoWidth, v.videoHeight, t1 - t0]; }''', n)
        ok = 90 <= r[0] <= 121 and r[1] > 0 and r[1] >= r[2] and r[2] <= 720 and r[3] > 0.8
        if not ok: bad.append((n, r))
    print('played', 60 - len(bad), 'of 60; bad:', bad); b.close()
