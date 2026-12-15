import urllib.error

from ot_guard import notify

A = {"host": "orbox3", "role": "side", "kind": "moved", "ts": 1_700_000_000.0,
     "numbers": {"shift_px": 20.13, "matched": 0.77, "rot_deg": 0.0, "scale": 1.0, "inliers": 573}}


class Resp:
    def __init__(self, status=200):
        self.status = status

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def test_body_only_allowlisted_fields():
    bad = {**A, "name": "Jane Doe", "patient": "UHID 12345", "numbers": {**A["numbers"], "uhid": 9, "name": 1}}
    t, b, p, tag = notify.format_alert(bad)
    assert "Jane" not in b + t and "UHID" not in b and "uhid" not in b and "name=" not in b
    assert b == "host=orbox3 role=side state=moved matched=0.77 shift_px=20.13 rot_deg=0.00 scale=1.00 inliers=573 " \
                "at 2023-11-15 03:43:20 IST"
    assert t == "OT3 side: moved/fallen" and p == "high" and t.isascii()


def test_hostile_host_and_role_are_masked():
    _, b, _, _ = notify.format_alert({**A, "host": "Dr Smith ward 3", "role": "a b"})
    assert "Smith" not in b and "host=? role=?" in b


def test_priorities():
    for kind, prio in (("moved", "high"), ("disconnected", "high"), ("drift", "default"), ("recovered", "default")):
        assert notify.format_alert({**A, "kind": kind})[2] == prio
    assert all(t.isascii() for t, _, _ in notify.KINDS.values())


def test_send_headers_and_retry():
    seen = []

    def opener(req, timeout):
        seen.append(req)
        if len(seen) < 3:
            raise urllib.error.URLError("x")
        return Resp()
    sleeps = []
    n = notify.Notifier("https://ntfy.invalid/t", opener=opener, sleep=sleeps.append)
    assert n.send(A) and len(seen) == 3 and len(sleeps) == 2
    r = seen[-1]
    assert r.get_method() == "POST" and r.get_header("Title") == "OT3 side: moved/fallen"
    assert r.get_header("Priority") == "high" and r.get_header("Tags")


def test_failure_stays_queued_then_retried():
    ok = {"v": False}

    def opener(req, timeout):
        if not ok["v"]:
            raise urllib.error.URLError("down")
        return Resp()
    n = notify.Notifier("https://ntfy.invalid/t", opener=opener, sleep=lambda s: None)
    q = notify.flush([A, {**A, "kind": "lost"}], n)
    assert len(q) == 2
    ok["v"] = True
    assert notify.flush(q, n) == []


def test_http_error_status_is_failure():
    n = notify.Notifier("https://ntfy.invalid/t", opener=lambda r, timeout: Resp(500), sleep=lambda s: None)
    assert not n.send(A)


def test_load_url(tmp_path):
    p = tmp_path / "n.env"
    p.write_text("NTFY_URL=https://ntfy.sh/abc\n")
    assert notify.load_url(str(p)) == "https://ntfy.sh/abc"
    assert notify.load_url(str(tmp_path / "none")) is None
