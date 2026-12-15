"""Synthetic scenes through refmodel + state. Skipped when cv2 is absent."""
import pytest

cv2 = pytest.importorskip("cv2")
from ot_guard import refmodel, state  # noqa: E402

from . import synth  # noqa: E402


@pytest.fixture(scope="module")
def scene():
    return synth.scene()


@pytest.fixture(scope="module")
def ref(scene):
    return refmodel.build_reference([synth.noisy(scene, i) for i in range(12)])


def sample(ref, frame):
    m = refmodel.compare_frames(ref, [frame, frame])
    return refmodel.classify(m), m


def feed(ref, frames, st=None):
    st = st or state.new_cam_state()
    out = []
    for i, f in enumerate(frames):
        s, m = sample(ref, f)
        out += [k for k, _ in state.update_camera(st, s, m, 1e6 + i * 60)]
    return out


def test_reference_has_no_pixels(ref):
    assert ref["pts"].shape[1] == 2 and ref["desc"].shape[1] == 32 and ref["stable"] >= 150 and ref["cells"] >= 6


def test_baseline_fails_loudly_on_blank_scene():
    import numpy as np
    blank = [np.full((360, 640), 90, np.uint8)] * 12
    with pytest.raises(refmodel.BaselineError):
        refmodel.build_reference(blank)


def test_people_are_not_stable(scene):
    """A rectangle that appears in 3 of 12 frames must not enter the stable set."""
    frames = [synth.noisy(scene, i) for i in range(12)]
    for i in (0, 1, 2):
        f = frames[i].copy()
        cv2.rectangle(f, (300, 100), (400, 300), 200, -1)
        cv2.rectangle(f, (320, 120), (380, 280), 30, 3)
        frames[i] = f
    r = refmodel.build_reference(frames)
    inside = [(x, y) for x, y in r["pts"] if 303 < x < 397 and 103 < y < 297 and (x < 318 or x > 382 or y < 118 or y > 282)]
    assert len(inside) < 3


def test_same_ok(ref, scene):
    assert sample(ref, synth.noisy(scene, 50))[0] == "OK"


def test_shift3_ok(ref, scene):
    s, m = sample(ref, synth.noisy(synth.shifted(scene, 3), 51))
    assert s == "OK" and m["shift_px"] < 6


def test_shift20_three_samples_one_alert(ref, scene):
    f = [synth.noisy(synth.shifted(scene, 20), 60 + i) for i in range(3)]
    assert feed(ref, f) == ["moved"]
    assert feed(ref, f[:2]) == []


def test_rotate5_moved(ref, scene):
    assert sample(ref, synth.noisy(synth.rotated(scene, 5), 52))[0] == "MOVED"


def test_occlusion_40_five_samples_no_alert(ref, scene):
    frames = []
    for i in range(5):
        f = synth.noisy(scene, 70 + i)
        f[:180, :512] = 128
        frames.append(f)
    assert sample(ref, frames[0])[0] in ("OK", "PARTIAL")
    assert feed(ref, frames) == []


def test_full_occlusion_15_lost(ref):
    import numpy as np
    f = np.full((360, 640), 128, np.uint8)
    assert feed(ref, [f] * 14) == []
    assert feed(ref, [f] * 15) == ["lost"]


def test_brightness_half_ok(ref, scene):
    f = (synth.noisy(scene, 53).astype("float32") * 0.5).astype("uint8")
    assert sample(ref, f)[0] == "OK"


def test_black_is_dark_never_alarm(ref):
    import numpy as np
    assert sample(ref, np.zeros((360, 640), np.uint8))[0] == "DARK"
    assert feed(ref, [np.zeros((360, 640), np.uint8)] * 200) == []


def test_drift_8px_30_samples(ref, scene):
    f = [synth.noisy(synth.shifted(scene, 8), 80 + i % 7) for i in range(30)]
    assert sample(ref, f[0])[0] == "DRIFT"
    assert feed(ref, f) == ["drift"]


def test_move_then_recover_once(ref, scene):
    bad = [synth.noisy(synth.shifted(scene, 20), 90 + i) for i in range(3)]
    good = [synth.noisy(scene, 100 + i) for i in range(6)]
    assert feed(ref, bad + good) == ["moved", "recovered"]


def test_ref_save_load_roundtrip(ref, tmp_path):
    p = str(tmp_path / "b" / "x.npz")
    refmodel.save_reference(ref, p)
    r2 = refmodel.load_reference(p)
    assert (r2["pts"] == ref["pts"]).all() and r2["stable"] == ref["stable"]
    assert refmodel.load_reference(str(tmp_path / "nope.npz")) is None


def test_d1_dim_night_luma_above_25_is_dark(ref, scene):
    import numpy as np
    rng = np.random.RandomState(1)
    f = np.clip(22 + scene.astype("float32") * 0.06 + rng.normal(0, 6, scene.shape), 0, 255).astype("uint8")
    m = refmodel.compare_frames(ref, [f, f])
    assert 25 < m["luma"] < 40 and refmodel.classify(m) == "DARK"
    assert refmodel.dark_threshold(ref) == pytest.approx(0.35 * ref["luma_med"])  # fix5: median luma
    assert sample(ref, (synth.noisy(scene, 5).astype("float32") * 0.5).astype("uint8"))[0] == "OK"  # dim but lit


def test_e1_dim_and_nothing_matched_is_dark_but_dim_lit_view_is_ok(ref, scene):
    import numpy as np
    rng = np.random.RandomState(2)
    night = np.clip(22 + rng.normal(0, 6, scene.shape), 0, 255).astype("uint8")  # luma ~22..30, no scene at all
    m = refmodel.compare_frames(ref, [night, night])
    assert m["luma"] < 0.6 * ref["luma"] and m["inliers"] < 0.2 * len(ref["pts"]) and refmodel.classify(m) == "DARK"
    dim = (synth.noisy(scene, 6).astype("float32") * 0.5).astype("uint8")  # lit but dim, scene still matches
    assert sample(ref, dim)[0] == "OK"


def test_e4_missing_none_corrupt_raises(tmp_path):
    p = tmp_path / "x.npz"
    assert refmodel.load_reference(str(p)) is None
    p.write_bytes(b"PK\x03\x04junk")
    with pytest.raises(Exception):
        refmodel.load_reference(str(p))
