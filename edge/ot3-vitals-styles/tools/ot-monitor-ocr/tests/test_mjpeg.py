"""--stdin-mjpeg live mode: synthetic MJPEG stream built from simulator captures; nothing written but the rows file."""
import builtins
import io
import json
import os
import subprocess
import sys

import cv2
import numpy as np
import pytest

import evaluate
import ocr
from degrade import camera_frame

START = 1_760_000_300
N = 8


def _stream(sim, layout=1, level="clean"):
    r = sim(layout)
    chunks, secs = [], []
    for i in range(N):
        ms = (START + i) * 1000 + 250
        ok, buf = cv2.imencode(".jpg", camera_frame(r.shot(ms), seed=i, level=level), [cv2.IMWRITE_JPEG_QUALITY, 92])
        chunks.append(buf.tobytes())
        secs.append(ms / 1000.0)
    return b"".join(chunks), secs


def test_iter_mjpeg_splits_frames_across_odd_chunk_boundaries(sim):
    data, _ = _stream(sim)

    class Dribble(io.RawIOBase):  # 7-byte reads: SOI/EOI markers straddle reads
        def __init__(self, b):
            self.b, self.i = b, 0

        def read(self, n=-1):
            out = self.b[self.i:self.i + 7]
            self.i += 7
            return out

    frames = list(ocr.iter_mjpeg(Dribble(data)))
    assert len(frames) == N and all(cv2.imdecode(np.frombuffer(f, np.uint8), 1) is not None for f in frames)
    assert b"".join(frames) == data
    # junk before, between and a truncated tail are skipped
    noisy = b"junk" + data[:len(frames[0])] + b"\x00\x01" + data[len(frames[0]):len(frames[0]) + len(frames[1])] + data[-50:]
    assert len(list(ocr.iter_mjpeg(io.BytesIO(noisy)))) == 2


def test_live_mode_reads_the_sim_in_memory(sim, monkeypatch):
    data, secs = _stream(sim)
    ticks = iter(secs)
    opened = []
    real_open = builtins.open
    monkeypatch.setattr(builtins, "open", lambda f, mode="r", *a, **k: (opened.append((f, mode)), real_open(f, mode, *a, **k))[1])
    monkeypatch.setattr(cv2, "imwrite", lambda *a, **k: pytest.fail("a frame was written"))
    out = io.StringIO()
    n = ocr.run_mjpeg(io.BytesIO(data), ocr.Pipeline(1), out, clock=lambda: next(ticks))
    assert n == N
    assert not [o for o in opened if set(o[1]) & set("wax+")], opened
    rows = [json.loads(l) for l in out.getvalue().splitlines()]
    assert [r["ts"] for r in rows] == secs
    e = evaluate.evaluate(rows)
    for f in ocr.FIELDS:
        assert e["fields"][f]["exact_pct"] >= 90, (f, e["fields"][f])


def test_cli_stdin_mjpeg_writes_only_the_rows_file(sim, tmp_path):
    data, _ = _stream(sim, layout=2, level="degraded")
    work = tmp_path / "work"
    work.mkdir()
    out = tmp_path / "rows.jsonl"
    env = {**os.environ, "PYTHONDONTWRITEBYTECODE": "1"}
    p = subprocess.run([sys.executable, "-B", os.path.join(ocr.HERE, "ocr.py"), "--stdin-mjpeg", "--layout", "2",
                        "--out", str(out)], input=data, cwd=work, env=env, capture_output=True, timeout=120)
    assert p.returncode == 0, p.stderr.decode()[-500:]
    rows = evaluate.load_rows(str(out))
    assert len(rows) == N and rows[0]["layout_id"] == "sim-2"
    assert set(rows[0]) >= {"ts", "alarm", "held", "conf_per_field", "screen_ok", *ocr.FIELDS}
    assert rows[1]["ts"] >= rows[0]["ts"]
    assert list(work.iterdir()) == [] and sorted(f.name for f in tmp_path.iterdir()) == ["rows.jsonl", "work"]
    assert p.stdout == b""


def test_glob_and_stdin_are_exclusive():
    with pytest.raises(SystemExit):
        ocr.main(["--glob", "x", "--stdin-mjpeg"])
    with pytest.raises(SystemExit):
        ocr.main([])
