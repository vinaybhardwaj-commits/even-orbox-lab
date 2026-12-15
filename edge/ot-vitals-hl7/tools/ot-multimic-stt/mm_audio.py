"""Audio helpers for ot-multimic-stt: ffmpeg decode to 16 kHz mono float32, FLAC writer, labcap file index and windowed loader.
numpy only (no soundfile/scipy), so it runs in any venv that has numpy."""
import datetime as dt
import glob
import json
import os
import re
import subprocess

import numpy as np

SR = 16000
LABCAP_MICS = ["o3-mic2", "o3-cam", "pi-cond", "pi-diag", "pi-down"]
ROOF = "roof"
MICS = [ROOF] + LABCAP_MICS
_NAME = re.compile(r"^(\d{8}T\d{6})Z\.flac$")


def decode(path, ss=None, t=None):
    """float32 mono 16 kHz samples of a file (optionally a [ss, ss+t) slice). Raises RuntimeError on ffmpeg failure."""
    cmd = ["ffmpeg", "-v", "error"]
    if ss is not None:
        cmd += ["-ss", "%.3f" % ss]
    if t is not None:
        cmd += ["-t", "%.3f" % t]
    cmd += ["-i", path, "-ac", "1", "-ar", str(SR), "-f", "s16le", "-"]
    r = subprocess.run(cmd, capture_output=True, timeout=300)
    if r.returncode != 0:
        raise RuntimeError("ffmpeg_decode_failed")
    return np.frombuffer(r.stdout[: len(r.stdout) // 2 * 2], dtype="<i2").astype(np.float32) / 32768.0


def to_pcm16(x):
    return (np.clip(x, -1.0, 1.0) * 32767.0).round().astype("<i2").tobytes()


def write_flac(path, x):
    """16 kHz mono FLAC from float samples (written to path.part then renamed, mode 0600). Never overwrites an existing file."""
    if os.path.exists(path):
        return False
    os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
    tmp = path + ".part"
    r = subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "s16le", "-ar", str(SR), "-ac", "1", "-i", "-", "-f", "flac", tmp],
                       input=to_pcm16(x), capture_output=True, timeout=300)
    if r.returncode != 0:
        raise RuntimeError("ffmpeg_flac_failed")
    os.chmod(tmp, 0o600)
    os.rename(tmp, path)
    return True


def name_epoch(fn):
    m = _NAME.match(os.path.basename(fn))
    if not m:
        return None
    return dt.datetime.strptime(m.group(1), "%Y%m%dT%H%M%S").replace(tzinfo=dt.timezone.utc).timestamp()


def labcap_index(root, role, days):
    """[(start_epoch, dur_s, path)] sorted, for the IST-date dirs in `days` (a few neighbours are fine). Duration from the sidecar
    (samples / rate); 30.0 when the sidecar is missing or unreadable."""
    out = []
    for d in days:
        for p in glob.glob(os.path.join(root, role, d, "*.flac")):
            t = name_epoch(p)
            if t is None:
                continue
            dur = 30.0
            try:
                with open(p[:-5] + ".json") as f:
                    j = json.load(f)
                dur = float(j["samples"]) / float(j.get("rate") or SR)
            except Exception:
                pass
            out.append((t, dur, p))
    out.sort()
    return out


def load_window(index, a, b):
    """(samples, coverage_s): the window [a, b) epoch seconds assembled from the index files placed by file-name time. Gaps are zeros.
    Only files overlapping the window are decoded."""
    buf = np.zeros(int(round((b - a) * SR)), np.float32)
    cov = 0.0
    for t, dur, p in index:
        if t >= b or t + dur <= a:
            continue
        try:
            x = decode(p)
        except Exception:
            continue
        s0 = int(round((t - a) * SR))
        i0, j0 = max(0, -s0), max(0, s0)
        n = min(len(x) - i0, len(buf) - j0)
        if n > 0:
            buf[j0:j0 + n] = x[i0:i0 + n]
            cov += n / SR
    return buf, cov


def snr_db(x):
    """Crude segment SNR: 90th percentile frame RMS over 10th percentile frame RMS (20 ms frames), dB. 0.0 for silence."""
    n = len(x) // 320
    if n < 5:
        return 0.0
    rms = np.sqrt((x[: n * 320].reshape(n, 320) ** 2).mean(1)) + 1e-9
    return float(20 * np.log10(np.percentile(rms, 90) / np.percentile(rms, 10)))
