import os
import subprocess
from pathlib import Path

S = Path(__file__).resolve().parents[1] / "scripts"


def run(script, *args, host="orbox3", **extra_env):
    env = dict(os.environ, OT_VISION_HOSTNAME_FOR_TEST=host, OT_VISION_TEST_MODE="1", **extra_env)
    return subprocess.run([str(S / script), *args], capture_output=True, text=True, env=env)


def test_install_dry_run_and_guards():
    ok = run("ot-vision-install.sh", "--dry-run", "--port", "3-7", "--bind", "100.125.97.127")
    assert ok.returncode == 0 and "DRY: systemctl enable" not in ok.stdout and "DRY: systemctl start" not in ok.stdout and "OT_CAM_PORT=3-7" in ok.stdout
    assert run("ot-vision-install.sh", "--dry-run", "--port", "3-7", host="orbox2").returncode == 3
    assert run("ot-vision-install.sh", "--dry-run", "--port", "3-7", "--bind", "0.0.0.0").returncode == 2
    assert run("ot-vision-install.sh", "--dry-run", "--port", "/dev/video0").returncode == 2
    assert run("ot-vision-uninstall.sh", "--dry-run", host="orbox2").returncode == 3
    assert run("ot-vision-uninstall.sh", "--dry-run").returncode == 0


def test_f1_units_installed_disabled_and_never_enabled():
    ok = run("ot-vision-install.sh", "--dry-run", "--port", "3-7", "--bind", "100.125.97.127")
    for line in ok.stdout.splitlines():
        assert not line.startswith("DRY: systemctl enable") and not line.startswith("DRY: systemctl start")
    assert "DRY: install -m 0644" in ok.stdout and "ot-cam@.service" in ok.stdout
    assert "units installed DISABLED" in ok.stdout
    import re
    code = "\n".join(l for l in (S / "ot-vision-install.sh").read_text().splitlines() if not l.lstrip().startswith(("#", "echo")))
    assert not re.search(r"systemctl\s+(enable|start)", code)    # no executable enable/start in the installer


def test_f2_dry_run_reports_missing_token_honestly(tmp_path):
    etc = tmp_path / "etc"
    etc.mkdir()
    miss = run("ot-vision-install.sh", "--dry-run", "--port", "3-7", "--bind", "100.125.97.127", OT_VISION_ETCDIR_FOR_TEST=str(etc))
    assert "MISSING" in miss.stdout and "view.token" in miss.stdout and "systemctl enable --now ot-view" not in miss.stdout
    (etc / "view.token").write_text("x")
    have = run("ot-vision-install.sh", "--dry-run", "--port", "3-7", "--bind", "100.125.97.127", OT_VISION_ETCDIR_FOR_TEST=str(etc))
    assert "MISSING" not in have.stdout and "systemctl enable --now ot-view.service" in have.stdout
    nobind = run("ot-vision-install.sh", "--dry-run", "--port", "3-7", OT_VISION_ETCDIR_FOR_TEST=str(etc))
    assert "MISSING --bind" in nobind.stdout


def test_f13_host_override_needs_test_flag(tmp_path):
    stub = tmp_path / "bin"
    stub.mkdir()
    (stub / "hostname").write_text("#!/bin/sh\necho orbox2\n")
    (stub / "hostname").chmod(0o755)
    for script in ("ot-vision-install.sh", "ot-vision-uninstall.sh"):
        args = ("--dry-run", "--port", "3-7") if script == "ot-vision-install.sh" else ("--dry-run",)
        env = dict(os.environ, PATH=f"{stub}:{os.environ['PATH']}", OT_VISION_HOSTNAME_FOR_TEST="orbox3")
        env.pop("OT_VISION_TEST_MODE", None)
        r = subprocess.run([str(S / script), *args], capture_output=True, text=True, env=env)
        assert r.returncode == 3, (script, r.stdout, r.stderr)           # override ignored without the test flag
        env["OT_VISION_TEST_MODE"] = "1"
        r = subprocess.run([str(S / script), *args], capture_output=True, text=True, env=env)
        assert r.returncode == 0


def test_f5_f14_unit_files():
    d = S.parent / "deploy"
    view = (d / "ot-view.service").read_text()
    assert "RestartPreventExitStatus=2\n" in view and "ReadOnlyPaths=-/var/lib/ot-vision -/run/ot-vision" in view
    assert "RestartPreventExitStatus=6" in (d / "ot-cam@.service").read_text()
