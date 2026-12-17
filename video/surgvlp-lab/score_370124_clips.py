#!/usr/bin/env python3
"""370124 demo-clips PeskaVLP 8-prompt smoke. CC BY-NC-SA 4.0 research sandbox.
READ-THEN-RUN: four demo clips ONLY. Do not score the 67-min proxy.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import time
import traceback

import numpy as np
import torch
from mmengine.config import Config
from PIL import Image
import surgvlp

SANDBOX = os.path.expanduser("~/dev/surgvlp-lab")
CONFIG_PATH = os.path.join(SANDBOX, "SurgVLP", "tests", "config_peskavlp.py")
WEIGHTS_PTH = os.path.join(SANDBOX, "weights", "PeskaVLP.pth")
FFMPEG = "/opt/homebrew/bin/ffmpeg"
OUT_JSON = os.path.join(SANDBOX, "out", "370124-clips-smoke.json")
BATCH = 8

# Labelling only — do not seek the proxy.
CLIPS = [
    {
        "path": "/Users/vinaybhardwaj/dev/or-box-media/lap-field/demo-clips/00-early-field.mp4",
        "window_label": "00:00-02:30 adhesions",
    },
    {
        "path": "/Users/vinaybhardwaj/dev/or-box-media/lap-field/demo-clips/01-gb-off-bed.mp4",
        "window_label": "28:00-32:00 GB off liver bed",
    },
    {
        "path": "/Users/vinaybhardwaj/dev/or-box-media/lap-field/demo-clips/02-stump-suture.mp4",
        "window_label": "39:00-46:00 stump suture (blue suture)",
    },
    {
        "path": "/Users/vinaybhardwaj/dev/or-box-media/lap-field/demo-clips/03-empty-bed-out.mp4",
        "window_label": "54:00-61:30 empty bed / out",
    },
]

PROMPTS = [
    "In adhesiolysis I use grasper and hook to take down omentum and colon stuck on the gallbladder",
    "In gallbladder bed dissection I use the hook to take the gallbladder off the liver from body toward neck",
    "In cystic stump suture I stitch the cystic duct stump with blue suture thread",
    "In packaging I put the gallbladder into the specimen bag",
    "In empty liver bed the gallbladder is gone and the liver fossa is bare",
    "In drain placement I place a rubber drain in the surgical field",
    "In critical view of safety I display the cystic duct and cystic artery clearly in Calot triangle",
    "In clip and cut I use clipper to clip the cystic duct and artery then scissors to cut them",
]


def patch_torch_load(map_location):
    orig = torch.load

    def _load(*args, **kwargs):
        kwargs.setdefault("map_location", map_location)
        kwargs.setdefault("weights_only", False)
        return orig(*args, **kwargs)

    torch.load = _load


def ffprobe_duration(path: str) -> float:
    probe = "/opt/homebrew/bin/ffprobe"
    r = subprocess.run(
        [probe, "-v", "error", "-show_entries", "format=duration",
         "-of", "default=noprint_wrappers=1:nokey=1", path],
        capture_output=True, text=True, check=True,
    )
    return float(r.stdout.strip())


def iter_1fps_rgb(path: str, width: int = 1280, height: int = 720):
    """Yield (t_in_clip_s, PIL.Image RGB) at 1 fps via ffmpeg. Does not copy the mp4."""
    frame_nbytes = width * height * 3
    cmd = [
        FFMPEG, "-hide_banner", "-loglevel", "error",
        "-i", path,
        "-vf", "fps=1",
        "-f", "rawvideo", "-pix_fmt", "rgb24", "-",
    ]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    t = 0
    try:
        while True:
            raw = proc.stdout.read(frame_nbytes)
            if not raw:
                break
            if len(raw) < frame_nbytes:
                print(f"WARN short frame {len(raw)} bytes at t={t} for {path}", flush=True)
                break
            arr = np.frombuffer(raw, dtype=np.uint8).reshape((height, width, 3))
            yield t, Image.fromarray(arr.copy(), "RGB")
            t += 1
    finally:
        try:
            proc.stdout.close()
        except Exception:
            pass
        proc.wait()
        if proc.returncode not in (0, None):
            err = proc.stderr.read().decode("utf-8", errors="replace") if proc.stderr else ""
            if t == 0:
                raise RuntimeError(f"ffmpeg failed rc={proc.returncode}: {err[:500]}")


def flush_batch(model, device, batch_imgs, batch_ts, text_emb, frames_out):
    if not batch_imgs:
        return
    images = torch.stack(batch_imgs, dim=0).to(device)
    with torch.no_grad():
        out = model(inputs_img=images, mode="video")
        img_emb = out["img_emb"]
        img_emb = img_emb / img_emb.norm(dim=-1, keepdim=True)
        logits = 100.0 * img_emb @ text_emb.T
        probs = logits.softmax(dim=-1)
        if device == "mps":
            torch.mps.synchronize()
        probs_np = probs.cpu().numpy()
    for t, row in zip(batch_ts, probs_np):
        argmax = int(row.argmax())
        frames_out.append({
            "t_in_clip_s": int(t),
            "probs": [float(x) for x in row.tolist()],
            "argmax": argmax,
        })
    batch_imgs.clear()
    batch_ts.clear()


def score_clip(model, preprocess, device, text_emb, clip_info):
    path = clip_info["path"]
    print(f"CLIP_START {path}", flush=True)
    duration = ffprobe_duration(path)
    frames_out = []
    batch_imgs = []
    batch_ts = []
    n = 0
    t0 = time.perf_counter()
    for t, pil in iter_1fps_rgb(path):
        tensor = preprocess(pil)
        batch_imgs.append(tensor)
        batch_ts.append(t)
        n += 1
        if len(batch_imgs) >= BATCH:
            flush_batch(model, device, batch_imgs, batch_ts, text_emb, frames_out)
            if n % 40 == 0:
                print(f"  {os.path.basename(path)} n={n} elapsed={time.perf_counter()-t0:.1f}s", flush=True)
    flush_batch(model, device, batch_imgs, batch_ts, text_emb, frames_out)
    elapsed = time.perf_counter() - t0
    print(f"CLIP_DONE {os.path.basename(path)} n_frames={n} wall_s={elapsed:.1f}", flush=True)

    if n == 0:
        raise RuntimeError(f"no frames decoded from {path}")

    probs_mat = np.array([f["probs"] for f in frames_out], dtype=np.float64)
    mean_softmax = probs_mat.mean(axis=0)
    argmax_mean = int(mean_softmax.argmax())
    order = list(np.argsort(-mean_softmax))
    top2 = [
        {
            "index_0based": int(i),
            "index_1based": int(i) + 1,
            "prob": float(mean_softmax[i]),
            "prompt": PROMPTS[i],
        }
        for i in order[:2]
    ]
    argmaxes = np.array([f["argmax"] for f in frames_out], dtype=np.int64)
    frac_neg = float(np.mean((argmaxes == 6) | (argmaxes == 7)))

    return {
        "path": path,
        "window_label": clip_info["window_label"],
        "duration_s": float(duration),
        "n_frames": int(n),
        "clip_wall_s": float(elapsed),
        "mean_softmax": [float(x) for x in mean_softmax.tolist()],
        "argmax_of_mean_0based": argmax_mean,
        "argmax_of_mean_1based": argmax_mean + 1,
        "argmax_prompt": PROMPTS[argmax_mean],
        "top2": top2,
        "frac_argmax_7_or_8": frac_neg,
        "frames": frames_out,
    }


def main():
    os.makedirs(os.path.join(SANDBOX, "out"), exist_ok=True)
    wall0 = time.perf_counter()
    device = "mps" if torch.backends.mps.is_available() else "cpu"
    print(f"device={device}", flush=True)
    print(f"config={CONFIG_PATH}", flush=True)
    print(f"pth={WEIGHTS_PTH}", flush=True)
    print(f"batch={BATCH}", flush=True)

    for c in CLIPS:
        if not os.path.isfile(c["path"]):
            print(f"MISSING {c['path']}", flush=True)
            return 1

    patch_torch_load("cpu")
    configs = Config.fromfile(CONFIG_PATH)["config"]
    model, preprocess = surgvlp.load(
        configs.model_config, device=device, pretrain=WEIGHTS_PTH
    )
    model.eval()
    print("LOAD_OK", flush=True)

    text = surgvlp.tokenize(PROMPTS, device=device)
    with torch.no_grad():
        text_out = model(inputs_text=text, mode="text")
        text_emb = text_out["text_emb"]
        text_emb = text_emb / text_emb.norm(dim=-1, keepdim=True)
        if device == "mps":
            torch.mps.synchronize()
    print(f"TEXT_EMB_OK shape={tuple(text_emb.shape)}", flush=True)

    clips_out = []
    failures = []
    for clip_info in CLIPS:
        try:
            clips_out.append(score_clip(model, preprocess, device, text_emb, clip_info))
        except Exception:
            traceback.print_exc()
            failures.append({"path": clip_info["path"], "error": traceback.format_exc()})
            print(f"CLIP_FAIL {clip_info['path']}", flush=True)

    if device == "mps":
        torch.mps.synchronize()
    wall = time.perf_counter() - wall0

    payload = {
        "task": "370124-clips-smoke",
        "device": device,
        "batch": BATCH,
        "sample_fps": 1,
        "preprocess": "surgvlp.load 224 (Resize 360x640, CenterCrop 224, ImageNet norm)",
        "weights": WEIGHTS_PTH,
        "config": CONFIG_PATH,
        "prompts": PROMPTS,
        "negative_controls_1based": [7, 8],
        "wall_time_s": float(wall),
        "did_not_score_full_proxy": True,
        "clips": clips_out,
        "failures": failures,
    }
    tmp = OUT_JSON + ".tmp"
    with open(tmp, "w") as f:
        json.dump(payload, f)
        f.write("\n")
    os.replace(tmp, OUT_JSON)
    print(f"JSON_OK {OUT_JSON}", flush=True)
    print(f"WALL_S {wall:.3f}", flush=True)
    print(f"N_CLIPS_OK {len(clips_out)} FAIL {len(failures)}", flush=True)
    return 0 if clips_out else 1


if __name__ == "__main__":
    sys.exit(main())
