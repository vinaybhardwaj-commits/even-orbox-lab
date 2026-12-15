import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
S, D = ROOT / "scripts", ROOT / "deploy"


def run(script, *args, host="ORBOX3", model="", stdin=None, **extra):
    env = dict(os.environ, OT_VISION_HOSTNAME_FOR_TEST=host, OT_VISION_MODEL_FOR_TEST=model, OT_VISION_TEST_MODE="1", **extra)
    return subprocess.run([str(S / script), *args], capture_output=True, text=True, env=env, input=stdin)


PI = dict(host="pi", model="Raspberry Pi 5 Model B Rev 1.0")


def test_orb3_dry_run_uppercase_hostname_and_plan(tmp_path):
    r = run("ot-live-install.sh", "--dry-run", OT_VISION_ETCDIR_FOR_TEST=str(tmp_path))
    assert r.returncode == 0, r.stderr
    o = r.stdout
    assert "OT_CAM_PORT=3-8" in o and "OT_CAM_ANALYSIS=on" in o
    assert "OT_VIEW_ROLES=side,head-down,head-diag" in o and "--live" in o and "OT_VIEW_BIND=100.125.97.127" in o
    assert "ot-relay-pull@.service" in o and "ot-view.service.d/live.conf" in o and "OT_RELAY_HOST=100.99.87.10" in o
    assert "ot-guard" in o and "rebase side" in o
    assert "MISSING" in o and "relay.token" in o            # no token and no stdin: ORB3 never invents a different one
    assert "head-down.env" not in o and "relay.env" not in o.replace("relay-pull.env", "")


def test_pi_dry_run_plan_analysis_off_and_token_created(tmp_path):
    r = run("ot-live-install.sh", "--dry-run", OT_VISION_ETCDIR_FOR_TEST=str(tmp_path), **PI)
    assert r.returncode == 0, r.stderr
    o = r.stdout
    assert "OT_CAM_PORT=1-1.2" in o and "OT_CAM_PORT=1-1.1" in o and o.count("OT_CAM_ANALYSIS=off") == 2
    assert "OT_CAM_SIZE=640x360" in o and "OT_RELAY_BIND=100.99.87.10" in o and "OT_RELAY_ROLES=head-down,head-diag" in o
    assert "create" in o and "relay.token (random, root:root 0600)" in o
    assert "ot-view" not in o.replace("DRY: install -m 0644", "") or "ot-view.service" not in o
    assert "check ffmpeg" in o


def test_token_stdin_never_printed(tmp_path):
    secret = "S3CRETVALUE-do-not-print-0123456789"
    r = run("ot-live-install.sh", "--dry-run", "--relay-token-stdin", stdin=secret, OT_VISION_ETCDIR_FOR_TEST=str(tmp_path))
    assert r.returncode == 0 and secret not in r.stdout + r.stderr
    assert "MISSING" not in r.stdout.split("relay-pull")[0] and "relay.token from stdin" in r.stdout
    (tmp_path / "relay.token").write_text(secret)
    r = run("ot-live-install.sh", "--dry-run", OT_VISION_ETCDIR_FOR_TEST=str(tmp_path))
    assert secret not in r.stdout + r.stderr and "relay.token exists, kept" in r.stdout


def test_install_guards():
    assert run("ot-live-install.sh", "--dry-run", host="orbox2").returncode == 3
    assert run("ot-live-install.sh", "--dry-run", host="pi", model="").returncode == 3          # not a Raspberry Pi
    assert run("ot-live-install.sh", "--dry-run", "--bind", "0.0.0.0").returncode == 2
    assert run("ot-live-install.sh", "--dry-run", "--bind", "192.168.1.5").returncode == 2
    assert run("ot-live-install.sh", "--dry-run", "--pi-ip", "10.77.0.2").returncode == 2        # the Bluetooth PAN is not the channel
    assert run("ot-live-install.sh", "--dry-run", "--bind", "127.0.0.1", **PI).returncode == 2
    assert run("ot-live-uninstall.sh", "--dry-run", host="orbox2").returncode == 3
    assert run("ot-live-uninstall.sh", "--dry-run").returncode == 0
    assert run("ot-live-uninstall.sh", "--dry-run", **PI).returncode == 0
    # the test-only host override is ignored without OT_VISION_TEST_MODE
    env = dict(os.environ, OT_VISION_HOSTNAME_FOR_TEST="orbox3")
    env.pop("OT_VISION_TEST_MODE", None)
    r = subprocess.run([str(S / "ot-live-install.sh"), "--dry-run"], capture_output=True, text=True, env=env)
    assert r.returncode == 3


def test_installer_never_enables_or_starts_and_never_touches_guard_state():
    for f in ("ot-live-install.sh", "ot-live-uninstall.sh"):
        code = "\n".join(l for l in (S / f).read_text().splitlines() if not l.lstrip().startswith("#"))
        code = re.sub(r'"[^"\n]*"', '""', code)                      # text printed for the operator is not an action
        assert not re.search(r"systemctl\s+(enable|start|restart)", code)
        assert "/var/lib/ot-guard" not in code and "baseline" not in code and "/etc/ot-guard" not in code
    r = run("ot-live-install.sh", "--dry-run")
    assert not [l for l in r.stdout.splitlines() if l.startswith("DRY: systemctl enable") or l.startswith("DRY: systemctl start")]
    assert "units installed DISABLED" in r.stdout


@pytest.mark.skipif(not shutil.which("shellcheck"), reason="no shellcheck")
def test_shellcheck_all_scripts():
    r = subprocess.run(["shellcheck", *map(str, sorted(S.glob("*.sh")))], capture_output=True, text=True)
    assert r.returncode == 0, r.stdout


@pytest.mark.skipif(not shutil.which("systemd-analyze"), reason="no systemd-analyze")
def test_units_verify(tmp_path):
    for name in ("ot-cam@.service", "ot-view.service", "ot-relay-serve.service", "ot-relay-pull@.service"):
        text = (D / name).read_text()
        p = tmp_path / name.replace("@.", "@x.")
        p.write_text(text)
        r = subprocess.run(["systemd-analyze", "verify", str(p)], capture_output=True, text=True)
        bad = [x for x in (r.stdout + r.stderr).splitlines()
               if p.name in x and "Failed to" not in x and "not-found" not in x]
        assert not bad, bad


def test_unit_hardening_and_exec_lines():
    serve = (D / "ot-relay-serve.service").read_text()
    pull = (D / "ot-relay-pull@.service").read_text()
    cam = (D / "ot-cam@.service").read_text()
    view = (D / "ot-view.service").read_text()
    nc = lambda u: "\n".join(l for l in u.splitlines() if not l.startswith("#"))
    for u in (serve, pull):
        assert "LoadCredential=relay.token:/etc/ot-vision/relay.token" in u and "--token-file cred:relay.token" in u
        assert "RestrictAddressFamilies=AF_UNIX AF_INET\n" in u and "NoNewPrivileges=yes" in u and "ProtectSystem=strict" in u
        assert "User=ot-vision" in u and "CapabilityBoundingSet=\n" in u
        assert "0.0.0.0" not in nc(u) and "ReadWritePaths" not in nc(u)         # no write path at all
    assert "RestartPreventExitStatus=2" in serve and "ReadOnlyPaths=-/run/ot-vision" in serve
    assert "PrivateNetwork=yes" in cam and "--analysis ${OT_CAM_ANALYSIS}" in cam and "Environment=OT_CAM_ANALYSIS=on" in cam
    assert "$OT_VIEW_ARGS" in view
    for u in (serve, pull, cam, view):                  # -I drops PYTHONPATH and the working directory: -m would not find the package
        assert "python3 -I" not in u and "python3 -B -m ot_vision." in u


@pytest.mark.parametrize("mod,args", [("run_cam", []), ("run_view", []), ("run_relay", ["serve"]), ("run_relay", ["pull"])])
def test_exec_line_style_imports_from_install_dir(mod, args):
    """Run each unit's python flags (-s -B -m, PYTHONPATH + working dir) from the code directory: --help must work."""
    r = subprocess.run([sys.executable, "-B", "-m", f"ot_vision.{mod}", *args, "--help"], capture_output=True, text=True,
                       cwd=ROOT, env=dict(os.environ, PYTHONPATH=str(ROOT)))
    assert r.returncode == 0, r.stderr


def test_v1_view_args_pass_relay_token_as_credential():
    o = run("ot-live-install.sh", "--dry-run").stdout
    m = re.search(r'OT_VIEW_ARGS="([^"]*)"', o)
    args = m.group(1).split()
    assert args[args.index("--relay-token-file") + 1] == "cred:relay.token" and "--relay-host" in args


def test_v1_run_view_resolves_cred_relay_token(tmp_path, monkeypatch):
    """Relay token comes from CREDENTIALS_DIRECTORY (a systemd copy, not root-owned) and the viewer gets past token loading."""
    from ot_vision import run_view
    cd = tmp_path / "creds"
    cd.mkdir()
    (cd / "view.token").write_text("ot:" + "v" * 24)
    (cd / "relay.token").write_text("r" * 32)
    monkeypatch.setenv("CREDENTIALS_DIRECTORY", str(cd))
    seen = {}

    class Stop(Exception):
        pass

    class FakeServer:
        def __init__(self, *a, **k):
            seen["guard"] = k["guard"]

        def serve_forever(self):
            raise Stop()
    monkeypatch.setattr(run_view, "ViewerServer", FakeServer)
    with pytest.raises(Stop):
        run_view.main(["--bind", "100.125.97.127", "--token-file", "cred:view.token", "--roles", "side", "--live",
                       "--relay-host", "100.99.87.10", "--relay-token-file", "cred:relay.token", "--sock-dir", str(tmp_path)])
    assert seen["guard"].relay[2] == b"r" * 32
    seen["guard"].close()


def test_v3_tmpfiles_and_numpy_check_in_both_installers(tmp_path):
    for kw in ({}, PI):
        o = run("ot-live-install.sh", "--dry-run", OT_VISION_ETCDIR_FOR_TEST=str(tmp_path), **kw).stdout
        assert "write /etc/tmpfiles.d/ot-vision.conf" in o and "d /run/ot-vision 0750 ot-vision ot-vision -" in o
        assert "DRY: systemd-tmpfiles --create /etc/tmpfiles.d/ot-vision.conf" in o
    assert "import numpy" in run("ot-live-install.sh", "--dry-run", OT_VISION_ETCDIR_FOR_TEST=str(tmp_path)).stdout
    assert "import numpy" not in run("ot-live-install.sh", "--dry-run", OT_VISION_ETCDIR_FOR_TEST=str(tmp_path), **PI).stdout


def test_v2_health_writer_stop_joins_thread(tmp_path):
    from ot_vision.health import HealthWriter
    w = HealthWriter(tmp_path, "x", lambda: {"a": 1}, interval=0.01)
    w.start()
    time.sleep(0.1)
    w.stop()
    assert not w._t.is_alive()
