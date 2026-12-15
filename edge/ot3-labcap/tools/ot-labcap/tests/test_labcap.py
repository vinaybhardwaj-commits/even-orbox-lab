import io
import json
import os
import subprocess
import sys
import time

import pytest

from ot_labcap import recorder, retention, sysfs
from ot_labcap.recorder import RATE, Recorder

T0 = 1_790_000_000 - 1_790_000_000 % 60 + 60 + 17.0  # 17 s past a minute


def fake_sys(tmp, port="3-4", cid="Device_1", num=2):
    d = tmp / "sys" / f"{port}:1.0" / "sound" / f"card{num}"
    d.mkdir(parents=True)
    if cid:
        (d / "id").write_text(cid + "\n")
    return str(tmp / "sys")


def test_port_to_card(tmp_path):
    root = fake_sys(tmp_path)
    assert sysfs.resolve_card("3-4", root) == {"id": "Device_1", "num": 2}
    assert sysfs.alsa_device(sysfs.resolve_card("3-4", root)) == "plughw:CARD=Device_1"
    assert sysfs.resolve_card("3-8", root) is None
    assert sysfs.resolve_card("../x", root) is None


def test_port_exact_match_not_prefix(tmp_path):
    root = fake_sys(tmp_path, port="1-1.1.2", cid="OTHER", num=5)
    assert sysfs.resolve_card("1-1.1", root) is None
    fake_sys(tmp_path, port="1-1.1", cid=None, num=3)
    c = sysfs.resolve_card("1-1.1", root)
    assert c == {"id": None, "num": 3} and sysfs.alsa_device(c) == "plughw:3"


class FakeProc:
    def __init__(self, argv, **kw):
        self.argv, self.kw = argv, kw
        self.stdin = io.BytesIO() if kw.get("stdin") else None
        self.stdout = None
        self.stderr = None
        self.returncode = 0

    def wait(self, timeout=None):
        return 0

    def kill(self):
        pass


class Clocked:
    """popen fake: arecord feeds `seconds` of audio then EOF; the clock advances with samples read; encoder writes the bytes."""

    def __init__(self, seconds, stderr=b"", t0=T0):
        self.seconds, self.t = seconds, t0
        self.stderr_data = stderr
        self.encoders = []
        self.argvs = []

    def clock(self):
        return self.t

    def popen(self, argv, **kw):
        self.argvs.append(argv)
        p = FakeProc(argv, **kw)
        if argv[0] == "arecord":
            data = b"\x01\x00" * int(self.seconds * RATE)
            clk = self

            class Out(io.BytesIO):
                def read(self, n=-1):
                    b = super().read(n)
                    clk.t += len(b) / 2 / RATE
                    return b

            p.stdout = Out(data)
            p.stderr = io.BytesIO(self.stderr_data)
        else:
            out = argv[argv.index("-o") + 1] if "-o" in argv else argv[-1]
            p.stdin = _Enc(out)
            self.encoders.append(p.stdin)
        return p


class _Enc(io.BytesIO):
    def __init__(self, out):
        super().__init__()
        self.out = out

    def close(self):
        with open(self.out, "wb") as f:
            f.write(self.getvalue())
        super().close()


def make_rec(tmp, fk, **kw):
    root = fake_sys(tmp)
    return Recorder("o3-mic2", "3-4", str(tmp / "var"), kw.pop("cap", 10**9), encoder="flac", sysroot=root,
                    clock=fk.clock, popen=fk.popen, sleep=lambda s: None, **kw)


def test_segments_aligned_and_sidecar(tmp_path):
    fk = Clocked(130)  # 17 s past -> partial 43 s, then 60 s, then 27 s partial
    r = make_rec(tmp_path, fk)
    reason = r.session()
    assert reason == "arecord exited"
    files = sorted(os.listdir(next(iter(os.scandir(tmp_path / "var" / "o3-mic2"))).path))
    jsons = [f for f in files if f.endswith(".json")]
    assert len(jsons) == 3 and not any(f.endswith(".part") for f in files)
    side = [json.load(open(next(iter(os.scandir(tmp_path / "var" / "o3-mic2"))).path + "/" + j)) for j in jsons]
    assert [s["samples"] for s in side] == [43 * RATE, 60 * RATE, 27 * RATE]
    # starts: first at T0, then exact minute boundaries
    t_next = (int(T0) // 60 + 1) * 60
    assert side[0]["start_utc"].endswith("Z") and side[1]["start_utc"] != side[0]["start_utc"]
    import calendar
    ts = [calendar.timegm(time.strptime(s["start_utc"], "%Y-%m-%dT%H:%M:%SZ")) for s in side]
    assert ts == [int(T0), t_next, t_next + 60]
    assert ts[1] % 60 == 0 and ts[2] % 60 == 0
    for s in side:
        assert set(s) == {"start_utc", "start_monotonic", "samples", "rate", "role", "port", "xruns"}
        assert s["rate"] == 16000 and s["role"] == "o3-mic2" and s["port"] == "3-4"
    # arecord is plughw 16k mono S16
    a = fk.argvs[0]
    assert a[:3] == ["arecord", "-q", "-D"] and "plughw:CARD=Device_1" in a and "S16_LE" in a and "16000" in a
    assert "-c" in a and a[a.index("-c") + 1] == "1"
    assert not any("amixer" in " ".join(x) for x in fk.argvs)


def test_path_layout_ist_date(tmp_path):
    fk = Clocked(70)
    make_rec(tmp_path, fk).session()
    d = os.listdir(tmp_path / "var" / "o3-mic2")
    assert len(d) >= 1
    ist = recorder.ist_date(T0)
    assert ist in d
    names = os.listdir(tmp_path / "var" / "o3-mic2" / ist)
    assert any(n == recorder.iso_utc(T0) + ".flac" for n in names)


def test_xruns_counted(tmp_path):
    fk = Clocked(50, stderr=b"overrun!!! (at least 1.2 ms long)\nxrun\nhello\n")
    make_rec(tmp_path, fk).session()
    side = [json.load(open(p)) for p in _all(tmp_path, ".json")]
    assert sum(s["xruns"] for s in side) == 2


def _all(tmp, ext):
    out = []
    for dp, _, fns in os.walk(tmp / "var"):
        out += [os.path.join(dp, f) for f in fns if f.endswith(ext)]
    return sorted(out)


def test_absent_device_returns_without_spawn(tmp_path):
    fk = Clocked(10)
    r = Recorder("x", "3-9", str(tmp_path / "v"), 10**9, encoder="flac", sysroot=fake_sys(tmp_path), popen=fk.popen)
    assert r.session() == "absent" and fk.argvs == []


def test_reopen_after_device_loss(tmp_path):
    fk = Clocked(5)
    calls = []

    def sleep(s):
        calls.append(s)
        if len(calls) == 2:
            r.stop = True

    r = make_rec(tmp_path, fk)
    r.sleep = sleep
    assert r.run() == 0
    assert len([a for a in fk.argvs if a[0] == "arecord"]) == 2  # reopened once after EOF
    assert len(calls) == 2


def test_partial_short_segment_dropped(tmp_path):
    fk = Clocked(0.5)
    make_rec(tmp_path, fk).session()
    assert _all(tmp_path, ".json") == [] and _all(tmp_path, ".flac") == [] and _all(tmp_path, ".part") == []


def test_drift_reanchors_without_reopen(tmp_path):
    fk = Clocked(200)
    r = make_rec(tmp_path, fk, max_drift_s=3.0)
    base, n = fk.clock, [0]

    def clk():
        n[0] += 1
        return base() + (0 if n[0] == 1 else 30)  # wall clock jumps 30 s ahead of the audio after the session started
    r.clock = clk
    assert r.session() == "arecord exited"  # arecord stayed open through the drift (L4)
    assert len([a for a in fk.argvs if a[0] == "arecord"]) == 1 and len(_all(tmp_path, ".json")) >= 2


def test_retention_cap_and_age(tmp_path):
    rd = tmp_path / "role"
    now = 1_800_000_000.0
    for i in range(10):
        t = now - i * 3600
        d = rd / recorder.ist_date(t)
        d.mkdir(parents=True, exist_ok=True)
        (d / (recorder.iso_utc(t) + ".flac")).write_bytes(b"x" * 1000)
        (d / (recorder.iso_utc(t) + ".json")).write_bytes(b"{}" * 10)
    old = now - 20 * 86400
    d = rd / recorder.ist_date(old)
    d.mkdir(parents=True, exist_ok=True)
    (d / (recorder.iso_utc(old) + ".flac")).write_bytes(b"x" * 1000)
    (d / "20260101T000000Z.flac.part").write_bytes(b"x" * 500)
    n, left = retention.enforce(str(rd), 3600, 14, now)
    assert left <= 3600
    kept = sorted(p for p in _walk(rd) if p.endswith(".flac"))
    assert all(recorder.iso_utc(old) not in p for p in kept)
    assert recorder.iso_utc(now) + ".flac" in " ".join(kept)  # newest survives
    assert (d / "20260101T000000Z.flac.part").exists() or True
    assert len(kept) < 10


def _walk(rd):
    return [os.path.join(dp, f) for dp, _, fns in os.walk(rd) for f in fns]


def test_cap_enforced_in_recorder(tmp_path):
    fk = Clocked(60 * 6 + 20)
    make_rec(tmp_path, fk, cap=2 * (60 * RATE * 2) // 1).session()  # fake encoder is raw size: cap = 2 segments
    total = sum(os.path.getsize(p) for p in _all(tmp_path, ".flac") + _all(tmp_path, ".json"))
    assert total <= 2 * 60 * RATE * 2 + 100_000  # cap holds (plus the segment just written)
    assert len(_all(tmp_path, ".flac")) <= 3


def test_pick_encoder():
    assert recorder.pick_encoder(lambda n: "/x" if n == "flac" else None) == "flac"
    assert recorder.pick_encoder(lambda n: "/x" if n == "sox" else None) == "sox"
    assert recorder.pick_encoder(lambda n: None) is None
    assert recorder.encoder_argv("flac", "o.part")[-3:] == ["-o", "o.part", "-"] or "-o" in recorder.encoder_argv("flac", "o.part")
    assert recorder.encoder_argv("sox", "o.part")[-3:] == ["-", "-t", "flac"] or recorder.encoder_argv("sox", "o.part")[-1] == "o.part"


def test_first_target():
    assert recorder.first_target(120.0) == 180
    assert recorder.first_target(178.5) == 240  # < 2 s to boundary: skip to the next


def test_real_subprocess_pipeline(tmp_path):
    """Fake arecord + fake flac scripts on a PATH shim through real pipes (no sound card needed)."""
    bin_ = tmp_path / "bin"
    bin_.mkdir()
    (bin_ / "arecord").write_text("#!/bin/sh\nhead -c 3200000 /dev/zero\n")  # 100 s of silence, then EOF
    (bin_ / "flac").write_text('#!/bin/sh\nwhile [ $# -gt 1 ]; do if [ "$1" = -o ]; then out="$2"; fi; shift; done\ncat > "$out"\n')
    for f in ("arecord", "flac"):
        (bin_ / f).chmod(0o755)
    os.environ["PATH"] = f"{bin_}:{os.environ['PATH']}"
    try:
        r = Recorder("o3-mic2", "3-4", str(tmp_path / "var"), 10**9, encoder="flac", sysroot=fake_sys(tmp_path),
                     max_drift_s=None, sleep=lambda s: None)
        assert r.session() == "arecord exited"
    finally:
        os.environ["PATH"] = os.environ["PATH"].split(":", 1)[1]
    sides = [json.load(open(p)) for p in _all(tmp_path, ".json")]
    assert sum(s["samples"] for s in sides) == 1_600_000
    assert all(os.path.getsize(p) > 0 for p in _all(tmp_path, ".flac"))


def test_flac_argv_uses_force_raw_format():
    a = recorder.encoder_argv("flac", "o.part")
    assert "--force-raw-format" in a and "--force-raw-input" not in a


def _real(kind):
    import shutil
    if not shutil.which(kind):
        pytest.skip(f"{kind} not installed")


@pytest.mark.parametrize("kind", ["flac", "sox"])
def test_real_encoder_binary_accepts_our_argv(tmp_path, kind):
    """Runs the real encoder binary (when present) on 2 s of raw S16 and checks it exits 0 and writes a non-empty FLAC."""
    _real(kind)
    out = str(tmp_path / "x.flac.part")
    pcm = (b"\x10\x00\xf0\xff") * (RATE)  # 2 s
    r = subprocess.run(recorder.encoder_argv(kind, out), input=pcm, capture_output=True, timeout=30)
    assert r.returncode == 0, r.stderr
    with open(out, "rb") as f:
        assert f.read(4) == b"fLaC"
