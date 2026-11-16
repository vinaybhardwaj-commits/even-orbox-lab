#!/usr/bin/env python3
"""peska-bench stage 2 (GPU): embed every 0.5 s frame of the 4 lap clips under 3 crops, and every
sentence of bench/sets.json (items, counterfactual sets, NEG_BANK). Holds flock ~/gpu.lock.
Crops: centre (package preprocess), pad (whole frame to black square), circle (largest square inside
the lap circle, centred on the circle; found per clip from the dark corners)."""
import fcntl, io, json, os, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import peska_score as ps  # env vars (HF/TORCH caches), NEG_BANK

HOME = Path.home()
BENCH = HOME / "eta-data/orbox-staging/film/peska/bench"
MEDIA = HOME / "wt/or-box-demo/public/cases/sim-lap-chole/media/field"


def jpeg(path, t):
    from PIL import Image
    r = subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-ss", f"{t:.3f}", "-i", str(path),
                        "-frames:v", "1", "-q:v", "3", "-f", "image2pipe", "-c:v", "mjpeg", "-"],
                       capture_output=True, check=True)
    return Image.open(io.BytesIO(r.stdout)).convert("RGB")


def circle_geom(path, dur):
    """Left/right edge of the lit circle at mid-height from 8 frames -> (cx, side) for the inscribed square."""
    import numpy as np
    cols = None
    for k in range(8):
        im = jpeg(path, dur * (k + 0.5) / 8)
        a = np.asarray(im.convert("L"), dtype=np.float32)
        H, W = a.shape
        band = a[int(H * 0.42):int(H * 0.58)].mean(axis=0)
        cols = band if cols is None else cols + band
    cols /= 8
    lit = np.where(cols > 14)[0]
    l, r = int(lit[0]), int(lit[-1])
    R = (r - l) / 2
    return (l + r) / 2, min(H, R * 2 ** 0.5), W, H


def main():
    import torch
    import torchvision.transforms as T
    from PIL import ImageOps
    import surgvlp
    from mmengine.config import Config

    sets = json.load(open(BENCH / "sets.json"))
    clips = sets["clips"]
    texts = sorted({i["text"] for i in sets["items"]} | {s for v in sets["cf"].values() for s in v} | set(ps.NEG_BANK))
    print(len(texts), "sentences", flush=True)
    lock = open(os.path.expanduser("~/gpu.lock"), "a+")
    print("waiting for gpu.lock ...", flush=True)
    fcntl.flock(lock, fcntl.LOCK_EX)
    t0 = time.time()
    try:
        cfg = Config.fromfile(str(ps.PESKA / "SurgVLP-src/tests/config_peskavlp.py"))["config"]
        model, preprocess = surgvlp.load(cfg.model_config, device="cuda", pretrain=str(ps.PESKA / "mini-copy/weights/PeskaVLP.pth"))
        norm = T.Compose([T.ToTensor(), T.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225])])
        geom = {c: circle_geom(MEDIA / f"{c}.mp4", d) for c, d in clips.items()}
        print("circle geometry (cx, square side, W, H):", {c: [round(x, 1) for x in g] for c, g in geom.items()}, flush=True)

        def crops(im, clip):
            cx, side, W, H = geom[clip]
            s = max(im.size)
            box = (int(round(cx - side / 2)), int(round(H / 2 - side / 2)), int(round(cx + side / 2)), int(round(H / 2 + side / 2)))
            return dict(centre=preprocess(im),
                        pad=norm(ImageOps.pad(im, (s, s), color=(0, 0, 0)).resize((224, 224))),
                        circle=norm(im.crop(box).resize((224, 224))))

        keys, imgs = [], {"centre": [], "pad": [], "circle": []}
        for clip, dur in clips.items():
            times = [k / 2 for k in range(int((dur - 0.5) * 2) + 1)]
            with ThreadPoolExecutor(4) as ex:
                for lo in range(0, len(times), 48):
                    part = times[lo:lo + 48]
                    ims = list(ex.map(lambda t: jpeg(MEDIA / f"{clip}.mp4", t), part))
                    cr = [crops(im, clip) for im in ims]
                    for name in imgs:
                        x = torch.stack([c[name] for c in cr]).cuda()
                        with torch.no_grad():
                            e = model(x, None, mode="video")["img_emb"]
                        imgs[name].append((e / e.norm(dim=-1, keepdim=True)).float().cpu())
            keys += [(clip, t) for t in times]
            print(f"clip {clip}: {len(times)} frames x 3 crops, {time.time()-t0:.0f}s", flush=True)
        emb = {k: torch.cat(v) for k, v in imgs.items()}
        te = []
        for i in range(0, len(texts), 64):
            tok = surgvlp.tokenize(texts[i:i + 64], device="cuda")
            with torch.no_grad():
                e = model(None, tok, mode="text")["text_emb"]
            te.append((e / e.norm(dim=-1, keepdim=True)).float().cpu())
        te = torch.cat(te)
    finally:
        fcntl.flock(lock, fcntl.LOCK_UN)
        lock.close()
    torch.save(dict(keys=keys, img=emb, texts=texts, temb=te, geom=geom, secs=time.time() - t0), BENCH / "emb.pt")
    print(f"wrote bench/emb.pt in {time.time()-t0:.0f}s", flush=True)


if __name__ == "__main__":
    main()
