import gzip, hashlib, json, os, re
from datetime import datetime
import vitals_pull as vpull, vitals_core as vc, vitals_parse as vp

NOW = datetime(2026, 11, 10, 15, 10, tzinfo=vc.IST)
SHA = lambda b: hashlib.sha256(b).hexdigest()

class FakeHosts:
    """Stands in for ssh + rsync: remote trees live in tmp dirs; records every argv. Hooks: fail_rsync, corrupt, grow_before_rm, touch_during_hash."""
    def __init__(self, base, trees):
        self.base, self.calls, self.fail_rsync, self.corrupt, self.grow_before_rm, self.touch_during_hash, self.die_mid_rsync = base, [], 0, set(), set(), set(), False
        self.root = {h: os.path.join(base, "remote", h) for h in trees}
        for h, files in trees.items():
            for rel, data in files.items():
                p = os.path.join(self.root[h], rel); os.makedirs(os.path.dirname(p), exist_ok=True); open(p, "wb").write(data); os.utime(p, (1_700_000_000, 1_700_000_000))
    def st(self, host, rel):
        s = os.stat(os.path.join(self.root[host], rel)); return f"{s.st_size} {int(s.st_mtime)}"
    def __call__(self, argv, timeout=600):
        self.calls.append(argv)
        if argv[0] == "ssh":
            host, cmd = argv[-2], argv[-1]; root = self.root[host]
            assert cmd.startswith("sudo -n ")
            if " find " in cmd:
                out = "".join(f"{os.path.relpath(os.path.join(d, f), root)}\t{os.path.getsize(os.path.join(d, f))}\t{int(os.stat(os.path.join(d, f)).st_mtime)}\n" for d, _, fs in os.walk(root) for f in fs if f.startswith("raw-"))
                return 0, out, ""
            rel = re.search(r"(\d{4}-\d\d-\d\d/raw-\d\d\.log)", cmd).group(1)
            if "sha256sum" in cmd:
                a = self.st(host, rel); sha = SHA(open(os.path.join(root, rel), "rb").read())
                if (host, rel) in self.touch_during_hash: open(os.path.join(root, rel), "ab").write(b"x")
                return 0, f"{a}\n{sha}  {rel}\n{self.st(host, rel)}\n", ""
            if "rm --" in cmd:
                want = re.search(r'= "(\d+ \d+)"', cmd).group(1)
                if (host, rel) in self.grow_before_rm: open(os.path.join(root, rel), "ab").write(b"late")
                if self.st(host, rel) != want: return 0, "changed\n", ""
                os.remove(os.path.join(root, rel)); return 0, "deleted\n", ""
        if argv[0] == "rsync":
            if self.fail_rsync > 0: self.fail_rsync -= 1; return 30, "", "timeout in data send/receive"
            host, rel = argv[-2].split(":", 1)[0], argv[-2].split(vpull.REMOTE_ROOT + "/")[1]
            dest = argv[-1]; data = open(os.path.join(self.root[host], rel), "rb").read()
            if (host, rel) in self.corrupt: data = data[:-3] + b"XXX"
            if dest.endswith("/"): os.makedirs(dest, exist_ok=True); dest = os.path.join(dest, os.path.basename(rel))
            if self.die_mid_rsync: open(dest, "wb").write(data[:len(data) // 2]); return 30, "", "connection unexpectedly closed"
            open(dest, "wb").write(data); return 0, "", ""
        raise AssertionError(argv)

def setup(tmp_path, **kw):
    trees = {"orbox3": {"2026-11-10/raw-13.log": b"closed hour\n", "2026-11-10/raw-15.log": b"open hour\n", "2026-10-01/raw-09.log": b"old orbox\n", "2026-11-05/raw-09.log": b"mid\n"},
             "pi": {"2026-11-10/raw-13.log": b"pi closed\n", "2026-11-06/raw-10.log": b"pi old\n"}}
    return FakeHosts(str(tmp_path), trees), str(tmp_path / "raw")

def P(fk, raw, **kw): return vpull.pull(("orbox3", "pi"), raw, runner=fk, now=NOW, sleep=lambda s: None, log=kw.pop("log", lambda s: None), **kw)

def test_pull_copies_verifies_closed_and_marks_open(tmp_path):
    fk, raw = setup(tmp_path)
    s = P(fk, raw)
    assert gzip.open(f"{raw}/orbox3/2026-11-10/raw-13.log.gz").read() == b"closed hour\n" and not os.path.exists(f"{raw}/orbox3/2026-11-10/raw-13.log")
    assert open(f"{raw}/orbox3/2026-11-10/raw-15.log", "rb").read() == b"open hour\n"      # open hour: plain, not gzipped, not verified
    m = json.load(open(f"{raw}/manifest.json"))
    e = m["orbox3/2026-11-10/raw-13.log"]; assert e["verified"] and e["sha256"] == e["remote_sha256"] == SHA(b"closed hour\n") and e["local"].endswith(".gz") and e["size"] == 12
    o = m["orbox3/2026-11-10/raw-15.log"]; assert not o["verified"] and not o["closed"]
    assert s["orbox3"]["gzipped"] >= 1 and s["orbox3"]["open"] == 1
    rs = [c for c in fk.calls if c[0] == "rsync"][0]
    assert "--partial" in rs and "--rsync-path=sudo -n rsync" in rs                    # as briefed
    assert all(c[0] != "ssh" or c[-1].startswith("sudo -n ") for c in fk.calls)

def test_f9_old_files_are_pulled_whatever_their_age(tmp_path):
    fk, raw = setup(tmp_path)
    P(fk, raw)                                                                         # default: no --days window
    assert os.path.exists(f"{raw}/orbox3/2026-10-01/raw-09.log.gz") and os.path.exists(f"{raw}/pi/2026-11-06/raw-10.log.gz")
    fk2, raw2 = setup(tmp_path / "b"); P(fk2, raw2, days=1)                            # an explicit window still limits
    assert not os.path.exists(f"{raw2}/orbox3/2026-10-01/raw-09.log.gz")

def test_f9_unverified_copy_is_refetched_and_gzip_keeps_uncompressed_sha(tmp_path):
    fk, raw = setup(tmp_path); fk.corrupt.add(("pi", "2026-11-10/raw-13.log")); logs = []
    s = P(fk, raw, log=logs.append)
    assert s["pi"]["mismatch"] == 1 and any("MISMATCH" in l for l in logs)
    assert json.load(open(f"{raw}/manifest.json"))["pi/2026-11-10/raw-13.log"]["verified"] is False and os.path.exists(f"{raw}/pi/2026-11-10/raw-13.log")   # kept plain
    fk.corrupt.clear(); s = P(fk, raw)                                                  # next run: unverified -> pulled again, now verified and gzipped
    e = json.load(open(f"{raw}/manifest.json"))["pi/2026-11-10/raw-13.log"]
    assert e["verified"] and e["sha256"] == SHA(b"pi closed\n") and os.path.exists(f"{raw}/pi/2026-11-10/raw-13.log.gz")

def test_second_pull_skips_verified_and_refetches_grown_open_file(tmp_path):
    fk, raw = setup(tmp_path)
    P(fk, raw); n1 = sum(1 for c in fk.calls if c[0] == "rsync")
    open(os.path.join(fk.root["orbox3"], "2026-11-10/raw-15.log"), "ab").write(b"more\n")
    s = P(fk, raw)
    assert sum(1 for c in fk.calls if c[0] == "rsync") - n1 == 1 and s["orbox3"]["skipped"] >= 1
    assert open(f"{raw}/orbox3/2026-11-10/raw-15.log", "rb").read() == b"open hour\nmore\n"

def test_rsync_retry_then_success_and_hard_failure(tmp_path):
    fk, raw = setup(tmp_path); fk.fail_rsync = 2
    s = vpull.pull(("pi",), raw, runner=fk, now=NOW, sleep=lambda s: None, log=lambda s: None)
    assert s["pi"]["verified"] == 2 and s["pi"]["error"] is None
    fk2, raw2 = setup(tmp_path / "b"); fk2.fail_rsync = 99
    s = vpull.pull(("pi",), raw2, runner=fk2, now=NOW, sleep=lambda s: None, log=lambda s: None)
    assert s["pi"]["error"] and "rsync" in s["pi"]["error"]

def test_parser_reads_gz_raw(tmp_path):
    day = "2026-11-10"; src = os.path.join(os.path.dirname(__file__), "fixtures/raw/orbox3", day, "raw-13.log")
    d = tmp_path / "raw/orbox3" / day; d.mkdir(parents=True)
    with open(src, "rb") as f, gzip.open(d / "raw-13.log.gz", "wb") as g: g.write(f.read())
    r = vp.run(day, raw_root=str(tmp_path / "raw"), out_root=str(tmp_path / "o"), hosts=("orbox3",))
    assert r["counts"]["orbox3"]["msg_numerics"] == 6 and r["counts"]["orbox3"]["msg_waveform"] == 1

def old_pull(tmp_path):
    fk, raw = setup(tmp_path); P(fk, raw); return fk, raw

def test_trim_dry_run_by_default_and_deletes_only_matching_old_files(tmp_path):
    fk, raw = old_pull(tmp_path); logs = []
    r = vpull.trim(("orbox3", "pi"), raw, yes=False, runner=fk, now=NOW, sleep=lambda s: None, log=logs.append)
    assert {x[2] for x in r} == {"would-delete"} and not os.path.exists(f"{raw}/trim.log")
    assert {(h, rel) for h, rel, a in r} == {("pi", "2026-11-06/raw-10.log"), ("orbox3", "2026-10-01/raw-09.log")}   # pi > 3 d, orbox3 > 14 d; 2026-11-05 on orbox3 stays
    assert os.path.exists(os.path.join(fk.root["pi"], "2026-11-06/raw-10.log"))
    # t4 copy (gzipped) differs from the source -> keep; the other old file is deleted with --yes and logged
    p = f"{raw}/orbox3/2026-10-01/raw-09.log.gz"
    with gzip.open(p, "wb") as g: g.write(b"tampered")
    r = vpull.trim(("orbox3", "pi"), raw, yes=True, runner=fk, now=NOW, sleep=lambda s: None, log=lambda s: None)
    st = {(h, rel): a for h, rel, a in r}
    assert st[("orbox3", "2026-10-01/raw-09.log")] == "keep-mismatch" and st[("pi", "2026-11-06/raw-10.log")] == "deleted"
    assert os.path.exists(os.path.join(fk.root["orbox3"], "2026-10-01/raw-09.log")) and not os.path.exists(os.path.join(fk.root["pi"], "2026-11-06/raw-10.log"))
    assert "deleted pi:" in open(f"{raw}/trim.log").read() and os.path.exists(f"{raw}/pi/2026-11-06/raw-10.log.gz")      # t4 copies are never deleted

def test_trim_keeps_files_without_t4_copy(tmp_path):
    fk, raw = setup(tmp_path); os.makedirs(raw)
    r = vpull.trim(("pi",), raw, yes=True, runner=fk, now=NOW, sleep=lambda s: None, log=lambda s: None)
    assert r == [("pi", "2026-11-06/raw-10.log", "keep-no-copy")] and os.path.exists(os.path.join(fk.root["pi"], "2026-11-06/raw-10.log"))

def test_f10_trim_never_touches_todays_or_yesterdays_directory(tmp_path):
    fk, raw = old_pull(tmp_path)
    # a mis-dated host (clock wrong at boot): files in directories that are today / yesterday by the REAL date, even if the retention says "old"
    for h in ("pi", "orbox3"):
        for day in ("2026-11-10", "2026-11-09"):
            p = os.path.join(fk.root[h], day, "raw-01.log"); os.makedirs(os.path.dirname(p), exist_ok=True); open(p, "wb").write(b"x")
    P(fk, raw)
    r = vpull.trim(("pi", "orbox3"), raw, yes=True, runner=fk, now=NOW, sleep=lambda s: None, log=lambda s: None)
    assert not any(rel.startswith(("2026-11-10", "2026-11-09")) for h, rel, a in r)
    assert os.path.exists(os.path.join(fk.root["pi"], "2026-11-09/raw-01.log")) and os.path.exists(os.path.join(fk.root["pi"], "2026-11-10/raw-13.log"))
    r = vpull.trim(("pi",), raw, yes=True, runner=fk, now=datetime(2026, 11, 20, tzinfo=vc.IST), sleep=lambda s: None, log=lambda s: None)   # 10 days later they ARE old
    assert ("pi", "2026-11-09/raw-01.log") in {(h, rel) for h, rel, a in r}

def test_f10_trim_skips_a_file_that_changed_between_sha_and_rm(tmp_path):
    fk, raw = old_pull(tmp_path); fk.grow_before_rm.add(("pi", "2026-11-06/raw-10.log"))
    logs = []; r = vpull.trim(("pi",), raw, yes=True, runner=fk, now=NOW, sleep=lambda s: None, log=logs.append)
    assert r == [("pi", "2026-11-06/raw-10.log", "keep-changed")] and os.path.exists(os.path.join(fk.root["pi"], "2026-11-06/raw-10.log")) and any("changed" in l for l in logs)
    assert not os.path.exists(f"{raw}/trim.log")
    fk2, raw2 = old_pull(tmp_path / "b"); fk2.touch_during_hash.add(("pi", "2026-11-06/raw-10.log"))     # written while being hashed
    r = vpull.trim(("pi",), raw2, yes=True, runner=fk2, now=NOW, sleep=lambda s: None, log=lambda s: None)
    assert r == [("pi", "2026-11-06/raw-10.log", "keep-error")] and os.path.exists(os.path.join(fk2.root["pi"], "2026-11-06/raw-10.log"))

# ---- fix2 N7
def test_n7_failed_repull_leaves_no_partial_log_and_clears_verified(tmp_path):
    fk, raw = setup(tmp_path); P(fk, raw)
    gz = f"{raw}/orbox3/2026-11-10/raw-13.log.gz"; good = gzip.open(gz).read()
    open(os.path.join(fk.root["orbox3"], "2026-11-10/raw-13.log"), "ab").write(b"grown\n")             # source grew after the verified pull
    fk.die_mid_rsync = True; s = P(fk, raw)
    assert s["orbox3"]["error"] and not os.path.exists(f"{raw}/orbox3/2026-11-10/raw-13.log")            # no partial under the real name
    assert gzip.open(gz).read() == good                                                                   # the good copy is untouched
    assert json.load(open(f"{raw}/manifest.json"))["orbox3/2026-11-10/raw-13.log"]["verified"] is False   # and no longer claimed verified
    assert vp.raw_path(raw, "orbox3", "2026-11-10", "13") == gz
    fk.die_mid_rsync = False; P(fk, raw)
    assert gzip.open(gz).read() == b"closed hour\ngrown\n" and json.load(open(f"{raw}/manifest.json"))["orbox3/2026-11-10/raw-13.log"]["verified"] is True

def test_n7_trim_survives_a_corrupt_gz_and_continues_with_later_files(tmp_path):
    fk, raw = setup(tmp_path); P(fk, raw)
    open(f"{raw}/orbox3/2026-10-01/raw-09.log.gz", "wb").write(gzip.compress(b"old orbox\n")[:-6])        # half-written gz
    logs = []; out = vpull.trim(("orbox3", "pi"), raw, yes=False, runner=fk, now=NOW, sleep=lambda s: None, log=logs.append)
    d = {(h, r): v for h, r, v in out}
    assert d[("orbox3", "2026-10-01/raw-09.log")] == "keep-unreadable" and d[("pi", "2026-11-06/raw-10.log")] == "would-delete"          # later host still processed
    assert not any(c[-1].find("rm --") >= 0 for c in fk.calls if c[0] == "ssh")
