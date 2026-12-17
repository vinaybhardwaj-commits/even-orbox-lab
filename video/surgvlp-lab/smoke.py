#!/usr/bin/env python3
"""PeskaVLP one-still 7-way softmax smoke. CC BY-NC-SA 4.0 research sandbox."""
import os
import sys
import time
import traceback
import glob

import torch
from PIL import Image
from mmengine.config import Config
import surgvlp

SANDBOX = os.path.expanduser("~/dev/surgvlp-lab")
CONFIG_PATH = os.path.join(SANDBOX, "SurgVLP", "tests", "config_peskavlp.py")
IMAGE_PATH = os.path.join(SANDBOX, "SurgVLP", "tests", "SurgVLP.png")
WEIGHTS_DIR = os.path.join(SANDBOX, "weights")

PROMPTS = [
    "In preparation phase I insert trocars to patient abdomen cavity",
    "In calot triangle dissection phase I use grasper to hold gallbladder and use hook to expose the hepatic triangle area and cystic duct and cystic artery",
    "In clip and cut phase I use clipper to clip the cystic duct and artery then use scissor to cut them",
    "In dissection phase I use the hook to dissect the connective tissue between gallbladder and liver",
    "In packaging phase I put the gallbladder into the specimen bag",
    "In clean and coagulation phase I use suction and irrigation to clear the surgical field and coagulate bleeding vessels",
    "In retraction phase I grasp the specimen bag and remove it from trocar",
]


def find_pth():
    candidates = sorted(glob.glob(os.path.join(WEIGHTS_DIR, "**", "*.pth"), recursive=True))
    if not candidates:
        raise FileNotFoundError(f"No .pth under {WEIGHTS_DIR}")
    return candidates[0]


def patch_torch_load(map_location):
    """CUDA checkpoints + torch 2.13 weights_only default."""
    orig = torch.load

    def _load(*args, **kwargs):
        kwargs.setdefault("map_location", map_location)
        kwargs.setdefault("weights_only", False)
        return orig(*args, **kwargs)

    torch.load = _load


def main():
    device = "mps" if torch.backends.mps.is_available() else "cpu"
    print(f"device={device}")
    print(f"config={CONFIG_PATH}")
    print(f"image={IMAGE_PATH}")
    pth = find_pth()
    print(f"pth={pth}")
    print(f"pth_size={os.path.getsize(pth)}")

    # Load weights on CPU then let .to(device) / load_state_dict copy.
    patch_torch_load("cpu")

    configs = Config.fromfile(CONFIG_PATH)["config"]
    try:
        model, preprocess = surgvlp.load(
            configs.model_config, device=device, pretrain=pth
        )
        print("LOAD_OK")
    except Exception:
        traceback.print_exc()
        print("LOAD_FAIL")
        return 1

    image = preprocess(Image.open(IMAGE_PATH)).unsqueeze(0).to(device)
    text = surgvlp.tokenize(PROMPTS, device=device)

    if device == "mps":
        torch.mps.synchronize()
    t0 = time.perf_counter()
    with torch.no_grad():
        output_dict = model(image, text, mode="all")
        image_embeddings = output_dict["img_emb"]
        text_embeddings = output_dict["text_emb"]
        image_embeddings = image_embeddings / image_embeddings.norm(dim=-1, keepdim=True)
        text_embeddings = text_embeddings / text_embeddings.norm(dim=-1, keepdim=True)
        logits_per_image = 100.0 * image_embeddings @ text_embeddings.T
        probs = logits_per_image.softmax(dim=-1)
        if device == "mps":
            torch.mps.synchronize()
        probs_np = probs.cpu().numpy()
    t1 = time.perf_counter()
    print(f"forward_wall_s={t1 - t0:.6f}")
    print(f"probs_shape={probs_np.shape}")
    row = probs_np[0] if probs_np.ndim == 2 else probs_np
    for i, (prompt, p) in enumerate(zip(PROMPTS, row)):
        print(f"P{i}\t{float(p):.10e}\t{prompt}")
    argmax = int(row.argmax())
    print(f"argmax_index={argmax}")
    print(f"argmax_prompt={PROMPTS[argmax]}")
    print("SMOKE_OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
