#!/usr/bin/env python3
"""PeskaVLP batch scorer for film claims (owner's 15 Sep method, Phase 0), own-range frames.

  peska_score.py --claims <file> --media <file | clip-map.json | dir> --out <run file>

Per claim: prompts = [claim] + NEG_BANK, softmax over cosine x 100 (the package's own
scoring), claim's softmax value per frame, then score_mean / score_max over frames.
Verdict by the lab thresholds (not tuned). Takes `flock ~/gpu.lock` for the whole batch.

Claims file: {"claims": [...]} or a list, items {claim_id, t_rel_start_s, t_rel_end_s, text, ...};
or the Phase 0 file ({"clips": {clip: [{claim, is_decoy}]}}).
Clip of a claim = its "clip" field, else claim_id up to "-c<digits>".
Media: one video file (all claims), a JSON map {clip: path}, or a directory of <clip>.mp4.
Frames (exact-time ffmpeg JPEG q3, as the September run): --frames own (1 per second of the claim's range; range under 3 s is padded 2 s each
side; at least 3 frames) | phase0 (10 over the whole clip at dur*(i+.5)/10, the September rule).
Crop: --crop centre (package preprocess: resize 360x640, centre crop 224) | pad (whole frame
padded to a square with black, then resized to 224).
"""
import argparse, fcntl, hashlib, json, math, os, re, subprocess, sys, time
from pathlib import Path

HERE = Path(__file__).resolve().parent
PESKA = Path.home() / "eta-data/orbox-staging/film/peska"
os.environ.setdefault("HF_HOME", str(PESKA / "hf-cache"))
os.environ.setdefault("TORCH_HOME", str(PESKA / "torch-cache"))

# The five fixed wrong-setting sentences of Phase 0 (run_peska_verify.py), same text and order
# as phase0/phase0-claims.json "neg_bank"; the file is read when given, this is the fallback.
NEG_BANK = [
    "open laparotomy with hand retractors and exposed bowel",
    "chest radiograph showing bilateral lung fields on a light box",
    "dermatology close-up of skin on a patient's forearm",
    "arthroscopic view of knee joint articular cartilage",
    "robotic surgical console screens and hand controls in the OR",
]
THRESH = dict(SUPPORT_MEAN=0.05, SUPPORT_MAX=0.4, REJECT_MEAN=0.005, REJECT_MAX=0.05)

# Terms that name a field of view or a cavity. A rejected claim with one of these is a red flag.
FOV_TERMS = [
    "field of view", "circular view", "laparoscopic view", "view of", "cavity", "abdomen", "abdominal",
    "peritone", "pelvi", "thorac", "chest", "pleural", "joint", "knee", "arthroscop", "bronchoscop",
    "laparoscop", "endoscop", "oral", "mouth", "intraoral", "nasal", "sinus", "airway", "trachea",
    "surgical field", "operative field", "wound bed", "open field",
]
FOV_RE = re.compile("|".join(re.escape(t) for t in FOV_TERMS), re.I)

# Two wrong-field decoys per clip are taken from these, rotating by clip index.
DECOYS = {
    "lap": [  # film is laparoscopic abdomen: wrong fields
        "thoracoscopic view of the lung and pleural cavity with ribs visible",
        "arthroscopic view of the shoulder joint with synovium and a shaver",
        "bronchoscopic view of the trachea and bronchial rings",
        "open face surgery with a retractor and skin flaps under a surgical light",
    ],
    "open": [  # film is open face field: wrong fields
        "laparoscopic view of the abdominal cavity with the liver and gallbladder",
        "thoracoscopic view of the lung and pleural cavity with ribs visible",
        "arthroscopic view of the knee joint with cartilage and a shaver",
        "bronchoscopic view of the trachea and bronchial rings",
    ],
}


def verdict(mean, mx):
    if mean >= THRESH["SUPPORT_MEAN"] or mx >= THRESH["SUPPORT_MAX"]:
        return "support"
    if mean < THRESH["REJECT_MEAN"] and mx < THRESH["REJECT_MAX"]:
        return "reject"
    return "uncertain"


def sha256(path):
    side = Path(str(path) + ".sha256")
    if side.exists():
        return side.read_text().split()[0]
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 24), b""):
            h.update(b)
    return h.hexdigest()


def load_claims(path, neg):
    d = json.load(open(path))
    meta = {}
    if isinstance(d, dict) and "clips" in d:  # Phase 0 file
        out = []
        for clip, items in d["clips"].items():
            for i, it in enumerate(items):
                out.append(dict(claim_id=f"{clip}-p{i:03d}", clip=clip, t_rel_start_s=0, t_rel_end_s=None,
                                text=it["claim"], source="decoy" if it["is_decoy"] else "phase0",
                                is_decoy=bool(it["is_decoy"])))
        return out, {k: d[k] for k in ("neg_bank", "thresholds") if k in d}, d
    claims = d["claims"] if isinstance(d, dict) else d
    return claims, meta, d


def clip_of(c):
    return c.get("clip") or re.sub(r"-c\d+$", "", c["claim_id"])


def media_map(arg, clips):
    p = Path(arg).expanduser()
    if p.is_dir():
        return {c: str(p / f"{c}.mp4") for c in clips}
    if p.suffix == ".json":
        m = json.load(open(p))
        return {c: str(Path(m[c]).expanduser()) for c in clips}
    return {c: str(p) for c in clips}


def probe(path):
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                        "stream=width,height:format=duration", "-of", "json", path],
                       capture_output=True, text=True, check=True)
    j = json.loads(r.stdout)
    return j["streams"][0]["width"], j["streams"][0]["height"], float(j["format"]["duration"])


def own_times(c, dur, minframes=3):
    s, e = float(c["t_rel_start_s"]), float(c["t_rel_end_s"])
    if e - s < 3:
        s, e = s - 2, e + 2
    s, e = max(0.0, s), min(dur - 0.5, e)
    ts = []
    t = math.floor(s + 0.5)
    while t <= e:
        ts.append(float(t))
        t += 1
    if len(ts) < minframes:  # very short or clipped range
        k = minframes
        ts = [s + (e - s) * i / (k - 1) for i in range(k)] if e > s else [s] * k
    return [round(min(max(t, 0.0), dur - 0.5), 3) for t in ts]


def phase0_times(dur, n=10):
    return [round(dur * (i + 0.5) / n, 3) for i in range(n)]


def grab(path, times, tf_fn, workers=4):
    """September method: one ffmpeg JPEG (-q:v 3) per time, at exactly that time
    (-ss before -i, as run_peska_verify.py), opened with PIL and preprocessed.
    Returns {round(t,3): tensor}."""
    import io
    from concurrent.futures import ThreadPoolExecutor
    from PIL import Image

    def one(t):
        r = subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-ss", f"{t:.3f}", "-i", path,
                            "-frames:v", "1", "-q:v", "3", "-f", "image2pipe", "-c:v", "mjpeg", "-"],
                           capture_output=True, check=True)
        return t, tf_fn(Image.open(io.BytesIO(r.stdout)).convert("RGB"))

    with ThreadPoolExecutor(workers) as ex:
        return {round(t, 3): v for t, v in ex.map(one, sorted(set(times)))}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--claims", required=True)
    ap.add_argument("--media", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--frames", choices=["own", "phase0"], default="own")
    ap.add_argument("--crop", choices=["centre", "pad"], default="centre")
    ap.add_argument("--decoys", choices=["none", "lap", "open"], default="none",
                    help="add two wrong-field decoys per clip (source=decoy)")
    ap.add_argument("--weights", default=str(PESKA / "mini-copy/weights/PeskaVLP.pth"))
    ap.add_argument("--config", default=str(PESKA / "SurgVLP-src/tests/config_peskavlp.py"))
    ap.add_argument("--neg-bank", default=None, help="JSON file with a neg_bank list (Phase 0 file works)")
    ap.add_argument("--scored-copy", default=None, help="write the claims file with peska filled in here")
    ap.add_argument("--no-lock", action="store_true")
    a = ap.parse_args()

    t_start = time.time()
    neg = NEG_BANK
    if a.neg_bank:
        neg = json.load(open(a.neg_bank))["neg_bank"]
    claims, meta, raw = load_claims(a.claims, neg)
    if "neg_bank" in meta and not a.neg_bank:
        neg = meta["neg_bank"]
    clips = sorted({clip_of(c) for c in claims})
    mm = media_map(a.media, clips)
    info = {c: probe(mm[c]) for c in clips}

    if a.decoys != "none":
        for i, clip in enumerate(clips):
            for j in range(2):
                txt = DECOYS[a.decoys][(2 * i + j) % len(DECOYS[a.decoys])]
                claims.append(dict(claim_id=f"{clip}-d{j}", clip=clip, t_rel_start_s=0, t_rel_end_s=None,
                                   text=txt, source="decoy", is_decoy=True))

    # frame times per claim
    for c in claims:
        dur = info[clip_of(c)][2]
        if a.frames == "phase0" or c.get("t_rel_end_s") is None:
            c["_t"] = phase0_times(dur) if a.frames == "phase0" else own_times(
                dict(t_rel_start_s=0, t_rel_end_s=dur), dur)
        else:
            c["_t"] = own_times(c, dur)

    lockf = None
    if not a.no_lock:
        lockf = open(os.path.expanduser("~/gpu.lock"), "a+")
        print("waiting for gpu.lock ...", flush=True)
        fcntl.flock(lockf, fcntl.LOCK_EX)
    t_gpu = time.time()
    try:
        import torch
        import torchvision.transforms as T
        import surgvlp
        from mmengine.config import Config
        dev = "cuda"
        cfg = Config.fromfile(a.config)["config"]
        model, preprocess = surgvlp.load(cfg.model_config, device=dev, pretrain=a.weights)
        norm = T.Compose([T.ToTensor(), T.Normalize([0.485, 0.456, 0.406], [0.229, 0.224, 0.225])])
        if a.crop == "centre":
            tf = preprocess  # package: Resize((360,640)), CenterCrop(224), ToTensor, Normalize
        else:
            from PIL import ImageOps
            def tf(im):
                s = max(im.size)
                im = ImageOps.pad(im, (s, s), color=(0, 0, 0))
                return norm(im.resize((224, 224)))

        # image embeddings per (clip, half-second)
        img_emb, nframes_decoded = {}, 0
        for clip in clips:
            w, h, dur = info[clip]
            need = sorted({round(t, 3) for c in claims if clip_of(c) == clip for t in c["_t"]})
            fr = grab(mm[clip], need, tf)
            ks = sorted(fr)
            embs = []
            for i in range(0, len(ks), 32):
                x = torch.stack([fr[k] for k in ks[i:i + 32]]).to(dev)
                with torch.no_grad():
                    e = model(x, None, mode="video")["img_emb"]
                embs.append((e / e.norm(dim=-1, keepdim=True)).float().cpu())
            if embs:
                E = torch.cat(embs)
                for k, e in zip(ks, E):
                    img_emb[(clip, k)] = e
            nframes_decoded += len(ks)
            print(f"clip {clip}: {len(ks)} frames embedded", flush=True)

        # text embeddings (unique prompts)
        texts = sorted({c["text"] for c in claims} | set(neg))
        temb = {}
        for i in range(0, len(texts), 64):
            part = texts[i:i + 64]
            tok = surgvlp.tokenize(part, device=dev)
            with torch.no_grad():
                e = model(None, tok, mode="text")["text_emb"]
            e = (e / e.norm(dim=-1, keepdim=True)).float().cpu()
            for t, v in zip(part, e):
                temb[t] = v
        neg_m = torch.stack([temb[t] for t in neg])

        res = {}
        frames_scored = 0
        for c in claims:
            clip = clip_of(c)
            P = torch.cat([temb[c["text"]][None], neg_m])  # (1+5, D)
            ims = torch.stack([img_emb[(clip, round(t, 3))] for t in c["_t"]])
            probs = (100.0 * ims @ P.T).softmax(dim=-1)[:, 0]
            m, mx = float(probs.mean()), float(probs.max())
            v = verdict(m, mx)
            r = dict(score_mean=round(m, 4), score_max=round(mx, 4), verdict=v, n_frames=len(c["_t"]))
            r["fov_flag"] = bool(v == "reject" and FOV_RE.search(c["text"]))
            frames_scored += len(c["_t"])
            res[c["claim_id"]] = r
        secs_gpu = time.time() - t_gpu
    finally:
        if lockf:
            fcntl.flock(lockf, fcntl.LOCK_UN)
            lockf.close()

    rows = []
    for c in claims:
        rows.append(dict(claim_id=c["claim_id"], clip=clip_of(c), t_rel_start_s=c["t_rel_start_s"],
                         t_rel_end_s=c["t_rel_end_s"], text=c["text"], source=c["source"],
                         is_decoy=bool(c.get("is_decoy")), peska=res[c["claim_id"]]))
    secs = time.time() - t_start
    run = dict(
        model="PeskaVLP", weights=str(a.weights), model_sha256=sha256(a.weights),
        surgvlp_commit="85e858998eec47614614b89f6af1363e0ad3f47b",
        claims_file=str(a.claims), n_claims=len(claims), n_decoys=sum(1 for c in claims if c.get("is_decoy")),
        frames_mode=a.frames, crop=a.crop, frames_embedded=nframes_decoded, frames_scored=frames_scored,
        neg_bank=neg, thresholds=THRESH, preprocess="Resize(360,640) -> CenterCrop(224) -> ToTensor -> Normalize(imagenet)"
        if a.crop == "centre" else "pad whole frame to black square -> 224 -> Normalize(imagenet)",
        seconds_total=round(secs, 1), seconds_gpu_batch=round(secs_gpu, 1),
        claims_per_second=round(len(claims) / secs, 2), rows=rows)
    Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    json.dump(run, open(a.out, "w"), indent=1)
    print(f"wrote {a.out}: {len(claims)} claims, {nframes_decoded} frames, {secs:.1f}s", flush=True)

    if a.scored_copy:
        d = json.loads(json.dumps(raw))
        byid = res
        for c in (d["claims"] if isinstance(d, dict) else d):
            r = byid[c["claim_id"]]
            c["peska"] = dict(score_mean=r["score_mean"], score_max=r["score_max"], verdict=r["verdict"],
                              fov_flag=r["fov_flag"], n_frames=r["n_frames"])
        Path(a.scored_copy).parent.mkdir(parents=True, exist_ok=True)
        json.dump(d, open(a.scored_copy, "w"), indent=1, ensure_ascii=False)
        print(f"wrote {a.scored_copy}")


if __name__ == "__main__":
    main()
