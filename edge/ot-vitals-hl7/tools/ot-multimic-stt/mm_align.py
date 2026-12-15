"""Cross-correlation aligner: where does the roof-mic segment sit inside another mic's audio? numpy only.
GCC-PHAT (partial whitening, 100-4000 Hz) over a +-search window; z = (peak - mean) / std of the correlation outside +-0.1 s of the peak."""
import numpy as np

SR = 16000


def _spec(x, nf):
    X = np.fft.rfft(x - x.mean(), nf)
    f = np.fft.rfftfreq(nf, 1.0 / SR)
    X[(f < 100) | (f > 4000)] = 0
    return X


def find_lag(ref, other, search_s=3.0, center_s=0.0, sr=SR):
    """ref: roof samples of the segment. other: samples of the other mic over [seg_start + center - search - guard, seg_end + center + search + guard]
    laid out by the caller as `pre = int((search_s) * sr)` samples before the nominal start (i.e. other[pre:] nominally lines up with ref).
    -> (lag_s, z): the other mic's content for roof time t is at nominal time t + lag (so lag>0 means the other mic is later). lag is the
    offset from the NOMINAL position the caller laid out (the caller adds center_s itself)."""
    n = len(ref)
    pre = int(round(search_s * sr))
    if n < sr // 2 or len(other) < n:
        return None, 0.0
    nf = 1 << (n + len(other) - 1).bit_length()
    R, O = _spec(ref, nf), _spec(other, nf)
    cross = O * np.conj(R)
    mag = np.abs(cross) + 1e-12
    c = np.fft.irfft(cross / np.sqrt(mag), nf)[: len(other) - n + 1]  # c[k]: ref placed at other[k:k+n]
    lo, hi = max(0, pre - int(round(search_s * sr))), min(len(c), pre + int(round(search_s * sr)) + 1)
    w = c[lo:hi]
    if len(w) < 10:
        return None, 0.0
    k = int(np.argmax(w))
    guard = int(0.1 * sr)
    mask = np.ones(len(w), bool)
    mask[max(0, k - guard): k + guard + 1] = False
    rest = w[mask] if mask.any() else w
    z = float((w[k] - rest.mean()) / (rest.std() + 1e-12))
    return (lo + k - pre) / sr, z
