"""micq_metrics.py - pure scoring maths (numpy; onnxruntime only inside Dnsmos). No GPU."""
from __future__ import annotations

import re

import numpy as np

SR = 16000
DNSMOS_URL = "https://raw.githubusercontent.com/microsoft/DNS-Challenge/master/DNSMOS/DNSMOS/sig_bak_ovr.onnx"
DNSMOS_SHA = "269fbebdb513aa23cddfbb593542ecc540284a91849ac50516870e1ac78f6edd"
# DNS-Challenge dnsmos_local.py polynomial fits (non-personalised P.835)
_P_SIG = [-0.08397278, 1.22083953, 0.0052439]
_P_BAK = [-0.13166888, 1.60915514, -0.39604546]
_P_OVR = [-0.06766283, 1.11546468, 0.04602535]


# ---------- segments ----------
def merge_segments(segs, gap_s=1.0, max_len_s=30.0, min_len_s=1.0):
    """Gate segments [[s,e],...] (chunk-relative s) -> utterance groups [(s,e,n_gate_segs)]: merge gaps <= gap_s, split above max_len_s, drop < min_len_s."""
    out = []
    cur = None
    for s, e in sorted((float(a), float(b)) for a, b in segs):
        if cur and s - cur[1] <= gap_s and e - cur[0] <= max_len_s:
            cur[1] = max(cur[1], e); cur[2] += 1
        else:
            if cur:
                out.append(cur)
            cur = [s, e, 1]
    if cur:
        out.append(cur)
    return [(round(s, 3), round(e, 3), n) for s, e, n in out if e - s >= min_len_s]


# ---------- hearing ----------
def band_power_frames(x, frame=320, lo=100.0, hi=4000.0, sr=SR):
    """Per-20 ms frame power in the speech band."""
    m = len(x) // frame
    if m < 1:
        return np.zeros(0)
    X = np.fft.rfft(x[: m * frame].reshape(m, frame) * np.hanning(frame), axis=1)
    f = np.fft.rfftfreq(frame, 1 / sr)
    sel = (f >= lo) & (f <= hi)
    return (np.abs(X[:, sel]) ** 2).sum(1) / frame


def noise_floor_power(chunk, speech_mask=None, pct=10.0):
    """Noise floor of a whole aligned chunk: pct-th percentile of band frame power, over frames outside the (padded) speech mask when given."""
    p = band_power_frames(chunk)
    if speech_mask is not None and len(speech_mask) >= len(p):
        q = p[~speech_mask[: len(p)]]
        if len(q) >= 50:
            p = q
    return float(np.percentile(p, pct)) if len(p) else 0.0


def snr_db(seg, floor_power):
    """Speech-band SNR of a segment against the chunk noise floor: 10log10((mean seg band power - floor)/floor), floor >= 1e-12."""
    p = band_power_frames(seg)
    if len(p) == 0:
        return float("nan")
    fl = max(floor_power, 1e-12)
    sp = max(float(np.mean(p)) - fl, fl * 1e-3)
    return float(10 * np.log10(sp / fl))


class Dnsmos:
    """DNSMOS P.835 (sig_bak_ovr.onnx). Audio is tiled to 9.01 s; segments longer than that are averaged over up to 3 windows."""
    WIN = 144160

    def __init__(self, model_path, providers=("CPUExecutionProvider",)):
        import onnxruntime as ort
        so = ort.SessionOptions(); so.intra_op_num_threads = 1; so.inter_op_num_threads = 1
        self.s = ort.InferenceSession(model_path, so, providers=list(providers))

    def score(self, x):
        x = np.asarray(x, np.float32)
        if len(x) < SR // 2:
            return {"sig": float("nan"), "bak": float("nan"), "ovrl": float("nan")}
        if len(x) <= self.WIN:
            wins = [np.tile(x, int(np.ceil(self.WIN / len(x))))[: self.WIN]]
        else:
            n = min(3, int(len(x) // self.WIN) or 1)
            starts = np.linspace(0, len(x) - self.WIN, n).astype(int)
            wins = [x[s:s + self.WIN] for s in starts]
        raw = self.s.run(None, {"input_1": np.stack(wins)})[0]
        pol = lambda v, p: float(np.mean(np.polyval(p, v)))
        return {"sig": pol(raw[:, 0], _P_SIG), "bak": pol(raw[:, 1], _P_BAK), "ovrl": pol(raw[:, 2], _P_OVR)}


# ---------- words ----------
_TOK = re.compile(r"[\w']+", re.UNICODE)


def words(text):
    return [w.lower() for w in _TOK.findall(text or "")]


def word_overlap(a, b):
    """Multiset Jaccard of two word lists; both empty -> nan (undefined), one empty -> 0."""
    if not a and not b:
        return float("nan")
    from collections import Counter
    ca, cb = Counter(a), Counter(b)
    inter = sum((ca & cb).values()); union = sum((ca | cb).values())
    return inter / union if union else float("nan")


def pearson(x, y):
    x, y = np.asarray(x, float), np.asarray(y, float)
    ok = np.isfinite(x) & np.isfinite(y)
    if ok.sum() < 3 or np.std(x[ok]) == 0 or np.std(y[ok]) == 0:
        return float("nan")
    return float(np.corrcoef(x[ok], y[ok])[0, 1])


# ---------- diarization consensus ----------
FR = 0.1  # s per frame for activity grids


def grid(turns, n_frames, fr=FR):
    """turns [(start_s,end_s,label)] -> (int array (n_frames,), labels). -1 = silence, else index in sorted(labels). Later turn wins on overlap."""
    labels = sorted({t[2] for t in turns})
    g = -np.ones(n_frames, int)
    for s, e, l in turns:
        g[max(0, int(round(s / fr))): min(n_frames, int(round(e / fr)))] = labels.index(l)
    return g, labels


def map_to_ref(g, ref_g, n_ref):
    """Relabel grid g's speakers onto reference speaker indices by max time overlap (Hungarian). Unmatched speakers get new ids >= n_ref."""
    from scipy.optimize import linear_sum_assignment
    ids = sorted(set(g[g >= 0].tolist()))
    if not ids:
        return g.copy()
    ov = np.zeros((len(ids), max(n_ref, 1)))
    for i, s in enumerate(ids):
        m = g == s
        for r in range(n_ref):
            ov[i, r] = np.sum(m & (ref_g == r))
    mapping = {}
    if n_ref:
        for i, r in zip(*linear_sum_assignment(-ov)):
            if ov[i, r] > 0:
                mapping[ids[i]] = int(r)
    nxt = n_ref
    for s in ids:
        if s not in mapping:
            mapping[s] = nxt; nxt += 1
    out = -np.ones_like(g)
    for s, r in mapping.items():
        out[g == s] = r
    return out


def consensus(grids, min_frac=0.5):
    """grids: aligned int grids (same length) from different mics -> consensus grid. Speakers are mapped onto the grid with most speech,
    consensus = speech where >= min_frac of the grids have speech, speaker = plurality."""
    if not grids:
        return np.zeros(0, int)
    n = len(grids[0])
    ref = max(grids, key=lambda g: np.sum(g >= 0))
    n_ref = int(ref.max() + 1) if (ref >= 0).any() else 0
    mapped = [map_to_ref(g, ref, n_ref) if (g >= 0).any() else g.copy() for g in grids]
    out = -np.ones(n, int)
    stack = np.stack(mapped)
    sp = (stack >= 0).mean(0)
    for i in np.where(sp >= min_frac)[0]:
        v = stack[:, i]; v = v[v >= 0]
        out[i] = np.bincount(v).argmax()
    return out


def der(hyp, ref):
    """Frame DER of hyp vs ref grids with optimal speaker mapping: (miss+fa+conf)/ref speech frames. nan when ref has no speech."""
    n_ref = int(ref.max() + 1) if (ref >= 0).any() else 0
    h = map_to_ref(hyp, ref, n_ref) if (hyp >= 0).any() else hyp
    rs, hs = ref >= 0, h >= 0
    miss = int(np.sum(rs & ~hs)); fa = int(np.sum(~rs & hs)); conf = int(np.sum(rs & hs & (ref != h)))
    nr = int(rs.sum())
    if nr == 0:
        return {"der": float("nan"), "miss": miss, "fa": fa, "conf": conf, "ref_frames": 0}
    return {"der": (miss + fa + conf) / nr, "miss": miss, "fa": fa, "conf": conf, "ref_frames": nr}


# ---------- embeddings ----------
def cosine(a, b):
    a, b = np.asarray(a, float), np.asarray(b, float)
    d = np.linalg.norm(a) * np.linalg.norm(b)
    return float(a @ b / d) if d else float("nan")


def silhouette_cosine(emb, labels):
    """Mean silhouette (cosine distance) by label; needs >= 2 labels with >= 2 samples each, else None."""
    E = np.asarray(emb, float)
    if len(E) < 4:
        return None
    E = E / (np.linalg.norm(E, axis=1, keepdims=True) + 1e-12)
    L = np.asarray(labels)
    labs = [l for l in set(L.tolist()) if np.sum(L == l) >= 2]
    if len(labs) < 2:
        return None
    keep = np.isin(L, labs); E, L = E[keep], L[keep]
    D = 1 - E @ E.T
    s = []
    for i in range(len(E)):
        same = (L == L[i]); same[i] = False
        a = D[i, same].mean()
        b = min(D[i, L == l].mean() for l in labs if l != L[i])
        s.append((b - a) / max(a, b, 1e-12))
    return float(np.mean(s))


def intra_inter(emb, labels):
    """(mean intra-speaker cosine, mean inter-speaker cosine) over embedding pairs; None when not computable."""
    E = np.asarray(emb, float)
    if len(E) < 3:
        return None
    E = E / (np.linalg.norm(E, axis=1, keepdims=True) + 1e-12)
    L = np.asarray(labels)
    S = E @ E.T
    iu = np.triu_indices(len(E), 1)
    same = (L[:, None] == L[None, :])[iu]
    sv = S[iu]
    if same.sum() == 0 or (~same).sum() == 0:
        return None
    return float(sv[same].mean()), float(sv[~same].mean())
