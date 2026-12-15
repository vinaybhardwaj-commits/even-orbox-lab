import json, os, sys
import numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import ot_audio_paths as op
SR = 16000
CAL = os.path.expanduser("~/eta-data/ot3-cal/20261107-0716/cal-20261107.json")
import pytest as _pt
if not os.path.exists(CAL):
    _pt.skip("cal json not on this machine", allow_module_level=True)

def _mk(off, d_ppm, n_s=120, seed=0):
    rng = np.random.default_rng(seed)
    ref = rng.standard_normal(n_s * SR).astype(np.float32) * 0.1
    t = np.arange(len(ref)) / SR
    other = np.interp(t - (off + d_ppm * 1e-6 * t), t, ref, left=0, right=0).astype(np.float32)  # other(t)=ref(t-lag(t))
    return ref, other

def test_cal_drift_is_mic_minus_roof():
    cal = op.load_calibration(CAL)
    assert abs(cal["pi-cond"]["drift_ppm"] - (2426.6 - 2.9)) < 1e-6 and cal["roof"]["drift_ppm"] == 0.0

def test_align_apply_undoes_pi_cond_like_drift():
    off, d = 0.0073, 2423.7
    ref, other = _mk(off, d)
    al, wrong = op.align_apply(other, off, d), op.align_apply(other, off, -d)
    res = []
    for c in (10, 60, 110):
        s = slice(c * SR, (c + 5) * SR)
        lag, _ = op._gcc_phat(ref[s], al[s], 0.5)
        lw, _ = op._gcc_phat(ref[s], wrong[s], 0.5)
        res.append((c, lag, lw))
    print("residual lag after align (s, right sign / wrong sign):", res)
    assert all(abs(r[1]) < 0.001 for r in res)       # right sign: < 1 ms residual (second-order d^2 t)
    assert all(abs(r[2]) > 0.01 for r in res)         # wrong sign: misaligned by tens-hundreds of ms

import pytest

def test_xcorr_failure_is_reported_not_zero():   # P2 (was strict-xfail): pi-cond-like drift defeats the fallback; it must SAY so
    ref, other = _mk(0.0073, 2423.7, n_s=600, seed=1)
    e = op.estimate_alignment(ref, other)
    assert e["ok"] is False and e["offset_s"] is None and e["drift_ppm"] is None and e["n_blocks"] == 0
    out, info = op.align_mics([ref, other], ["roof", "pi-cond"], "roof")
    assert info["pi-cond"]["ok"] is False and info["pi-cond"]["source"] == "xcorr_failed"
    assert np.array_equal(out[1], other)             # passed through, not shifted by a bogus 0
