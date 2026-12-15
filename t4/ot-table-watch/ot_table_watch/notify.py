"""ntfy alert via the same env file ot-guard uses on t4 (NTFY_URL). The URL is never logged or printed."""
import os
import urllib.request

ENV = os.path.expanduser(os.environ.get("OTW_NOTIFY_ENV", "~/.secrets/ot-guard-ntfy.env"))


def load_url(path=ENV):
    try:
        for line in open(path):
            line = line.strip()
            if line.startswith("NTFY_URL="):
                return line.split("=", 1)[1].strip().strip("'\"") or None
    except OSError:
        pass
    return None


def send(text, url=None, opener=None):
    url = url or load_url()
    if not url:
        return False
    try:
        req = urllib.request.Request(url, data=text.encode(), method="POST", headers={"Title": "OT3 table", "Priority": "default", "Tags": "hospital"})
        with (opener or urllib.request.urlopen)(req, timeout=10) as r:
            return 200 <= getattr(r, "status", 200) < 300
    except Exception:  # noqa: BLE001  the topic is in the URL: no exception text
        return False
