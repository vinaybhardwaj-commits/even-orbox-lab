import shlex
import json
import os
import subprocess
import sys

import labcap_pull as lp

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class R:
    def __init__(self, out="", rc=0):
        self.stdout, self.returncode = out, rc


def test_pull_lists_only_closed_and_batches(tmp_path):
    calls, batches = [], []

    def runner(cmd, **kw):
        calls.append(cmd)
        return R("2026-11-07/20261107T010000Z.json\n../evil.json\n/abs.json\nnote.txt\n")

    def transfer(host, root, role, tmp, files, timeout):
        batches.append(files)
        for f in files:
            os.makedirs(os.path.dirname(os.path.join(tmp, f)), exist_ok=True)
            open(os.path.join(tmp, f), "wb").write(b"d")

    n = lp.pull_role("orbox3", "o3-mic2", str(tmp_path), runner=runner, transfer=transfer)
    assert n == 1 and batches == [["2026-11-07/20261107T010000Z.flac", "2026-11-07/20261107T010000Z.json"]]
    assert "-mmin" in shlex.split(calls[0][-1])
    assert os.path.exists(tmp_path / "o3-mic2" / "2026-11-07" / "20261107T010000Z.flac")
    assert open(tmp_path / "o3-mic2" / ".pulled").read() == "20261107T010000Z\n"
    assert not [d for d in os.listdir(tmp_path / "o3-mic2") if d.startswith(".tmp-")]


def test_pull_failure_raises(tmp_path):
    import pytest
    with pytest.raises(RuntimeError):
        lp.pull_role("pi", "pi-diag", str(tmp_path), runner=lambda *a, **k: R("", 255))


def _listing(n):
    return "".join("2026-11-07/20261107T%02d%02d00Z.json\n" % (i // 60, i % 60) for i in range(n))


def _ok_transfer(tmp, files):
    for f in files:
        os.makedirs(os.path.dirname(os.path.join(tmp, f)), exist_ok=True)
        open(os.path.join(tmp, f), "wb").write(b"d")


def test_batches_of_60_and_ledger_only_after_full_success(tmp_path):
    import pytest
    seen = []

    def transfer(host, root, role, tmp, files, timeout):
        seen.append(len(files) // 2)
        if len(seen) == 2:
            _ok_transfer(tmp, files[:-2])  # second batch arrives short: whole batch must not count
            return
        _ok_transfer(tmp, files)

    with pytest.raises(RuntimeError, match="incomplete"):
        lp.pull_role("pi", "pi-diag", str(tmp_path), runner=lambda *a, **k: R(_listing(130)), transfer=transfer)
    assert seen == [60, 60]
    led = open(tmp_path / "pi-diag" / ".pulled").read().split()
    assert len(led) == 60  # only the first batch
    seen.clear()
    lp.pull_role("pi", "pi-diag", str(tmp_path), runner=lambda *a, **k: R(_listing(130)),
                 transfer=lambda h, r, ro, tmp, files, t: (seen.append(len(files) // 2), _ok_transfer(tmp, files))[0])
    assert seen == [60, 10]  # retried the other 70 only
    assert len(open(tmp_path / "pi-diag" / ".pulled").read().split()) == 130


def test_timeout_keeps_earlier_batches_and_main_continues(tmp_path, monkeypatch, capsys):
    import pytest
    n = []

    def transfer(host, root, role, tmp, files, timeout):
        n.append(1)
        if len(n) == 2:
            raise lp.PullTimeout("hung")
        _ok_transfer(tmp, files)

    with pytest.raises(lp.PullTimeout):
        lp.pull_role("pi", "pi-diag", str(tmp_path), runner=lambda *a, **k: R(_listing(130)), transfer=transfer)
    assert len(open(tmp_path / "pi-diag" / ".pulled").read().split()) == 60
    # main(): a timeout on one role is reported and the next role still runs
    roles = []

    def fake_pull(host, role, dest, **kw):
        roles.append(role)
        if role == "o3-mic2":
            raise lp.PullTimeout("hung")
        return 0
    monkeypatch.setattr(lp, "pull_role", fake_pull)
    assert lp.main(["--dest", str(tmp_path / "d")]) == 1
    assert roles == ["o3-mic2", "o3-cam", "pi-diag", "pi-down", "pi-cond"]


FAKE_SSH = "#!/bin/sh\nshift\nexec sh -c \"$1\"\n"  # ssh stand-in: ignore host, run the remote command locally


def test_real_tar_roundtrip_through_fake_ssh(tmp_path, monkeypatch):
    fs = tmp_path / "fakessh"
    fs.write_text(FAKE_SSH)
    fs.chmod(0o755)
    monkeypatch.setattr(lp, "SSH", [str(fs)])
    src = tmp_path / "src" / "o3-mic2" / "2026-11-07"
    src.mkdir(parents=True)
    for i in range(130):
        stem = "20261107T%02d%02d00Z" % (i // 60, i % 60)
        (src / (stem + ".flac")).write_bytes(os.urandom(2000) + bytes([i]))
        (src / (stem + ".json")).write_text("{%d}" % i)
        os.utime(src / (stem + ".json"), (1, 1))
    dest = tmp_path / "t4"
    n = lp.pull_role("orbox3", "o3-mic2", str(dest), root=str(tmp_path / "src"))
    assert n == 130
    for f in (src).iterdir():
        assert (dest / "o3-mic2" / "2026-11-07" / f.name).read_bytes() == f.read_bytes()
    assert len(open(dest / "o3-mic2" / ".pulled").read().split()) == 130
    assert lp.pull_role("orbox3", "o3-mic2", str(dest), root=str(tmp_path / "src")) == 0  # ledger: nothing again


def test_real_hang_is_killed_at_the_deadline(tmp_path, monkeypatch):
    import pytest
    import time
    fs = tmp_path / "hangssh"
    fs.write_text("#!/bin/sh\ncat >/dev/null &\nsleep 60\n")
    fs.chmod(0o755)
    monkeypatch.setattr(lp, "SSH", [str(fs)])
    t0 = time.time()
    with pytest.raises(lp.PullTimeout):
        lp._transfer("h", "/r", "role", str(tmp_path), ["a.flac", "a.json"], timeout=1)
    assert time.time() - t0 < 10


def test_leftover_tmp_dirs_are_cleaned(tmp_path):
    d = tmp_path / "pi-diag" / ".tmp-abc"
    d.mkdir(parents=True)
    (d / "x.flac").write_bytes(b"x")
    lp.pull_role("pi", "pi-diag", str(tmp_path), runner=lambda *a, **k: R(""))
    assert not d.exists()


def test_installer_host_guard_and_dry_run():
    sh = os.path.join(HERE, "scripts", "install.sh")
    bad = subprocess.run(["bash", sh, "--dry-run"], env={**os.environ, "OT_LABCAP_FORCE_HOST": "t4"}, capture_output=True, text=True)
    assert bad.returncode == 1 and "refusing" in bad.stderr
    for host, kind in (("ORBOX3", "orbox3"), ("pi", "pi")):
        ok = subprocess.run(["bash", sh, "--dry-run"], env={**os.environ, "OT_LABCAP_FORCE_HOST": host}, capture_output=True, text=True)
        assert ok.returncode == 0, ok.stderr
        assert f"kind={kind}" in ok.stdout and "NOT enabled" in ok.stdout
        assert "systemctl enable" in ok.stdout and "DRY: install" in ok.stdout
        assert "systemctl enable --now ot-labcap" not in ok.stdout.split("NOT enabled")[0]


def test_configs_valid():
    for n, roles, cap in (("orbox3", {"o3-mic2": "3-4", "o3-cam": "3-8"}, 40), ("pi", {"pi-diag": "1-1.1", "pi-down": "1-1.2", "pi-cond": "1-1.3"}, 4)):
        c = json.load(open(os.path.join(HERE, "deploy", f"config.{n}.json")))
        assert c["cap_gb"] == cap and c["max_age_days"] is None
        assert {k: v["port"] for k, v in c["roles"].items()} == roles
