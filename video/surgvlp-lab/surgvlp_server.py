#!/usr/bin/env python3
"""PeskaVLP zero-shot classify HTTP service.

CC BY-NC-SA 4.0 — research / non-commercial only (CAMMA SurgVLP / PeskaVLP).

Endpoints:
  GET  /healthz
  POST /inference  multipart: file=image, optional prompts=JSON list or prompts_text=newline list
"""
from __future__ import annotations

import cgi
import glob
import io
import json
import os
import sys
import tempfile
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

import torch
from PIL import Image
from mmengine.config import Config
import surgvlp

HOST = os.environ.get("SURGVLP_HOST", "127.0.0.1")
PORT = int(os.environ.get("SURGVLP_PORT", "8087"))
SANDBOX = os.path.expanduser(os.environ.get("SURGVLP_SANDBOX", "~/dev/surgvlp-lab"))
CONFIG_PATH = os.environ.get(
    "SURGVLP_CONFIG",
    os.path.join(SANDBOX, "SurgVLP", "tests", "config_peskavlp.py"),
)
WEIGHTS_DIR = os.environ.get("SURGVLP_WEIGHTS", os.path.join(SANDBOX, "weights"))
DEVICE_ENV = os.environ.get("SURGVLP_DEVICE", "auto")  # auto|mps|cpu

DEFAULT_PROMPTS = [
    "In preparation phase I insert trocars to patient abdomen cavity",
    "In calot triangle dissection phase I use grasper to hold gallbladder and use hook to expose the hepatic triangle area and cystic duct and cystic artery",
    "In clip and cut phase I use clipper to clip the cystic duct and artery then use scissor to cut them",
    "In dissection phase I use the hook to dissect the connective tissue between gallbladder and liver",
    "In packaging phase I put the gallbladder into the specimen bag",
    "In clean and coagulation phase I use suction and irrigation to clear the surgical field and coagulate bleeding vessels",
    "In retraction phase I grasp the specimen bag and remove it from trocar",
]

_LOCK = threading.Lock()
_MODEL = None
_PREPROCESS = None
_DEVICE = None
_PTH = None
_LOAD_S = None


def _find_pth() -> str:
    candidates = sorted(glob.glob(os.path.join(WEIGHTS_DIR, "**", "*.pth"), recursive=True))
    if not candidates:
        raise FileNotFoundError(f"No .pth under {WEIGHTS_DIR}")
    return candidates[0]


def _patch_torch_load(map_location: str) -> None:
    orig = torch.load

    def _load(*args, **kwargs):
        kwargs.setdefault("map_location", map_location)
        kwargs.setdefault("weights_only", False)
        return orig(*args, **kwargs)

    torch.load = _load


def _pick_device() -> str:
    if DEVICE_ENV in ("cpu", "mps"):
        return DEVICE_ENV
    return "mps" if torch.backends.mps.is_available() else "cpu"


def ensure_model():
    global _MODEL, _PREPROCESS, _DEVICE, _PTH, _LOAD_S
    if _MODEL is not None:
        return
    with _LOCK:
        if _MODEL is not None:
            return
        t0 = time.time()
        _DEVICE = _pick_device()
        _PTH = _find_pth()
        _patch_torch_load("cpu")
        configs = Config.fromfile(CONFIG_PATH)["config"]
        _MODEL, _PREPROCESS = surgvlp.load(
            configs.model_config, device=_DEVICE, pretrain=_PTH
        )
        _MODEL.eval()
        _LOAD_S = round(time.time() - t0, 2)
        sys.stderr.write(
            f"[surgvlp] loaded PeskaVLP device={_DEVICE} pth={_PTH} load_s={_LOAD_S}\n"
        )


def parse_prompts(fields: dict) -> list[str]:
    if "prompts" in fields:
        raw = fields["prompts"]
        if isinstance(raw, bytes):
            raw = raw.decode("utf-8", "replace")
        raw = (raw or "").strip()
        if raw.startswith("["):
            arr = json.loads(raw)
            if not isinstance(arr, list) or not all(isinstance(x, str) for x in arr):
                raise ValueError("prompts JSON must be a list of strings")
            out = [x.strip() for x in arr if x and x.strip()]
            if out:
                return out
        else:
            out = [ln.strip() for ln in raw.splitlines() if ln.strip()]
            if out:
                return out
    if "prompts_text" in fields:
        raw = fields["prompts_text"]
        if isinstance(raw, bytes):
            raw = raw.decode("utf-8", "replace")
        out = [ln.strip() for ln in (raw or "").splitlines() if ln.strip()]
        if out:
            return out
    return list(DEFAULT_PROMPTS)


def classify_image(img: Image.Image, prompts: list[str]) -> dict:
    ensure_model()
    with _LOCK:
        t0 = time.time()
        image = _PREPROCESS(img.convert("RGB")).unsqueeze(0).to(_DEVICE)
        text = surgvlp.tokenize(prompts, device=_DEVICE)
        with torch.no_grad():
            out = _MODEL(image, text, mode="all")
            img_emb = out["img_emb"]
            txt_emb = out["text_emb"]
            img_emb = img_emb / img_emb.norm(dim=-1, keepdim=True)
            txt_emb = txt_emb / txt_emb.norm(dim=-1, keepdim=True)
            logits = 100.0 * img_emb @ txt_emb.T
            probs = logits.softmax(dim=-1).detach().float().cpu().numpy()[0]
        if _DEVICE == "mps":
            try:
                torch.mps.synchronize()
            except Exception:
                pass
        sec = round(time.time() - t0, 3)
    ranked = sorted(
        [{"label": prompts[i], "score": float(probs[i]), "index": i} for i in range(len(prompts))],
        key=lambda x: -x["score"],
    )
    return {
        "ok": True,
        "engine": "peskavlp",
        "model": "PeskaVLP",
        "license": "CC-BY-NC-SA-4.0",
        "device": _DEVICE,
        "prompts": prompts,
        "probs": {prompts[i]: float(probs[i]) for i in range(len(prompts))},
        "top": ranked,
        "top1": ranked[0] if ranked else None,
        "inference_s": sec,
    }


class H(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def _j(self, code: int, obj: dict):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlparse(self.path).path
        if path in ("/healthz", "/health"):
            try:
                ensure_model()
                return self._j(200, {
                    "ok": True,
                    "engine": "peskavlp",
                    "model": "PeskaVLP",
                    "license": "CC-BY-NC-SA-4.0",
                    "device": _DEVICE,
                    "pth": _PTH,
                    "load_s": _LOAD_S,
                    "default_prompts": len(DEFAULT_PROMPTS),
                    "port": PORT,
                })
            except Exception as e:
                return self._j(500, {"ok": False, "error": repr(e)[:400]})
        return self.send_error(404)

    def do_POST(self):
        path = urlparse(self.path).path
        if path not in ("/inference", "/classify", "/zero_shot"):
            return self.send_error(404)
        ctype = self.headers.get("Content-Type", "")
        if "multipart/form-data" not in ctype:
            return self._j(415, {"ok": False, "error": "multipart/form-data required"})
        try:
            form = cgi.FieldStorage(
                fp=self.rfile,
                headers=self.headers,
                environ={
                    "REQUEST_METHOD": "POST",
                    "CONTENT_TYPE": ctype,
                    "CONTENT_LENGTH": self.headers.get("Content-Length", "0"),
                },
            )
        except Exception as e:
            return self._j(400, {"ok": False, "error": f"multipart parse: {e}"})

        if "file" not in form:
            return self._j(400, {"ok": False, "error": "missing file field"})
        item = form["file"]
        if getattr(item, "filename", None) is None and not getattr(item, "file", None):
            return self._j(400, {"ok": False, "error": "empty file"})

        fields = {}
        for key in form.keys():
            if key == "file":
                continue
            v = form[key]
            if isinstance(v, list):
                v = v[0]
            fields[key] = v.value if hasattr(v, "value") else v

        try:
            prompts = parse_prompts(fields)
        except Exception as e:
            return self._j(400, {"ok": False, "error": f"prompts: {e}"})

        raw = item.file.read()
        if not raw:
            return self._j(400, {"ok": False, "error": "empty file bytes"})
        try:
            img = Image.open(io.BytesIO(raw))
            img.load()
        except Exception as e:
            return self._j(400, {"ok": False, "error": f"not an image: {e}"})

        try:
            result = classify_image(img, prompts)
            result["filename"] = item.filename or "upload"
            return self._j(200, result)
        except Exception as e:
            sys.stderr.write(f"[surgvlp] inference error: {e!r}\n{traceback.format_exc()}\n")
            return self._j(200, {"ok": False, "error": repr(e)[:400], "engine": "peskavlp"})


def main():
    # Warm load at start so /healthz is honest and first request is fast-ish
    try:
        ensure_model()
    except Exception:
        traceback.print_exc()
        sys.stderr.write("[surgvlp] WARN: model failed to load at startup; will retry on request\n")
    httpd = ThreadingHTTPServer((HOST, PORT), H)
    sys.stderr.write(f"[surgvlp] listening http://{HOST}:{PORT}\n")
    httpd.serve_forever()


if __name__ == "__main__":
    main()
