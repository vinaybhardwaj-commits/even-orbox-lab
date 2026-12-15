"""Silero VAD speech gate over onnxruntime only (torch is never imported).

in: a wav, or anything ffmpeg can decode (webm tape chunks) -> 16 kHz mono float32
out: one JSON object (speech segments, speech seconds, fraction). Deterministic: same input, byte-identical JSON.

Segment logic is the Silero `get_speech_timestamps_from_probs` rule (hysteresis, min speech, min silence, pad) at the
silero-vad 6.2.3 behaviour with no max-speech split. It is re-implemented here because importing the silero_vad package
imports torch. No threshold is chosen here: 0.5 is Silero's own default, the drain threshold is set out of sample (W1.2).
"""
import argparse
import hashlib
import importlib.util
import json
import os
import subprocess
import sys

import numpy as np
import onnxruntime

MODEL_NAME = "silero_vad.onnx"
# sha256 of data/silero_vad.onnx inside silero-vad==6.2.3. A different file is refused, not loaded.
MODEL_SHA256 = "1a153a22f4509e292a94e67d6f9b85e8deb25b4988682b7e174c65279d8788e3"

SAMPLE_RATE = 16000
WINDOW = 512            # samples per probability at 16 kHz
CONTEXT = 64            # samples carried between windows
SPEECH_PAD_MS = 30      # fixed, as in Silero's default
NEG_THRESHOLD_DELTA = 0.15  # leave-speech threshold = max(threshold - 0.15, 0.01), as in Silero

DEFAULT_THRESHOLD = 0.5
DEFAULT_MIN_SPEECH_MS = 250
DEFAULT_MIN_SILENCE_MS = 100


class ModelError(RuntimeError):
    pass


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def find_model_path():
    """Path of silero_vad.onnx in the installed silero-vad package, found WITHOUT importing it (its __init__ imports torch).
    SPEECH_GATE_MODEL overrides, for a vendored copy; it is hash-checked the same way."""
    env = os.environ.get("SPEECH_GATE_MODEL")
    if env:
        return env
    spec = importlib.util.find_spec("silero_vad")
    if spec is None or not spec.submodule_search_locations:
        raise ModelError("silero-vad is not installed and SPEECH_GATE_MODEL is not set")
    return os.path.join(list(spec.submodule_search_locations)[0], "data", MODEL_NAME)


def verified_model_path(path=None, expected_sha=MODEL_SHA256):
    path = path or find_model_path()
    if not os.path.isfile(path):
        raise ModelError("model file not found: " + path)
    got = sha256_file(path)
    if got != expected_sha:
        raise ModelError("model sha256 mismatch: got %s want %s" % (got, expected_sha))
    return path


def load_audio(path):
    """Decode with ffmpeg (system dependency) to 16 kHz mono float32. Any wav or ffmpeg-readable container."""
    cmd = ["ffmpeg", "-nostdin", "-v", "error", "-threads", "1", "-i", path, "-vn", "-map_metadata", "-1",
           "-ac", "1", "-ar", str(SAMPLE_RATE), "-f", "f32le", "-"]
    r = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if r.returncode != 0:
        raise RuntimeError("ffmpeg failed (%d): %s" % (r.returncode, r.stderr.decode("utf-8", "replace").strip()[:300]))
    return np.frombuffer(r.stdout, dtype="<f4").astype(np.float32)


def speech_probs(x, model_path):
    """One speech probability per 512-sample window (last window zero-padded). Single thread for determinism."""
    o = onnxruntime.SessionOptions()
    o.inter_op_num_threads = 1
    o.intra_op_num_threads = 1
    sess = onnxruntime.InferenceSession(model_path, providers=["CPUExecutionProvider"], sess_options=o)
    state = np.zeros((2, 1, 128), np.float32)
    ctx = np.zeros((1, CONTEXT), np.float32)
    sr = np.array(SAMPLE_RATE, dtype="int64")
    out = []
    for s in range(0, len(x), WINDOW):
        c = x[s:s + WINDOW]
        if len(c) < WINDOW:
            c = np.pad(c, (0, WINDOW - len(c)))
        inp = np.concatenate([ctx, c[None].astype(np.float32)], 1)
        p, state = sess.run(None, {"input": inp, "state": state, "sr": sr})
        ctx = inp[:, -CONTEXT:]
        out.append(float(p.reshape(-1)[0]))
    return out


def segments_from_probs(probs, n_samples, threshold=DEFAULT_THRESHOLD, min_speech_ms=DEFAULT_MIN_SPEECH_MS,
                        min_silence_ms=DEFAULT_MIN_SILENCE_MS, pad_ms=SPEECH_PAD_MS):
    """Probabilities -> [(start_sample, end_sample), ...]. Speech starts at p >= threshold; it ends when p stays below
    max(threshold - 0.15, 0.01) for at least min_silence_ms (shorter gaps are merged into one segment); segments of
    min_speech_ms or less are dropped; each side is padded by pad_ms, and neighbours closer than 2*pad share the gap."""
    min_speech = SAMPLE_RATE * min_speech_ms / 1000
    min_silence = SAMPLE_RATE * min_silence_ms / 1000
    pad = SAMPLE_RATE * pad_ms / 1000
    neg = max(threshold - NEG_THRESHOLD_DELTA, 0.01)
    segs = []
    triggered = False
    start = temp_end = 0
    for i, p in enumerate(probs):
        cur = WINDOW * i
        if p >= threshold and temp_end:
            temp_end = 0
        if p >= threshold and not triggered:
            triggered, start = True, cur
            continue
        if p < neg and triggered:
            if not temp_end:
                temp_end = cur
            if cur - temp_end < min_silence:
                continue
            if temp_end - start > min_speech:
                segs.append([start, temp_end])
            triggered, temp_end = False, 0
    if triggered and n_samples - start > min_speech:
        segs.append([start, n_samples])
    for i, sg in enumerate(segs):
        if i == 0:
            sg[0] = int(max(0, sg[0] - pad))
        if i != len(segs) - 1:
            gap = segs[i + 1][0] - sg[1]
            if gap < 2 * pad:
                sg[1] += int(gap // 2)
                segs[i + 1][0] = int(max(0, segs[i + 1][0] - gap // 2))
            else:
                sg[1] = int(min(n_samples, sg[1] + pad))   # Silero's line; a no-op when n_samples matches probs (equivalent mutant)
                segs[i + 1][0] = int(max(0, segs[i + 1][0] - pad))
        else:
            sg[1] = int(min(n_samples, sg[1] + pad))
    return [(a, b) for a, b in segs]


def gate_samples(x, threshold=DEFAULT_THRESHOLD, min_speech_ms=DEFAULT_MIN_SPEECH_MS,
                 min_silence_ms=DEFAULT_MIN_SILENCE_MS, model_path=None):
    """16 kHz mono float32 array -> result dict."""
    mp = verified_model_path(model_path)
    probs = speech_probs(x, mp)
    segs = segments_from_probs(probs, len(x), threshold, min_speech_ms, min_silence_ms)
    return build_result(len(x), segs, threshold, min_speech_ms, min_silence_ms)


def build_result(n_samples, segs, threshold, min_speech_ms, min_silence_ms):
    dur = n_samples / SAMPLE_RATE
    speech = sum(b - a for a, b in segs) / SAMPLE_RATE
    return {
        "model": MODEL_NAME,
        "model_sha256": MODEL_SHA256,
        "threshold": threshold,
        "min_speech_ms": min_speech_ms,
        "min_silence_ms": min_silence_ms,
        "sample_rate": SAMPLE_RATE,
        "duration_s": round(dur, 3),
        "speech_s": round(speech, 3),
        "speech_frac": round(speech / dur, 4) if dur > 0 else 0.0,
        "segments": [[round(a / SAMPLE_RATE, 3), round(b / SAMPLE_RATE, 3)] for a, b in segs],
    }


def gate_file(path, **kw):
    return gate_samples(load_audio(path), **kw)


def dumps(result):
    return json.dumps(result, separators=(",", ":"), ensure_ascii=True) + "\n"


def main(argv=None):
    ap = argparse.ArgumentParser(prog="speech_gate", description="Silero speech gate (onnxruntime, no torch). JSON to stdout.")
    ap.add_argument("input", nargs="?", help="wav or any ffmpeg-decodable audio")
    ap.add_argument("--batch", metavar="LIST.txt", help="file with one input path per line; needs --out")
    ap.add_argument("--out", metavar="DIR", help="with --batch: one <basename>.json per input is written here")
    ap.add_argument("--threshold", type=float, default=DEFAULT_THRESHOLD)
    ap.add_argument("--min-speech-ms", type=int, default=DEFAULT_MIN_SPEECH_MS)
    ap.add_argument("--min-silence-ms", type=int, default=DEFAULT_MIN_SILENCE_MS)
    a = ap.parse_args(argv)
    kw = dict(threshold=a.threshold, min_speech_ms=a.min_speech_ms, min_silence_ms=a.min_silence_ms)
    if a.batch:
        if a.input or not a.out:
            ap.error("--batch LIST.txt takes --out DIR and no positional input")
        os.makedirs(a.out, exist_ok=True)
        paths = [ln.strip() for ln in open(a.batch) if ln.strip()]
        names = [os.path.basename(p) for p in paths]
        if len(set(names)) != len(names):
            ap.error("duplicate basenames in the batch list; outputs would overwrite each other")
        for p, n in zip(paths, names):
            with open(os.path.join(a.out, n + ".json"), "w") as f:
                f.write(dumps(gate_file(p, **kw)))
        print("%d files -> %s" % (len(paths), a.out), file=sys.stderr)
        return 0
    if not a.input:
        ap.error("input file or --batch required")
    sys.stdout.write(dumps(gate_file(a.input, **kw)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
