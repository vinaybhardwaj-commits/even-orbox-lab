import json
import os
import re
from datetime import datetime, timedelta, timezone

IST = timezone(timedelta(hours=5, minutes=30))
DATA = os.path.expanduser(os.environ.get("OTW_DATA", "~/eta-data/ot3-table-watch"))
FRAMES = os.path.expanduser(os.environ.get("OTW_FRAMES", "~/eta-data/ot3-frames"))
CAMS = ("head-diag", "side", "head-down")
_NAME = re.compile(r"^(\d{8}T\d{6})Z\.jpg$")


def frame_ts(name):
    """'20261109T013000Z.jpg' -> aware UTC datetime, or None."""
    m = _NAME.match(os.path.basename(name))
    if not m:
        return None
    return datetime.strptime(m.group(1), "%Y%m%dT%H%M%S").replace(tzinfo=timezone.utc)


def ist_iso(dt):
    return dt.astimezone(IST).isoformat(timespec="seconds")


def append_jsonl(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "a") as f:
        f.write(json.dumps(obj, separators=(",", ":")) + "\n")
