"""OT drain gate step (OT-DRAIN W14 hook). Reads tape-manifest rows for the OT rooms, runs the Silero speech gate on
chunks that have no decision yet, appends one GateResult line per chunk to OT_GATE_DIR/gate-decisions.jsonl.

Never sends audio anywhere, never deletes or writes under the tape dir. Idempotent: a chunk id already in the decision
log is skipped, so a cron rerun at :15 only does new work. Any gate error -> decision send_all (fail open), error set.
Log lines carry no audio and no text.

Since-filter: rows with started_at before the "since" instant are BACKLOG and are not gated unless OT_GATE_BACKLOG=1
(then only after every live row of the run, oldest backlog first). Live rows go newest first.
"""
import argparse
import datetime as dt
import fcntl
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_GATE_PKG = os.path.normpath(os.path.join(HERE, "..", "ot-speech-gate"))
RULE = "any_speech"
GATE_VERSION_FMT = "silero-6.2.3/any_speech/t{thr}/v1"
DECISIONS_NAME = "gate-decisions.jsonl"
GATE_TIMEOUT_S = 180
SINCE_NAME = "since.txt"
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))


def env_conf(env=None):
    e = os.environ if env is None else env
    home = os.path.expanduser("~")
    tapes = os.path.expanduser(e.get("OT_GATE_TAPES", os.path.join(home, "eta-data", "tapes")))
    return {
        "rooms": [r.strip() for r in e.get("OT_GATE_ROOMS", "room_mah3aspr").split(",") if r.strip()],
        "threshold": float(e.get("OT_GATE_THRESHOLD", "0.5")),
        "dir": os.path.expanduser(e.get("OT_GATE_DIR", os.path.join(tapes, "ot-gate"))),
        "tapes": tapes,
        "manifest": os.path.expanduser(e.get("OT_GATE_MANIFEST", os.path.join(tapes, "manifest.jsonl"))),
        "mode": e.get("OT_GATE_MODE", "send_segments"),
        "gate_pkg": os.path.expanduser(e.get("OT_GATE_PKG", DEFAULT_GATE_PKG)),
        "force_send_all": e.get("OT_GATE_FORCE_SEND_ALL", "0") == "1",
        "since": e.get("OT_GATE_SINCE") or None,
        "backlog": e.get("OT_GATE_BACKLOG", "0") == "1",
        "backlog_cap": float(e.get("OT_GATE_BACKLOG_DAILY_INR_CAP", "10")),
        "rescue_threshold": float(e.get("OT_GATE_RESCUE_THRESHOLD", "0.2")),
    }


def utc_now():
    return dt.datetime.now(dt.timezone.utc)


def iso(t):
    return t.strftime("%Y-%m-%dT%H:%M:%S.") + "%03dZ" % (t.microsecond // 1000)


def ensure_dir(path):
    os.makedirs(path, mode=0o700, exist_ok=True)
    os.chmod(path, 0o700)


def read_jsonl(path):
    out = []
    try:
        with open(path, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                try:
                    out.append(json.loads(line))
                except ValueError:
                    continue  # a torn line is ignored, never fatal
    except FileNotFoundError:
        pass
    return out


def append_lines(path, objs):
    """Append all objs in ONE write call, file mode 0600."""
    if not objs:
        return
    data = "".join(json.dumps(o, separators=(",", ":"), sort_keys=False) + "\n" for o in objs).encode("utf-8")
    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
    try:
        os.fchmod(fd, 0o600)
        os.write(fd, data)
        os.fsync(fd)
    finally:
        os.close(fd)


def parse_ts(v):
    """ISO datetime -> aware datetime; a value without an offset is IST. None when missing or unparsable."""
    if not isinstance(v, str) or not v.strip():
        return None
    try:
        t = dt.datetime.fromisoformat(v.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return t if t.tzinfo else t.replace(tzinfo=IST)


def resolve_since(conf, now):
    """The since instant (aware datetime), persisted in OT_GATE_DIR/since.txt. Explicit conf["since"] wins and rewrites the
    file when it differs. Otherwise the file is used; with no valid file the first run writes this run's IST midnight."""
    path = os.path.join(conf["dir"], SINCE_NAME)
    explicit = conf.get("since")
    if explicit:
        t = parse_ts(explicit)
        if t is None:
            raise ValueError("OT_GATE_SINCE is not an ISO datetime: %r" % explicit)
    else:
        try:
            with open(path, "r", encoding="utf-8") as f:
                t = parse_ts(f.read())
        except FileNotFoundError:
            t = None
        if t is not None:
            return t
        t = now.astimezone(IST).replace(hour=0, minute=0, second=0, microsecond=0)
    text = t.isoformat() + "\n"
    try:
        with open(path, "r", encoding="utf-8") as f:
            same = f.read() == text
    except FileNotFoundError:
        same = False
    if not same:
        ensure_dir(conf["dir"])
        tmp = path + ".tmp.%d" % os.getpid()
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        try:
            os.write(fd, text.encode("utf-8"))
            os.fsync(fd)
        finally:
            os.close(fd)
        os.replace(tmp, path)
    return t


def is_backlog(started_at, since):
    """True iff started_at parses and is earlier than since. An unparsable or missing started_at counts as live."""
    t = parse_ts(started_at)
    return t is not None and t < since


def order_live_then_backlog(items, since, backlog_on, key=lambda r: r.get("started_at"), idkey=lambda r: r.get("id")):
    """-> (live newest first, backlog oldest first). Backlog is [] unless backlog_on."""
    live = [r for r in items if not is_backlog(key(r), since)]
    back = [r for r in items if is_backlog(key(r), since)] if backlog_on else []
    live.sort(key=lambda r: (key(r) or "", idkey(r)), reverse=True)
    back.sort(key=lambda r: (key(r) or "", idkey(r)))
    return live, back


# One model pass, two segmentations: the speech probabilities are computed once and cut at both thresholds.
RESCUE_SNIPPET = (
    "import sys, json, speech_gate as g\n"
    "path, thr, rthr = sys.argv[1], float(sys.argv[2]), float(sys.argv[3])\n"
    "x = g.load_audio(path)\n"
    "probs = g.speech_probs(x, g.verified_model_path())\n"
    "def cut(t):\n"
    "    return g.build_result(len(x), g.segments_from_probs(probs, len(x), t, g.DEFAULT_MIN_SPEECH_MS, g.DEFAULT_MIN_SILENCE_MS),"
    " t, g.DEFAULT_MIN_SPEECH_MS, g.DEFAULT_MIN_SILENCE_MS)\n"
    "r = cut(thr)\n"
    "q = cut(rthr)\n"
    "r['rescue'] = {'threshold': rthr, 'speech_s': q['speech_s'], 'segments': q['segments']}\n"
    "sys.stdout.write(json.dumps(r, separators=(',', ':')) + '\\n')\n"
)


def run_speech_gate(audio_path, threshold, gate_pkg=DEFAULT_GATE_PKG, python=None, rescue_threshold=0.0):
    """Real gate: `python -m speech_gate <file> --threshold T` from the gate package dir. One process per chunk, so one
    bad file cannot sink the others (--batch exits non-zero for the whole list). Returns the module JSON dict.
    With rescue_threshold > 0 the process runs the model once and adds a "rescue" key (segments at that threshold)."""
    if rescue_threshold and rescue_threshold > 0:
        cmd = [python or sys.executable, "-c", RESCUE_SNIPPET, audio_path, str(threshold), str(rescue_threshold)]
    else:
        cmd = [python or sys.executable, "-m", "speech_gate", audio_path, "--threshold", str(threshold)]
    p = subprocess.run(cmd, cwd=gate_pkg, capture_output=True, text=True, timeout=GATE_TIMEOUT_S)
    if p.returncode != 0:
        raise RuntimeError("speech_gate exit %d: %s" % (p.returncode, (p.stderr or "").strip()[-300:]))
    return json.loads(p.stdout)


def gate_version(threshold):
    return GATE_VERSION_FMT.format(thr=threshold)


def apply_rescue(res, g, gate_fn, audio_path, rescue_thr):
    """Second look at a chunk the main threshold skipped. Uses g["rescue"] (same probabilities) when the gate supplied it,
    else gate_fn at the rescue threshold. Records main and rescue speech_s; may turn the decision into send_rescue."""
    r = g.get("rescue")
    if r is None:
        r = gate_fn(audio_path, rescue_thr)
    segs = [[float(a), float(b)] for a, b in r["segments"]]
    rs = float(r["speech_s"])
    res["rescue_threshold"] = rescue_thr
    res["main_speech_s"] = res["speech_s"]
    res["rescue_speech_s"] = rs
    if rs > 0 and segs:
        res["decision"], res["segments"], res["n_segments"] = "send_rescue", segs, len(segs)
        res["rule"] = "rescue@%s" % rescue_thr
    return res


def make_result(row, threshold, mode, gate_fn, audio_path, now, backlog=False, rescue_thr=0.0):
    """Build one GateResult dict for a manifest row. gate_fn(audio_path, threshold) -> module JSON, may raise.
    rescue_thr > 0: a chunk that would be skipped gets a second look at that threshold (see apply_rescue)."""
    base = {
        "chunk_id": row["id"],
        "gate_version": gate_version(threshold),
        "room_id": row.get("room_id"),
        "started_at": row.get("started_at"),
        "rule": RULE,
        "threshold": threshold,
        "backlog": bool(backlog),
    }
    try:
        g = gate_fn(audio_path, threshold)
        segs = [[float(a), float(b)] for a, b in g["segments"]]
        speech_s = float(g["speech_s"])
        if speech_s == 0:
            decision, segs = "skip", []
        else:
            decision = mode
        res = dict(base, decision=decision, segments=segs, raw_s=float(g["duration_s"]), speech_s=speech_s,
                   n_segments=len(segs), model_sha256=g.get("model_sha256"), error=None)
        if decision == "skip" and rescue_thr and rescue_thr > 0:
            apply_rescue(res, g, gate_fn, audio_path, rescue_thr)
    except Exception as e:  # fail open: any gate error sends the whole chunk
        err = ("%s: %s" % (type(e).__name__, e))[:300]
        res = dict(base, decision="send_all", segments=[], raw_s=float(row.get("duration_ms") or 0) / 1000.0,
                   speech_s=None, n_segments=0, model_sha256=None, error=err)
    res["ts_utc"] = iso(now)
    return res


def run(conf, gate_fn=None, limit=None, now_fn=utc_now):
    if conf["mode"] not in ("send_segments", "send_all"):
        raise ValueError("OT_GATE_MODE must be send_segments or send_all")
    ensure_dir(conf["dir"])
    rthr = conf.get("rescue_threshold", 0.0)
    gate_fn = gate_fn or (lambda p, t: run_speech_gate(p, t, conf["gate_pkg"], rescue_threshold=rthr if t == conf["threshold"] else 0.0))
    lock = os.open(os.path.join(conf["dir"], ".gate.lock"), os.O_CREAT | os.O_RDWR, 0o600)
    try:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            print("another gate run holds the lock; exiting", file=sys.stderr)
            return []
        log = os.path.join(conf["dir"], DECISIONS_NAME)
        done = {r.get("chunk_id") for r in read_jsonl(log)}
        todo = [r for r in read_jsonl(conf["manifest"]) if r.get("room_id") in conf["rooms"] and r.get("id") not in done]
        seen, uniq = set(), []
        for r in todo:  # a manifest id listed twice is gated once
            if r["id"] not in seen:
                seen.add(r["id"])
                uniq.append(r)
        since = resolve_since(conf, now_fn())
        live, back = order_live_then_backlog(uniq, since, conf.get("backlog", False))
        uniq = live + back
        if limit is not None:
            uniq = uniq[:limit]
        mode = "send_all" if conf["force_send_all"] else conf["mode"]
        out = []
        for r in uniq:
            res = make_result(r, conf["threshold"], mode, gate_fn, os.path.join(conf["tapes"], r.get("path", "")), now_fn(),
                           backlog=is_backlog(r.get("started_at"), since), rescue_thr=rthr)
            if conf["force_send_all"] and res["decision"] == "skip":
                res["decision"] = "send_all"
                res["forced"] = True
            append_lines(log, [res])  # one line per chunk as it completes: a crash loses at most the current chunk
            out.append(res)
        return out
    finally:
        os.close(lock)


def rescue_backfill(conf, since_iso, gate_fn=None, now_fn=utc_now):
    """One-off: re-evaluate chunks whose LATEST decision is a skip with started_at >= since_iso, at the rescue threshold.
    Appends one new line per chunk (send_rescue, or the skip marked rescue_checked) -- nothing is rewritten, passed chunks are
    never re-gated, and a chunk already carrying a rescue_threshold is not touched again, so a rerun does nothing."""
    rthr = conf.get("rescue_threshold", 0.0)
    if not rthr or rthr <= 0:
        return []
    t0 = parse_ts(since_iso)
    if t0 is None:
        raise ValueError("--rescue-backfill-since is not an ISO datetime: %r" % since_iso)
    ensure_dir(conf["dir"])
    gate_fn = gate_fn or (lambda p, t: run_speech_gate(p, t, conf["gate_pkg"], rescue_threshold=rthr if t == conf["threshold"] else 0.0))
    lock = os.open(os.path.join(conf["dir"], ".gate.lock"), os.O_CREAT | os.O_RDWR, 0o600)
    try:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            print("another gate run holds the lock; exiting", file=sys.stderr)
            return []
        log = os.path.join(conf["dir"], DECISIONS_NAME)
        latest = {}
        for r in read_jsonl(log):
            latest[r.get("chunk_id")] = r
        man = {r.get("id"): r for r in read_jsonl(conf["manifest"])}
        # a chunk already sent (e.g. whole, under the sender's kill switch) must never get a rescue plan on top of it
        sent_ok = {r.get("chunk_id") for r in read_jsonl(os.path.join(conf["dir"], "sent.jsonl")) if r.get("ok")}
        out = []
        for cid, d in sorted(latest.items(), key=lambda kv: (kv[1].get("started_at") or "", str(kv[0]))):
            if d.get("decision") != "skip" or d.get("forced") or d.get("error") or "rescue_threshold" in d or cid in sent_ok:
                continue
            ts = parse_ts(d.get("started_at"))
            if ts is None or ts < t0 or cid not in man:
                continue
            row = man[cid]
            res = make_result(row, conf["threshold"], conf["mode"], gate_fn, os.path.join(conf["tapes"], row.get("path", "")),
                              now_fn(), backlog=bool(d.get("backlog")), rescue_thr=rthr)
            if res["error"]:
                continue  # a failed re-check changes nothing: the skip stands and can be retried
            res["backfill"] = True
            append_lines(log, [res])
            out.append(res)
        return out
    finally:
        os.close(lock)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--limit", type=int, default=None, help="gate at most N undecided chunks")
    ap.add_argument("--dry-run", action="store_true",
                    help="accepted for cron symmetry; the gate step never sends audio, it only reads audio and appends decisions")
    ap.add_argument("--rescue-backfill-since", metavar="ISO", default=None,
                    help="one-off: re-check already-skipped chunks since this time at OT_GATE_RESCUE_THRESHOLD; passed chunks are not touched")
    a = ap.parse_args(argv)
    conf = env_conf()
    if a.rescue_backfill_since:
        res = rescue_backfill(conf, a.rescue_backfill_since)
        n_r = sum(1 for r in res if r["decision"] == "send_rescue")
        print("rescue backfill: re-checked %d skipped chunks, rescued %d -> %s" % (
            len(res), n_r, os.path.join(conf["dir"], DECISIONS_NAME)))
        return 0
    res = run(conf, limit=a.limit)
    n_skip = sum(1 for r in res if r["decision"] == "skip")
    n_err = sum(1 for r in res if r["error"])
    print("gated %d chunks: skip %d, pass %d, errors %d -> %s" % (
        len(res), n_skip, len(res) - n_skip, n_err, os.path.join(conf["dir"], DECISIONS_NAME)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
