"""micq_engines.py - the real engines (t4 only; nothing leaves the box): local whisper + router twins over 127.0.0.1, Nemotron Sortformer (imported
from the nemotron-worker checkout, the worker loop and its routes are never touched), ECAPA embedder (speechbrain, local HF cache), DNSMOS (onnx).
GPU inference is serialised with the shared ~/gpu.lock (flock) like the nemotron worker does."""
from __future__ import annotations

import base64
import contextlib
import fcntl
import io
import json
import os
import sys
import time
import urllib.request
import uuid

import numpy as np

H = os.path.expanduser("~")
WHISPER_URL = os.environ.get("MICQ_WHISPER_URL", "http://127.0.0.1:8080/inference")
ROUTER_URL = os.environ.get("MICQ_ROUTER_URL", "http://127.0.0.1:8083/route")
GPU_LOCK = os.environ.get("MICQ_GPU_LOCK", H + "/gpu.lock")
NEMO_ENGINE_DIR = os.environ.get("MICQ_NEMO_ENGINE_DIR", H + "/dev/nemotron-worker-main-79fc614/tools/nemotron-worker")
ECAPA_SRC = os.environ.get("MICQ_ECAPA_SRC", "")
CENTROID_DIR = os.environ.get("MICQ_CENTROID_DIR", H + "/eta-data/vj/centroids")
DNSMOS_PATH = os.environ.get("MICQ_DNSMOS", H + "/eta-data/models/sig_bak_ovr.onnx")


@contextlib.contextmanager
def gpu_lock(timeout_s=1800):
    """Exclusive flock on ~/gpu.lock for inference only (hold briefly, per chunk)."""
    f = open(GPU_LOCK, "a+")
    t0 = time.time()
    while True:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
            break
        except BlockingIOError:
            if time.time() - t0 > timeout_s:
                f.close(); raise TimeoutError("gpu.lock busy")
            time.sleep(2)
    try:
        yield
    finally:
        fcntl.flock(f, fcntl.LOCK_UN); f.close()


def wav_bytes(x, sr=16000):
    import soundfile as sf
    b = io.BytesIO()
    sf.write(b, np.clip(x, -1, 1), sr, format="WAV", subtype="PCM_16")
    return b.getvalue()


def _post_file(url, wav, fields=None, timeout=120):
    bnd = uuid.uuid4().hex
    parts = []
    for k, v in (fields or {}).items():
        parts.append(f'--{bnd}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
    parts.append(f'--{bnd}\r\nContent-Disposition: form-data; name="file"; filename="a.wav"\r\nContent-Type: audio/wav\r\n\r\n'.encode() + wav + b"\r\n")
    parts.append(f"--{bnd}--\r\n".encode())
    req = urllib.request.Request(url, b"".join(parts), {"Content-Type": "multipart/form-data; boundary=" + bnd})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


class Asr:
    def whisper(self, wav):
        """-> dict(text, avg_logprob, no_speech_prob, lang) ; avg_logprob duration-weighted, no_speech_prob = max over whisper segments."""
        try:
            j = _post_file(WHISPER_URL, wav, {"response_format": "verbose_json"})
        except Exception as e:
            return {"error": type(e).__name__, "text": ""}
        segs = j.get("segments") or []
        d = [max(s.get("end", 0) - s.get("start", 0), 1e-3) for s in segs]
        lp = float(np.average([s.get("avg_logprob", 0.0) for s in segs], weights=d)) if segs else None
        ns = max((s.get("no_speech_prob", 0.0) for s in segs), default=None)
        return {"text": (j.get("text") or "").strip(), "avg_logprob": lp, "no_speech_prob": ns, "lang": j.get("detected_language")}

    def router(self, wav):
        try:
            j = _post_file(ROUTER_URL, wav, timeout=180)
        except Exception as e:
            return {"error": type(e).__name__, "text": ""}
        return {"text": (j.get("transcript_native") or "").strip(), "lang": j.get("dominant_language")}


class Diar:
    """Nemotron-3-Diarization via the worker's own engine class (stock checkpoint from the local HF cache)."""
    def __init__(self):
        sys.path.insert(0, NEMO_ENGINE_DIR)
        from engine_nemo import NemotronEngine
        self.e = NemotronEngine(device="cuda")
        self.model, self.model_rev = self.e.model, self.e.model_rev

    def diarize(self, path):
        return [(float(s), float(e), str(l)) for s, e, l in self.e.diarize(path)]


class Embedder:
    """ECAPA (speechbrain spkrec-ecapa-voxceleb, 192-d) - the same model the clinician centroid store was made with. TitaNet-large is not on the box
    (no .nemo file, NGC/HF fetch returned 401/404) so it is NOT used."""
    def __init__(self):
        import glob
        from speechbrain.inference.speaker import EncoderClassifier
        src = ECAPA_SRC or sorted(glob.glob(H + "/.cache/huggingface/hub/models--speechbrain--spkrec-ecapa-voxceleb/snapshots/*"))[-1]
        sav = H + "/eta-data/ot3-micq/ecapa-run"
        os.makedirs(sav, exist_ok=True)
        self.m = EncoderClassifier.from_hparams(source=src, savedir=sav, run_opts={"device": "cuda"})
        self.name = "speechbrain/spkrec-ecapa-voxceleb"

    def embed(self, x):
        import torch
        with torch.inference_mode():
            e = self.m.encode_batch(torch.from_numpy(np.asarray(x, np.float32)).unsqueeze(0).to("cuda"))
        return e.reshape(-1).float().cpu().numpy()


def load_centroids(d=CENTROID_DIR):
    """{opaque_id: vector}. Ids are 'cid_'+sha1(file stem)[:6] - the store's own ids can embed names; only the opaque id is ever written out."""
    import glob
    import hashlib
    out = {}
    for f in sorted(glob.glob(os.path.join(d, "*.json"))):
        if f.endswith(("meta.json", "payload.json")):
            continue
        try:
            j = json.load(open(f))
            b = j.get("embedding_base64") or j.get("centroid_base64")
            if not b or j.get("dim") != 192:
                continue
            v = np.frombuffer(base64.b64decode(b), "<f4")
            if len(v) != 192:
                continue
            out["cid_" + hashlib.sha1(os.path.basename(f)[:-5].encode()).hexdigest()[:6]] = v.astype(float)
        except Exception:
            continue
    return out
