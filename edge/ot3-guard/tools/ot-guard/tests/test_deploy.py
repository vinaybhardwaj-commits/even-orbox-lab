import os
import shutil
import subprocess

import pytest

ROOT = os.path.dirname(os.path.dirname(__file__))


@pytest.mark.skipif(not shutil.which("shellcheck"), reason="no shellcheck")
def test_shellcheck():
    for s in ("install.sh", "uninstall.sh"):
        r = subprocess.run(["shellcheck", os.path.join(ROOT, "scripts", s)], capture_output=True, text=True)
        assert r.returncode == 0, r.stdout


@pytest.mark.skipif(not shutil.which("systemd-analyze"), reason="no systemd-analyze")
def test_unit_verifies(tmp_path):
    unit = open(os.path.join(ROOT, "deploy", "ot-guard.service")).read().replace("@PYTHON@", "/usr/bin/python3")
    p = tmp_path / "ot-guard.service"
    p.write_text(unit)
    r = subprocess.run(["systemd-analyze", "verify", str(p)], capture_output=True, text=True)
    bad = [x for x in (r.stdout + r.stderr).splitlines() if "ot-guard.service" in x and "Failed to" not in x
           and "not-found" not in x]
    assert not bad, bad


def test_install_refuses_other_hosts_and_dry_run_touches_nothing():
    env = {**os.environ, "OT_GUARD_FORCE_HOST": "somebox"}
    for s in ("install.sh", "uninstall.sh"):
        r = subprocess.run([os.path.join(ROOT, "scripts", s), "--dry-run"], env=env, capture_output=True, text=True)
        if "Raspberry" in (open("/proc/device-tree/model").read() if os.path.exists("/proc/device-tree/model") else ""):
            continue
        assert r.returncode == 1 and "refusing" in r.stderr
    env["OT_GUARD_FORCE_HOST"] = "orbox3"
    r = subprocess.run([os.path.join(ROOT, "scripts", "install.sh"), "--dry-run"], env=env, capture_output=True, text=True)
    assert r.returncode == 0 and "DRY: systemctl enable" in r.stdout and "kind=orb3" in r.stdout
    assert "ntfy.sh" not in r.stdout
    assert not os.path.exists("/opt/ot-guard") and not os.path.exists("/etc/ot-guard")


def test_configs_parse():
    import json
    for n in ("orb3", "pi"):
        c = json.load(open(os.path.join(ROOT, "deploy", f"config.{n}.json")))
        assert c["cameras"] and c["home"] == "/var/lib/ot-guard"
    assert json.load(open(os.path.join(ROOT, "deploy", "config.orb3.json")))["mic"]["port"] == "3-7"


def test_install_hostname_case_insensitive():
    for h in ("ORBOX3", "OrBox3"):
        env = {**os.environ, "OT_GUARD_FORCE_HOST": h}
        r = subprocess.run([os.path.join(ROOT, "scripts", "install.sh"), "--dry-run"], env=env, capture_output=True,
                           text=True)
        assert r.returncode == 0 and "kind=orb3" in r.stdout, r.stderr
        r = subprocess.run([os.path.join(ROOT, "scripts", "uninstall.sh"), "--dry-run"], env=env, capture_output=True,
                           text=True)
        assert r.returncode == 0, r.stderr
