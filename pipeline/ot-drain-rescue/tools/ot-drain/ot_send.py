"""OT drain sender step. Reads passing gate decisions not yet sent and packs speech segments per W14-HOOK into blocks
of <= 28.5 s. Dry mode (default) writes one line per would-be Sarvam request to OT_GATE_DIR/dry-send.jsonl and never
opens an audio file or calls Sarvam. Live mode (OT_GATE_DRY=0) cuts each block from the chunk audio, sends it to the Sarvam
synchronous STT (saaras:v4, codemix), writes sent.jsonl (no text) and a stitched chunk-time transcript per chunk.
"""
import argparse
import datetime as dt
import fcntl
import json
import os
import socket
import subprocess
import sys
import time
import wave

from ot_gate import (append_lines, ensure_dir, env_conf, is_backlog, iso, order_live_then_backlog, read_jsonl,
                     resolve_since, utc_now, DECISIONS_NAME, IST)

MERGE_GAP_S = 1.0
PAD_S = 0.3
MAX_BLOCK_S = 28.5
INR_PER_MIN = 0.49
DRY_NAME = "dry-send.jsonl"
SENT_NAME = "sent.jsonl"
EVENTS_NAME = "sender-events.jsonl"
TMP_NAME = "tmp"
TRANSCRIPTS_NAME = "transcripts"
STT_MODEL = "saaras:v4"
STT_MODE_DEFAULT = "codemix"
MAX_ATTEMPTS = 3          # per block, per run
MAX_FAILED_RUNS = 3       # per chunk, then send_failed and no more retries
BACKOFF_S = 2.0
SR = 16000


def r3(x):
    return round(x + 0.0, 3)


def pack_segments(segments, raw_s, merge_gap=MERGE_GAP_S, pad=PAD_S, max_block=MAX_BLOCK_S):
    """segments [[s,e],...] chunk-relative seconds -> list of blocks.
    Rules: merge neighbours whose gap is < merge_gap; pad each span by `pad` both sides, clamped to [0, raw_s]; concatenate
    spans into blocks of <= max_block seconds (a span longer than max_block is split); one request per block.
    Block = {"block_s": float, "offsets": [[block_start, block_end, chunk_start], ...]}: audio at block position p inside
    [block_start, block_end) sits at chunk time chunk_start + (p - block_start)."""
    segs = sorted([float(a), float(b)] for a, b in segments if float(b) > float(a))
    merged = []
    for s, e in segs:
        if merged and s - merged[-1][1] < merge_gap:
            merged[-1][1] = max(merged[-1][1], e)
        else:
            merged.append([s, e])
    spans = []
    for s, e in merged:
        s, e = max(0.0, s - pad), min(raw_s, e + pad)
        if spans and s <= spans[-1][1]:  # cannot happen with merge_gap >= 2*pad, kept for other settings
            spans[-1][1] = max(spans[-1][1], e)
        elif e > s:
            spans.append([s, e])
    blocks, cur, cur_len = [], [], 0.0

    def flush():
        nonlocal cur, cur_len
        if cur:
            blocks.append(_block(cur))
        cur, cur_len = [], 0.0

    for s, e in spans:
        if e - s <= max_block and (e - s) > (max_block - cur_len) + 1e-9:
            flush()  # a span that fits in one block is never cut: start a new block instead
        while e - s > 1e-9:
            room = max_block - cur_len
            take = min(e - s, room)
            cur.append((s, s + take))
            cur_len += take
            s += take
            if cur_len >= max_block - 1e-9:
                flush()
    flush()
    return blocks


def _block(parts):
    offs, pos = [], 0.0
    for s, e in parts:
        offs.append([r3(pos), r3(pos + (e - s)), r3(s)])
        pos += e - s
    return {"block_s": r3(pos), "offsets": offs}


def est_inr(block_s):
    return block_s / 60.0 * INR_PER_MIN  # unrounded; round only when a line is written


def ist_day(t):
    return t.astimezone(IST).strftime("%Y-%m-%d")


def dec_variant(dec):
    """"rescue" for a chunk the main threshold skipped and the 0.2 second look sent; "main" otherwise."""
    return "rescue" if dec.get("decision") == "send_rescue" else "main"


def plan_chunk(dec, mode, force):
    """-> (effective_mode, blocks) for one decision row."""
    raw_s = float(dec.get("raw_s") or 0)
    eff = "send_all" if (mode == "send_all" or force or dec.get("decision") == "send_all" or not dec.get("segments")) \
        else "send_segments"
    if eff == "send_all":
        blocks = pack_segments([[0.0, raw_s]], raw_s, pad=0.0)
    else:
        blocks = pack_segments(dec["segments"], raw_s)
    return eff, blocks


def probe_duration(path):
    """Chunk duration in seconds via ffprobe, or None (ffprobe missing, file missing, unreadable)."""
    try:
        p = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "json", path],
                           capture_output=True, text=True, timeout=30)
        if p.returncode != 0:
            return None
        v = float(json.loads(p.stdout)["format"]["duration"])
        return v if v > 0 else None
    except Exception:
        return None


def manifest_path(conf, chunk_id):
    for r in read_jsonl(conf["manifest"]):
        if r.get("id") == chunk_id:
            return os.path.join(conf["tapes"], r.get("path", ""))
    return None


# ---- live send -----------------------------------------------------------------------------------------------------

def ledger_dir():
    return os.path.expanduser(os.environ.get("OT_GATE_LEDGER_DIR", "~/eta-data/sarvam-ledger/ot-drain"))


def stt_mode():
    return os.environ.get("OT_GATE_STT_MODE", STT_MODE_DEFAULT)


def cut_block(audio_path, offsets, tmp_dir, run_ffmpeg=None):
    """Cut a block from the chunk audio per its offsets map: each part [chunk_start, chunk_start + (be - bs)) decoded to
    16 kHz mono s16 PCM, concatenated in block order, written to ONE tmp file (overwritten per block). -> (wav_bytes, path)."""
    ensure_dir(tmp_dir)
    pcm = bytearray()
    for bs, be, cs in offsets:
        cmd = ["ffmpeg", "-v", "error", "-ss", "%.3f" % cs, "-t", "%.3f" % (be - bs), "-i", audio_path,
               "-ac", "1", "-ar", str(SR), "-f", "s16le", "-"]
        r = (run_ffmpeg or (lambda c: subprocess.run(c, capture_output=True, timeout=180)))(cmd)
        if r.returncode != 0:
            raise RuntimeError("ffmpeg_failed")
        want = int(round((be - bs) * SR)) * 2
        out = r.stdout[:want]
        out += b"\0" * (want - len(out))  # a part running past the end of the file is padded with silence, keeping offsets exact
        pcm += out
    path = os.path.join(tmp_dir, "block.wav")
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "wb") as f:
        w = wave.open(f, "wb")
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(bytes(pcm))
        w.close()
    with open(path, "rb") as f:
        return f.read(), path


def block_to_chunk(offsets, p, end=False):
    """Block position p (s) -> chunk time via the offset map. end=True resolves a boundary p == block_end to the part it closes."""
    last = offsets[-1]
    for bs, be, cs in offsets:
        if (bs <= p < be) or (end and bs < p <= be):
            return round(cs + (p - bs), 3)
    if p < offsets[0][0]:
        return round(offsets[0][2], 3)
    return round(last[2] + (last[1] - last[0]), 3)  # beyond the block: clamp to the end of the last part


def stitch_block(offsets, block_s, resp):
    """-> [{t0_s, t1_s, text, lang}] in CHUNK time. With Sarvam word timestamps, words are grouped per offset part and each
    group is mapped; without them the whole transcript maps to the block's start and end."""
    text = (resp.get("transcript") or "").strip()
    lang = resp.get("language_code")
    ts = resp.get("timestamps") or {}
    words, st, en = ts.get("words"), ts.get("start_time_seconds"), ts.get("end_time_seconds")
    out = []
    if words and st and en and len(words) == len(st) == len(en):
        groups = {}
        for w, a, b in zip(words, st, en):
            pi = next((i for i, (bs, be, _cs) in enumerate(offsets) if bs <= float(a) < be), len(offsets) - 1)
            groups.setdefault(pi, []).append((w, float(a), float(b)))
        for pi in sorted(groups):
            g = groups[pi]
            t = " ".join(str(w) for w, _a, _b in g).strip()
            if t:
                out.append({"t0_s": block_to_chunk(offsets, g[0][1]), "t1_s": block_to_chunk(offsets, g[-1][2], end=True),
                            "text": t, "lang": lang})
        return out
    if text:
        out.append({"t0_s": block_to_chunk(offsets, 0.0), "t1_s": block_to_chunk(offsets, block_s, end=True),
                    "text": text, "lang": lang})
    return out


def send_block(post_fn, wav, sleep=time.sleep, max_attempts=MAX_ATTEMPTS, backoff=BACKOFF_S, extra=None):
    """-> dict(ok, http_status, attempts, error, resp). Retries 429, 5xx, timeouts and connection errors with backoff;
    any other 4xx stops at once and records the error."""
    status, resp, err, attempts = None, None, None, 0
    for attempt in range(1, max_attempts + 1):
        attempts = attempt
        try:
            status, resp, err = post_fn(wav)
        except (OSError, TimeoutError) as e:  # requests' timeout / connection errors subclass OSError
            status, resp, err = None, None, type(e).__name__
        else:
            if status is not None and 200 <= status < 300 and isinstance(resp, dict):
                return {"ok": True, "http_status": status, "attempts": attempts, "error": None, "resp": resp}
            if status is not None and 200 <= status < 300:  # a 2xx is billed: never retried in the same run
                return {"ok": False, "http_status": status, "attempts": attempts, "error": "bad_body", "resp": None}
            if status is not None and status != 429 and status < 500 and not (200 <= status < 300):
                return {"ok": False, "http_status": status, "attempts": attempts, "error": "http_%s %s" % (status, err or ""),
                        "resp": None}
            err = err or ("http_%s" % status)
        if attempt < max_attempts:
            sleep(backoff * (2 ** (attempt - 1)))
    return {"ok": False, "http_status": status, "attempts": attempts, "error": str(err)[:140], "resp": None}


def transcript_files(d, chunk_id):
    root = os.path.join(d, TRANSCRIPTS_NAME)
    try:
        days = sorted(os.listdir(root))
    except FileNotFoundError:
        return []
    return [os.path.join(root, x, chunk_id + ".json") for x in days if os.path.exists(os.path.join(root, x, chunk_id + ".json"))]


def write_private_json(d, path, obj):
    """Atomic 0600 write: temp file under OT_GATE_DIR/tmp, then rename onto path (same filesystem)."""
    ensure_dir(os.path.join(d, TRANSCRIPTS_NAME))  # makedirs only gives the leaf 0700; the parent must be 0700 under umask 022
    ensure_dir(os.path.dirname(path))
    tmp_dir = os.path.join(d, TMP_NAME)
    ensure_dir(tmp_dir)
    tmp = os.path.join(tmp_dir, "transcript.json.part")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, path)
    os.chmod(path, 0o600)


def ledger_line(chunk_id, idx, block_s, est, rid, started, finished, status, err, mode, variant="main"):
    return {"variant": variant, "schema": "sarvam.ledger.job.v1", "caller": "ot-drain", "machine": socket.gethostname(),
            "audio_s": block_s, "model": STT_MODEL, "mode": mode, "ref": "ot-drain:%s:%d" % (chunk_id, idx),
            "job_id": rid or "none", "started_at": started, "finished_at": finished, "http_status": status,
            "est_inr": est, "error": err}


def live_state(d):
    """sent.jsonl -> {chunk_id: {"ok": {idx: row}, "failed_runs": n}}. A failed run = a distinct ts_utc with a not-ok line."""
    st = {}
    for r in read_jsonl(os.path.join(d, SENT_NAME)):
        c = st.setdefault(r.get("chunk_id"), {"ok": {}, "fail_ts": set()})
        if r.get("ok"):
            c["ok"][r.get("block_idx")] = r
        else:
            c["fail_ts"].add(r.get("ts_utc"))
    return st


def live_chunk_done(c, blocks):
    return bool(c) and all(i in c["ok"] and c["ok"][i].get("offsets") == b["offsets"] and c["ok"][i].get("n_blocks") == len(blocks)
                           for i, b in enumerate(blocks))


def load_partial(d, cid, mode, c):
    """Existing transcript doc of a chunk (same stt_mode) -> (doc_or_None, {idx: block} of blocks whose ok line exists)."""
    prev = None
    for f in transcript_files(d, cid):
        try:
            prev = json.load(open(f, encoding="utf-8"))
        except (OSError, ValueError):
            prev = None
    if not prev or prev.get("stt_mode") != mode:
        return prev, {}
    return prev, {b["block_idx"]: b for b in prev.get("blocks", []) if b.get("block_idx") in (c or {"ok": {}})["ok"]}


def todo_blocks(d, cid, blocks, c, mode):
    """Blocks still to send: no matching ok line, or an ok line whose raw response is not on disk."""
    _prev, have = load_partial(d, cid, mode, c)
    return [(i, b) for i, b in enumerate(blocks)
            if not (c and i in c["ok"] and c["ok"][i].get("offsets") == b["offsets"] and c["ok"][i].get("n_blocks") == len(blocks)
                    and i in have)]


def live_send_chunk(conf, dec, eff, blocks, c, bl, force, now, day, post_fn, sleep, run_ffmpeg, ev_path):
    """Send the missing blocks of one chunk. -> (sent_cost_inr, all_ok)."""
    d = conf["dir"]
    cid = dec["chunk_id"]
    variant = dec_variant(dec)
    mode = stt_mode()
    sent_path = os.path.join(d, SENT_NAME)
    prev, tr_blocks = load_partial(d, cid, mode, c)
    todo_idx = {i for i, _b in todo_blocks(d, cid, blocks, c, mode)}
    tr_day = (prev or {}).get("day_ist", day)
    spent, all_ok = 0.0, True
    audio = manifest_path(conf, cid)
    ledger = os.path.join(ledger_dir(), day + ".jsonl")
    for i, b in enumerate(blocks):
        if i not in todo_idx:
            continue  # already sent ok (and its raw response is on disk)
        est = round(est_inr(b["block_s"]), 4)
        started = iso(now_wall())
        try:  # intent line: a start with no matching finish line marks a possibly-billed lost call (est 0: sums unchanged)
            ensure_dir(ledger_dir())
            append_lines(ledger, [dict(ledger_line(cid, i, b["block_s"], 0.0, None, started, None, None, "in_flight", mode, variant),
                                       phase="start")])
        except OSError:
            pass
        if audio and os.path.exists(audio):
            try:
                wav, _p = cut_block(audio, b["offsets"], os.path.join(d, TMP_NAME), run_ffmpeg)
                res = send_block(lambda w: post_fn(w, STT_MODEL, mode), wav, sleep=sleep)
            except Exception as e:  # noqa: BLE001  a cut failure is a failed block, never a crash of the run
                res = {"ok": False, "http_status": None, "attempts": 0, "error": type(e).__name__, "resp": None}
        else:
            res = {"ok": False, "http_status": None, "attempts": 0, "error": "audio_missing", "resp": None}
        rid = (res["resp"] or {}).get("request_id") if res["ok"] else None
        line = {"chunk_id": cid, "block_idx": i, "n_blocks": len(blocks), "block_s": b["block_s"], "offsets": b["offsets"],
                "est_inr": est, "mode": eff, "forced": bool(force), "backlog": bl,
                "request_id": rid if isinstance(rid, str) else None, "stt_model": STT_MODEL, "stt_mode": mode,
                "http_status": res["http_status"], "attempts": res["attempts"], "ok": bool(res["ok"]),
                "error": res["error"], "ts_utc": iso(now), "day_ist": day}
        if variant == "rescue":
            line["variant"] = variant  # main rows keep their original key set
        append_lines(sent_path, [line])
        try:  # the ledger is telemetry: never let a full disk or a bad dir break a send
            ensure_dir(ledger_dir())
            append_lines(ledger, [ledger_line(cid, i, b["block_s"], est if res["ok"] else 0.0, line["request_id"], started,
                                              iso(now_wall()), res["http_status"], res["error"], mode, variant)])
        except OSError:
            pass
        if not res["ok"]:
            all_ok = False
            continue
        spent += est
        tr_blocks[i] = {"block_idx": i, "block_s": b["block_s"], "offsets": b["offsets"], "response": res["resp"]}
        c = c or {"ok": {}, "fail_ts": set()}
        c["ok"][i] = line
        blist = [tr_blocks[k] for k in sorted(tr_blocks)]
        doc = {"chunk_id": cid, "day_ist": tr_day, "stt_model": STT_MODEL, "stt_mode": mode, "n_blocks": len(blocks),
               "complete": len(blist) == len(blocks), "blocks": blist,
               "stitched": [e for tb in blist for e in stitch_block(tb["offsets"], tb["block_s"], tb["response"])]}
        write_private_json(d, os.path.join(d, TRANSCRIPTS_NAME, tr_day, cid + ".json"), doc)
    return spent, all_ok


def now_wall():
    return utc_now()


def run(conf, dry=True, cap=50.0, now_fn=utc_now, limit=None, probe_fn=probe_duration, backlog_cap=10.0,
        post_fn=None, sleep=time.sleep, run_ffmpeg=None):
    d = conf["dir"]
    ensure_dir(d)
    lock = os.open(os.path.join(d, ".send.lock"), os.O_CREAT | os.O_RDWR, 0o600)
    try:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            print("lock_busy: another sender run holds the lock; exiting", file=sys.stderr)
            now = now_fn()
            day = ist_day(now)
            cum = sum(r.get("est_inr", 0.0) for r in read_jsonl(os.path.join(d, DRY_NAME))
                      if r.get("day_ist") == day and not r.get("backlog"))
            return {"chunks": 0, "blocks": 0, "stopped": False, "day_ist": day, "cum_inr": round(cum, 4), "backlog_cum_inr": 0.0,
                    "lock_busy": True}
        dry_path, ev_path = os.path.join(d, DRY_NAME), os.path.join(d, EVENTS_NAME)
        if dry:
            sent_rows = read_jsonl(dry_path)
            done = {r["chunk_id"] for r in sent_rows}
            lst = {}
        else:
            # live: spend is the ok lines of sent.jsonl; a chunk is done only when every block is ok (checked per chunk below)
            lst = live_state(d)
            sent_rows = [r for c in read_jsonl(os.path.join(d, SENT_NAME)) for r in [c] if r.get("ok")]
            done = set()
            if post_fn is None:
                from ot_sarvam import Gateway
                post_fn = Gateway().post_stt
        now = now_fn()
        day = ist_day(now)
        cum = {b: sum(r.get("est_inr", 0.0) for r in sent_rows if r.get("day_ist") == day and bool(r.get("backlog")) == b)
               for b in (False, True)}
        since = resolve_since(conf, now)
        backlog_on = conf.get("backlog", False)
        caps = {False: cap, True: backlog_cap}
        force = conf["force_send_all"]
        latest = {}
        for r in read_jsonl(os.path.join(d, DECISIONS_NAME)):  # a rescue-backfill line supersedes the earlier skip line
            if r.get("chunk_id") not in latest or latest[r.get("chunk_id")].get("decision") == "skip":
                latest[r.get("chunk_id")] = r
        decs = []
        for cid, r in latest.items():
            if cid in done:
                continue
            if r.get("decision") == "skip" and not force:
                continue
            decs.append(r)
        live, back = order_live_then_backlog(decs, since, backlog_on, idkey=lambda r: r["chunk_id"])
        decs = live + back  # live newest first, then backlog oldest first (backlog only in backlog mode)
        if limit is not None:
            decs = decs[:limit]
        n_chunks = n_blocks = 0
        stopped = False
        for dec in decs:
            bl = is_backlog(dec.get("started_at"), since)
            if not dry and any(e.get("event") == "daily_cap_stop" and e.get("day_ist") == day and bool(e.get("backlog")) == bl
                               for e in read_jsonl(ev_path)):
                continue  # after a daily_cap_stop nothing more is sent that day for that class
            if dec.get("decision") == "send_all" or conf["mode"] == "send_all" or force or not dec.get("segments"):
                if float(dec.get("raw_s") or 0) <= 0:  # fail-open must never become a silent drop: find the duration or hold
                    pth = manifest_path(conf, dec["chunk_id"])
                    dur = probe_fn(pth) if pth else None
                    if dur:
                        dec = dict(dec, raw_s=float(dur))
                    else:
                        if not any(e.get("event") == "needs_duration" and e.get("chunk_id") == dec["chunk_id"]
                                   for e in read_jsonl(ev_path)):
                            append_lines(ev_path, [{"event": "needs_duration", "ts_utc": iso(now), "chunk_id": dec["chunk_id"]}])
                        continue  # no done line: the chunk stays pending
            eff, blocks = plan_chunk(dec, conf["mode"], force)
            if eff == "send_all" and not blocks:
                continue  # unreachable after the duration check; never write a done line for an unsent send_all chunk
            c = lst.get(dec["chunk_id"])
            if not dry and blocks:
                if live_chunk_done(c, blocks) and any(transcript_files(d, dec["chunk_id"])):
                    continue  # idempotent: every block ok, never sent again
                if c and len(c["fail_ts"]) >= MAX_FAILED_RUNS:
                    if not any(e.get("event") == "send_failed" and e.get("chunk_id") == dec["chunk_id"] for e in read_jsonl(ev_path)):
                        append_lines(ev_path, [{"event": "send_failed", "ts_utc": iso(now), "chunk_id": dec["chunk_id"],
                                                "failed_runs": len(c["fail_ts"]), "backlog": bl}])
                    continue  # given up: not retried
            if not dry:  # resume: only the blocks without a matching ok line cost anything
                cost = sum(est_inr(b["block_s"]) for _i, b in todo_blocks(d, dec["chunk_id"], blocks, c, stt_mode()))
            else:
                cost = sum(est_inr(b["block_s"]) for b in blocks)
            if cum[bl] + cost > caps[bl] + 1e-9:
                stopped = True
                already = any(e.get("event") == "daily_cap_stop" and e.get("day_ist") == day
                              and bool(e.get("backlog")) == bl for e in read_jsonl(ev_path))
                if not already:
                    append_lines(ev_path, [{"event": "daily_cap_stop", "ts_utc": iso(now), "day_ist": day,
                                            "backlog": bl, "cum_inr": round(cum[bl], 4), "next_chunk_id": dec["chunk_id"],
                                            "next_chunk_inr": round(cost, 4), "cap_inr": caps[bl]}])
                break  # a live stop also holds the backlog (it comes after live in the order)
            if not dry:
                if not blocks:  # zero-length chunk: record it so it is not retried forever (no request made)
                    if c and c["ok"]:
                        continue  # zero-length chunk already recorded
                    append_lines(os.path.join(d, SENT_NAME), [{
                        "chunk_id": dec["chunk_id"], "block_idx": 0, "n_blocks": 0, "block_s": 0.0, "offsets": [], "est_inr": 0.0,
                        "mode": eff, "forced": bool(force), "backlog": bl, "request_id": None, "stt_model": STT_MODEL,
                        "stt_mode": stt_mode(), "http_status": None, "attempts": 0, "ok": True, "error": None,
                        "ts_utc": iso(now), "day_ist": day}])
                    n_chunks += 1
                    continue
                spent, ok_all = live_send_chunk(conf, dec, eff, blocks, c, bl, force, now, day, post_fn, sleep, run_ffmpeg, ev_path)
                cum[bl] += spent
                if ok_all:
                    n_chunks += 1
                n_blocks += len(blocks)
                continue
            lines = []
            for i, b in enumerate(blocks):
                lines.append({"chunk_id": dec["chunk_id"], "block_idx": i, "n_blocks": len(blocks), "block_s": b["block_s"],
                              "offsets": b["offsets"], "est_inr": round(est_inr(b["block_s"]), 4), "mode": eff,
                              "forced": bool(force), "dry": True, "backlog": bl, "ts_utc": iso(now), "day_ist": day})
            if not lines:  # nothing to send (zero-length chunk): record it so it is not retried forever
                lines.append({"chunk_id": dec["chunk_id"], "block_idx": 0, "n_blocks": 0, "block_s": 0.0, "offsets": [],
                              "est_inr": 0.0, "mode": eff, "forced": bool(force), "dry": True, "backlog": bl,
                              "ts_utc": iso(now), "day_ist": day})
            if dec_variant(dec) == "rescue":
                for ln in lines:
                    ln["variant"] = "rescue"
            append_lines(dry_path, lines)
            cum[bl] += cost
            n_chunks += 1
            n_blocks += len(blocks)
        return {"chunks": n_chunks, "blocks": n_blocks, "stopped": stopped, "day_ist": day, "cum_inr": round(cum[False], 4),
                "backlog_cum_inr": round(cum[True], 4)}
    finally:
        os.close(lock)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--limit", type=int, default=None)
    a = ap.parse_args(argv)
    conf = env_conf()
    if conf["mode"] not in ("send_segments", "send_all"):
        raise SystemExit("OT_GATE_MODE must be send_segments or send_all")
    dry = os.environ.get("OT_GATE_DRY", "1") != "0"
    cap = float(os.environ.get("OT_GATE_DAILY_INR_CAP", "50"))
    s = run(conf, dry=dry, cap=cap, limit=a.limit, backlog_cap=conf["backlog_cap"])
    if s.get("lock_busy"):
        return 0
    print(("dry-send" if dry else "live-send") + ": %(chunks)d chunks, %(blocks)d blocks, cum INR %(cum_inr)s, backlog INR %(backlog_cum_inr)s "
          "(IST %(day_ist)s)%(stop)s" % dict(
        s, stop=" -- DAILY CAP STOP" if s["stopped"] else ""))
    return 0


if __name__ == "__main__":
    sys.exit(main())
