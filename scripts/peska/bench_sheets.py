#!/usr/bin/env python3
"""peska-bench contact sheets for the named rule: 12 kept + 12 rejected P-qwen claims, 12 passed N3 items.
Each sheet: 5 frames in a row, sentence under them, score. PNGs in bench/sheets/. Seeded sampling."""
import io, json, random, subprocess, textwrap
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
import sys
sys.path.insert(0, str(Path(__file__).resolve().parent))
from bench_rules import times5

HOME = Path.home()
BENCH = HOME / "eta-data/orbox-staging/film/peska/bench"
MEDIA = HOME / "wt/or-box-demo/public/cases/sim-lap-chole/media/field"
W = 288


def frame(clip, t):
    r = subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-ss", f"{t:.3f}", "-i", str(MEDIA / f"{clip}.mp4"),
                        "-frames:v", "1", "-q:v", "3", "-f", "image2pipe", "-c:v", "mjpeg", "-"], capture_output=True, check=True)
    im = Image.open(io.BytesIO(r.stdout)).convert("RGB")
    return im.resize((W, int(W * im.size[1] / im.size[0])))


def sheet(it, score, label, dur, path):
    ts = times5(it["t0"], it["t1"], dur)
    ims = [frame(it["clip"], t) for t in ts]
    h = ims[0].size[1]
    canvas = Image.new("RGB", (W * 5, h + 90), "white")
    for k, im in enumerate(ims):
        canvas.paste(im, (k * W, 0))
    d = ImageDraw.Draw(canvas)
    font = ImageFont.load_default()
    y = h + 4
    d.text((4, y), f"{label} | {it['set']} | {it['clip']} {it['t0']:.0f}-{it['t1']:.0f}s | score {score:.3f} | frames at {ts}", fill="black", font=font)
    for ln in textwrap.wrap(it["text"], 190)[:4]:
        y += 14
        d.text((4, y), ln, fill="black", font=font)
    canvas.save(path)


def main():
    named = json.load(open(BENCH / "named.json"))
    rule, crop = named["named"]
    thr = named["row"]["thr_at_N1_5pct"]
    sc = json.load(open(BENCH / "item_scores.json"))[f"{rule}|{crop}"]
    S = json.load(open(BENCH / "sets.json"))
    items = {i["id"]: i for i in S["items"]}
    out = BENCH / "sheets"
    out.mkdir(exist_ok=True)
    rng = random.Random(11)
    pq = [i for i in S["items"] if i["set"] == "P-qwen"]
    kept = [i for i in pq if sc[i["id"]] > thr]
    rej = [i for i in pq if sc[i["id"]] <= thr]
    n3p = [i for i in S["items"] if i["set"] == "N3" and sc[i["id"]] > thr]
    n3all = sorted([i for i in S["items"] if i["set"] == "N3"], key=lambda i: -sc[i["id"]])
    n3top = [i for i in n3all if i not in n3p][:max(0, 12 - len(n3p))]  # fill with the highest-scoring N3 items
    for name, pool in (("kept", kept), ("rejected", rej), ("N3-passed", n3p), ("N3-topscore", n3top)):
        pick = rng.sample(pool, min(12, len(pool)))
        for k, it in enumerate(pick):
            sheet(it, sc[it["id"]], name, S["clips"][it["clip"]], out / f"{name}-{k:02d}-{it['id']}.png")
        print(name, len(pool), "in pool,", len(pick), "written")


if __name__ == "__main__":
    main()
