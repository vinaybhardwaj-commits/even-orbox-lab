#!/usr/bin/env python3
"""vitals_pull.py : run on t4 (hourly cron, see README). Copies every raw HL7 log from orbox3 and pi whose t4 copy is missing or not yet verified (any age) to
~/eta-data/ot3-vitals/raw/<host>/<day>/raw-<HH>.log, verifies size+sha256 against the source for CLOSED hours (the IST hour has passed), then gzips the
verified copy to raw-<HH>.log.gz (the manifest keeps the sha256 of the UNcompressed bytes; vitals_parse.py reads both). Writes raw/manifest.json.

  vitals_pull.py [--hosts orbox3,pi] [--days N]          pull (default: everything not yet verified; --days N limits to the last N days)
  vitals_pull.py --trim [--yes]                          delete OLD raw files on the HOSTS (pi > 3 d, orbox3 > 14 d) ONLY if the t4 copy's uncompressed sha256 matches
                                                         the source's, never from today's or yesterday's directory (real date), and only if size+mtime are unchanged
                                                         between the sha and the rm. Default is dry-run; every deletion is logged to raw/trim.log. t4 copies are never deleted.
Remote files are root-only (DynamicUser), so every remote command is `sudo -n`. The wifi link stalls: rsync runs with --partial and is retried."""
import argparse, gzip, json, os, shutil, subprocess, sys, time, zlib
from datetime import datetime, timedelta
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import vitals_core as vc

HOME = os.path.expanduser("~")
RAW_ROOT = os.path.join(HOME, "eta-data/ot3-vitals/raw")
REMOTE_ROOT = "/var/lib/private/ot-vitals-hl7"
HOSTS = ("orbox3", "pi")
RETENTION_DAYS = {"pi": 3, "orbox3": 14}
SSH_OPTS = ["-o", "ConnectTimeout=15", "-o", "ServerAliveInterval=10", "-o", "ServerAliveCountMax=3", "-o", "BatchMode=yes"]
RETRIES, BACKOFF_S = 3, 5


def run_cmd(argv, timeout=600):
    """Default runner; tests inject a fake with the same signature -> (rc, stdout, stderr)."""
    p = subprocess.run(argv, capture_output=True, text=True, timeout=timeout)
    return p.returncode, p.stdout, p.stderr


class Remote:
    def __init__(self, host, runner=run_cmd, root=REMOTE_ROOT, sleep=time.sleep):
        self.host, self.run, self.root, self.sleep = host, runner, root, sleep

    def ssh(self, cmd):
        return self.run(["ssh", "-n", *SSH_OPTS, self.host, cmd])

    def retry(self, fn, what):
        last = None
        for k in range(RETRIES):
            last = fn()
            if last[0] == 0: return last
            self.sleep(BACKOFF_S * (k + 1))
        raise RuntimeError(f"{self.host}: {what} failed after {RETRIES} tries: rc={last[0]} {last[2].strip()[:200]}")

    def list(self):
        """-> {relpath: size}; self.mtimes[relpath] = mtime seconds."""
        rc, out, err = self.retry(lambda: self.ssh(f"sudo -n find {self.root} -type f -name 'raw-*.log' -printf '%P\\t%s\\t%Ts\\n'"), "list")
        d, self.mtimes = {}, {}
        for line in out.splitlines():
            p = line.split("\t")
            if len(p) == 3 and p[0].count("/") == 1: d[p[0]] = int(p[1]); self.mtimes[p[0]] = int(p[2])
        return d

    def sha_stat(self, rel):
        """-> (sha256, size, mtime) with size+mtime read before AND after the hash; raises if they differ (file is being written)."""
        f = f"{self.root}/{rel}"
        cmd = f"sudo -n sh -c 'stat -c \"%s %Y\" {f}; sha256sum {f}; stat -c \"%s %Y\" {f}'"
        rc, out, err = self.retry(lambda: self.ssh(cmd), "sha256")
        lines = out.strip().splitlines()
        if len(lines) != 3 or lines[0] != lines[2]: raise RuntimeError(f"{self.host}: {rel} changed while hashing")
        size, mtime = lines[0].split()
        return lines[1].split()[0], int(size), int(mtime)

    def sha(self, rel): return self.sha_stat(rel)[0]

    def fetch(self, rel, dest_dir):
        """rsync to <name>.part and move it into place only after rsync reports success, so a failed transfer never leaves a half file under the real name.
        -> the final path."""
        os.makedirs(dest_dir, exist_ok=True)
        final = os.path.join(dest_dir, os.path.basename(rel)); tmp = final + ".part"
        argv = ["rsync", "-t", "--partial", "--rsync-path=sudo -n rsync", "-e", "ssh " + " ".join(SSH_OPTS), f"{self.host}:{self.root}/{rel}", tmp]
        self.retry(lambda: self.run(argv), "rsync " + rel)
        os.replace(tmp, final)
        return final

    def delete_if_unchanged(self, rel, size, mtime):
        """rm only if size+mtime still match what the sha was taken at. -> True if deleted."""
        f = f"{self.root}/{rel}"
        cmd = f"sudo -n sh -c 'if [ \"$(stat -c \"%s %Y\" {f})\" = \"{size} {mtime}\" ]; then rm -- {f} && echo deleted; else echo changed; fi'"
        rc, out, err = self.retry(lambda: self.ssh(cmd), "rm " + rel)
        return out.strip() == "deleted"


def now_ist(): return datetime.now(vc.IST)


def is_closed(rel, now):
    day, fn = rel.split("/"); hh = int(fn[4:6])
    end = datetime.strptime(day, "%Y-%m-%d").replace(hour=hh, tzinfo=vc.IST) + timedelta(hours=1)
    return now >= end


def load_manifest(path):
    return json.load(open(path)) if os.path.exists(path) else {}


def save_manifest(path, m):
    tmp = path + ".tmp"; json.dump(m, open(tmp, "w"), indent=1, sort_keys=True); os.replace(tmp, path)


def local_copy(raw_root, h, rel):
    for suf in ("", ".gz"):
        p = os.path.join(raw_root, h, rel + suf)
        if os.path.exists(p): return p
    return None


def is_gz(path):
    with open(path, "rb") as f: return f.read(2) == b"\x1f\x8b"


def sha256_any(path):
    """sha256 of the UNcompressed bytes of a .log or .log.gz."""
    import hashlib
    hh = hashlib.sha256(); op = gzip.open if is_gz(path) else open
    with op(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""): hh.update(b)
    return hh.hexdigest()


def uncompressed_size(path):
    if not is_gz(path): return os.path.getsize(path)
    n = 0
    with gzip.open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""): n += len(b)
    return n


def gzip_verified(lp, sha):
    """Compress lp -> lp.gz atomically, re-hash the compressed file, drop the plain copy only if it matches. -> gz path."""
    gz = lp + ".gz"; tmp = gz + ".tmp"
    with open(lp, "rb") as f, gzip.open(tmp, "wb", compresslevel=6) as g: shutil.copyfileobj(f, g)
    if sha256_any(tmp) != sha: os.remove(tmp); raise RuntimeError(f"gzip verify failed for {lp}")
    os.replace(tmp, gz); os.remove(lp)
    return gz


def pull(hosts, raw_root=RAW_ROOT, days=None, runner=run_cmd, now=None, sleep=time.sleep, log=print):
    now = now or now_ist(); keep = None if days is None else {(now - timedelta(days=i)).strftime("%Y-%m-%d") for i in range(days)}
    mp = os.path.join(raw_root, "manifest.json"); man = load_manifest(mp); summary = {}
    for h in hosts:
        r = Remote(h, runner, sleep=sleep); summary[h] = {"pulled": 0, "verified": 0, "open": 0, "mismatch": 0, "skipped": 0, "gzipped": 0, "error": None}
        try: files = r.list()
        except RuntimeError as e:
            summary[h]["error"] = str(e); log(f"[{h}] {e}"); continue
        for rel in sorted(files):
            day = rel.split("/")[0]
            if keep is not None and day not in keep: continue
            lp = os.path.join(raw_root, h, rel); key = f"{h}/{rel}"; ent = man.get(key, {})
            closed = is_closed(rel, now); have = local_copy(raw_root, h, rel)
            if ent.get("verified") and closed and have and ent.get("remote_size") == files[rel]:
                summary[h]["skipped"] += 1
                if have == lp:                                      # verified earlier but never compressed (e.g. gzip failed): do it now
                    try: gzip_verified(lp, ent["sha256"]); ent["local"] = rel + ".gz"; summary[h]["gzipped"] += 1
                    except (RuntimeError, OSError) as e: log(f"[{h}] {e}")
                continue
            if have == lp and not closed and ent.get("remote_size") == files[rel] and os.path.getsize(lp) == files[rel]:
                summary[h]["open"] += 1; continue                    # open hour, unchanged since last pull
            if ent.get("verified"):                                  # the local copy is about to be replaced: it is not verified until the new one is
                ent["verified"] = False; man[key] = ent; save_manifest(mp, man)
            try:
                r.fetch(rel, os.path.dirname(lp)); summary[h]["pulled"] += 1
                size = os.path.getsize(lp); sha = vc.sha256_file(lp)
                ent = {"host": h, "file": rel, "local": rel, "size": size, "sha256": sha, "remote_size": files[rel], "closed": closed, "verified": False,
                       "pulled_at": now.strftime("%Y-%m-%d %H:%M:%S")}
                if closed:
                    rsha = r.sha(rel)
                    # a file may have grown between list and copy only while still open; for a closed hour size and sha must both agree
                    ent["remote_sha256"] = rsha; ent["verified"] = (rsha == sha and size == files[rel])
                    summary[h]["verified" if ent["verified"] else "mismatch"] += 1
                    if not ent["verified"]: log(f"[{h}] MISMATCH {rel}: local {size} {sha[:12]} remote {files[rel]} {rsha[:12]}")
                    else:
                        try: gzip_verified(lp, sha); ent["local"] = rel + ".gz"; summary[h]["gzipped"] += 1
                        except (RuntimeError, OSError) as e: log(f"[{h}] {e}")
                else: summary[h]["open"] += 1
                man[key] = ent
            except RuntimeError as e:
                summary[h]["error"] = str(e); log(f"[{h}] {e}"); break
        save_manifest(mp, man)
    save_manifest(mp, man)
    return summary


def trim(hosts, raw_root=RAW_ROOT, yes=False, runner=run_cmd, now=None, sleep=time.sleep, log=print):
    """Delete remote raw files older than RETENTION_DAYS[host] iff the t4 copy exists and its UNcompressed sha256 equals the source's, the directory is not
    today's or yesterday's by the real date, and size+mtime on the host are unchanged from the sha to the rm."""
    now = now or now_ist(); out = []
    recent = {now.strftime("%Y-%m-%d"), (now - timedelta(days=1)).strftime("%Y-%m-%d")}
    for h in hosts:
        r = Remote(h, runner, sleep=sleep); cutoff = (now - timedelta(days=RETENTION_DAYS[h])).strftime("%Y-%m-%d")
        try: files = r.list()
        except RuntimeError as e: log(f"[{h}] {e}"); continue
        for rel in sorted(files):
            day = rel.split("/")[0]
            if day >= cutoff or day in recent: continue
            lp = local_copy(raw_root, h, rel)
            if lp is None: log(f"[{h}] keep {rel}: no t4 copy"); out.append((h, rel, "keep-no-copy")); continue
            try: rsha, rsize, rmtime = r.sha_stat(rel)
            except RuntimeError as e: log(f"[{h}] keep {rel}: {e}"); out.append((h, rel, "keep-error")); continue
            try: lsha = sha256_any(lp); usize = uncompressed_size(lp)
            except (OSError, EOFError, zlib.error) as e:                # half-written or corrupt local copy: keep the source, go on with the next file
                log(f"[{h}] keep {rel}: unreadable t4 copy ({type(e).__name__})"); out.append((h, rel, "keep-unreadable")); continue
            if rsha != lsha or usize != rsize:
                log(f"[{h}] keep {rel}: t4 copy differs from source"); out.append((h, rel, "keep-mismatch")); continue
            if not yes: log(f"[{h}] DRY-RUN would delete {rel} (older than {RETENTION_DAYS[h]} d, sha256 {lsha[:12]} matches)"); out.append((h, rel, "would-delete")); continue
            if not r.delete_if_unchanged(rel, rsize, rmtime):
                log(f"[{h}] keep {rel}: size/mtime changed between sha and rm"); out.append((h, rel, "keep-changed")); continue
            line = f"{now.strftime('%Y-%m-%d %H:%M:%S')} deleted {h}:{REMOTE_ROOT}/{rel} size {rsize} sha256 {lsha}"
            with open(os.path.join(raw_root, "trim.log"), "a") as f: f.write(line + "\n")
            log(f"[{h}] {line}"); out.append((h, rel, "deleted"))
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--hosts", default=",".join(HOSTS)); ap.add_argument("--days", type=int, default=None); ap.add_argument("--raw-root", default=RAW_ROOT)
    ap.add_argument("--trim", action="store_true"); ap.add_argument("--yes", action="store_true", help="with --trim: actually delete (default is dry-run)")
    a = ap.parse_args(); hosts = tuple(a.hosts.split(","))
    os.makedirs(a.raw_root, exist_ok=True)
    if a.trim: trim(hosts, a.raw_root, a.yes)
    else:
        s = pull(hosts, a.raw_root, a.days); print(json.dumps(s))
        sys.exit(1 if any(v["error"] or v["mismatch"] for v in s.values()) else 0)


if __name__ == "__main__":
    main()
