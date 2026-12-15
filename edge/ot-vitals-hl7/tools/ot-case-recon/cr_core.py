"""ot-case-recon core: roof time map, region merge, band SNR, loop flags, Sarvam send plan + cap. numpy + stdlib only (no engines here)."""
import json
import os
import re
import datetime as dt

try:
    import numpy as np
except ImportError:   # the Sarvam venv has no numpy; the send stage only needs the pure-python helpers
    np = None

SR = 16000
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
VAD_WIN = 512            # silero frame, 32 ms at 16 kHz
INR_PER_MIN = 0.49       # ot-drain estimator (ot_send.INR_PER_MIN); the real est comes from ot_send.est_inr when it is importable
MERGE_GAP_S, PAD_S, MIN_REGION_S, MAX_REGION_S = 1.0, 0.3, 1.0, 30.0
SNR_WITHIN_DB = 3.0
GAP_MIN_S = 0.5


def parse_ist(s):
    """'2026-11-09T06:00:00' (IST) or with offset -> epoch seconds."""
    t = dt.datetime.fromisoformat(s)
    if t.tzinfo is None:
        t = t.replace(tzinfo=IST)
    return t.timestamp()


def ist_str(epoch, frac=False):
    t = dt.datetime.fromtimestamp(epoch, IST)
    return t.strftime("%H:%M:%S") + (".%03d" % (t.microsecond // 1000) if frac else "")


class TimeMap:
    """Piecewise-linear map between roof-file seconds and wall-clock epoch. segments = [(file_s, epoch, dur_s)], sorted, non-overlapping
    in both axes; a gap in the tape (xrun, restart) is a hole between segments. 1 file second = 1 epoch second inside a segment."""

    def __init__(self, segments, meta=None):
        self.seg = sorted((float(a), float(b), float(c)) for a, b, c in segments)
        self.meta = meta or {}

    @classmethod
    def end_aligned(cls, total_s, end_epoch, meta=None):
        return cls([(0.0, end_epoch - total_s, total_s)], dict(meta or {}, kind="end_aligned"))

    @classmethod
    def load(cls, path):
        with open(path) as f:
            j = json.load(f)
        return cls([(s["file_s"], s["epoch"], s["dur_s"]) for s in j["segments"]], {k: v for k, v in j.items() if k != "segments"})

    def dump(self, path):
        with open(path, "w") as f:
            json.dump(dict(self.meta, segments=[{"file_s": a, "epoch": b, "dur_s": c} for a, b, c in self.seg]), f, indent=1)

    def to_epoch(self, file_s):
        for a, e, d in self.seg:
            if a <= file_s <= a + d:
                return e + (file_s - a)
        return None

    def to_file(self, epoch):
        for a, e, d in self.seg:
            if e <= epoch <= e + d:
                return a + (epoch - e)
        return None

    def span(self):
        a, e, d = self.seg[0]
        a2, e2, d2 = self.seg[-1]
        return e, e2 + d2

    def gaps(self, min_s=GAP_MIN_S):
        """[(epoch_start, epoch_end)] holes of more than min_s between segments (a recorder restart: no roof audio exists there). Smaller
        seams (ms of clock drift between segments) are not gaps."""
        return [(self.seg[i][1] + self.seg[i][2], self.seg[i + 1][1]) for i in range(len(self.seg) - 1)
                if self.seg[i + 1][1] > self.seg[i][1] + self.seg[i][2] + min_s]

    def gap_points(self, min_s=GAP_MIN_S):
        """file seconds where a hole sits (the audio file is continuous there, the wall clock jumps)."""
        return [self.seg[i][0] + self.seg[i][2] for i in range(len(self.seg) - 1)
                if self.seg[i + 1][1] > self.seg[i][1] + self.seg[i][2] + min_s]

    def file_runs(self, t0, t1):
        """Clip to epoch [t0, t1] and merge pieces that are contiguous in the FILE (even across a wall-clock hole) -> [(file_s, dur_s)]."""
        out = []
        for fs, ep, du in self.clip(t0, t1):
            if out and abs(out[-1][0] + out[-1][1] - fs) < 1e-6:
                out[-1] = (out[-1][0], out[-1][1] + du)
            else:
                out.append((fs, du))
        return out

    def tape_s(self, file_s):
        """seconds of tape position (byte/32000) of a file second, when the map knows tape_byte0, else None."""
        b0 = self.meta.get("tape_byte0")
        return None if b0 is None else b0 / 32000.0 + file_s

    def clip(self, t0, t1):
        """Segments of the map restricted to epoch [t0, t1] -> [(file_s, epoch, dur)]."""
        out = []
        for a, e, d in self.seg:
            lo, hi = max(t0, e), min(t1, e + d)
            if hi > lo:
                out.append((a + (lo - e), lo, hi - lo))
        return out


def speech_frames(probs, thr):
    return np.asarray(probs) >= thr


def raw_segments(probs, thr, frame_s=VAD_WIN / SR):
    """[(t0_s, t1_s)] runs of frames with prob >= thr (seconds from the start of the probs array)."""
    m = np.concatenate([[0], (np.asarray(probs) >= thr).astype(np.int8), [0]])
    d = np.diff(m)
    return [(float(a * frame_s), float(b * frame_s)) for a, b in zip(np.where(d == 1)[0], np.where(d == -1)[0])]


def merge_regions(segs, gap=MERGE_GAP_S, pad=PAD_S, min_s=MIN_REGION_S, max_s=MAX_REGION_S, limit=None):
    """Merge speech segments closer than `gap`, pad each side by `pad` (clamped to [0, limit]), keep regions >= min_s, split regions
    longer than max_s into equal pieces <= max_s. Padded regions never overlap (a pad is cut at the midpoint of a short gap)."""
    if not segs:
        return []
    merged = []
    for a, b in sorted(segs):
        if merged and a - merged[-1][1] <= gap:
            merged[-1][1] = max(merged[-1][1], b)
        else:
            merged.append([a, b])
    out = []
    for i, (a, b) in enumerate(merged):
        lo = a - pad
        hi = b + pad
        if i > 0:
            lo = max(lo, (merged[i - 1][1] + a) / 2.0)
        if i + 1 < len(merged):
            hi = min(hi, (b + merged[i + 1][0]) / 2.0)
        lo = max(lo, 0.0)
        if limit is not None:
            hi = min(hi, limit)
        if hi - lo < min_s:
            continue
        n = int(np.ceil((hi - lo) / max_s - 1e-9))
        w = (hi - lo) / n
        for k in range(n):
            out.append((lo + k * w, lo + (k + 1) * w))
    return out


def split_at_points(region, points):
    """Cut a (a, b) region at every point strictly inside it (file seconds of tape holes) -> list of (a, b)."""
    cuts = sorted(p for p in points if region[0] < p < region[1])
    edges = [region[0]] + cuts + [region[1]]
    return [(x, y) for x, y in zip(edges, edges[1:]) if y > x]


def band_snr_db(x, sr=SR):
    """Speech-band SNR proxy: band-pass 300-3400 Hz (FFT), then 90th / 10th percentile of 20 ms frame RMS in dB. 0.0 if too short."""
    x = np.asarray(x, np.float32)
    if len(x) < 5 * 320:
        return 0.0
    X = np.fft.rfft(x - x.mean())
    f = np.fft.rfftfreq(len(x), 1.0 / sr)
    X[(f < 300) | (f > 3400)] = 0
    y = np.fft.irfft(X, len(x))
    n = len(y) // 320
    rms = np.sqrt((y[: n * 320].reshape(n, 320) ** 2).mean(1)) + 1e-9
    return float(20 * np.log10(np.percentile(rms, 90) / np.percentile(rms, 10)))


def pick_send_mics(snr, roof="roof", within=SNR_WITHIN_DB):
    """snr = {mic: snr_db or None (unaligned)}. Roof always; plus the best other aligned mic when its SNR >= roof SNR - within."""
    sel = [roof]
    others = {m: v for m, v in snr.items() if m != roof and v is not None}
    if others:
        best = max(others, key=lambda m: (others[m], m))
        if others[best] >= (snr.get(roof) or 0.0) - within:
            sel.append(best)
    return sel


def best_snr_mic(snr):
    c = {m: v for m, v in snr.items() if v is not None}
    return max(c, key=lambda m: (c[m], m)) if c else None


# ---- loop guard (same rules as ot-multimic-stt/mm_score) ----
TOK = re.compile(r"[^\s.,;:!?\"'()\[\]{}।॥|/\\-]+")


def toks(text):
    return [t.lower() for t in TOK.findall(text or "")]


def collapse_runs(tk, keep=3):
    out, run = [], 0
    for t in tk:
        run = run + 1 if out and out[-1] == t else 1
        if run <= keep:
            out.append(t)
    return out


def ngram_share(tk, n=3):
    if len(tk) < n:
        return 0.0
    from collections import Counter
    grams = [tuple(tk[k:k + n]) for k in range(len(tk) - n + 1)]
    c = Counter(grams)
    cov = [False] * len(tk)
    for k, g in enumerate(grams):
        if c[g] >= 2:
            for m in range(k, k + n):
                cov[m] = True
    return sum(cov) / len(tk)


def is_loop(text, min_words=20, thr=0.5):
    t = toks(text)
    return len(t) >= min_words and ngram_share(t) > thr


def clean_text(text):
    """Collapse runs > 3 of one token to 3; returns (text, collapsed?)."""
    raw = (text or "").split()
    keep = []
    run = 0
    for w in raw:
        k = w.lower().strip(".,;:!?\"'()।॥")
        run = run + 1 if keep and keep[-1][0] == k else 1
        if run <= 3:
            keep.append((k, w))
    return " ".join(w for _, w in keep), len(keep) < len(raw)


# ---- spend / cap ----
def est_inr(seconds):
    return seconds / 60.0 * INR_PER_MIN


def plan_spend(pairs, done, cap, spent=0.0, est=est_inr):
    """pairs = [(key, seconds)] in send order, done = set(keys already answered). -> (to_send, skipped_for_cap, total_est, projected).
    Sends in order while spent + est <= cap; everything after the first one that would break the cap is skipped (never reordered)."""
    to_send, over = [], []
    tot = spent
    stop = False
    for key, sec in pairs:
        if key in done:
            continue
        e = est(sec)
        if stop or tot + e > cap + 1e-9:
            stop = True
            over.append(key)
            continue
        tot += e
        to_send.append(key)
    return to_send, over, sum(est(s) for k, s in pairs if k not in done), tot
