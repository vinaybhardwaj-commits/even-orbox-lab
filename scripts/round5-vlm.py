#!/usr/bin/env python3
"""Round 5 checker 3: NVIDIA Qwen2.5-VL-7B-Surg-CholecT50 (4-bit) answers the shared question form over the 12 frames.
Reads round5/jobs/<case>.jsonl, appends raw output to round5/vlm-raw/<case>.jsonl (resumable). No note text anywhere.
Usage: round5-vlm.py <case> [--limit N] [--only60]"""
import json, sys, os, time, torch
from PIL import Image
from transformers import Qwen2_5_VLForConditionalGeneration, AutoProcessor, BitsAndBytesConfig
NP = os.path.expanduser("~/eta-data/orbox-staging/film/note-pilot/round5")
W = os.path.expanduser("~/models/round5/qwen25vl-surg")
case = sys.argv[1]; limit = int(sys.argv[sys.argv.index("--limit") + 1]) if "--limit" in sys.argv else 10**9; only60 = "--only60" in sys.argv
out = f"{NP}/vlm-raw/{case}.jsonl"; os.makedirs(os.path.dirname(out), exist_ok=True)
have = {json.loads(l)["window"] for l in open(out)} if os.path.exists(out) else set()
jobs = [json.loads(l) for l in open(f"{NP}/jobs/{case}.jsonl")]
jobs = [j for j in jobs if j["window"] not in have and (j["pick"] or not only60)][:limit]
if not jobs: print("nothing to do"); sys.exit(0)
import torch.nn.functional as F
_sdpa = F.scaled_dot_product_attention
def _sdpa_chunked(q, k, v, attn_mask=None, dropout_p=0.0, is_causal=False, scale=None, enable_gqa=False, **kw):  # same result, split over head groups to cap the fp32 attention buffer on the T4
    H, K = q.shape[1], k.shape[1]
    if q.shape[-2] < 2000 or H % 4 or (H // 4) % (H // K if K else 1) or kw: return _sdpa(q, k, v, attn_mask=attn_mask, dropout_p=dropout_p, is_causal=is_causal, scale=scale, enable_gqa=enable_gqa, **kw)
    n, g = H // 4, H // K
    return torch.cat([_sdpa(q[:, i:i + n], k[:, i // g:(i + n) // g], v[:, i // g:(i + n) // g], attn_mask=attn_mask, dropout_p=dropout_p, is_causal=is_causal, scale=scale, enable_gqa=enable_gqa) for i in range(0, H, n)], dim=1)
F.scaled_dot_product_attention = _sdpa_chunked
q = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_compute_dtype=torch.float16)
model = Qwen2_5_VLForConditionalGeneration.from_pretrained(W, quantization_config=q, torch_dtype=torch.float16, device_map={"": 0}, low_cpu_mem_usage=True)
proc = AutoProcessor.from_pretrained(W, min_pixels=48 * 28 * 28, max_pixels=160 * 28 * 28)
# run the vision tower one image at a time (images are independent; identical output, far smaller attention buffers)
_vis = model.model.visual if hasattr(model, "model") and hasattr(model.model, "visual") else model.visual
_orig = _vis.forward
def _per_image(pixel_values, grid_thw, **kw):
    outs, o = [], 0
    for g in grid_thw:
        n = int(g[0] * g[1] * g[2]); outs.append(_orig(pixel_values[o:o + n], g.unsqueeze(0), **kw)); o += n
    return outs[0].__class__(torch.cat([x.last_hidden_state if hasattr(x, "last_hidden_state") else x for x in outs])) if False else _cat(outs)
def _cat(outs):
    if hasattr(outs[0], "last_hidden_state"):
        r = outs[0]; r.last_hidden_state = torch.cat([x.last_hidden_state for x in outs]);
        if getattr(outs[0], "pooler_output", None) is not None: r.pooler_output = torch.cat([x.pooler_output for x in outs])
        return r
    return torch.cat(outs)
_vis.forward = _per_image
print("loaded; gpu MiB", torch.cuda.memory_allocated() // 2**20, flush=True)
for n, j in enumerate(jobs):
    t0 = time.time()
    imgs = [Image.open(f).convert("RGB") for f in j["frames"]]
    body = j["user_text"].split("\n\nThe 12 frames follow")[0] + "\n\nThe 12 frames follow, each preceded by its second within this minute.\n"
    for lab in j["labels"]: body += f"{lab}\n<|vision_start|><|image_pad|><|vision_end|>\n"
    text = f"<|im_start|>system\n{j['system']}<|im_end|>\n<|im_start|>user\n{body}<|im_end|>\n<|im_start|>assistant\n"
    inp = proc(text=[text], images=imgs, return_tensors="pt").to("cuda")
    with torch.no_grad():
        g = model.generate(**inp, max_new_tokens=160, do_sample=False)
    ans = proc.batch_decode(g[:, inp["input_ids"].shape[1]:], skip_special_tokens=True)[0]
    with open(out, "a") as f:
        f.write(json.dumps({"window": j["window"], "raw": ans, "in_tokens": int(inp["input_ids"].shape[1]), "sec": round(time.time() - t0, 1), "prompt_hash": j["prompt_hash"]}) + "\n")
    if n % 10 == 0: print(case, n, len(jobs), round(time.time() - t0, 1), "s", ans[:100].replace("\n", " "), flush=True)
