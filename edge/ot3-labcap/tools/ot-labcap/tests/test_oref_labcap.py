import shlex
"""Refuter tests (oref-labcap, vs 6ca21ae4) for L1, L2, L4, L5; they pass after fix1."""
import io
import os
import re
import sys

import pytest

HERE = os.path.dirname(os.path.abspath(__file__))
TOOLS = os.path.join(HERE, "..", "..")
sys.path.insert(0, os.path.join(TOOLS, "ot-labcap"))

import labcap_pull as lp  # noqa: E402
from ot_labcap import recorder, retention  # noqa: E402
from ot_labcap.recorder import RATE, Recorder  # noqa: E402

UNIT = open(os.path.join(TOOLS, "ot-labcap", "deploy", "ot-labcap@.service")).read()


# ---------------------------------------------------------------- (c)/(b) t4 pull re-downloads what t4 retention deleted
def _remote(tmp, n, size):
    src = tmp / "src" / "o3-mic2" / "2026-11-07"
    src.mkdir(parents=True)
    for i in range(n):
        stem = "20261107T%02d%02d00Z" % (i // 60, i % 60)
        (src / (stem + ".flac")).write_bytes(b"x" * size)
        (src / (stem + ".json")).write_text("{}")
        os.utime(src / (stem + ".json"), (1, 1))
    return tmp / "src"


def _runner(src, moved):
    def run(cmd, **kw):
        class R:
            returncode, stdout = 0, ""
        if cmd[0] == "ssh":  # find ... -printf %P
            rc = shlex.split(cmd[-1]); role_dir = rc[rc.index("find") + 1].replace("/var/lib/ot-labcap", str(src))
            R.stdout = "".join(os.path.relpath(os.path.join(dp, f), role_dir) + "\n"
                               for dp, _, fs in os.walk(role_dir) for f in fs if f.endswith(".json"))
        return R
    return run


def _transfer(src, moved):
    def t(host, root, role, tmp, files, timeout):  # emulates ssh+tar: copy the listed files into the batch temp dir
        for rel in files:
            d = os.path.join(tmp, rel)
            os.makedirs(os.path.dirname(d), exist_ok=True)
            data = open(os.path.join(str(src), role, rel), "rb").read()
            open(d, "wb").write(data)
            moved.append(len(data))
    return t


def test_pull_redownloads_segments_t4_retention_deleted(tmp_path):
    """ORB3 keeps 40 GB/role, t4 caps 15 GB/role: once the source is over the t4 cap, every hourly run re-pulls
    every segment t4 deleted (still on the source), grows t4 to the SOURCE size before enforce, then deletes them again."""
    src = _remote(tmp_path, 40, 1000)
    dest = str(tmp_path / "t4")
    moved = []
    run = _runner(src, moved)
    lp.pull_role("orbox3", "o3-mic2", dest, runner=run, transfer=_transfer(src, moved))
    retention.enforce(os.path.join(dest, "o3-mic2"), 15 * 1010, None)  # t4 cap ~15 segments
    first = sum(moved)
    moved.clear()
    lp.pull_role("orbox3", "o3-mic2", dest, runner=run, transfer=_transfer(src, moved))  # next hour, nothing new on the source
    assert first >= 40 * 1000  # flac bytes (+ tiny sidecars)
    assert sum(moved) == 0, f"re-pulled {sum(moved)} bytes ({len(moved)} files) that t4 retention had deleted"


# ---------------------------------------------------------------- (c) pull user cannot read the root-only state dir
def test_state_dir_readable_by_pull_user():
    """Unit runs as root with StateDirectoryMode=0750 + UMask=0027 -> /var/lib/ot-labcap/<role>/** is root:root 0750/0640.
    labcap_pull ssh's as the t4 user (no root@, no sudo) -> `find` gets EACCES, rc=1, every role FAILS every hour; the Pi
    cap (4 GB/role ~ 2.5-5 days) then deletes unpulled audio."""
    m = int(re.search(r"^StateDirectoryMode=(\d+)", UNIT, re.M).group(1), 8)
    um = int(re.search(r"^UMask=(\d+)", UNIT, re.M).group(1), 8)
    as_root = any("root@" in h for h in lp.HOSTS) or "sudo" in " ".join(lp.SSH)
    group = re.search(r"^(User|Group|SupplementaryGroups)=", UNIT, re.M)
    readable = (m & 0o005 and not um & 0o004) or as_root or group
    assert readable, "pull user cannot traverse /var/lib/ot-labcap (0750 root) nor read 0640 root files"


# ---------------------------------------------------------------- (a) clock-drift reopen adds a 10 s+ gap
class _P:
    def __init__(self, argv, data=None):
        self.argv = argv
        self.stdin = io.BytesIO() if data is None else None
        self.stdout = None if data is None else io.BytesIO(data)
        self.stderr = None
        self.part = None

    def wait(self, timeout=None):
        if self.part:
            open(self.part, "wb").write(b"f")
        return 0

    def kill(self):
        pass


def test_drift_reopen_sleeps_retry(tmp_path, monkeypatch):
    """USB mic clock vs NTP system clock at ~50 ppm drifts 3 s in ~17 h. On drift the session ends and run() sleeps
    retry_s (10 s) before reopening: a >= 10 s recording gap per drift event that keeping arecord open would avoid."""
    from ot_labcap import sysfs
    monkeypatch.setattr(sysfs, "resolve_card", lambda p, r: {"id": "Device_1", "num": 2})
    t = {"now": 1_790_000_017.0}
    sleeps = []

    def popen(argv, **kw):
        if argv[0] == "arecord":
            data = b"\0\0" * (RATE * 200)

            class Out(io.BytesIO):
                def read(self, n=-1):
                    b = super().read(n)
                    t["now"] += len(b) / 2 / RATE * 1.10  # wall clock runs 10 % faster than samples: drift
                    return b
            return _mk(argv, Out(data))
        p = _P(argv)
        p.part = argv[-2] if argv[0] == "flac" else argv[-1]
        return p

    def _mk(argv, out):
        p = _P(argv, b"")
        p.stdout = out
        return p

    rec = Recorder("o3-mic2", "3-4", str(tmp_path), 10**12, encoder="flac", clock=lambda: t["now"], popen=popen,
                   sleep=lambda s: sleeps.append(s))
    reason = rec.session()  # one session; the drift must not end it
    assert "drift" not in reason and reason == "arecord exited", reason
    assert rec.segments_closed >= 2 and sleeps == []


# ---------------------------------------------------------------- (a) encoder death crashes the recorder
def test_encoder_broken_pipe_is_handled(tmp_path, monkeypatch):
    """flac dies mid-segment (ENOSPC, OOM, SIGTERM from systemd stop with KillMode=control-group): seg.write raises
    BrokenPipeError, uncaught in session() -> traceback out of run(); the segment so far is dropped (rc != 0)."""
    from ot_labcap import sysfs
    monkeypatch.setattr(sysfs, "resolve_card", lambda p, r: {"id": "Device_1", "num": 2})

    class Dead(io.BytesIO):
        def write(self, b):
            raise BrokenPipeError(32, "Broken pipe")

    def popen(argv, **kw):
        p = _P(argv, b"\0\0" * RATE * 5) if argv[0] == "arecord" else _P(argv)
        if argv[0] != "arecord":
            p.stdin = Dead()
        return p
    rec = Recorder("o3-mic2", "3-4", str(tmp_path), 10**12, encoder="flac", clock=lambda: 1_790_000_017.0, popen=popen)
    try:
        r = rec.session()
    except BrokenPipeError:
        pytest.fail("BrokenPipeError escaped session(): recorder process crashes instead of reopening")
    assert isinstance(r, str)


