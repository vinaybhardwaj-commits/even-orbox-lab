"""Headless render of sim/index.html at chosen wall-clock times (test/eval helper)."""
import glob
import hashlib
import os
from urllib.parse import quote

import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))


def _libs_env():
    """Optional extra shared-lib dir (CHROMIUM_LIBS) for boxes lacking libnspr4 etc."""
    env = dict(os.environ)
    extra = os.environ.get("CHROMIUM_LIBS")
    if extra:
        env["LD_LIBRARY_PATH"] = extra + ":" + env.get("LD_LIBRARY_PATH", "")
    return env


def find_chromium():
    env = os.environ.get("CHROMIUM_PATH")
    if env and os.path.exists(env):
        return env
    for pat in ("~/.cache/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-linux*/chrome-headless-shell",
                "~/.cache/ms-playwright/chromium-*/chrome-linux*/chrome"):
        for p in reversed(sorted(glob.glob(os.path.expanduser(pat)))):
            # skip builds whose shared libs are missing on this box
            import subprocess
            out = subprocess.run(["ldd", p], capture_output=True, text=True, env=_libs_env()).stdout
            if "not found" not in out:
                return p
    return None


_PW = None


def _playwright():
    """One shared sync_playwright per process (a second start() inside the first fails under pytest)."""
    global _PW
    if _PW is None:
        from playwright.sync_api import sync_playwright
        _PW = sync_playwright().start()
    return _PW


class SimRenderer:
    def __init__(self, layout=1, font=None, size=(1280, 720), theme=None, cycle=None):
        self._pw = _playwright()
        exe = find_chromium()
        self.browser = self._pw.chromium.launch(executable_path=exe, args=["--no-sandbox"], env=_libs_env()) if exe \
            else self._pw.chromium.launch()
        self.page = self.browser.new_page(viewport={"width": size[0], "height": size[1]})
        q = "?layout=%d&t=0" % layout + ("&font=" + quote(font) if font else "") + \
            ("&theme=" + quote(theme) if theme else "") + ("&cycle=%d" % cycle if cycle else "")
        self.page.goto("file://" + os.path.join(HERE, "index.html") + q)
        self.layout = layout

    def shot(self, ms):
        self.page.evaluate("ms => SIM.render(ms)", int(ms))
        png = self.page.screenshot()
        return cv2.imdecode(np.frombuffer(png, np.uint8), cv2.IMREAD_COLOR)

    def set_variant(self, font, theme, layout):
        """Fixed (non-cycle) variant; font/theme are keys or indices."""
        self.page.evaluate("a => SIM.setVariant(a[0], a[1], a[2])", [font, theme, layout])
        self.layout = layout

    def rects(self):
        return self.page.evaluate("SIM.rects()")

    def info(self):
        return self.page.evaluate("SIM.info()")

    def faces(self):
        """{font_key: face_key}: fonts whose digits render pixel-identically on THIS box share a face (the first such font names it).
        Several CSS stacks fall back to the same installed face, so '13 fonts' can be far fewer distinct faces. seg7 draws its own SVG."""
        page = self.browser.new_page(viewport={"width": 700, "height": 90})
        try:
            stacks = self.page.evaluate("SIM.fontStacks")
            keys = self.page.evaluate("SIM.fonts")
            out, first = {}, {}
            for k, stack in zip(keys, stacks):
                if k == "seg7":
                    out[k] = k
                    continue
                # same CSS the sim gives its numbers: bold, the page's own stack, 'condensed' also sets font-stretch
                page.set_content('<body style="margin:0;background:#fff"><div style="font:700 48px %s;font-stretch:%s;color:#000;'
                                 'padding:8px;white-space:nowrap">0123456789.-/</div></body>'
                                 % (stack.replace('"', "'"), "condensed" if k == "condensed" else "normal"))
                png = page.screenshot()
                out[k] = first.setdefault(hashlib.sha1(png).hexdigest(), k)
        finally:
            page.close()
        return out

    def js_truth(self, secs):
        return self.page.evaluate("s => s.map(x => SIM.truth(x))", list(secs))

    def close(self):
        self.browser.close()
