#!/usr/bin/env python3
"""t4 side: pull closed ot-labcap segments over tailscale into ~/eta-data/ot3-labcap/<role>/, local disk cap only (no age deletion).

A segment is closed when its .json sidecar exists and is >= 60 s old (flac is renamed into place before the sidecar is
written). Source files are never removed. Audio stays on the boxes and t4.
Hourly cron line (orchestrator installs, as the user that owns ~/eta-data):
  7 * * * * /usr/bin/python3 $HOME/dev/Even-Transcription-Assistant/tools/ot-labcap/labcap_pull.py >> $HOME/eta-data/ot3-labcap/pull.log 2>&1
"""
from __future__ import annotations

import argparse
import glob
import os
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from ot_labcap import retention  # noqa: E402

# host (tailscale name) -> roles it records
HOSTS = {"orbox3": ["o3-mic2", "o3-cam"], "pi": ["pi-diag", "pi-down", "pi-cond"]}
REMOTE_ROOT = "/var/lib/ot-labcap"
SSH = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15"]


def remote_closed(host, role, root, min_age_s, runner=subprocess.run):
    """Relative paths (<date>/<stem>.flac and .json) of closed segments for one role."""
    # the remote side runs this through a shell: quote it (unquoted *.json and %P\\n broke listing on real hosts)
    cmd = SSH + [host, shlex.join(["find", f"{root}/{role}", "-name", "*.json", "-mmin", f"+{max(1, min_age_s // 60)}", "-printf", "%P\\n"])]
    r = runner(cmd, capture_output=True, text=True, timeout=60)
    if r.returncode != 0:
        raise RuntimeError(f"{host}:{role} find rc={r.returncode}")
    out = []
    for line in r.stdout.splitlines():
        line = line.strip()
        if line.endswith(".json") and not line.startswith("/") and ".." not in line:
            out += [line[:-5] + ".flac", line]
    return out


LEDGER = ".pulled"  # one pulled segment stem per line; segments t4 retention deleted are never pulled again


def _ledger(dest):
    try:
        with open(os.path.join(dest, LEDGER)) as f:
            return {ln.strip() for ln in f if ln.strip()}
    except OSError:
        return set()


class PullTimeout(RuntimeError):
    """A batch exceeded its hard timeout; its processes were killed."""


BATCH = 60        # closed segments per tar batch
BATCH_TIMEOUT = 180  # hard seconds per batch (rsync hung mid-file for 20+ min on real hosts)


def _kill(p):
    try:
        os.killpg(p.pid, signal.SIGKILL)
    except (OSError, ProcessLookupError):
        pass
    try:
        p.wait(timeout=5)
    except (OSError, subprocess.SubprocessError):
        pass


def _transfer(host, root, role, tmp, files, timeout=BATCH_TIMEOUT):
    """ssh host 'tar -cf - --files-from=-' | tar -xf - into `tmp`, one hard deadline for the pair. Raises PullTimeout / RuntimeError."""
    deadline = time.monotonic() + timeout
    err = tempfile.TemporaryFile()
    rcmd = shlex.join(["tar", "-C", f"{root}/{role}", "-cf", "-", "--files-from=-"])
    ssh = subprocess.Popen(SSH + [host, rcmd], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=err, start_new_session=True)
    tar = None
    try:
        tar = subprocess.Popen(["tar", "-C", tmp, "--no-same-owner", "--no-same-permissions", "-xf", "-"], stdin=ssh.stdout,
                               stderr=err, start_new_session=True)
        ssh.stdout.close()
        ssh.stdin.write(("\n".join(files) + "\n").encode())
        ssh.stdin.close()
        for p in (tar, ssh):
            p.wait(timeout=max(0.1, deadline - time.monotonic()))
    except subprocess.TimeoutExpired:
        _kill(ssh)
        if tar is not None:
            _kill(tar)
        raise PullTimeout(f"{host}:{role} batch of {len(files) // 2} segments exceeded {timeout} s, killed") from None
    except BaseException:
        _kill(ssh)
        if tar is not None:
            _kill(tar)
        raise
    if ssh.returncode != 0 or tar.returncode != 0:
        err.seek(0)
        raise RuntimeError(f"{host}:{role} tar ssh rc={ssh.returncode} tar rc={tar.returncode}: {err.read()[-200:].decode('utf-8', 'replace').strip()}")


def pull_role(host, role, dest_root, root=REMOTE_ROOT, min_age_s=60, runner=subprocess.run, transfer=None, batch=BATCH,
              timeout=BATCH_TIMEOUT, cap_bytes=None):
    """Pull closed, not-yet-ledgered segments in batches of <= `batch` over ssh+tar. Each batch lands in a temp dir inside the
    role dir, is checked, moved into place, and only then its stems join the ledger. A timeout kills the batch and raises
    PullTimeout (the caller goes on with the next role). Returns the number of segments stored."""
    transfer = transfer or _transfer
    files = remote_closed(host, role, root, min_age_s, runner)
    dest = os.path.join(dest_root, role)
    os.makedirs(dest, exist_ok=True)
    for d in glob.glob(os.path.join(dest, ".tmp-*")):  # leftovers of a killed run
        shutil.rmtree(d, ignore_errors=True)
    done = _ledger(dest)
    stems = sorted({f[:-5] for f in files if f.endswith(".json")})
    stems = [x for x in stems if os.path.basename(x) not in done]
    stored = 0
    for i in range(0, len(stems), batch):
        chunk = stems[i:i + batch]
        want = [f for x in chunk for f in (x + ".flac", x + ".json")]
        tmp = tempfile.mkdtemp(prefix=".tmp-", dir=dest)
        try:
            transfer(host, root, role, tmp, want, timeout)
            ok = [x for x in chunk if os.path.isfile(os.path.join(tmp, x + ".flac")) and os.path.isfile(os.path.join(tmp, x + ".json"))]
            if len(ok) != len(chunk):
                raise RuntimeError(f"{host}:{role} batch incomplete: {len(chunk) - len(ok)} of {len(chunk)} segments missing")
            for x in ok:  # flac first, sidecar last: the sidecar marks a closed segment locally too
                os.makedirs(os.path.join(dest, os.path.dirname(x)), exist_ok=True)
                os.replace(os.path.join(tmp, x + ".flac"), os.path.join(dest, x + ".flac"))
                os.replace(os.path.join(tmp, x + ".json"), os.path.join(dest, x + ".json"))
            with open(os.path.join(dest, LEDGER), "a") as lf:
                lf.write("".join(os.path.basename(x) + "\n" for x in ok))
            stored += len(ok)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
        if cap_bytes is not None:
            retention.enforce(dest, cap_bytes, None)
    return stored


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--dest", default=os.path.expanduser("~/eta-data/ot3-labcap"))
    ap.add_argument("--cap-gb", type=float, default=15, help="per-role cap on t4; oldest segments go first when exceeded")
    ap.add_argument("--host", action="append", help="limit to these hosts (default: all)")
    a = ap.parse_args(argv)
    bad = 0
    for host, roles in HOSTS.items():
        if a.host and host not in a.host:
            continue
        for role in roles:
            try:
                n = pull_role(host, role, a.dest, cap_bytes=int(a.cap_gb * 1e9))
                retention.enforce(os.path.join(a.dest, role), int(a.cap_gb * 1e9), None)  # before the next role pulls
                print(f"{time.strftime('%FT%T')} {host}/{role}: {n} closed segments listed")
            except (RuntimeError, OSError, subprocess.SubprocessError) as e:
                bad += 1
                print(f"{time.strftime('%FT%T')} {host}/{role}: FAILED {e}", file=sys.stderr)
    for role in {r for rs in HOSTS.values() for r in rs}:
        d = os.path.join(a.dest, role)
        if os.path.isdir(d):
            retention.enforce(d, int(a.cap_gb * 1e9), None)
    return 1 if bad else 0


if __name__ == "__main__":
    raise SystemExit(main())
