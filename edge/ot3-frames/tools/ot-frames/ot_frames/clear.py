"""Edge-side clear of frames t4 has verified. Runs on the edge host: `python3 -m ot_frames.clear --root R` reads
"<role>/<date>/<name> <size> <sha256>" lines (what t4 holds) plus "#now <t4 epoch>" on stdin. Only *.jpg is ever cleared
(never index.jsonl). A file is cleared only if the edge file hashes to the same sha256, its mtime AND its filename timestamp
(by the t4 clock) are older than min_age_h. Cleared files are MOVED to <root>/_verified/ unless the disk is above delete_pct, then removed."""
from __future__ import annotations

import argparse
import calendar
import hashlib
import os
import shutil
import sys
import time


def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def name_epoch(name):
    """20261108T040005Z.jpg -> epoch, or None."""
    try:
        return calendar.timegm(time.strptime(name[:16], "%Y%m%dT%H%M%SZ"))
    except ValueError:
        return None


def clear(root, verified, min_age_h=12.0, disk_pct=None, delete_pct=80.0, now=None, t4_now=None):
    """verified: {relpath: (size, sha256)}. Returns (moved, deleted); a file that cannot be moved/removed (permissions) is skipped."""
    now = now or time.time()
    t4_now = min(t4_now, now) if t4_now else now  # the older of the two clocks (the Pi has no RTC)
    if disk_pct is None:
        u = shutil.disk_usage(root)
        disk_pct = 100.0 * u.used / u.total
    delete = disk_pct > delete_pct
    moved = deleted = 0
    for rel, (size, sha) in verified.items():
        parts = rel.split("/")
        if len(parts) != 3 or ".." in parts or rel.startswith(("/", "_verified")) or not parts[2].endswith(".jpg"):
            continue
        p = os.path.join(root, rel)
        ne = name_epoch(parts[2])
        try:
            st = os.stat(p)
            if st.st_size != size or now - st.st_mtime < min_age_h * 3600 or ne is None or t4_now - ne < min_age_h * 3600:
                continue
            if sha256_file(p) != sha:
                continue
            if delete:
                os.unlink(p)
                deleted += 1
            else:
                dst = os.path.join(root, "_verified", rel)
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                os.replace(p, dst)
                moved += 1
        except OSError as e:
            print(f"skip {rel}: {e}", file=sys.stderr)
    return moved, deleted


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", default="/var/lib/ot-frames")
    ap.add_argument("--min-age-h", type=float, default=12)
    a = ap.parse_args(argv)
    v, t4_now = {}, None
    for ln in sys.stdin:
        f = ln.split()
        try:
            if f and f[0] == "#now":
                t4_now = float(f[1])
            elif len(f) == 3:
                v[f[0]] = (int(f[1]), f[2])
        except ValueError:
            continue
    m, d = clear(a.root, v, a.min_age_h, t4_now=t4_now)
    print(f"moved {m} deleted {d}")


if __name__ == "__main__":
    main()
