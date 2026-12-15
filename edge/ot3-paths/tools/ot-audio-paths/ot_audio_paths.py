"""ot_audio_paths: two OT audio paths. numpy only (the tone path additionally needs scipy via ot-vitals).

SPEECH PATH  per-mic ~90 Hz high-pass -> stationary noise suppression (profile learned from speech-free audio) ->
             best mic per 0.5 s frame by speech-band SNR with hysteresis -> optional reference subtraction -> 16 kHz mono.
TONE PATH    NO noise suppression. Narrowband monitor-tone detection (ot-vitals comb logic) on raw audio of the mics nearest
             the anaesthesia machine. Output events {t, pitch_hz, level, mic}.
ALIGNMENT    calibration JSON {mic: {offset_s, drift_ppm}} vs the roof mic, else cross-correlation of shared ambient noise per block.
"""
import json
import os
import sys

import numpy as np

SR = 16000
OT_VITALS_DIR = os.environ.get("OT_VITALS_DIR", os.path.expanduser("~/wt/ot-vitals-p1/tools/ot-vitals"))


# ------------------------------------------------------------------ speech path
def highpass(x, fc=90.0, order=4, sr=SR):
    """Zero-phase Butterworth-magnitude high-pass applied in the frequency domain (|H|^2, so effective order 2*order)."""
    x = np.asarray(x, np.float32)
    n = len(x)
    if n == 0:
        return x
    X = np.fft.rfft(x)
    f = np.fft.rfftfreq(n, 1.0 / sr)
    r = (f / fc) ** (2 * order)
    H = r / (1.0 + r)
    return np.fft.irfft(X * H, n).astype(np.float32)


NFFT, HOP = 512, 128


def _stft(x):
    win = np.sqrt(np.hanning(NFFT + 1)[:-1]).astype(np.float32)
    pad = np.pad(x, (NFFT, NFFT + NFFT))
    n = 1 + (len(pad) - NFFT) // HOP
    idx = np.arange(n)[:, None] * HOP + np.arange(NFFT)[None, :]
    return np.fft.rfft(pad[idx] * win, axis=1), win


def _istft(S, win, n):
    fr = np.fft.irfft(S, NFFT, axis=1) * win
    out = np.zeros(NFFT + HOP * (len(fr) - 1), np.float32)
    nrm = np.zeros_like(out)
    w2 = (win ** 2)
    for i in range(len(fr)):  # ~38 k frames per 5 min; cheap loop of slice adds
        out[i * HOP:i * HOP + NFFT] += fr[i]
        nrm[i * HOP:i * HOP + NFFT] += w2
    out /= np.maximum(nrm, 1e-6)
    return out[NFFT:NFFT + n]


def speech_free_mask(n_samples, speech_segments_s=None, pad_s=0.5, sr=SR, x=None, pct=40.0):
    """Boolean per-sample mask, True where it is safe to learn noise. From Silero segments [[s,e],..] (seconds) when given
    (padded by pad_s); otherwise the quietest `pct` percent of 0.5 s blocks of x."""
    m = np.ones(n_samples, bool)
    if speech_segments_s is not None:
        for a, b in speech_segments_s:
            m[max(0, int((a - pad_s) * sr)):min(n_samples, int((b + pad_s) * sr))] = False
        return m
    if x is None:
        raise ValueError("need segments or x")
    bl = sr // 2
    nb = max(1, n_samples // bl)
    e = np.array([np.mean(x[i * bl:(i + 1) * bl] ** 2) for i in range(nb)])
    thr = np.percentile(e, pct)
    m[:] = False
    for i in range(nb):
        if e[i] <= thr:
            m[i * bl:(i + 1) * bl] = True
    return m


def learn_noise_psd(x, mask=None, min_s=2.0, sr=SR):
    """Stationary noise PSD per rfft bin = mean power of STFT frames fully inside the speech-free mask.
    Falls back to the quietest 20% frames when under min_s seconds of speech-free audio exist."""
    S, _ = _stft(x)
    P = (S.real ** 2 + S.imag ** 2)
    nfr = len(P)
    centre = np.clip(np.arange(nfr) * HOP - NFFT + NFFT // 2, 0, len(x) - 1)
    if mask is not None and mask.sum() / sr >= min_s:
        ok = mask[centre]
        if ok.sum() >= 8:
            return P[ok].mean(0)
    fe = P.sum(1)
    return P[fe <= np.percentile(fe, 20)].mean(0)


def noise_suppress(x, noise_psd, over=1.0, floor_db=-6.0, smooth_bins=3, sr=SR):
    """Stationary spectral subtraction (Wiener-like gain). Gain smoothed across bins and (decision-directed) across time."""
    x = np.asarray(x, np.float32)
    S, win = _stft(x)
    P = S.real ** 2 + S.imag ** 2
    N = noise_psd[None, :] * over
    g = np.maximum(1.0 - N / np.maximum(P, 1e-12), 0.0)
    g = np.sqrt(g)
    if smooth_bins > 1:
        k = np.ones(smooth_bins) / smooth_bins
        g = np.apply_along_axis(lambda r: np.convolve(r, k, 'same'), 1, g)
    gmin = 10 ** (floor_db / 20)
    g = np.maximum(g, gmin)
    # light temporal smoothing (attack fast, release slow) to limit musical noise
    for i in range(1, len(g)):
        g[i] = np.maximum(g[i], 0.7 * g[i - 1])
    return _istft(S * g, win, len(x))


def speech_band_snr_db(x, noise_psd=None, sr=SR, frame_s=0.5, lo=300.0, hi=3400.0):
    """Per-0.5 s-frame speech-band (300-3400 Hz) SNR in dB. noise = given PSD (per STFT bin) or the p10 of frame power."""
    S, _ = _stft(np.asarray(x, np.float32))
    P = S.real ** 2 + S.imag ** 2
    f = np.fft.rfftfreq(NFFT, 1.0 / sr)
    b = (f >= lo) & (f <= hi)
    fp = P[:, b].sum(1)
    per = int(round(frame_s * sr / HOP))
    nfr = max(1, (len(x) // (HOP)) // per)
    centre = np.arange(len(fp))
    fb = np.array([fp[(centre >= i * per + 4) & (centre < (i + 1) * per + 4)].mean() for i in range(nfr)])
    if noise_psd is not None:
        nf = float(noise_psd[b].sum())
    else:
        nf = float(np.percentile(fb, 10))
    return 10 * np.log10(np.maximum(fb, 1e-20) / max(nf, 1e-20))


def select_best_mic(snr_db, margin_db=3.0, hold_frames=2):
    """snr_db: (n_mics, n_frames). Choose a mic per frame: stay on the current mic until another beats it by margin_db for
    hold_frames consecutive frames (hysteresis). Starts on the best mic of frame 0."""
    snr = np.asarray(snr_db, float)
    m, n = snr.shape
    cur = int(np.argmax(snr[:, 0]))
    sel = np.zeros(n, int)
    cand, run = None, 0
    for i in range(n):
        b = int(np.argmax(snr[:, i]))
        if b != cur and snr[b, i] > snr[cur, i] + margin_db:
            run = run + 1 if cand == b else 1
            cand = b
            if run >= hold_frames:
                cur, cand, run = b, None, 0
        else:
            cand, run = None, 0
        sel[i] = cur
    return sel


def mix_selected(chans, sel, frame_s=0.5, sr=SR, xfade_s=0.02):
    """chans (n_mics, n) -> mono taking mic sel[k] in frame k, with a short linear cross-fade at each switch."""
    chans = np.asarray(chans, np.float32)
    n = chans.shape[1]
    fl = int(round(frame_s * sr))
    idx = np.minimum(np.arange(n) // fl, len(sel) - 1)
    w = np.zeros((chans.shape[0], n), np.float32)
    w[np.asarray(sel)[idx], np.arange(n)] = 1.0
    xf = max(1, int(xfade_s * sr))
    k = np.ones(xf, np.float32) / xf
    for i in range(w.shape[0]):
        if w[i].any() and not w[i].all():
            w[i] = np.convolve(w[i], k, 'same')
    w /= np.maximum(w.sum(0, keepdims=True), 1e-6)
    return (chans * w).sum(0)


def reference_subtract(x, refs, noise_mask, strength=1.0):
    """Optional. Per-bin transfer ref->x learned on speech-free frames, subtract strength*H*ref in all frames.
    Only for refs that carry no speech leakage; needs aligned mics. refs: list of arrays, same length as x."""
    Sx, win = _stft(x)
    centre = np.clip(np.arange(len(Sx)) * HOP - NFFT + NFFT // 2, 0, len(x) - 1)
    ok = noise_mask[centre]
    if ok.sum() < 8:
        return x
    out = Sx.copy()
    for r in refs:
        Sr, _ = _stft(r)
        H = (Sx[ok] * np.conj(Sr[ok])).mean(0) / np.maximum((np.abs(Sr[ok]) ** 2).mean(0), 1e-12)
        out = out - strength * H[None, :] * Sr
    return _istft(out, win, len(x))


def speech_path(mics, speech_segments_s=None, use_reference=False, noise_psds=None):
    """mics: list of 1-D float arrays at 16 kHz (one entry for single-mic). Mics must already be aligned (align_mics).
    speech_segments_s: Silero segments of the (best/only) mic, used to learn noise. -> (mono float32, info dict)."""
    mics = [np.asarray(m, np.float32) for m in mics]
    n = min(len(m) for m in mics)
    mics = [m[:n] for m in mics]
    info = {"n_mics": len(mics)}
    mask = speech_free_mask(n, speech_segments_s, x=mics[0])
    info["noise_learn_s"] = round(float(mask.sum()) / SR, 1)
    cleaned, snrs = [], []
    for i, m in enumerate(mics):
        h = highpass(m)
        psd = noise_psds[i] if noise_psds is not None else learn_noise_psd(h, mask)
        c = noise_suppress(h, psd)
        cleaned.append(c)
        snrs.append(speech_band_snr_db(h, psd))
    if len(cleaned) == 1:
        out = cleaned[0]
        info["sel_frac"] = [1.0]
    else:
        nf = min(len(s) for s in snrs)
        sel = select_best_mic(np.array([s[:nf] for s in snrs]))
        out = mix_selected(np.array(cleaned), sel)
        info["sel_frac"] = [round(float((sel == i).mean()), 3) for i in range(len(cleaned))]
        info["n_switch"] = int((np.diff(sel) != 0).sum())
        if use_reference:
            # only mics NEVER selected in this window may serve as references (every OT mic carries speech: subtracting a
            # mic that is selected part of the time would cancel speech). Off by default.
            never = [j for j in range(len(mics)) if not (sel == j).any()]
            info["ref_mics"] = never
            if never:
                out = reference_subtract(out, [highpass(mics[j]) for j in never], mask)
    return np.clip(out, -1.0, 1.0).astype(np.float32), info


# ------------------------------------------------------------------ alignment
def load_calibration(path, ref_name="roof"):
    """Orchestrator calibration JSON -> {mic: {offset_s, drift_ppm}} vs the roof mic, or None when absent/unreadable.
    Accepts the flat form {mic: {offset_s, drift_ppm}} and the cal-YYYYMMDD.json form {"mics": {mic: {offset_s_vs_roof, drift_ppm}}}.
    In the latter drift_ppm is per mic against a common clock, so the drift used is mic - roof (checked on the 7 Nov calibration
    audio: pi-cond 2426.6 ppm is a real ~0.24 % rate mismatch and the sign matches a lag that grows with time; the small
    (|d| < ~10 ppm) signs are inside the cross-correlation noise and are NOT verified).
    offset_s > 0 means the mic hears the sound later than the roof mic, on wall-clock-aligned files (undone by align_apply)."""
    try:
        with open(os.path.expanduser(path)) as f:
            d = json.load(f)
        mics = d.get("mics") if isinstance(d.get("mics"), dict) else d
        rd = float((mics.get(ref_name) or {}).get("drift_ppm", 0.0)) if "mics" in d else 0.0
        out = {}
        for k, v in mics.items():
            if not isinstance(v, dict):
                continue
            off = v.get("offset_s_vs_roof", v.get("offset_s", 0.0))
            out[k] = {"offset_s": float(off), "drift_ppm": float(v.get("drift_ppm", 0.0)) - rd}
            tr = v.get("t_ref_s", d.get("t_ref_s"))
            if tr is not None:
                out[k]["t_ref_s"] = float(tr)
        return out
    except (OSError, ValueError, TypeError, AttributeError):
        return None


def _gcc_phat(a, b, max_lag, sr=SR, lo=100.0, hi=4000.0):
    """lag (s) such that b(t) ~ a(t - lag)... returned as: positive lag = b is DELAYED relative to a."""
    n = 1 << int(np.ceil(np.log2(len(a) + len(b))))
    A, B = np.fft.rfft(a, n), np.fft.rfft(b, n)
    R = B * np.conj(A)
    f = np.fft.rfftfreq(n, 1.0 / sr)
    R = R / np.maximum(np.abs(R), 1e-9)
    R[(f < lo) | (f > hi)] = 0
    cc = np.fft.irfft(R, n)
    ml = int(max_lag * sr)
    cc = np.concatenate([cc[-ml:], cc[:ml + 1]])
    k = int(np.argmax(cc))
    # parabolic refinement
    if 0 < k < len(cc) - 1:
        y0, y1, y2 = cc[k - 1], cc[k], cc[k + 1]
        d = y0 - 2 * y1 + y2
        k = k + (0.5 * (y0 - y2) / d if abs(d) > 1e-12 else 0.0)
    return (k - ml) / sr, float(np.max(cc) / max(np.median(np.abs(cc)), 1e-12))


def estimate_alignment(ref, other, sr=SR, block_s=60.0, max_lag_s=1.0, min_peak=8.0):
    """Per-block GCC-PHAT lag of `other` vs `ref` (shared ambient noise), then a line fit lag(t) = offset + drift*t.
    Returns {ok, offset_s, drift_ppm, n_blocks, lags:[(t, lag)]}; ok=False (offset/drift None) when no block had a usable peak; `other(t) = ref(t - lag)` so aligned = other(t + lag)."""
    n = min(len(ref), len(other))
    bl = int(block_s * sr)
    ts, lags = [], []
    for s in range(0, n - bl + 1, bl):
        lag, pk = _gcc_phat(ref[s:s + bl], other[s:s + bl], max_lag_s, sr)
        if pk >= min_peak:
            ts.append((s + bl / 2) / sr)
            lags.append(lag)
    if len(ts) == 0:   # FAILURE, not "offset 0": e.g. a large rate mismatch (pi-cond ~2400 ppm) smears every block's peak
        return {"ok": False, "offset_s": None, "drift_ppm": None, "n_blocks": 0, "lags": []}
    if len(ts) == 1:
        return {"ok": True, "offset_s": float(lags[0]), "drift_ppm": 0.0, "n_blocks": 1, "lags": list(zip(ts, lags))}
    ts_a, lg = np.array(ts), np.array(lags)
    A = np.vstack([np.ones_like(ts_a), ts_a]).T
    coef, *_ = np.linalg.lstsq(A, lg, rcond=None)
    res = lg - A @ coef
    keep = np.abs(res) <= max(3 * np.median(np.abs(res)), 2.0 / sr)  # one robust refit
    if keep.sum() >= 2:
        coef, *_ = np.linalg.lstsq(A[keep], lg[keep], rcond=None)
    return {"ok": True, "offset_s": float(coef[0]), "drift_ppm": float(coef[1] * 1e6), "n_blocks": len(ts), "lags": list(zip(ts, lags))}


def align_apply(other, offset_s, drift_ppm, sr=SR, t_ref_s=0.0):
    """Resample `other` so it lines up with the reference: aligned(t) = other(t + offset + drift*(t - t_ref)) (linear interpolation).
    offset_s is the lag AT t_ref_s (the calibration reference point), not at file start."""
    other = np.asarray(other, np.float32)
    t = np.arange(len(other)) / sr
    src = (t + offset_s + drift_ppm * 1e-6 * (t - t_ref_s)) * sr
    return np.interp(src, np.arange(len(other)), other, left=0.0, right=0.0).astype(np.float32)


def wall_clock_trim(mics, t0_epochs, sr=SR):
    """Trim/pad so every mic starts at the same wall-clock instant (the latest start). t0_epochs: file start (epoch s) per mic.
    The calibration offsets are wall-clock based, so cal inputs MUST be trimmed like this first. -> (list, common_t0)."""
    c = max(t0_epochs)
    out = []
    for m, t0 in zip(mics, t0_epochs):
        k = int(round((c - t0) * sr))
        m = np.asarray(m, np.float32)
        out.append(m[k:] if k >= 0 else np.pad(m, (-k, 0)))
    return out, c


def align_mics(mics, names, ref_name, calibration_path=None, t0_epochs=None, cal_t_ref_s=None, **kw):
    """-> (aligned list, {mic: {ok, offset_s, drift_ppm, source}}).
    t0_epochs (file start per mic, epoch s): inputs are first trimmed to a common wall-clock start (needed for calibration offsets,
    and so that calibration and xcorr mics are in the same time base). Without it info['_wall_clock_trimmed'] is False.
    cal_t_ref_s: file time (after trimming) at which the calibration offset was measured (round 1 of the cal run, ~7.2 s on the
    7 Nov calibration); the cal JSON key t_ref_s overrides it. Default 0 = offset applies at file start (a warning is in info).
    A mic whose xcorr fallback fails is passed through UNALIGNED with ok=False; the caller must not mix it."""
    cal = load_calibration(calibration_path) if calibration_path else None
    trimmed = t0_epochs is not None
    if trimmed:
        mics, _c = wall_clock_trim(mics, t0_epochs)
    ref = np.asarray(mics[names.index(ref_name)], np.float32)
    out, info = [], {"_wall_clock_trimmed": trimmed}
    for nm, m in zip(names, mics):
        if nm == ref_name:
            out.append(ref); info[nm] = {"ok": True, "offset_s": 0.0, "drift_ppm": 0.0, "source": "ref"}
            continue
        if cal and nm in cal:
            o, d, src = cal[nm]["offset_s"], cal[nm]["drift_ppm"], "calibration"
            tr = cal[nm].get("t_ref_s", cal_t_ref_s if cal_t_ref_s is not None else 0.0)
            out.append(align_apply(m, o, d, t_ref_s=tr)); info[nm] = {"ok": True, "offset_s": o, "drift_ppm": d, "source": src, "t_ref_s": tr}
            if cal_t_ref_s is None and "t_ref_s" not in cal[nm]:
                info[nm]["warning"] = "t_ref_s unknown: calibration offset applied at t=0"
            continue
        e = estimate_alignment(ref, m, **kw)
        if not e["ok"]:
            out.append(np.asarray(m, np.float32)); info[nm] = {"ok": False, "offset_s": None, "drift_ppm": None, "source": "xcorr_failed"}
            continue
        out.append(align_apply(m, e["offset_s"], e["drift_ppm"])); info[nm] = {"ok": True, "offset_s": e["offset_s"], "drift_ppm": e["drift_ppm"], "source": "xcorr"}
    return out, info


# ------------------------------------------------------------------ tone path
def _vitals():
    if OT_VITALS_DIR not in sys.path:
        sys.path.insert(0, OT_VITALS_DIR)
    import ot_vitals  # noqa: E402
    return ot_vitals


def tone_path(x, mic="mic", t0=0.0):
    """x raw 16 kHz mono (NO suppression, no high-pass). -> list of {t, pitch_hz, level, mic, kind, dur_ms}.
    Detection and classification are ot-vitals' (harmonic comb events -> pulse beeps / alarm tones)."""
    ov = _vitals()
    import comb
    ev = comb.find_events(np.asarray(x, np.float32))
    for e in ev:
        e["T"] = e["t"] + t0
    pulse, alarms, other, band, longb = ov.classify(ev)
    out = []
    for kind, lst in (("pulse", pulse), ("alarm", alarms), ("long_tone", longb)):
        for e in lst:
            out.append({"t": round(e["T"], 3), "pitch_hz": round(e["f0"], 1), "level": round(e["level_db"], 1), "mic": mic,
                        "kind": kind, "dur_ms": round(e["dur_ms"], 1)})
    out.sort(key=lambda r: r["t"])
    return out
