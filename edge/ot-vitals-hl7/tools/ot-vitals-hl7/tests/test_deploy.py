import os, shutil, stat, subprocess
import pytest
LIST = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "listener")

FAKE_SSH = r'''#!/bin/bash
# fake ssh: drop options, log the command, run it locally (sudo/systemctl/... are fakes on PATH)
while [ "$1" = -n ] || [ "$1" = -o ]; do if [ "$1" = -o ]; then shift 2; else shift; fi; done
host=$1; shift
echo "ssh $host :: $1" >> "$FAKE_LOG"
if [ -n "${CUT_UPLOAD:-}" ] && [[ "$1" == *"cat >"* ]]; then head -c 40 | bash -c "$1"; exit 0; fi
exec bash -c "$1"
'''
FAKES = {
    "sudo": '#!/bin/bash\nif [ "$1" = -n ]; then shift; fi\nexec "$@"\n',
    "systemctl": '#!/bin/bash\necho "systemctl $*" >> "$FAKE_LOG"\ncase "$*" in *is-active*|*is-enabled*) exit 0;; esac\n',
    "networkctl": '#!/bin/bash\necho "networkctl $*" >> "$FAKE_LOG"\n',
    "ip": '#!/bin/bash\necho "eth0 UP 192.168.50.1/24"\n',
    # nmcli: state in $NM_STATE (profile present?) and $NM_VALUES (one value per line as `nmcli -g` prints them)
    "nmcli": '''#!/bin/bash
echo "nmcli $*" >> "$FAKE_LOG"
case "$*" in
  "-t -f NAME con show") [ -f "$NM_STATE/present" ] && echo ot3-monitor; echo Wired1; exit 0;;
  "-t -f NAME con show --active") [ -f "$NM_STATE/active" ] && echo ot3-monitor; exit 0;;
  -g*) cat "$NM_STATE/values"; exit 0;;
esac
exit 0
''',
}
GOOD_VALUES = "manual\n192.168.50.1/24\nyes\ndisabled\nyes\nenp2s0\n\n\n"

@pytest.fixture
def env(tmp_path):
    bindir = tmp_path / "bin"; bindir.mkdir()
    (bindir / "ssh").write_text(FAKE_SSH)
    for n, body in FAKES.items(): (bindir / n).write_text(body)
    for f in bindir.iterdir(): f.chmod(0o755)
    root = tmp_path / "root"; root.mkdir(); nm = tmp_path / "nm"; nm.mkdir(); log = tmp_path / "log"; log.write_text("")
    lis = tmp_path / "listener"; shutil.copytree(LIST, lis)
    e = dict(os.environ, PATH=f"{bindir}:{os.environ['PATH']}", DEPLOY_ROOT=str(root), DEPLOY_SSH=str(bindir / "ssh"), FAKE_LOG=str(log), NM_STATE=str(nm))
    class E: pass
    o = E(); o.env, o.root, o.nm, o.log, o.lis = e, root, nm, log, lis
    def run(host, *args, **kw):
        env2 = dict(e, **kw)
        return subprocess.run(["bash", str(lis / "deploy.sh"), host, *args], capture_output=True, text=True, env=env2, timeout=60)
    o.run = run
    o.calls = lambda: log.read_text()
    return o

def test_f8_first_deploy_installs_via_temp_and_restarts(env):
    r = env.run("pi"); out = r.stdout
    assert r.returncode == 0, r.stderr + out
    for f in ("opt/ot-vitals-hl7/hl7_listen.py", "etc/systemd/system/ot-vitals-hl7.service", "etc/systemd/network/05-ot3-monitor.network"):
        assert (env.root / f).exists()
    assert (env.root / "opt/ot-vitals-hl7/hl7_listen.py").read_bytes() == (env.lis / "hl7_listen.py").read_bytes()
    assert not list(env.root.rglob("*.new.*"))                                    # temp names are gone
    c = env.calls(); assert "daemon-reload" in c and "restart ot-vitals-hl7" in c and "networkctl reload" in c and "service enabled and restarted" in out

def test_f7_second_deploy_is_a_true_no_op(env):
    env.run("pi"); open(env.log, "w").write("")
    r = env.run("pi"); c = env.calls()
    assert r.returncode == 0 and "no change" in r.stdout and "not restarted" in r.stdout
    assert "restart" not in c and "daemon-reload" not in c and "networkctl" not in c and "install" not in r.stdout.replace("unchanged", "")

def test_f7_only_the_listener_changed_restarts_but_does_not_touch_network(env):
    env.run("pi"); open(env.log, "w").write("")
    (env.lis / "hl7_listen.py").write_text((env.lis / "hl7_listen.py").read_text() + "\n# change\n")
    r = env.run("pi"); c = env.calls()
    assert "restart ot-vitals-hl7" in c and "networkctl" not in c and "daemon-reload" not in c and "changed:" in r.stdout and "hl7_listen.py" in r.stdout

def test_f7_network_file_change_reloads_networkd_without_restarting_the_service(env):
    env.run("pi"); open(env.log, "w").write("")
    (env.lis / "05-ot3-monitor.network").write_text((env.lis / "05-ot3-monitor.network").read_text() + "# x\n")
    r = env.run("pi"); c = env.calls(); assert "networkctl reload" in c and "restart" not in c

def test_f8_a_cut_upload_never_replaces_the_installed_file_or_restarts(env):
    env.run("pi"); installed = (env.root / "opt/ot-vitals-hl7/hl7_listen.py").read_bytes(); open(env.log, "w").write("")
    (env.lis / "hl7_listen.py").write_text((env.lis / "hl7_listen.py").read_text() + "\n# v2 " + "x" * 500 + "\n")
    r = env.run("pi", CUT_UPLOAD="1")
    assert r.returncode != 0 and "sha256 mismatch" in r.stderr and (env.root / "opt/ot-vitals-hl7/hl7_listen.py").read_bytes() == installed
    assert "restart" not in env.calls() and not list(env.root.rglob("*.new.*"))      # temp file cleaned up

def test_check_makes_no_changes(env):
    r = env.run("pi", "--check")
    assert r.returncode == 0 and "would install" in r.stdout and not any(env.root.rglob("*")) and "restart" not in env.calls()
    env.run("pi"); r = env.run("pi", "--check"); assert "no change" in r.stdout

def test_f7_orbox3_correct_active_connection_is_never_touched(env):
    (env.nm / "present").write_text(""); (env.nm / "active").write_text(""); (env.nm / "values").write_text(GOOD_VALUES)
    env.run("orbox3"); open(env.log, "w").write("")
    r = env.run("orbox3"); c = env.calls()
    assert r.returncode == 0 and "ot3-monitor: no change" in r.stdout and "no change" in r.stdout.splitlines()[-3:].__str__()
    assert "con up" not in c and "con modify" not in c and "restart" not in c

def test_f7_orbox3_differing_active_profile_is_modified_but_not_reapplied(env):
    (env.nm / "present").write_text(""); (env.nm / "active").write_text(""); (env.nm / "values").write_text(GOOD_VALUES.replace("yes\ndisabled", "no\ndisabled", 1))
    env.run("orbox3"); open(env.log, "w").write("")
    r = env.run("orbox3"); c = env.calls()
    assert "con modify" in c and "con up" not in c and "NOT re-applied" in r.stdout

def test_f7_orbox3_missing_profile_is_added_without_con_up(env):
    r = env.run("orbox3"); c = env.calls()
    assert "con add" in c and "con up" not in c and "added" in r.stdout
    r = env.run("orbox3", "--check"); assert r.returncode == 0

def test_scripts_parse():
    for f in ("deploy.sh", "orbox3-nmcli.sh"): assert subprocess.run(["bash", "-n", os.path.join(LIST, f)]).returncode == 0
