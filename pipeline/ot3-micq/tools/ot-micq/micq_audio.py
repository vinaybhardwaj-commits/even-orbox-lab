"""micq_audio.py - decode, labcap assembly and cross-correlation alignment (numpy only; ffmpeg for decode).
All mics are aligned to the OT3 roof tape. Filename times are NOT exact (pi-cond drifts ~2426 ppm), so every 5-min roof chunk gets a
per-mic lag line lag(t)=a+b*t from 3 block cross-correlations of 50 Hz speech-band envelopes (search centred on the previous chunk's lag)."""
from __future__ import annotations

import datetime as dt
import glob
import os
import subprocess

import numpy as np

SR = 16000
ENV_HZ = 50


def decode(path, sr=SR):
    p = subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-i", path, "-ac", "1", "-ar", str(sr), "-f", "f32le", "-"], capture_output=True)
    if p.returncode != 0:
        raise RuntimeError("ffmpeg: " + p.stderr.decode()[:200])
    return np.frombuffer(p.stdout, np.float32).copy()


def write_flac(path, x, sr=SR):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    pcm = (np.clip(x, -1, 1) * 32767).astype("<i2").tobytes()
    p = subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-y", "-f", "s16le", "-ar", str(sr), "-ac", "1", "-i", "-", "-compression_level", "5", path],
                       input=pcm, capture_output=True)
    if p.returncode != 0:
        raise RuntimeError("ffmpeg flac: " + p.stderr.decode()[:200])


def write_wav(path, x, sr=SR):
    import soundfile as sf
    os.makedirs(os.path.dirname(path), exist_ok=True)
    sf.write(path, np.clip(x, -1, 1), sr, subtype="PCM_16")


def parse_utc(s):
    s = s.replace("Z", "+00:00")
    return dt.datetime.fromisoformat(s).astimezone(dt.timezone.utc).timestamp()


def labcap_pieces(root, role, t0, t1):
    """[(start_epoch, flac_path, dur_s)] of role pieces overlapping [t0,t1). Start from the sidecar start_utc, else the filename (UTC)."""
    out = []
    days = {dt.datetime.fromtimestamp(t + 19800, dt.timezone.utc).strftime("%Y-%m-%d") for t in (t0 - 120, t1 + 120)}
    for day in sorted(days):
        for f in sorted(glob.glob(os.path.join(root, role, day, "*.flac"))):
            b = os.path.basename(f)[:-5]
            try:
                st = dt.datetime.strptime(b, "%Y%m%dT%H%M%SZ").replace(tzinfo=dt.timezone.utc).timestamp()
            except ValueError:
                continue
            out.append((st, f))
    out.sort()
    res = []
    for st, f in out:
        if st >= t1 or st + 70 <= t0:
            continue
        res.append((st, f))
    return res


def labcap_buffer(root, role, t0, t1, decoder=decode):
    """Pieces placed by (inexact) filename time into a zero buffer covering [t0,t1). Returns (buf, covered_s)."""
    buf = np.zeros(int(round((t1 - t0) * SR)), np.float32)
    cov = 0.0
    for st, f in labcap_pieces(root, role, t0, t1):
        try:
            x = decoder(f)
        except Exception:
            continue
        s0 = int(round((st - t0) * SR))
        i0, j0 = max(0, -s0), max(0, s0)
        n = min(len(x) - i0, len(buf) - j0)
        if n > 0:
            buf[j0:j0 + n] = x[i0:i0 + n]
            cov += n / SR
    return buf, cov


def envelope(x, hz=ENV_HZ, sr=SR):
    """log energy of the 300-3400 Hz band per 1/hz s, mean-removed (speech-rhythm envelope)."""
    n = int(sr // hz)
    m = len(x) // n
    if m < 4:
        return np.zeros(0)
    X = np.fft.rfft(x[: m * n].reshape(m, n) * np.hanning(n), axis=1)
    f = np.fft.rfftfreq(n, 1 / sr)
    band = (f >= 300) & (f <= 3400)
    e = np.log10((np.abs(X[:, band]) ** 2).sum(1) + 1e-10)
    return e - e.mean()


def xcorr_lag(ref, mic, max_lag_s, centre_s=0.0, hz=ENV_HZ):
    """Lag L (s) such that mic[t+L] ~ ref[t], searched in centre+-max_lag. Returns (lag_s, z) where z = (peak-median)/(1.4826*MAD) over the searched lags."""
    a, b = envelope(ref, hz), envelope(mic, hz)
    n = min(len(a), len(b))
    if n < hz * 5:
        return centre_s, 0.0
    a, b = a[:n], b[:n]
    nf = 1 << int(np.ceil(np.log2(2 * n)))
    c = np.fft.irfft(np.fft.rfft(b, nf) * np.conj(np.fft.rfft(a, nf)), nf)
    idx = np.arange(nf)
    lags = np.where(idx < nf // 2, idx, idx - nf)  # circular index -> lag in frames (b delayed vs a)
    k0, k1 = int(round((centre_s - max_lag_s) * hz)), int(round((centre_s + max_lag_s) * hz))
    sel = (lags >= k0) & (lags <= k1) & (np.abs(lags) < n)
    if not sel.any():
        return centre_s, 0.0
    cs, ls = c[sel], lags[sel]
    i = int(np.argmax(cs))
    allc = c[np.abs(lags) < n]  # null distribution: every lag, not just the searched window (the envelope correlation is broad)
    med = np.median(allc)
    mad = np.median(np.abs(allc - med)) * 1.4826 + 1e-12
    return float(ls[i]) / hz, float((cs[i] - med) / mad)


def chunk_lag_line(ref, mic, prior_s=0.0, max_lag_s=3.0, z_min=4.0, blocks=3):
    """Per-chunk lag(t)=a+b*t by block cross-correlation. mic is the filename-placed buffer (same length as ref).
    Returns dict(a, b, z (best block z), nblocks_ok, lags=[(tc,lag,z)]) or None when no block clears z_min."""
    n = len(ref)
    bl = n // blocks
    pts = []
    for k in range(blocks):
        s, e = k * bl, (k + 1) * bl
        # a block's own lag changes by < ~1 s even at 2400 ppm; search +-max_lag around the prior
        lag, z = xcorr_lag(ref[s:e], mic[s:e], max_lag_s, prior_s)
        pts.append(((s + e) / 2 / SR, lag, z))
    ok = [p for p in pts if p[2] >= z_min]
    if not ok:
        return None
    if len(ok) == 1:
        a, b = ok[0][1], 0.0
    else:
        t = np.array([p[0] for p in ok]); l = np.array([p[1] for p in ok])
        b, a = np.polyfit(t, l, 1)
        if abs(b) > 0.01:  # > 10000 ppm is not clock drift
            a, b = float(np.median(l)), 0.0
    return {"a": float(a), "b": float(b), "z": float(max(p[2] for p in ok)), "nblocks_ok": len(ok), "lags": [(round(p[0], 1), round(p[1], 3), round(p[2], 1)) for p in pts]}


def apply_lag_line(mic, a, b, sr=SR):
    """aligned[t] = mic[t + a + b*t] (linear interpolation; zeros outside)."""
    n = len(mic)
    t = np.arange(n) / sr
    src = (t + a + b * t) * sr
    return np.interp(src, np.arange(n), mic, left=0.0, right=0.0).astype(np.float32)


def segment_lag(line, t_mid):
    return line["a"] + line["b"] * t_mid
