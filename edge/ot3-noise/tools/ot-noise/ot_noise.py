#!/usr/bin/env python3
"""ot_noise.py - OT room noise catalogue. Scans room audio and writes an event catalogue of noise sources (what we must
filter) next to the keep classes (speech, monitor beeps/alarms). The catalogue itself is numbers; `snippets` (V ruling: KEEP
data) additionally cuts per-event FLAC clips under ~/eta-data/ot-noise/snippets, bounded by a disk cap. Transcripts (Sarvam) are
stored under ~/eta-data, never in git.
Keep-data ruling: V's own words in the OrbOrch thread, 7 Nov 2026 07:25 IST: 'Why do you keep insisting on deleting data?'.

Event row (JSONL): start_utc, end_utc, source, mic, class, confidence, band_db (8 x 1 kHz bands 0-8 kHz, dBFS of the mean
power in each band over the event), level_dbfs (RMS over the event) + class extras (keep, f0_hz, delta_db, ...).

Classes
  keep   : speech (Silero gate, heuristic fallback), monitor_beep (pulse-ox pitch + rate), monitor_alarm (tone pattern)
  noise  : floor (piece floor segment, not a ventilation claim), floor_step / ventilation_onoff (floor change >= 6 dB; onoff = broadband, not a tone), mains_hum (50 Hz + harmonics),
           suction (steady broadband hiss above the floor), esu (HF buzz with harmonic comb, sharp edges),
           clatter (>= 3 impacts within 3 s), impact (broadband transient), thump (low transient, door/trolley),
           steady_tone (tone >= 5 s, machine whine), music (changing stable-peak sets), unknown (clustered: cluster field)
Monitor-tone idea and the pulse ladder range (540-820 Hz, anchor 655.3 Hz) are taken from ~/wt/ot-vitals-p1/tools/ot-vitals
(ot_vitals.py: ANCHOR_HZ / narrowband 1 Hz grid; comb.py was too slow for a multi-day scan: 35 s per 5 min piece), re-done
here as a cheap narrowband tone tracker.
"""
import argparse, datetime as dt, glob, importlib.util, json, os, re, subprocess, sys
import numpy as np

SR = 16000
NFFT, HOP = 1024, 256                 # 64 ms window, 16 ms hop, 15.6 Hz bins
FR_S = HOP / SR
BLOCK = 62                            # frames per block (0.992 s)
BLK_S = BLOCK * FR_S
EDGES = np.arange(0, 8001, 1000)      # 8 bands
BIN_HZ = SR / NFFT
VERSION = "ot-noise/1"

# thresholds (all in dB / seconds; documented in README)
VENT_STEP_DB = 6.0
HUM_PROM_DB = 10.0
TRANS_HF_DB = 15.0
THUMP_LF_DB = 15.0
SUCTION_DB = 5.0
ESU_HF_DB = 10.0
ESU_COMB = 9.0         # noise reaches ~7 in tests, a real comb ~90
TONE_EXC_DB = 15.0
ONOFF_DB = 10.0          # N1: a beep/alarm tone must be OFF between pulses (>= 10 dB contrast at f0)
BEEP_CV = 0.15           # N1: beat-to-beat interval spread of a pulse-ox chain
TONE_DUTY_STEP = 0.5     # N4: no floor step where the louder side is a tone (duty > 0.5)


# ------------------------------------------------------------------ audio in
def piece_start(path):
    m = re.match(r"(\d{8})T(\d{6})", os.path.basename(path))
    if not m:
        return None
    return dt.datetime.strptime(m.group(1) + m.group(2), "%Y%m%d%H%M%S").replace(tzinfo=dt.timezone.utc).timestamp()


def decode(path):
    """webm/flac/wav/anything ffmpeg reads -> 16 kHz mono float32 (memory only). Raw .pcm = s16le mono 16 kHz."""
    if path.endswith((".pcm", ".raw")):
        return np.fromfile(path, dtype="<i2").astype(np.float32) / 32768.0
    p = subprocess.run(["ffmpeg", "-v", "error", "-i", str(path), "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
                       capture_output=True)
    if p.returncode != 0 or not p.stdout:
        raise RuntimeError("decode failed rc=%s" % p.returncode)
    return np.frombuffer(p.stdout, dtype=np.float32)


def iso(ep):
    t = dt.datetime.fromtimestamp(ep, dt.timezone.utc)
    return t.strftime("%Y-%m-%dT%H:%M:%S.") + "%03dZ" % (t.microsecond // 1000)


# ------------------------------------------------------------------ features
def stft_power(x):
    """x -> P (frames x bins) as mean-square contribution per bin (Parseval: P.sum(1) ~ mean x^2)."""
    n = 1 + (len(x) - NFFT) // HOP
    if n < 1:
        return np.zeros((0, NFFT // 2 + 1), np.float32)
    w = np.hanning(NFFT).astype(np.float32)
    k = 2.0 / (NFFT * float((w ** 2).sum()))
    out = np.empty((n, NFFT // 2 + 1), np.float32)
    for a in range(0, n, 2000):
        b = min(n, a + 2000)
        idx = np.arange(a, b)[:, None] * HOP + np.arange(NFFT)[None, :]
        X = np.fft.rfft(x[idx] * w, axis=1)
        out[a:b] = (np.abs(X) ** 2 * k).astype(np.float32)
    return out


def db(p):
    return 10 * np.log10(np.maximum(p, 1e-12))


def band_matrix(P):
    """P -> (frames x 8) mean-square per 1 kHz band, sub (20-200 Hz), total."""
    f = np.arange(P.shape[1]) * BIN_HZ
    B = np.stack([P[:, (f >= lo) & (f < hi)].sum(1) for lo, hi in zip(EDGES[:-1], EDGES[1:])], 1)
    sub = P[:, (f >= 20) & (f <= 200)].sum(1)
    return B, sub, P.sum(1)


def rolling_pct(a, pct, w):
    """centred rolling percentile over axis 0 (edge-truncated)."""
    n = len(a)
    h = w // 2
    out = np.empty_like(a, dtype=np.float64)
    for i in range(n):
        out[i] = np.percentile(a[max(0, i - h):i + h + 1], pct, axis=0)
    return out


def comb_strength(logspec, lo_bin, hi_bin):
    """cepstral peak prominence of a log spectrum slice for harmonic spacing lo_bin..hi_bin (in bins). ~1 noise, >3 comb."""
    s = logspec - logspec.mean()
    c = np.abs(np.fft.rfft(s * np.hanning(len(s)), 4 * len(s)))
    q = np.arange(len(c)) / (4.0 * len(s))        # cycles per bin
    sel = (q >= 1.0 / hi_bin) & (q <= 1.0 / lo_bin)
    if not sel.any():
        return 0.0
    ref = np.median(c[(q > 0.02) & (q < 0.5)]) + 1e-9
    return float(c[sel].max() / ref)


def runs(mask, gap=0, min_len=1):
    """boolean array -> list of (i0, i1) half-open runs, merging gaps <= gap, keeping length >= min_len."""
    idx = np.flatnonzero(mask)
    if len(idx) == 0:
        return []
    out = []
    s = p = idx[0]
    for i in idx[1:]:
        if i - p > gap + 1:
            out.append((s, p + 1)); s = i
        p = i
    out.append((s, p + 1))
    return [r for r in out if r[1] - r[0] >= min_len]


class Feat:
    """per-piece feature bundle shared by all detectors."""

    def __init__(self, x):
        self.x = x
        self.P = stft_power(x)
        self.n = len(self.P)
        B, sub, tot = band_matrix(self.P)
        self.B, self.sub, self.tot = B, sub, tot
        self.Bdb, self.subdb, self.totdb = db(B), db(sub), db(tot)
        self.nb = max(1, self.n // BLOCK)
        self.floor()

    def floor(self):
        """slowly varying floor per block: p10 over the block, rolling p20 over ~30 s. Frame-expanded excess = dB - floor."""
        nb = self.nb
        if self.n < BLOCK:
            self.fl_tot = np.full(1, self.totdb.mean() if self.n else -120.0)
            self.fl_band = np.full((1, 8), -120.0); self.fl_sub = np.full(1, -120.0)
            self.exc_tot = np.zeros(self.n); self.exc_band = np.zeros((self.n, 8)); self.exc_sub = np.zeros(self.n)
            return
        m = nb * BLOCK
        t = self.totdb[:m].reshape(nb, BLOCK); b = self.Bdb[:m].reshape(nb, BLOCK, 8); s = self.subdb[:m].reshape(nb, BLOCK)
        w = 31
        self.blk_tot = np.percentile(t, 10, axis=1)
        self.fl_tot = rolling_pct(self.blk_tot, 20, w)
        self.fl_band = rolling_pct(np.percentile(b, 10, axis=1), 20, w)
        self.fl_sub = rolling_pct(np.percentile(s, 10, axis=1), 20, w)

        def expand(a):
            r = np.repeat(a, BLOCK, axis=0)
            return np.concatenate([r, np.repeat(a[-1:], self.n - len(r), axis=0)]) if len(r) < self.n else r
        self.exc_tot = self.totdb - expand(self.fl_tot)
        self.exc_band = self.Bdb - expand(self.fl_band)
        self.exc_sub = self.subdb - expand(self.fl_sub)

    def describe(self, i0, i1):
        i0, i1 = max(0, int(i0)), min(self.n, max(int(i1), int(i0) + 1))
        if i0 >= self.n:
            return [-120.0] * 8, -120.0
        return [round(float(v), 1) for v in db(self.B[i0:i1].mean(0))], round(float(db(self.tot[i0:i1].mean())), 1)


# ------------------------------------------------------------------ detectors (each returns raw dicts with frame idx)
def detect_floor(F, duty_blk=None):
    """N5: `floor` = piece floor segments (present in every piece by construction, NOT a ventilation claim); `floor_step` = change >= 6 dB;
    `ventilation_onoff` = a floor step that is broadband (>= 4 of 8 bands move >= 6 dB) and not a tone. N4: a step whose louder side is a
    tone (duty > 0.5) is refused here; the tone itself is reported as steady_tone."""
    ev = []
    if F.n < BLOCK * 4:
        return ev
    f = F.fl_tot
    nb = len(f)
    steps = []
    k = 16      # the rolling-p20 floor smears a step over ~25 blocks; compare 16-block medians and undo the p20 lead of 9 blocks
    if nb >= 2 * k:
        d = np.array([np.median(f[i:i + k]) - np.median(f[i - k:i]) if i >= k and i + k <= nb else 0.0 for i in range(nb)])
        for i in np.argsort(-np.abs(d)):
            if abs(d[i]) < VENT_STEP_DB:
                break
            loud = slice(i, i + k) if d[i] > 0 else slice(i - k, i)
            if duty_blk is not None and len(duty_blk) >= nb and float(np.mean(duty_blk[loud])) > TONE_DUTY_STEP:
                continue
            pos = int(min(max(i + (9 if d[i] < 0 else -9), 1), nb - 1))
            if all(abs(pos - j) > 2 * k for j, _, _ in steps):      # a bigger step suppresses the ringing around it
                dband = np.median(F.fl_band[i:i + k], axis=0) - np.median(F.fl_band[i - k:i], axis=0)
                steps.append((pos, float(d[i]), int((np.abs(dband) >= VENT_STEP_DB).sum())))
    steps.sort()
    cuts = [0] + [i for i, _, _ in steps] + [nb]
    for a, b in zip(cuts[:-1], cuts[1:]):
        if b - a < 3:
            continue
        i0, i1 = a * BLOCK, min(F.n, b * BLOCK)
        flat = float(np.median(F.blk_tot[a:b]))
        bd = [round(float(v), 1) for v in np.median(F.fl_band[a:b], axis=0)]
        ev.append(dict(i0=i0, i1=i1, cls="floor", conf=0.8 if b - a >= 10 else 0.5, source="floor", level=round(flat, 1), band=bd))
    for i, dlt, nbands in steps:
        cls = "ventilation_onoff" if nbands >= 4 else "floor_step"
        ev.append(dict(i0=i * BLOCK, i1=i * BLOCK + 1, cls=cls, conf=min(1.0, abs(dlt) / 12.0), source="floor",
                       extra={"delta_db": round(dlt, 1), "bands_moved": nbands}))
    return ev


def detect_hum(x, F=None, win_s=4.0):
    """50 Hz and harmonics: line prominence over the neighbouring spectrum in 4 s windows, >= 3 harmonics incl. 2 odd."""
    W = int(win_s * SR)
    ev = []
    hits = []
    for a in range(0, len(x) - W + 1, W):
        seg = x[a:a + W] * np.hanning(W).astype(np.float32)
        S = np.abs(np.fft.rfft(seg)) ** 2
        df = SR / W
        prom = {}
        for h in range(1, 9):
            fc = 50.0 * h
            c = int(round(fc / df)); r = int(0.75 / df)
            pk = S[c - r:c + r + 1].max()
            lo, hi = int(8 / df), int(1.5 / df)
            nb = np.concatenate([S[c - lo:c - hi], S[c + hi:c + lo + 1]])
            bg = np.median(nb) + 1e-20
            prom[h] = 10 * np.log10(pk / bg)
        good = [h for h, v in prom.items() if v >= HUM_PROM_DB]
        odd = [h for h in good if h % 2 == 1]
        hits.append((len(good) >= 3 and len(odd) >= 2, good, prom))
    mask = np.array([h[0] for h in hits], bool)
    for r0, r1 in runs(mask, gap=0, min_len=1):
        goods = sorted(set(h for k in range(r0, r1) for h in hits[k][1]))
        conf = min(1.0, 0.4 + 0.1 * len(goods) + 0.05 * (r1 - r0))
        ev.append(dict(i0=int(r0 * W / HOP), i1=int(r1 * W / HOP), cls="mains_hum", conf=round(conf, 2), source="line50",
                       extra={"harmonics": goods, "prom_db": round(float(np.mean([hits[k][2][1] for k in range(r0, r1)])), 1)}))
    return ev


def _gap_over(d, g):
    return d > g


def detect_transients(F, speech_fr=None, mask=None):
    """impacts (broadband, <= 200 ms), thumps (low only, 40-800 ms). clatter = >= 3 impacts within 3 s."""
    hf = F.exc_band[:, 2:8]
    nb_hot = (hf >= 8).sum(1)
    hfmax = hf.max(1) if F.n else np.zeros(0)
    imp_m = (hfmax >= TRANS_HF_DB) & (nb_hot >= 4)
    if mask is not None:
        imp_m &= ~mask[:F.n]          # N3: monitor-tone frames (and their harmonics) are not impacts
    out = []
    imp = []
    for a, b in runs(imp_m, gap=1):
        if (b - a) * FR_S > 0.25:
            continue
        # a sustained burst is not a transient: needs a quiet floor before it
        pre = F.exc_band[max(0, a - 10):max(0, a - 2), 2:8].max() if a > 2 else 0.0
        if pre > 8:
            continue
        imp.append((a, b))
    # clatter clusters
    cl = []
    cur = []
    for iv in imp:
        if cur and (iv[0] - cur[-1][1]) * FR_S > 3.0:
            cl.append(cur); cur = []
        cur.append(iv)
    if cur:
        cl.append(cur)
    for c in cl:
        pk = max(F.exc_band[a:b, 2:8].max() for a, b in c)
        if len(c) >= 3:
            out.append(dict(i0=c[0][0], i1=c[-1][1], cls="clatter", conf=min(1.0, 0.5 + 0.1 * len(c)), source="transient",
                            extra={"n_impacts": len(c), "peak_exc_db": round(float(pk), 1)}))
        else:
            for a, b in c:
                out.append(dict(i0=a, i1=b, cls="impact", conf=min(1.0, float(F.exc_band[a:b, 2:8].max()) / 30.0), source="transient",
                                extra={"peak_exc_db": round(float(F.exc_band[a:b, 2:8].max()), 1)}))
    lf = (F.exc_sub >= THUMP_LF_DB) & (hfmax < 6)
    for a, b in runs(lf, gap=2):
        d = (b - a) * FR_S
        if 0.04 <= d <= 0.8:
            out.append(dict(i0=a, i1=b, cls="thump", conf=min(1.0, float(F.exc_sub[a:b].max()) / 30.0), source="transient",
                            extra={"peak_exc_db": round(float(F.exc_sub[a:b].max()), 1)}))
    return out


def detect_suction(F, speech_blk, tone_blk):
    """steady broadband hiss lasting seconds: HF excess >= 5 dB across >= 4 bands, frame level std < 2 dB, not speech/tone."""
    if F.n < BLOCK * 3:
        return []
    nb = F.nb
    m = nb * BLOCK
    hf = F.exc_band[:m, 2:7].reshape(nb, BLOCK, 5).mean(1)
    ok = np.zeros(nb, bool)
    for b in range(nb):
        seg = F.totdb[b * BLOCK:(b + 1) * BLOCK]
        flat = (hf[b] >= SUCTION_DB).sum() >= 4 and np.ptp(hf[b]) < 12
        ok[b] = flat and seg.std() < 2.0 and speech_blk[b] < 0.2 and tone_blk[b] < 0.2 and np.median(F.exc_tot[b * BLOCK:(b + 1) * BLOCK]) >= 3
    ev = []
    for a, b in runs(ok, gap=0, min_len=3):
        conf = min(1.0, 0.4 + 0.05 * (b - a) + float(hf[a:b].mean()) / 40.0)
        ev.append(dict(i0=a * BLOCK, i1=b * BLOCK, cls="suction", conf=round(conf, 2), source="hiss",
                       extra={"hf_exc_db": round(float(hf[a:b].mean()), 1)}))
    return ev


def detect_esu(F, speech_fr, mask=None):
    """HF buzz: 4-8 kHz excess >= 10 dB, harmonic comb (spacing 100-400 Hz) over 1.5-7 kHz, sharp edges, 0.25-30 s."""
    if F.n == 0:
        return []
    hf = F.exc_band[:, 4:8].mean(1)
    cand = hf >= ESU_HF_DB
    if mask is not None:
        cand &= ~mask[:F.n]           # N3: the pulse-ox beep harmonics up to 8 kHz are not ESU
    lo_b, hi_b = int(1500 / BIN_HZ), int(7000 / BIN_HZ)
    sp_lo, sp_hi = 100 / BIN_HZ, 400 / BIN_HZ
    comb = np.zeros(F.n)
    idx = np.flatnonzero(cand)
    for i in idx:
        a, b = max(0, i - 1), min(F.n, i + 2)
        comb[i] = comb_strength(db(F.P[a:b, lo_b:hi_b].mean(0)), sp_lo, sp_hi)
    m = cand & (comb >= ESU_COMB)
    ev = []
    for a, b in runs(m, gap=6):
        d = (b - a) * FR_S
        if d < 0.25 or d > 30 or m[a:b].sum() < 0.5 * (b - a):
            continue
        if speech_fr is not None and speech_fr[a:b].mean() > 0.6:
            continue
        edge = float(hf[a:b].max() - hf[max(0, a - 6):max(a, 1)].mean()) if a > 0 else 10.0
        if edge < 8:
            continue
        ev.append(dict(i0=a, i1=b, cls="esu", conf=round(min(1.0, 0.4 + float(comb[a:b].max()) / 15.0), 2), source="hfcomb",
                       extra={"comb": round(float(comb[a:b].max()), 1), "hf_exc_db": round(float(hf[a:b].mean()), 1)}))
    return ev


def detect_music(F, mask=None):
    """music: stable spectral peaks 150-4000 Hz in 1 s groups whose peak SET changes (notes) over >= 6 s. Low confidence."""
    g = 62
    ng = F.n // g
    if ng < 3:
        return []
    k0, k1 = int(150 / BIN_HZ), int(4000 / BIN_HZ)
    sets = []
    for j in range(ng):
        D = db(F.P[j * g:(j + 1) * g, k0:k1])
        med = np.median(D, axis=0)
        loc = np.array([np.median(med[max(0, i - 8):i + 9]) for i in range(len(med))])
        pk = (med - loc) >= 8
        stable = (np.mean((D - loc) >= 5, axis=0) >= 0.6) & pk
        sets.append(frozenset(np.flatnonzero(stable).tolist()))
    ok = np.array([len(s) >= 4 for s in sets])
    if mask is not None:
        ok &= np.array([mask[j * g:(j + 1) * g].mean() < 0.2 for j in range(ng)])      # N3
    ev = []
    for a, b in runs(ok, gap=1, min_len=6):
        jac = []
        for j in range(a + 1, b):
            u = len(sets[j] | sets[j - 1])
            jac.append(len(sets[j] & sets[j - 1]) / u if u else 1.0)
        if sum(1 for v in jac if v < 0.7) >= 1 and np.mean(jac) < 0.85:   # steady machine tone has the same set; notes change it
            ev.append(dict(i0=a * g, i1=b * g, cls="music", conf=0.4, source="peaksets",
                           extra={"n_peaks": int(np.mean([len(sets[j]) for j in range(a, b)]))}))
    return ev


# ---------------------------------------------------------------- keep classes
class TrackList(list):
    """tone tracks + `lines`: [(t0, t1, f0, n_lines, freqs, abs_db, excess_db)] windows holding steady spectral lines (see steady_lines)."""
    lines = ()


def steady_lines(Dall, k0, df, H, win_s=10.0):
    """R2: machine tones with several partials make the per-frame loudest peak hop between partials, so no single track lasts. A STEADY
    LINE is a bin whose level, at the 35th percentile over a 10 s window (= on >= 65 % of the time), stands >= 8 dB above the median of the
    +-150 bins around it. Beeps (duty <= 0.2) and alarm bursts (~0.5) do not qualify. Returns [(t0, t1, f0, n_lines)] per window."""
    n, nbin = Dall.shape
    W = int(win_s * SR / H)
    out = []
    from numpy.lib.stride_tricks import sliding_window_view
    for a in range(0, n - W // 2, W):
        seg = Dall[a:a + W].astype(np.float32)
        if len(seg) < W // 2:
            break
        M = np.percentile(seg, 35, axis=0)
        pad = np.pad(M, 75, mode="edge")
        B = np.median(sliding_window_view(pad, 151), axis=1)
        line = (M - B >= 8.0)
        line &= np.r_[False, M[1:-1] >= np.maximum(M[:-2], M[2:]), False]
        idx = np.flatnonzero(line)
        if len(idx):
            best = idx[np.argmax((M - B)[idx])]
            out.append((a * H / SR, min(n, a + W) * H / SR, (best + k0) * df, int(len(idx)), [(int(b_) + k0) * df for b_ in idx],
                    [float(M[b_]) for b_ in idx], [float((M - B)[b_]) for b_ in idx]))
    return out


def tone_tracks(x):
    """narrowband tone tracker, 0.1 s window / 25 ms hop / 2 Hz grid, 200-3000 Hz.
    Returns list of (t0_s, dur_s, f0, contrast_db): contrast = level at f0 inside the track minus the p20 of the level at f0 in the
    frames 4-12 hops before and after it (a flickering whine has no off time, a beep does)."""
    N, H, NF = 1600, 400, 8192
    n = 1 + (len(x) - N) // H
    if n < 4:
        return []
    w = np.hanning(N).astype(np.float32)
    k0, k1 = int(200 * NF / SR), int(3000 * NF / SR)       # R4: ot-vitals alarms sit at 250-350 Hz
    df = SR / NF
    ex = np.zeros(n); fp = np.zeros(n)
    Dall = np.empty((n, k1 - k0), np.float16)
    for a in range(0, n, 400):
        b = min(n, a + 400)
        idx = np.arange(a, b)[:, None] * H + np.arange(N)[None, :]
        D = db(np.abs(np.fft.rfft(x[idx] * w, NF, axis=1)[:, k0:k1]) ** 2)
        Dall[a:b] = D
        pk = D.argmax(1)
        for r in range(b - a):
            c = pk[r]
            lo, hi = max(0, c - 75), min(D.shape[1], c + 76)
            nb = np.concatenate([D[r, lo:max(lo, c - 15)], D[r, c + 16:hi]])
            ex[a + r] = D[r, c] - np.median(nb) if len(nb) else 0.0
            fp[a + r] = (c + k0) * df
    cand = ex >= TONE_EXC_DB
    tracks = []      # (i, j, f0)
    i = 0
    while i < n:
        if not cand[i]:
            i += 1; continue
        j = i + 1
        while j < n and cand[j] and abs(fp[j] - fp[j - 1]) <= 12:
            j += 1
        tracks.append((i, j, float(np.median(fp[i:j]))))
        i = j
    merged = []      # bridge 1-frame dropouts of the same pitch
    for t in tracks:
        if merged and t[0] - merged[-1][1] <= 2 and abs(t[2] - merged[-1][2]) <= 12:
            p = merged[-1]; merged[-1] = (p[0], t[1], (p[2] + t[2]) / 2)
        else:
            merged.append(t)
    out = TrackList()
    out.lines = steady_lines(Dall, k0, df, H)
    for i, j, f0 in merged:
        c = int(round((f0 - k0 * df) / df))
        c0, c1 = max(0, c - 1), min(Dall.shape[1], c + 2)
        on = float(np.mean(Dall[i:j, c0:c1].max(1)))
        side = np.concatenate([Dall[max(0, i - 12):max(0, i - 4), c0:c1].max(1), Dall[min(n, j + 4):min(n, j + 12), c0:c1].max(1)])
        off = float(np.percentile(side, 20)) if len(side) else on
        out.append((i * H / SR, (j - i) * H / SR + (N - H) / SR, f0, on - off))
    return out


def _cv(v):
    v = np.asarray(v, float)
    return float(v.std() / v.mean()) if len(v) > 1 and v.mean() > 0 else 9.0


def monitor_events(tr):
    """tone tracks (t0, dur, f0, contrast) -> rows in seconds from piece start.
    monitor_beep: chain of >= 5 short tones, pitch +-8 Hz, IOI 0.35-1.8 s, IOI CV < 0.15, each tone >= 10 dB above its own gaps (N1).
    monitor_alarm: ONE burst of 3-10 tones >= 0.35 s, pitch +-15 Hz, IOI 0.4-2 s, CV < 0.25, repeated by a same-pitch burst 2.5-30 s later (N2).
    steady_tone: >= 5 s tones off the 50 Hz grid, and flickering tones (no off time between pulses; N1) that run >= 3 s."""
    out = []
    ok = [t for t in tr if t[3] >= ONOFF_DB]
    short = sorted(t for t in ok if 0.04 <= t[1] <= 0.35)
    longt = sorted(t for t in ok if 0.35 < t[1] < 5.0)
    for t in tr:
        if t[1] >= 5.0:
            h = t[2] / 50.0
            if abs(h - round(h)) * 50 >= 3.0:
                out.append(dict(t0=t[0], t1=t[0] + t[1], cls="steady_tone", conf=0.6, source="tone", extra={"f0_hz": round(t[2], 1)}))
    # steady lines (R2): consecutive windows with a line within +-20 Hz of the first window's strongest line become one steady_tone
    ln = list(getattr(tr, "lines", ()))
    i = 0
    while i < len(ln):
        j = i
        while j + 1 < len(ln) and abs(ln[j + 1][0] - ln[j][1]) < 0.5 and abs(ln[j + 1][2] - ln[i][2]) <= 20:
            j += 1
        f0 = float(np.median([w[2] for w in ln[i:j + 1]]))
        if abs(round(f0 / 50.0) * 50 - f0) >= 3.0 and not any(o["cls"] == "steady_tone" and o["t0"] <= ln[i][0] + 1 and o["t1"] >= ln[j][1] - 1 for o in out):
            out.append(dict(t0=ln[i][0], t1=ln[j][1], cls="steady_tone", conf=0.6, source="lines", extra={"f0_hz": round(f0, 1), "lines": True}))
        i = j + 1
    # steady tone that wobbles or flickers (R2, N1): tracks of any contrast chained at +-20 Hz of the chain's first pitch, gaps <= 1 s.
    # A clean on/off train (beeps, alarm bursts) has low duty; a machine tone fills its span.
    fl = sorted(t for t in tr if t[1] < 5.0)
    i = 0
    while i < len(fl):
        j = i
        while j + 1 < len(fl) and fl[j + 1][0] - (fl[j][0] + fl[j][1]) <= 1.0 and abs(fl[j + 1][2] - fl[i][2]) <= 20:
            j += 1
        grp = fl[i:j + 1]
        span = grp[-1][0] + grp[-1][1] - grp[0][0]
        duty = min(1.0, sum(t[1] for t in grp) / span) if span > 0 else 0.0
        mc = float(np.mean([t[3] for t in grp]))
        f0 = float(np.median([t[2] for t in grp]))
        flick = len(grp) >= 8 and span >= 3.0 and mc < ONOFF_DB
        wob = len(grp) >= 8 and span >= 5.0 and duty >= 0.7
        if (flick or wob) and abs(round(f0 / 50.0) * 50 - f0) >= 3.0:
            out.append(dict(t0=grp[0][0], t1=grp[-1][0] + grp[-1][1], cls="steady_tone", conf=0.5, source="tone",
                            extra={"f0_hz": round(f0, 1), "flicker" if flick else "wobble": True}))
            i = j + 1
        else:
            i += 1
    # beeps
    used = set()
    n = len(short)
    for i in range(n):
        if i in used:
            continue
        chain = [i]
        last_ioi = None
        for j in range(i + 1, n):
            ioi = short[j][0] - short[chain[-1]][0]
            if ioi > 1.9:
                break
            if ioi < 0.35 or abs(short[j][2] - short[chain[-1]][2]) > 8:
                continue
            if last_ioi is None or 0.8 <= ioi / last_ioi <= 1.25:
                chain.append(j); last_ioi = ioi
        if len(chain) >= 5 and _cv(np.diff([short[c][0] for c in chain])) < BEEP_CV:
            used.update(chain)
    ts = np.array([short[i][0] for i in sorted(used)])
    allt = np.array([t[0] for t in short]); allf = np.array([t[2] for t in short])
    # density cap (R1: SAME pitch only; a busy OT has 5-8 tracks/s of other pitches): a monitor beeps <= ~2.8/s, so more than 14
    # short tones within +-8 Hz of a beep's pitch inside +-2.5 s is a pulsed noise (fan, SMPS), not a monitor
    dense = set(n_ for n_, i in enumerate(sorted(used)) if (np.abs(allt - short[i][0]) <= 2.5)[np.abs(allf - short[i][2]) <= 8].sum() > 14)
    for n_, i in enumerate(sorted(used)):
        if n_ in dense:
            continue
        t = short[i]
        if t[3] < ONOFF_DB + 5 and any(w[0] <= t[0] <= w[1] and any(abs(t[2] - f_) <= 3 for f_ in w[4]) for w in getattr(tr, "lines", ())):
            continue      # S2: only a tone ON the line's own bin (+-3 Hz) without a clear (>= 15 dB) off-contrast is a hopping partial; a 650 Hz pulse-ox beep on a 645 Hz line survives
        out.append(dict(t0=t[0], t1=t[0] + t[1], cls="monitor_beep", conf=0.8, source="tone", extra={"f0_hz": round(t[2], 1)}))
    # alarms: bursts
    bursts = []
    taken = set()
    for i in range(len(longt)):
        if i in taken:
            continue
        chain = [i]
        for j in range(i + 1, len(longt)):
            ioi = longt[j][0] - longt[chain[-1]][0]
            if ioi > 2.0 or len(chain) >= 10:
                break
            if ioi >= 0.4 and abs(longt[j][2] - longt[chain[-1]][2]) <= 15:
                chain.append(j)
        if len(chain) >= 3 and _cv(np.diff([longt[c][0] for c in chain])) < 0.25:
            taken.update(chain)
            bursts.append(chain)
    for bi, ch in enumerate(bursts):
        f0 = float(np.median([longt[c][2] for c in ch]))
        t_start = longt[ch[0]][0]
        rep_ = [o for oi, o in enumerate(bursts) if oi != bi and abs(float(np.median([longt[c][2] for c in o])) - f0) <= 15
                and 2.5 <= abs(longt[o[0]][0] - t_start) <= 30]
        if not rep_:
            continue
        out.append(dict(t0=t_start, t1=longt[ch[-1]][0] + longt[ch[-1]][1], cls="monitor_alarm", conf=0.7, source="tone",
                        extra={"f0_hz": round(f0, 1), "n_tones": len(ch)}))
    # S4: single-long-tone alarm (ot-vitals: 486 of 642 alarms are ONE 0.31-0.53 s tone at 200-450 Hz): an isolated 0.3-0.6 s tone, 10 dB above its
    # own gaps, not part of a line window, no same-pitch tone within 0.25 s (not a fragment of a longer tone) and not on the 50 Hz grid.
    lines = list(getattr(tr, "lines", ()))
    for t in sorted(ok):
        if not (0.3 <= t[1] <= 0.6 and 200 <= t[2] <= 450) or t[3] < ONOFF_DB + 5:
            continue
        if abs(round(t[2] / 50.0) * 50 - t[2]) < 3.0:
            continue
        if any(w[0] <= t[0] <= w[1] and any(abs(t[2] - f_) <= 8 for f_ in w[4]) for w in lines):
            continue
        if any(u is not t and abs(u[2] - t[2]) <= 12 and u[0] < t[0] + t[1] + 0.25 and u[0] + u[1] > t[0] - 0.25 for u in tr):
            continue
        if any(o["cls"] == "monitor_alarm" and o["t0"] - 0.1 <= t[0] <= o["t1"] + 0.1 for o in out):
            continue
        out.append(dict(t0=t[0], t1=t[0] + t[1], cls="monitor_alarm", conf=0.4, source="tone1", extra={"f0_hz": round(t[2], 1), "single": True}))
    return out


# ---------------------------------------------------------------- speech
_SG = None


def load_speech_gate():
    """import ot-drain's speech_gate (onnxruntime Silero, no torch). None when unavailable -> heuristic fallback."""
    global _SG
    if _SG is not None:
        return _SG or None
    here = os.path.dirname(os.path.abspath(__file__))
    cands = [os.environ.get("OT_SPEECH_GATE"), os.path.expanduser("~/oc/ot-drain-main/tools/ot-speech-gate/speech_gate.py")]
    for p in cands:
        if p and os.path.exists(p):
            try:
                spec = importlib.util.spec_from_file_location("speech_gate", p)
                m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
                m.verified_model_path()      # raises when the model is missing / wrong hash
                _SG = m
                return m
            except Exception:
                continue
    _SG = False
    return None


def speech_heuristic(F):
    """fallback VAD: voiced frames = harmonic comb with f0 80-300 Hz over 100-3400 Hz, speech-band dominance; runs >= 0.25 s."""
    if F.n == 0:
        return []
    lo_b, hi_b = int(100 / BIN_HZ), int(3400 / BIN_HZ)
    voiced = np.zeros(F.n, bool)
    sp = F.exc_band[:, 0:4].mean(1)
    hf = F.exc_band[:, 4:8].mean(1)       # voiced speech does not lift 4-8 kHz by 10+ dB; an HF buzz does
    for i in np.flatnonzero((sp >= 6) & (hf < 10)):
        voiced[i] = comb_strength(db(F.P[i, lo_b:hi_b]), 80 / BIN_HZ, 300 / BIN_HZ) >= 7.0
    segs = []
    for a, b in runs(voiced, gap=15, min_len=int(0.25 / FR_S)):
        segs.append((a * FR_S, b * FR_S))
    return segs


def speech_segments(x, F, vad="auto", threshold=0.5, low=0.3):
    """-> (segments at `threshold`, segments at `low` that do not overlap them, source). N6: Silero is threshold-sensitive on this
    room (16 s vs 94 s on the same windows at 0.5 vs 0.2), so both are reported."""
    if vad in ("auto", "silero"):
        sg = load_speech_gate()
        if sg is not None:
            try:
                probs = sg.speech_probs(x, sg.verified_model_path())
                mk = lambda th: [(a / SR, b / SR) for a, b in sg.segments_from_probs(probs, len(x), th)]
                hi, lo = mk(threshold), mk(low)
                extra = [s_ for s_ in lo if not any(s_[0] < h[1] and s_[1] > h[0] for h in hi)]
                return hi, extra, "silero"
            except Exception:
                if vad == "silero":
                    raise
        elif vad == "silero":
            raise RuntimeError("silero gate unavailable")
    return speech_heuristic(F), [], "heuristic"


# ---------------------------------------------------------------- piece analysis
def analyze_signal(x, t0_epoch, mic="mic", vad="auto"):
    """-> (events (dicts for JSONL), meta). Pure function of the samples; nothing is written."""
    F = Feat(x)
    dur = len(x) / SR
    segs, segs_lo, vsrc = speech_segments(x, F, vad)
    speech_fr = np.zeros(F.n)
    for a, b in segs:
        speech_fr[int(a / FR_S):int(b / FR_S) + 1] = 1.0
    speech_fr = speech_fr[:F.n]
    tr = tone_tracks(x)
    mon = monitor_events(tr)
    tone_fr = np.zeros(F.n)      # beeps and alarms only (S1: a steady line must not hide transients, ESU, unknown or suction)
    steady_fr = np.zeros(F.n)
    for e in mon:
        (steady_fr if e["cls"] == "steady_tone" else tone_fr)[int(e["t0"] / FR_S):int(e["t1"] / FR_S) + 1] = 1.0
    tone_fr = tone_fr[:F.n]; steady_fr = steady_fr[:F.n]
    # N3: mask = every confirmed beep/alarm/steady tone and ladder-range beep fragments, +- 0.1 s: beep harmonics reach 8 kHz and must not feed ESU/clatter/music
    mask = np.zeros(F.n, bool)
    duty_fr = np.zeros(F.n)
    lad = [t for t in tr if t[1] <= 0.35 and t[3] >= ONOFF_DB and 540 <= t[2] <= 820]      # unconfirmed pulse-ox-like fragments
    for t in tr:
        a_, b_ = int(t[0] / FR_S), int(np.ceil((t[0] + t[1]) / FR_S)) + 1
        duty_fr[a_:b_] = 1.0
    for t in lad:
        # a ladder fragment counts as a beep (for masking) only if >= 4 others at the same pitch fall within +-5 s
        if sum(1 for u in lad if u is not t and abs(u[0] - t[0]) <= 5 and abs(u[2] - t[2]) <= 8) >= 4:
            a_, b_ = int(t[0] / FR_S), int(np.ceil((t[0] + t[1]) / FR_S)) + 1
            mask[max(0, a_ - 6):b_ + 6] = True
    for a_ in np.flatnonzero(tone_fr > 0):
        mask[max(0, a_ - 6):a_ + 7] = True
    nb = F.nb
    speech_blk = speech_fr[:nb * BLOCK].reshape(nb, BLOCK).mean(1) if F.n >= BLOCK else np.zeros(1)
    tone_blk = tone_fr[:nb * BLOCK].reshape(nb, BLOCK).mean(1) if F.n >= BLOCK else np.zeros(1)
    duty_blk = duty_fr[:nb * BLOCK].reshape(nb, BLOCK).mean(1) if F.n >= BLOCK else np.zeros(1)

    rows = []
    for e in detect_floor(F, duty_blk) + detect_hum(x, F) + detect_transients(F, speech_fr, mask) + detect_suction(F, speech_blk, tone_blk) \
            + detect_esu(F, speech_fr, mask) + detect_music(F, mask | (steady_fr > 0)):      # the steady-line mask is for music only (S1)
        # impacts / thumps landing on a monitor beep are the beep's harmonics, not a noise event
        if e["cls"] in ("impact", "thump") and tone_fr[e["i0"]:e["i1"]].mean() > 0.5:
            continue
        rows.append(e)
    # unknown: excess energy no detector explained, 1 s blocks
    covered = np.zeros(F.n, bool)
    for e in rows:
        if e["cls"] not in ("floor", "floor_step", "ventilation_onoff"):
            covered[e["i0"]:e["i1"]] = True
    covered |= speech_fr > 0
    covered |= tone_fr > 0
    unk = np.zeros(nb, bool)
    for b in range(nb if F.n >= BLOCK else 0):
        s = slice(b * BLOCK, (b + 1) * BLOCK)
        unk[b] = np.median(F.exc_tot[s]) >= 6 and covered[s].mean() < 0.3
    for a, b in runs(unk, gap=0, min_len=2):
        rows.append(dict(i0=a * BLOCK, i1=b * BLOCK, cls="unknown", conf=0.3, source="excess",
                         extra={"exc_db": round(float(np.median(F.exc_tot[a * BLOCK:b * BLOCK])), 1)}))

    events = []
    for e in rows:
        bd, lv = F.describe(e["i0"], e["i1"])
        if "band" in e:
            bd, lv = e["band"], e["level"]
        events.append(_row(t0_epoch, e["i0"] * FR_S, e["i1"] * FR_S, e["source"], mic, e["cls"], e["conf"], bd, lv, e.get("extra")))
    for a, b in segs:
        i0, i1 = int(a / FR_S), int(b / FR_S)
        bd, lv = F.describe(i0, i1)
        events.append(_row(t0_epoch, a, b, vsrc, mic, "speech", 0.9 if vsrc == "silero" else 0.5, bd, lv))
    for a, b in segs_lo:
        bd, lv = F.describe(int(a / FR_S), int(b / FR_S))
        events.append(_row(t0_epoch, a, b, vsrc, mic, "speech_low", 0.5, bd, lv))
    for e in mon:
        bd, lv = F.describe(int(e["t0"] / FR_S), int(e["t1"] / FR_S))
        events.append(_row(t0_epoch, e["t0"], e["t1"], e["source"], mic, e["cls"], e["conf"], bd, lv, e.get("extra")))
    events.sort(key=lambda r: (r["start_utc"], r["class"]))
    meta = {"t0": iso(t0_epoch), "dur_s": round(dur, 2), "speech_source": vsrc, "speech_s": round(float(sum(b - a for a, b in segs)), 1),
            "speech_s_03": round(float(sum(b - a for a, b in segs + segs_lo)), 1),
            "duty_head": round(float(duty_blk[:20].mean()), 2), "duty_tail": round(float(duty_blk[-20:].mean()), 2),
            "floor_head": round(float(np.median(F.fl_tot[:min(len(F.fl_tot), 20)])), 1) if F.n >= BLOCK else None,
            "floor_tail": round(float(np.median(F.fl_tot[-20:])), 1) if F.n >= BLOCK else None,
            "floor_bands": [round(float(v), 1) for v in np.median(F.fl_band, axis=0)] if F.n >= BLOCK else None}
    return events, meta


KEEP = {"speech", "speech_low", "monitor_beep", "monitor_alarm"}      # test_signal is neither: it is cut out


def _row(t0, a, b, source, mic, cls, conf, band, level, extra=None):
    r = {"start_utc": iso(t0 + a), "end_utc": iso(t0 + max(b, a + 0.001)), "source": source, "mic": mic, "class": cls,
         "confidence": round(float(conf), 2), "band_db": band, "level_dbfs": level, "keep": cls in KEEP}
    if extra:
        r.update(extra)
    return r


def cluster_unknown(events, k=6, iters=25):
    """label class=unknown rows with cluster 'unk_cN' by the shape of band_db (mean removed), deterministic k-means."""
    U = [e for e in events if e["class"] == "unknown"]
    if len(U) < 2:
        for e in U:
            e["cluster"] = "unk_c0"
        return events
    X = np.array([np.array(e["band_db"]) - np.mean(e["band_db"]) for e in U])
    k = min(k, len(U))
    cen = X[np.linspace(0, len(U) - 1, k).astype(int)].copy()
    for _ in range(iters):
        lab = ((X[:, None, :] - cen[None]) ** 2).sum(2).argmin(1)
        for c in range(k):
            if (lab == c).any():
                cen[c] = X[lab == c].mean(0)
    order = np.argsort(-np.bincount(lab, minlength=k))
    rank = {int(c): i for i, c in enumerate(order)}
    for e, l in zip(U, lab):
        e["cluster"] = "unk_c%d" % rank[int(l)]
    return events


def stitch_steps(metas, mic):
    """pieces are analysed independently; a floor step across a piece boundary (contiguous pieces) is added here."""
    out = []
    ms = sorted(metas, key=lambda m: m["t0"])
    for p, q in zip(ms[:-1], ms[1:]):
        if p.get("floor_tail") is None or q.get("floor_head") is None:
            continue
        pe = dt.datetime.strptime(p["t0"], "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=dt.timezone.utc).timestamp() + p["dur_s"]
        qs = dt.datetime.strptime(q["t0"], "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=dt.timezone.utc).timestamp()
        d = q["floor_head"] - p["floor_tail"]
        loud = q.get("duty_head", 0.0) if d > 0 else p.get("duty_tail", 0.0)      # N4
        if abs(qs - pe) <= 2.0 and abs(d) >= VENT_STEP_DB and loud <= TONE_DUTY_STEP:
            out.append(_row(qs, 0, 0.001, "floor", mic, "floor_step", min(1.0, abs(d) / 12.0),
                            q.get("floor_bands") or [-120.0] * 8, q["floor_head"], {"delta_db": round(d, 1), "across_pieces": True}))
    return out


# ---------------------------------------------------------------- snippets (kept data)
SNIP_MAX_S = 20.0
SNIP_PER_CLASS = {"speech": 2000, "monitor_beep": 1500, "monitor_alarm": 1000}   # default 1000 for any other class


def export_snippets(events, pieces, out_dir, cap_gb=5.0, per_class=None, pad=0.5, log=print):
    """cut FLAC clips (16 kHz mono) for events: out_dir/<class>/<start_utc>_<mic>.flac. pieces = [(t0_epoch, path)].
    Highest-confidence events first per class, <= per_class clips per class, stops at cap_gb total. Idempotent (skips existing).
    Returns (written, bytes). Ventilation floors are cut as one 10 s clip; hum/steady tones capped at 10 s."""
    import soundfile as sf
    caps = dict(SNIP_PER_CLASS); caps.update(per_class or {})
    starts = [t for t, _ in pieces]
    import bisect
    by_piece = {}
    chosen = {}
    for e in sorted(events, key=lambda r: -r["confidence"]):
        c = e["class"]
        if chosen.get(c, 0) >= caps.get(c, 1000):
            continue
        a = dt.datetime.strptime(e["start_utc"], "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=dt.timezone.utc).timestamp()
        i = bisect.bisect_right(starts, a) - 1
        if i < 0:
            continue
        chosen[c] = chosen.get(c, 0) + 1
        by_piece.setdefault(i, []).append((e, a))
    cap = cap_gb * 1e9
    total = written = 0
    for i in sorted(by_piece):
        t0, path = pieces[i]
        x = None
        for e, a in by_piece[i]:
            d = os.path.join(out_dir, e["class"]); os.makedirs(d, exist_ok=True)
            fn = os.path.join(d, "%s_%s.flac" % (e["start_utc"].replace(":", ""), e["mic"]))
            if os.path.exists(fn):
                continue
            if total >= cap:
                log("disk cap %.1f GB reached; %d clips written" % (cap_gb, written))
                return written, total
            if x is None:
                x = decode(path)
            b = datetime_end = dt.datetime.strptime(e["end_utc"], "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=dt.timezone.utc).timestamp()
            lim = 10.0 if e["class"] in ("floor", "mains_hum", "steady_tone", "floor_step", "ventilation_onoff") else SNIP_MAX_S
            b = min(b, a + lim)
            lo, hi = int(max(0, a - t0 - pad) * SR), int(min(len(x) / SR, b - t0 + pad) * SR)
            if hi - lo < SR // 20:
                continue
            sf.write(fn, x[lo:hi], SR, format="FLAC")
            total += os.path.getsize(fn); written += 1
    return written, total


# ---------------------------------------------------------------- CLI
def list_pieces(root, since=None, until=None, mic_glob="*.webm"):
    files = []
    for p in glob.glob(os.path.join(root, "**", "*"), recursive=True):
        if not p.endswith((".webm", ".flac", ".wav")):
            continue
        t = piece_start(p)
        if t is None:
            continue
        if since and t < since:
            continue
        if until and t >= until:
            continue
        files.append((t, p))
    return sorted(files)


def _work(a):
    path, t0, mic, vad = a
    try:
        ev, meta = analyze_signal(decode(path), t0, mic, vad)
        meta["file"] = os.path.basename(path)
        return path, ev, meta, None
    except Exception as ex:
        return path, [], {"t0": iso(t0), "file": os.path.basename(path)}, "%s: %s" % (type(ex).__name__, str(ex)[:120])


def run(pieces, mic, out_dir, jobs=3, vad="auto", log=print):
    """pieces: [(t0_epoch, path)]. Writes OUT/events-<mic>.jsonl, OUT/pieces-<mic>.jsonl (meta only). Resumable."""
    import multiprocessing as mp
    os.makedirs(out_dir, mode=0o700, exist_ok=True)
    evp, pcp = os.path.join(out_dir, "events-%s.jsonl" % mic), os.path.join(out_dir, "pieces-%s.jsonl" % mic)
    done = set()
    if os.path.exists(pcp):
        for l in open(pcp):
            try:
                done.add(json.loads(l)["file"])
            except Exception:
                pass
    todo = [(p, t, mic, vad) for t, p in pieces if os.path.basename(p) not in done]
    log("pieces %d, todo %d" % (len(pieces), len(todo)))
    n = 0
    with open(evp, "a") as fe, open(pcp, "a") as fp:
        with mp.Pool(jobs) as pool:
            for path, ev, meta, err in pool.imap(_work, todo):
                n += 1
                if err:
                    meta["error"] = err
                for e in ev:
                    fe.write(json.dumps(e) + "\n")
                fp.write(json.dumps(meta) + "\n")
                fe.flush(); fp.flush()
                if n % 25 == 0:
                    log("%d/%d" % (n, len(todo)))
    return n


def _ep(z):
    return dt.datetime.strptime(z, "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=dt.timezone.utc).timestamp()


def parse_window(w):
    """'2026-11-06T11:00:00/2026-11-06T11:35:00' (UTC) -> (start_epoch, end_epoch)"""
    a, b = w.split("/")
    f = lambda z: dt.datetime.fromisoformat(z).replace(tzinfo=dt.timezone.utc).timestamp()
    return f(a), f(b)


def apply_test_windows(events, windows, mic):
    """R7: known test windows (tones played through the room speakers) are cut out of the catalogue: every event overlapping a window
    is removed and replaced by ONE `test_signal` row per window, so nothing in it is counted as room noise."""
    if not windows:
        return events
    keep, cut = [], {i: [] for i in range(len(windows))}
    for e in events:
        a, b = _ep(e["start_utc"]), _ep(e["end_utc"])
        hit = [i for i, (w0, w1) in enumerate(windows) if a < w1 and b > w0]
        if hit:
            cut[hit[0]].append(e)
        else:
            keep.append(e)
    for i, (w0, w1) in enumerate(windows):
        if not cut[i]:
            continue
        ev = cut[i]
        a = max(w0, min(_ep(e["start_utc"]) for e in ev)); b = min(w1, max(_ep(e["end_utc"]) for e in ev))
        keep.append(_row(a, 0, max(b - a, 0.001), "window", mic, "test_signal", 1.0, [round(float(v), 1) for v in np.median([e["band_db"] for e in ev], axis=0)],
                         round(float(np.median([e["level_dbfs"] for e in ev])), 1), {"n_events_removed": len(ev)}))
    return keep


def coalesce_flaps(events, span_s=600.0, min_steps=4):
    """R6: >= 4 one/two-band `floor_step`s within 10 min are one `floor_flap` (the floor wobbling), not separate steps; a cross-piece step
    with an in-piece step within 60 s is the same transition counted twice and is dropped."""
    steps = sorted((e for e in events if e["class"] in ("floor_step", "ventilation_onoff")), key=lambda e: e["start_utc"])
    drop = set()
    inpiece = [(_ep(e["start_utc"]), id(e)) for e in steps if not e.get("across_pieces")]
    for e in steps:
        if e.get("across_pieces") and any(abs(t - _ep(e["start_utc"])) <= 60 for t, _ in inpiece):
            drop.add(id(e))
    small = [e for e in steps if e["class"] == "floor_step" and id(e) not in drop]
    new = []
    i = 0
    while i < len(small):
        j = i
        while j + 1 < len(small) and _ep(small[j + 1]["start_utc"]) - _ep(small[i]["start_utc"]) <= span_s:
            j += 1
        if j - i + 1 >= min_steps:
            g = small[i:j + 1]
            drop.update(id(e) for e in g)
            new.append(_row(_ep(g[0]["start_utc"]), 0, _ep(g[-1]["start_utc"]) - _ep(g[0]["start_utc"]) + 1, "floor", g[0]["mic"], "floor_flap",
                            0.5, g[0]["band_db"], g[0]["level_dbfs"], {"n_steps": len(g), "max_abs_db": round(max(abs(e.get("delta_db", 0)) for e in g), 1)}))
            i = j + 1
        else:
            i += 1
    return [e for e in events if id(e) not in drop] + new


def finalize(out_dir, mic, test_windows=None):
    """stitch cross-piece steps, coalesce flapping, cut test windows, cluster unknowns; rewrites events-<mic>.final.jsonl."""
    evp, pcp = os.path.join(out_dir, "events-%s.jsonl" % mic), os.path.join(out_dir, "pieces-%s.jsonl" % mic)
    events = [json.loads(l) for l in open(evp)] if os.path.exists(evp) else []
    metas = [json.loads(l) for l in open(pcp)] if os.path.exists(pcp) else []
    events += stitch_steps([m for m in metas if "dur_s" in m], mic)
    events = coalesce_flaps(events)
    events = apply_test_windows(events, test_windows or [], mic)
    cluster_unknown(events)
    events.sort(key=lambda r: r["start_utc"])
    fin = os.path.join(out_dir, "events-%s.final.jsonl" % mic)
    with open(fin, "w") as f:
        for e in events:
            f.write(json.dumps(e) + "\n")
    return fin, events, metas


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("root", help="dir of pieces (webm/flac/wav, UTC start in the file name) ")
    ap.add_argument("--mic", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--since", help="UTC ISO, e.g. 2026-10-30T00:00:00")
    ap.add_argument("--until")
    ap.add_argument("--jobs", type=int, default=3)
    ap.add_argument("--vad", default="auto", choices=["auto", "silero", "heuristic"])
    ap.add_argument("--summary", help="write summary markdown here")
    ap.add_argument("--test-window", action="append", default=[], help="UTC START/END (ISO) of a known test (tones through the room speakers); cut out and labelled test_signal")
    ap.add_argument("--snippets", help="after the run, cut per-event FLAC clips into this dir (kept data)")
    ap.add_argument("--snippet-cap-gb", type=float, default=5.0)
    a = ap.parse_args(argv)
    ts = lambda s: dt.datetime.fromisoformat(s).replace(tzinfo=dt.timezone.utc).timestamp() if s else None
    pcs = list_pieces(a.root, ts(a.since), ts(a.until))
    run(pcs, a.mic, a.out, a.jobs, a.vad, log=lambda s: print(s, file=sys.stderr, flush=True))
    fin, events, metas = finalize(a.out, a.mic, [parse_window(w) for w in a.test_window])
    if a.summary:
        import ot_noise_summary
        open(a.summary, "w").write(ot_noise_summary.summarize(events, metas, a.mic))
    if a.snippets:
        w, tot = export_snippets(events, pcs, a.snippets, a.snippet_cap_gb, log=lambda s: print(s, file=sys.stderr, flush=True))
        print(json.dumps({"snippets": w, "bytes": tot}))
    print(json.dumps({"events": len(events), "pieces": len(metas), "final": fin}))


if __name__ == "__main__":
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    main()
