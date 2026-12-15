#!/usr/bin/env python3
"""t4 side: pull archived frames from the edge hosts into ~/eta-data/ot3-frames/<role>/<date>/ (batched ssh+tar, flock),
then tell each edge which files t4 verified so it can move them to _verified/ (never removed unless disk > 80%).
Cron (hourly): 17 * * * * flock -n /tmp/ot3-frames-pull.lock python3 $HOME/dev/Even-Transcription-Assistant/tools/ot-frames/frames_pull.py >> $HOME/eta-data/ot3-frames/pull.log 2>&1
Frames never leave the tailnet."""
from __future__ import annotations

import argparse
import fcntl
import hashlib
import json
import os
import shlex
import shutil
import subprocess
import sys
import tempfile
import time

HOSTS = {"orbox3": ["side"], "pi": ["head-diag", "head-down"]}
REMOTE_ROOT = "/var/lib/ot-frames"
SSH = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15"]
BATCH = 400
TIMEOUT = 240
LEDGER = ".pulled"


def remote_list(host, role, root, runner=subprocess.run):
    """[(relpath under role, size)] of finished jpgs (> 30 s old, not .tmp, not _verified) plus every index.jsonl (today's too)."""
    cmd = SSH + [host, shlex.join(["find", f"{root}/{role}", "-path", f"{root}/{role}/_verified", "-prune", "-o", "-type", "f",
                                   "(", "(", "-name", "*.jpg", "-mmin", "+0.5", ")", "-o", "-name", "index.jsonl", ")", "-printf", "%P %s\\n"])]
    r = runner(cmd, capture_output=True, text=True, timeout=120)
    if r.returncode != 0:
        raise RuntimeError(f"{host}:{role} find rc={r.returncode}")
    out = []
    for ln in r.stdout.splitlines():
        try:
            rel, sz = ln.rsplit(" ", 1)
            ok = rel.count("/") == 1 and ".." not in rel and not rel.startswith("/")
            if ok:
                out.append((rel, int(sz)))
        except ValueError:
            pass
    return out


def merge_index(dest_file, new_file):
    """Union of the lines of two index.jsonl files (valid JSON lines only, so a half-written last line is dropped), sorted by ts.
    A shorter or restarted edge index can therefore never shrink t4's copy. Returns True if dest_file changed."""
    def lines(p):
        out = set()
        try:
            for ln in open(p):
                try:
                    json.loads(ln)
                    out.add(ln.rstrip("\n"))
                except ValueError:
                    pass
        except OSError:
            pass
        return out
    old, new = lines(dest_file), lines(new_file)
    if new <= old:
        return False
    tmp = dest_file + ".tmp"
    with open(tmp, "w") as f:
        f.write("".join(x + "\n" for x in sorted(old | new, key=lambda x: json.loads(x).get("ts", ""))))
    os.replace(tmp, dest_file)
    return True


def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def _ledger(dest):
    try:
        with open(os.path.join(dest, LEDGER)) as f:
            return {ln.rstrip("\n") for ln in f}
    except OSError:
        return set()


def _transfer(host, root, role, tmp, files, timeout=TIMEOUT):
    rcmd = shlex.join(["tar", "-C", f"{root}/{role}", "-cf", "-", "--files-from=-"])
    err = tempfile.TemporaryFile()
    ssh = subprocess.Popen(SSH + [host, rcmd], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=err, start_new_session=True)
    tar = subprocess.Popen(["tar", "-C", tmp, "--no-same-owner", "--no-same-permissions", "-xf", "-"], stdin=ssh.stdout, stderr=err,
                           start_new_session=True)
    ssh.stdout.close()
    try:
        ssh.stdin.write(("\n".join(files) + "\n").encode())
        ssh.stdin.close()
        end = time.monotonic() + timeout
        for p in (tar, ssh):
            p.wait(timeout=max(0.1, end - time.monotonic()))
    except (subprocess.TimeoutExpired, OSError):
        for p in (ssh, tar):
            p.kill()
        raise RuntimeError(f"{host}:{role} batch timeout/err")
    if ssh.returncode or tar.returncode:
        err.seek(0)
        raise RuntimeError(f"{host}:{role} rc={ssh.returncode}/{tar.returncode}: {err.read()[-200:].decode('utf-8', 'replace')}")


def pull_role(host, role, dest_root, root=REMOTE_ROOT, runner=subprocess.run, transfer=None, batch=BATCH):
    """Pull new jpgs (once each, via ledger) and every index.jsonl whose size changed. Returns (n_new, {rel: size} held on t4)."""
    transfer = transfer or _transfer
    items = remote_list(host, role, root, runner)
    dest = os.path.join(dest_root, role)
    os.makedirs(dest, exist_ok=True)
    for d in os.listdir(dest):
        if d.startswith(".tmp-"):
            shutil.rmtree(os.path.join(dest, d), ignore_errors=True)
    done = _ledger(dest)
    want = []
    for rel, sz in items:
        loc = os.path.join(dest, rel)
        have = os.path.getsize(loc) if os.path.isfile(loc) else -1
        if rel.endswith("index.jsonl"):
            want.append((rel, sz))  # a growing file: merged (never replaced) below
        elif rel not in done and have != sz:  # a frame t4 already pulled and later removed is not fetched again
            want.append((rel, sz))
    n = 0
    for i in range(0, len(want), batch):
        chunk = want[i:i + batch]
        tmp = tempfile.mkdtemp(prefix=".tmp-", dir=dest)
        try:
            transfer(host, root, role, tmp, [r for r, _ in chunk])
            good = [(r, s) for r, s in chunk if os.path.isfile(os.path.join(tmp, r))
                    and (r.endswith("index.jsonl") or os.path.getsize(os.path.join(tmp, r)) == s)]
            for r, _ in good:
                os.makedirs(os.path.dirname(os.path.join(dest, r)), exist_ok=True)
                if r.endswith("index.jsonl"):
                    merge_index(os.path.join(dest, r), os.path.join(tmp, r))
                else:
                    os.replace(os.path.join(tmp, r), os.path.join(dest, r))
            with open(os.path.join(dest, LEDGER), "a") as lf:
                lf.write("".join(r + "\n" for r, _ in good if r.endswith(".jpg")))
            n += sum(1 for r, _ in good if r.endswith(".jpg"))
            if len(good) != len(chunk):
                raise RuntimeError(f"{host}:{role} batch incomplete {len(good)}/{len(chunk)}")
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
    held = {}  # jpgs only: {role/date/name: (size, sha256 of t4's copy)}
    for rel, sz in items:
        loc = os.path.join(dest, rel)
        if rel.endswith(".jpg") and os.path.isfile(loc) and os.path.getsize(loc) == sz:
            held[f"{role}/{rel}"] = (sz, sha256_file(loc))
    return n, held


def tell_edge(host, held, root=REMOTE_ROOT, min_age_h=12, runner=subprocess.run, libdir="/usr/local/lib/ot-frames"):
    """Send the verified list; the edge moves the old ones to _verified/."""
    payload = f"#now {time.time()}\n" + "".join(f"{k} {sz} {sha}\n" for k, (sz, sha) in held.items())
    cmd = SSH + [host, shlex.join(["env", f"PYTHONPATH={libdir}", "python3", "-B", "-m", "ot_frames.clear", "--root", root, "--min-age-h", str(min_age_h)])]
    r = runner(cmd, input=payload, capture_output=True, text=True, timeout=300)
    if r.returncode != 0:
        raise RuntimeError(f"{host} clear rc={r.returncode}: {r.stderr[-200:]}")
    return r.stdout.strip()


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--dest", default=os.path.expanduser("~/eta-data/ot3-frames"))
    ap.add_argument("--host", action="append")
    ap.add_argument("--no-clear", action="store_true")
    a = ap.parse_args(argv)
    os.makedirs(a.dest, exist_ok=True)
    lock = open(os.path.join(a.dest, ".pull.lock"), "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        print("another pull is running", file=sys.stderr)
        return 0
    bad = 0
    for host, roles in HOSTS.items():
        if a.host and host not in a.host:
            continue
        held_all = {}
        for role in roles:
            try:
                n, held = pull_role(host, role, a.dest)
                held_all.update(held)
                print(f"{time.strftime('%FT%T')} {host}/{role}: {n} new frames, {len(held)} held")
            except (RuntimeError, OSError, subprocess.SubprocessError) as e:
                bad += 1
                print(f"{time.strftime('%FT%T')} {host}/{role}: FAILED {e}", file=sys.stderr)
        if held_all and not a.no_clear:
            try:
                print(f"{time.strftime('%FT%T')} {host}: clear: {tell_edge(host, held_all)}")
            except (RuntimeError, OSError, subprocess.SubprocessError) as e:
                bad += 1
                print(f"{time.strftime('%FT%T')} {host}: clear FAILED {e}", file=sys.stderr)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    raise SystemExit(main())
