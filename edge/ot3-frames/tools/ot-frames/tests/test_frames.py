import datetime as dt
import json
import os
import socket
import struct
import subprocess
import threading
import time

import numpy as np
import pytest

cv2 = pytest.importorskip("cv2")
import frames_pull  # noqa: E402
from ot_frames import archiver, clear, people  # noqa: E402


def jpeg(w=1280, h=720, val=120, box=None):
    img = np.full((h, w, 3), val, np.uint8)
    if box:
        img[box[1]:box[3], box[0]:box[2]] = 255
    return cv2.imencode(".jpg", img)[1].tobytes()


def fake_sock(path, payload):
    srv = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    srv.bind(path)
    srv.listen(2)

    def serve():
        while True:
            try:
                c, _ = srv.accept()
            except OSError:
                return
            c.sendall(struct.pack(">I", len(payload)) + payload)
            c.close()
    threading.Thread(target=serve, daemon=True).start()
    return srv


def test_archiver_saves_and_indexes(tmp_path):
    p = str(tmp_path / "side.sock")
    srv = fake_sock(p, jpeg())
    j = archiver.read_one(p)
    assert j
    now = dt.datetime(2026, 11, 8, 20, 0, 5, tzinfo=dt.timezone.utc)  # 01:30 IST on the 9th
    f = archiver.save_frame(str(tmp_path / "root"), "side", j, now=now, label="ceiling")
    assert f.endswith("side/2026-11-09/20261108T200005Z.jpg")
    im = cv2.imread(f)
    assert im.shape[:2] == (360, 640)
    row = json.loads(open(os.path.join(os.path.dirname(f), "index.jsonl")).read())
    assert row["ts"] == "2026-11-08T20:00:05Z" and row["bytes"] == os.path.getsize(f) and 100 < row["luma"] < 140 and row["label"] == "ceiling"
    assert archiver.save_frame(str(tmp_path / "root"), "side", j, now=now) == f  # same second: no duplicate row
    assert len(open(os.path.join(os.path.dirname(f), "index.jsonl")).read().splitlines()) == 1
    srv.close()


def test_read_one_no_signal_and_missing(tmp_path):
    p = str(tmp_path / "x.sock")
    fake_sock(p, b"")  # zero length = no signal
    assert archiver.read_one(p) is None
    assert archiver.read_one(str(tmp_path / "none.sock")) is None
    assert archiver.save_frame(str(tmp_path), "side", b"not a jpeg") is None


def make_edge(tmp, role="side", n=3, age_h=20, day=6):
    root = tmp / "edge"
    base = dt.datetime(2026, 11, day, 4, 0, 0, tzinfo=dt.timezone.utc)
    for i in range(n):
        p = archiver.save_frame(str(root), role, jpeg(64, 36, 50 + i), now=base + dt.timedelta(seconds=5 * i), w=64, h=36)
    for dp, _, fs in os.walk(root):
        for f in fs:
            os.utime(os.path.join(dp, f), (os.path.getmtime(os.path.join(dp, f)) - age_h * 3600,) * 2)
    return root


def local_runner(root):
    """Pretend ssh: run the remote 'find' locally."""
    def run(cmd, **kw):
        return subprocess.run(cmd[len(frames_pull.SSH) + 1], shell=True, **kw)
    return run


def local_transfer(root):
    def tr(host, r, role, tmp, files, timeout=0):
        subprocess.run(["tar", "-C", f"{r}/{role}", "-cf", "-", *files], stdout=open(os.path.join(tmp, "x.tar"), "wb"), check=True)
        subprocess.run(["tar", "-C", tmp, "-xf", os.path.join(tmp, "x.tar")], check=True)
        os.unlink(os.path.join(tmp, "x.tar"))
    return tr


def test_pull_idempotent_and_batched(tmp_path):
    root = make_edge(tmp_path)
    dest = str(tmp_path / "t4")
    kw = dict(root=str(root), runner=local_runner(root), transfer=local_transfer(root))
    n, held = frames_pull.pull_role("h", "side", dest, batch=2, **kw)
    assert n == 3 and len(held) == 3 and not any(k.endswith('index.jsonl') for k in held)
    assert all(os.path.getsize(os.path.join(dest, k)) == v[0] and v[1] == frames_pull.sha256_file(os.path.join(dest, k)) for k, v in held.items())
    n2, _ = frames_pull.pull_role("h", "side", dest, **kw)
    assert n2 == 0
    assert open(os.path.join(dest, "side", ".pulled")).read().count("\n") == 3
    gone = [k for k in held if k.endswith(".jpg")][0]
    os.remove(os.path.join(dest, gone))  # t4 later removed it: the ledger stops a re-pull
    assert frames_pull.pull_role("h", "side", dest, **kw)[0] == 0


def test_pull_skips_still_writing_and_tmp(tmp_path):
    root = tmp_path / "edge"
    d = root / "side" / "2026-11-08"
    d.mkdir(parents=True)
    (d / "20261108T040000Z.jpg.tmp").write_bytes(b"x")
    (d / "20261108T040005Z.jpg").write_bytes(b"y")  # fresh (< 30 s old)
    assert frames_pull.remote_list("h", "side", str(root), local_runner(root)) == []


def held_of(root):
    h = {}
    for dp, _, fs in os.walk(root):
        for f in fs:
            full = os.path.join(dp, f)
            if f.endswith(".jpg"):
                h[os.path.relpath(full, root)] = (os.path.getsize(full), clear.sha256_file(full))
    return h


def test_verified_clear_logic(tmp_path):
    root = make_edge(tmp_path)
    held = held_of(root)
    jpgs = sorted(held)
    bad = dict(held)
    bad[jpgs[0]] = (held[jpgs[0]][0] + 1, held[jpgs[0]][1])  # size mismatch
    bad["../etc/passwd"] = (1, "x")
    m, d = clear.clear(str(root), bad, disk_pct=50)
    assert (m, d) == (len(held) - 1, 0)
    assert os.path.exists(root / jpgs[0]) and not os.path.exists(root / jpgs[1])
    assert os.path.exists(root / "_verified" / jpgs[1])  # moved, not removed
    root2 = make_edge(tmp_path / "b", age_h=1, day=8)  # young files are kept even when verified
    assert clear.clear(str(root2), held_of(root2), disk_pct=50) == (0, 0)
    m3, d3 = clear.clear(str(root), {jpgs[0]: held[jpgs[0]]}, disk_pct=85)  # disk above 80%: removed
    assert (m3, d3) == (0, 1) and not os.path.exists(root / jpgs[0])


def test_f1_same_size_different_bytes_is_never_cleared_or_deleted(tmp_path):
    root = make_edge(tmp_path)
    held = held_of(root)
    k = sorted(held)[0]
    size = held[k][0]
    with open(root / k, "r+b") as f:  # same size, different content on the edge
        f.seek(size - 3)
        f.write(b"\x00\x01\x02")
    old = os.path.getmtime(root / k)
    os.utime(root / k, (old, old))
    assert os.path.getsize(root / k) == size
    assert clear.clear(str(root), {k: held[k]}, disk_pct=95)[1] == 0 and os.path.exists(root / k)
    assert clear.clear(str(root), {k: held[k]}, disk_pct=10)[0] == 0 and os.path.exists(root / k)


def test_f2_permission_error_is_caught_per_file(tmp_path, monkeypatch):
    root = make_edge(tmp_path)
    held = held_of(root)
    real = os.replace
    first = sorted(held)[0]

    def deny(a, b):
        if first in a:
            raise PermissionError("denied")
        return real(a, b)
    monkeypatch.setattr(clear.os, "replace", deny)
    m, d = clear.clear(str(root), held, disk_pct=10)
    assert m == len(held) - 1 and os.path.exists(root / first)


def test_f2_installer_and_unit_use_dedicated_user():
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    u = open(os.path.join(here, "deploy", "ot-frames.service")).read()
    assert "User=ot-frames" in u and "SupplementaryGroups=ot-vision" in u and "UMask=0002" in u and "StateDirectoryMode=2775" in u
    r = subprocess.run(["bash", os.path.join(here, "scripts", "install.sh"), "--dry-run"], env={**os.environ, "OT_FRAMES_FORCE_HOST": "pi"},
                       capture_output=True, text=True)
    assert "useradd --system" in r.stdout and "usermod -aG ot-frames vinay" in r.stdout


def test_f3_python_override_and_defaults():
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    def dry(host, **env):
        return subprocess.run(["bash", os.path.join(here, "scripts", "install.sh"), "--dry-run"],
                              env={**os.environ, "OT_FRAMES_FORCE_HOST": host, **env}, capture_output=True, text=True).stdout
    assert "@PYTHON@=/opt/ot-guard/venv/bin/python" in dry("orbox3")
    assert "@PYTHON@=/usr/bin/python3" in dry("pi")
    assert "@PYTHON@=/x/py" in dry("pi", OT_FRAMES_PY="/x/py")
    assert "@AFTER@=ot-cam@side.service" in dry("orbox3") and "ot-cam@head-down.service" in dry("pi")


def test_f5_index_never_cleared_and_merged_not_replaced(tmp_path):
    root = make_edge(tmp_path)
    idx = [k for dp, _, fs in os.walk(root) for k in fs if k == "index.jsonl"]
    rel = os.path.relpath(next(os.path.join(dp, "index.jsonl") for dp, _, fs in os.walk(root) if "index.jsonl" in fs), root)
    assert clear.clear(str(root), {rel: (os.path.getsize(root / rel), clear.sha256_file(root / rel))}, disk_pct=95) == (0, 0)
    assert os.path.exists(root / rel)
    # t4 holds a longer index; the edge restarts a shorter one: t4's rows survive, new rows are added
    t4 = tmp_path / "t4.jsonl"
    edge = tmp_path / "e.jsonl"
    t4.write_text('{"ts":"a"}\n{"ts":"b"}\n{"ts":"c"}\n')
    edge.write_text('{"ts":"d"}\n{"ts":"zz')  # new row + a half-written last line
    assert frames_pull.merge_index(str(t4), str(edge))
    assert t4.read_text().splitlines() == ['{"ts":"a"}', '{"ts":"b"}', '{"ts":"c"}', '{"ts":"d"}']
    edge.write_text('{"ts":"a"}\n')
    assert not frames_pull.merge_index(str(t4), str(edge)) and len(t4.read_text().splitlines()) == 4


def test_f6_filename_age_by_t4_clock(tmp_path):
    root = make_edge(tmp_path)  # frames named 2026-11-06 04:00 UTC, mtime 20 h old on the edge clock
    held = held_of(root)
    name_t = clear.name_epoch(sorted(held)[0].split("/")[-1])
    # t4 clock says the frames are only 1 h old (edge clock far ahead / Pi without RTC): refuse
    assert clear.clear(str(root), held, disk_pct=10, t4_now=name_t + 3600) == (0, 0)
    assert clear.clear(str(root), held, disk_pct=10, t4_now=name_t + 13 * 3600)[0] == len(held)


def test_f7_today_index_pulled_and_merged_each_run(tmp_path):
    root = make_edge(tmp_path, age_h=0, day=8)  # everything just written
    dest = str(tmp_path / "t4")
    kw = dict(root=str(root), runner=local_runner(root), transfer=local_transfer(root))
    n, held = frames_pull.pull_role("h", "side", dest, **kw)
    assert n == 0 and os.path.exists(os.path.join(dest, "side", "2026-11-08", "index.jsonl"))  # index copied, frames still < 30 s
    first = open(os.path.join(dest, "side", "2026-11-08", "index.jsonl")).read().count("\n")
    assert first == 3
    archiver.save_frame(str(root), "side", jpeg(64, 36), now=dt.datetime(2026, 11, 8, 4, 5, 0, tzinfo=dt.timezone.utc), w=64, h=36)
    frames_pull.pull_role("h", "side", dest, **kw)
    assert open(os.path.join(dest, "side", "2026-11-08", "index.jsonl")).read().count("\n") == 4
    # the source index is untouched (copy, not move)
    assert (root / "side" / "2026-11-08" / "index.jsonl").exists()


def test_f7_tmp_cleanup(tmp_path):
    d = tmp_path / "side" / "2026-11-08"
    d.mkdir(parents=True)
    old, new = d / "a.jpg.tmp", d / "b.jpg.tmp"
    old.write_bytes(b"x")
    new.write_bytes(b"x")
    os.utime(old, (time.time() - 7200,) * 2)
    assert archiver.clean_tmp(str(tmp_path)) == 1 and not old.exists() and new.exists()


def test_f7_freshness_skips_identical_frames():
    t = [0.0]
    fr = archiver.Freshness(30, clock=lambda: t[0])
    assert fr.fresh(b"A")
    t[0] = 20
    assert fr.fresh(b"A")       # same, but within 30 s
    t[0] = 31
    assert not fr.fresh(b"A")   # stalled
    t[0] = 36
    assert fr.fresh(b"B") and fr.fresh(b"B")  # a new picture resets


def test_f7_service_after_is_a_real_unit():
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    assert "After=@AFTER@" in open(os.path.join(here, "deploy", "ot-frames.service")).read()
    assert "ot-cam@.service" not in open(os.path.join(here, "deploy", "ot-frames.service")).read().replace("# ", "")


def test_listing_excludes_verified_tree(tmp_path):
    root = make_edge(tmp_path)
    clear.clear(str(root), held_of(root), disk_pct=10)
    assert [r for r, _ in frames_pull.remote_list("h", "side", str(root), local_runner(root)) if r.endswith(".jpg")] == []


SQ = [[0.25, 0.25], [0.75, 0.25], [0.75, 0.75], [0.25, 0.75]]


def test_zone():
    assert people.point_in_poly(0.5, 0.5, SQ) and not people.point_in_poly(0.9, 0.5, SQ)
    assert people.at_table((0.4, 0.2, 0.6, 0.6), SQ)          # feet at (0.5, 0.6)
    assert not people.at_table((0.4, 0.2, 0.6, 0.9), SQ)      # feet below the zone
    assert people.at_table((0.4, 0.2, 0.6, 0.9), SQ, "center")
    assert people.summarize([((0.4, 0.2, 0.6, 0.6), 0.8), ((0.0, 0.0, 0.1, 0.1), 0.4)], SQ) == (2, 1, 0.6)
    assert people.summarize([], SQ) == (0, 0, 0.0)


def rows(spec):
    """spec: [(t_seconds, role, n_at_table)] from a fixed epoch."""
    t0 = dt.datetime(2026, 11, 8, 4, 0, 0, tzinfo=dt.timezone.utc)
    return [{"ts": (t0 + dt.timedelta(seconds=t)).strftime("%Y-%m-%dT%H:%M:%SZ"), "role": r, "n_people": n, "n_at_table": n, "mean_conf": 0.5} for t, r, n in spec], int(t0.timestamp())


def test_timeline_merge_and_case_on():
    spec = [(t, "side", 2) for t in range(0, 330, 5)] + [(t, "head-diag", 3) for t in range(0, 10, 5)] + [(t, "side", 0) for t in range(330, 400, 5)]
    r, t0 = rows(spec)
    tl = {w["t"]: w for w in people.timeline(r)}
    assert tl[t0]["people_at_table"] == 3        # max over cameras
    assert tl[t0 + 100]["case_on"] and tl[t0 + 320]["case_on"]
    assert not tl[t0 + 340]["case_on"]
    short, t1 = rows([(t, "side", 2) for t in range(0, 200, 5)])
    assert not any(w["case_on"] for w in people.timeline(short))
    one, _ = rows([(t, "side", 1) for t in range(0, 400, 5)])
    assert not any(w["case_on"] for w in people.timeline(one))


def test_rank_segments():
    r, t0 = rows([(t, "side", 3) for t in range(0, 400, 5)] + [(t, "side", 0) for t in range(400, 800, 5)])
    tl = people.timeline(r)
    segs = [{"id": "empty", "start": t0 + 500, "end": t0 + 520}, {"id": "none", "start": t0 + 5000, "end": t0 + 5010},
            {"id": "busy", "start": t0 + 100, "end": t0 + 130}]
    ranked = people.rank_segments(segs, tl)
    assert [s["id"] for s in ranked] == ["busy", "empty", "none"]
    assert ranked[0]["people_at_table"] == 3 and ranked[0]["case_on_frac"] == 1.0 and ranked[2]["people_at_table"] is None
    assert [s["id"] for s in people.preferred_windows(segs, tl)] == ["busy"]


W = os.path.expanduser("~/eta-data/models/yolov8n.onnx")


@pytest.mark.skipif(not os.path.exists(W), reason="detector weights absent")
def test_detector_runs_on_blank_and_run_day_idempotent(tmp_path):
    det = people.Detector(W)
    img = np.full((360, 640, 3), 90, np.uint8)
    assert det.detect(img) == []
    d = tmp_path / "side" / "2026-11-08"
    d.mkdir(parents=True)
    cv2.imwrite(str(d / "20261108T040000Z.jpg"), img)
    cfg = {"side": {"zone": SQ}}
    out = str(tmp_path / "people" / "d.jsonl")
    assert people.run_day(str(tmp_path), out, cfg, det) == 1
    assert people.run_day(str(tmp_path), out, cfg, det) == 0
    assert json.loads(open(out).read())["n_people"] == 0


@pytest.mark.skipif(not os.path.exists(W), reason="detector weights absent")
def test_f4_run_day_only_that_ist_day(tmp_path):
    det = people.Detector(W)
    img = np.full((360, 640, 3), 90, np.uint8)
    for day, nm in (("2026-11-07", "20261107T040000Z"), ("2026-11-08", "20261108T040000Z")):
        d = tmp_path / "side" / day
        d.mkdir(parents=True)
        cv2.imwrite(str(d / (nm + ".jpg")), img)
    cfg = {"side": {"zone": SQ}}
    out = str(tmp_path / "people" / "2026-11-08.jsonl")
    assert people.run_day(str(tmp_path), out, cfg, det, day="2026-11-08") == 1
    assert people.run_day(str(tmp_path), out, cfg, det, day="2026-11-08") == 0
    rows_ = [json.loads(x) for x in open(out)]
    assert [r["ts"] for r in rows_] == ["2026-11-08T04:00:00Z"]
