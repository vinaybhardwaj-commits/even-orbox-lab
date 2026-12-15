import datetime as dt
import json
import os
import stat
import subprocess
import sys

import pytest

import ot_gate
import ot_send

UTC = dt.timezone.utc


def mk_conf(tmp_path, rooms=("room_a",), mode="send_segments", force=False, rows=(), since="2000-01-01T00:00:00+05:30",
            backlog=False):
    tapes = tmp_path / "tapes"
    tapes.mkdir(parents=True, exist_ok=True)
    man = tapes / "manifest.jsonl"
    man.write_text("".join(json.dumps(r) + "\n" for r in rows))
    return {"rooms": list(rooms), "threshold": 0.5, "dir": str(tmp_path / "gate"), "tapes": str(tapes),
            "manifest": str(man), "mode": mode, "gate_pkg": "unused", "force_send_all": force,
            "since": since, "backlog": backlog, "backlog_cap": 10.0}


def row(i, room="room_a", started="2026-10-30T04:00:00.000Z", dur=300000):
    return {"id": "bc_%s" % i, "session_id": "s", "room_id": room, "idx": 0, "started_at": started, "duration_ms": dur,
            "path": "%s/x_%s.webm" % (room, i)}


def fake_gate(table):
    def f(path, thr):
        key = os.path.basename(path)[2:-5]
        v = table[key]
        if isinstance(v, Exception):
            raise v
        return v
    return f


def g(segs, dur=300.0):
    return {"model_sha256": "m" * 64, "duration_s": dur, "speech_s": sum(b - a for a, b in segs), "segments": segs}


def lines(p):
    return [json.loads(x) for x in open(p).read().splitlines()]


# ---- packing -------------------------------------------------------------------------------------------------------

def test_gap_under_1s_merges_and_gap_of_1s_does_not():
    b = ot_send.pack_segments([[10, 12], [12.9, 15]], 300)
    assert len(b) == 1 and len(b[0]["offsets"]) == 1
    assert b[0]["offsets"][0] == [0.0, 5.6, 9.7]           # 10-0.3 .. 15+0.3
    b = ot_send.pack_segments([[10, 12], [13.0, 15]], 300)  # gap exactly 1.0 -> not merged
    assert len(b[0]["offsets"]) == 2


def test_pad_clamped_to_chunk_bounds():
    b = ot_send.pack_segments([[0.1, 2], [298, 299.9]], 300)
    offs = b[0]["offsets"]
    assert offs[0][2] == 0.0 and offs[0][1] == 2.3
    assert offs[1][2] == 297.7 and abs(offs[1][1] - offs[0][1] - 2.3) < 1e-9


def test_blocks_capped_at_28_5_and_offset_map_is_consistent():
    segs = [[10 + i * 10.0, 15 + i * 10.0] for i in range(12)]   # 12 spans of 5.6 s after pad, gaps 5 s -> not merged
    blocks = ot_send.pack_segments(segs, 300)
    assert all(b["block_s"] <= 28.5 + 1e-9 for b in blocks)
    assert len(blocks) == 3                                    # 5 spans = 28.0 s per block
    assert [len(b["offsets"]) for b in blocks] == [5, 5, 2]
    for b in blocks:                                           # offsets tile the block with no hole or overlap
        pos = 0.0
        for s, e, c in b["offsets"]:
            assert abs(s - pos) < 1e-6 and e > s
            pos = e
        assert abs(pos - b["block_s"]) < 1e-6
    total = sum(b["block_s"] for b in blocks)
    assert abs(total - 12 * 5.6) < 1e-2


def test_span_longer_than_cap_is_split():
    blocks = ot_send.pack_segments([[0, 70]], 300)
    assert [b["block_s"] for b in blocks] == [28.5, 28.5, 13.3]
    assert blocks[1]["offsets"] == [[0.0, 28.5, 28.5]]


def test_empty_segments_no_blocks():
    assert ot_send.pack_segments([], 300) == []


# ---- gate ----------------------------------------------------------------------------------------------------------

def test_skip_iff_speech_zero(tmp_path):
    conf = mk_conf(tmp_path, rows=[row("a"), row("b"), row("c")])
    gate = fake_gate({"a": g([]), "b": g([[1.0, 1.1]]), "c": g([[5.0, 9.0]])})
    ot_gate.run(conf, gate_fn=gate)
    d = {r["chunk_id"]: r for r in lines(os.path.join(conf["dir"], "gate-decisions.jsonl"))}
    assert d["bc_a"]["decision"] == "skip" and d["bc_a"]["segments"] == [] and d["bc_a"]["n_segments"] == 0
    assert d["bc_b"]["decision"] == "send_segments"          # any speech at all passes, however short
    assert d["bc_c"]["segments"] == [[5.0, 9.0]] and d["bc_c"]["speech_s"] == 4.0 and d["bc_c"]["raw_s"] == 300.0
    assert d["bc_c"]["rule"] == "any_speech" and d["bc_c"]["threshold"] == 0.5 and d["bc_c"]["error"] is None
    for r in d.values():
        for k in ("chunk_id", "gate_version", "decision", "rule", "threshold", "segments", "raw_s", "speech_s",
                  "n_segments", "model_sha256", "error", "ts_utc"):
            assert k in r


def test_fail_open_on_gate_error(tmp_path):
    conf = mk_conf(tmp_path, rows=[row("a", dur=123000)])
    ot_gate.run(conf, gate_fn=fake_gate({"a": RuntimeError("speech_gate exit 1: undecodable")}))
    r = lines(os.path.join(conf["dir"], "gate-decisions.jsonl"))[0]
    assert r["decision"] == "send_all" and "undecodable" in r["error"] and r["raw_s"] == 123.0


def test_missing_audio_file_fails_open_with_real_runner(tmp_path):
    conf = mk_conf(tmp_path, rows=[row("a")])
    conf["gate_pkg"] = str(tmp_path)                           # no speech_gate there -> subprocess exits non-zero
    ot_gate.run(conf)
    r = lines(os.path.join(conf["dir"], "gate-decisions.jsonl"))[0]
    assert r["decision"] == "send_all" and r["error"]


def test_only_configured_rooms_and_idempotent_rerun(tmp_path):
    conf = mk_conf(tmp_path, rows=[row("a"), row("b", room="room_other")])
    calls = []
    inner = fake_gate({"a": g([[1, 2]])})
    def gate(p, t):
        calls.append(p)
        return inner(p, t)
    ot_gate.run(conf, gate_fn=gate)
    ot_gate.run(conf, gate_fn=gate)
    assert len(calls) == 1
    assert len(lines(os.path.join(conf["dir"], "gate-decisions.jsonl"))) == 1
    # a new manifest row is picked up on the next run, the old one is not redone
    with open(conf["manifest"], "a") as f:
        f.write(json.dumps(row("c")) + "\n")
    ot_gate.run(conf, gate_fn=fake_gate({"a": g([[1, 2]]), "c": g([])}))
    assert [r["chunk_id"] for r in lines(os.path.join(conf["dir"], "gate-decisions.jsonl"))] == ["bc_a", "bc_c"]


def test_perms_dir_0700_file_0600(tmp_path):
    conf = mk_conf(tmp_path, rows=[row("a")])
    ot_gate.run(conf, gate_fn=fake_gate({"a": g([[1, 2]])}))
    assert stat.S_IMODE(os.stat(conf["dir"]).st_mode) == 0o700
    assert stat.S_IMODE(os.stat(os.path.join(conf["dir"], "gate-decisions.jsonl")).st_mode) == 0o600


def test_gate_force_send_all_turns_skip_into_send_all(tmp_path):
    conf = mk_conf(tmp_path, force=True, rows=[row("a")])
    ot_gate.run(conf, gate_fn=fake_gate({"a": g([])}))
    r = lines(os.path.join(conf["dir"], "gate-decisions.jsonl"))[0]
    assert r["decision"] == "send_all" and r["forced"] is True


# ---- sender --------------------------------------------------------------------------------------------------------

def put_decisions(conf, decs):
    os.makedirs(conf["dir"], mode=0o700, exist_ok=True)
    ot_gate.append_lines(os.path.join(conf["dir"], "gate-decisions.jsonl"), decs)


def dec(i, decision="send_segments", segs=((10.0, 20.0),), raw=300.0, started="2026-10-30T04:00:00.000Z"):
    return {"chunk_id": "bc_%s" % i, "decision": decision, "segments": [list(s) for s in segs], "raw_s": raw,
            "started_at": started, "error": None}


NOW = lambda: dt.datetime(2026, 10, 30, 6, 0, tzinfo=UTC)   # 11:30 IST, 30 Oct


def test_sender_skips_skip_decisions_and_is_idempotent(tmp_path):
    conf = mk_conf(tmp_path)
    put_decisions(conf, [dec("a"), dec("b", decision="skip", segs=())])
    s1 = ot_send.run(conf, now_fn=NOW)
    s2 = ot_send.run(conf, now_fn=NOW)
    out = lines(os.path.join(conf["dir"], "dry-send.jsonl"))
    assert s1["chunks"] == 1 and s2["chunks"] == 0 and [o["chunk_id"] for o in out] == ["bc_a"]
    o = out[0]
    assert o["block_s"] == 10.6 and o["est_inr"] == round(10.6 / 60 * 0.49, 4) and o["dry"] is True
    assert o["offsets"] == [[0.0, 10.6, 9.7]] and o["mode"] == "send_segments" and o["day_ist"] == "2026-10-30"


def test_send_all_mode_and_send_all_decision_send_whole_chunk(tmp_path):
    conf = mk_conf(tmp_path, mode="send_all")
    put_decisions(conf, [dec("a")])
    ot_send.run(conf, now_fn=NOW)
    out = lines(os.path.join(conf["dir"], "dry-send.jsonl"))
    assert abs(sum(o["block_s"] for o in out) - 300.0) < 1e-6 and len(out) == 11 and out[0]["mode"] == "send_all"
    conf2 = mk_conf(tmp_path / "x", mode="send_segments")      # error fail-open decision also sends whole chunk
    put_decisions(conf2, [dec("e", decision="send_all", segs=(), raw=60.0)])
    ot_send.run(conf2, now_fn=NOW)
    out2 = lines(os.path.join(conf2["dir"], "dry-send.jsonl"))
    assert abs(sum(o["block_s"] for o in out2) - 60.0) < 1e-6


def test_force_send_all_bypasses_gate_skip(tmp_path):
    conf = mk_conf(tmp_path, force=True)
    put_decisions(conf, [dec("a", decision="skip", segs=(), raw=57.0)])
    ot_send.run(conf, now_fn=NOW)
    out = lines(os.path.join(conf["dir"], "dry-send.jsonl"))
    assert out and all(o["forced"] and o["mode"] == "send_all" for o in out)
    assert abs(sum(o["block_s"] for o in out) - 57.0) < 1e-6


def test_daily_cap_stops_and_logs_then_resets_next_ist_day(tmp_path):
    conf = mk_conf(tmp_path)
    # each chunk: one 28.5 s block -> INR 0.2327; cap 0.5 allows two chunks
    put_decisions(conf, [dec(i, segs=((0.0, 27.9),), started="2026-10-30T04:0%d:00.000Z" % i) for i in range(5)])
    s = ot_send.run(conf, cap=0.5, now_fn=NOW)
    assert s["chunks"] == 2 and s["stopped"] is True
    ev = lines(os.path.join(conf["dir"], "sender-events.jsonl"))
    assert len(ev) == 1 and ev[0]["event"] == "daily_cap_stop" and ev[0]["day_ist"] == "2026-10-30" and ev[0]["next_chunk_id"] == "bc_2"
    ot_send.run(conf, cap=0.5, now_fn=NOW)                       # same day: still stopped, no duplicate stop event
    assert len(lines(os.path.join(conf["dir"], "dry-send.jsonl"))) == 2
    assert len(lines(os.path.join(conf["dir"], "sender-events.jsonl"))) == 1
    nxt = lambda: dt.datetime(2026, 10, 30, 19, 0, tzinfo=UTC)   # 00:30 IST on 31 Oct
    s = ot_send.run(conf, cap=0.5, now_fn=nxt)
    assert s["chunks"] == 2 and s["day_ist"] == "2026-10-31"


def test_ist_day_boundary():
    assert ot_send.ist_day(dt.datetime(2026, 10, 30, 18, 29, tzinfo=UTC)) == "2026-10-30"
    assert ot_send.ist_day(dt.datetime(2026, 10, 30, 18, 30, tzinfo=UTC)) == "2026-10-31"


def test_dry_mode_writes_no_audio_or_text_and_never_opens_audio(tmp_path, monkeypatch):
    conf = mk_conf(tmp_path)
    put_decisions(conf, [dec("a")])
    opened = []
    real_open = open
    def spy(p, *a, **k):
        opened.append(str(p))
        return real_open(p, *a, **k)
    monkeypatch.setattr("builtins.open", spy)
    ot_send.run(conf, now_fn=NOW)
    monkeypatch.undo()
    assert not any(p.endswith(".webm") for p in opened)
    allowed = {"chunk_id", "block_idx", "n_blocks", "block_s", "offsets", "est_inr", "mode", "forced", "dry", "backlog", "ts_utc", "day_ist"}
    for o in lines(os.path.join(conf["dir"], "dry-send.jsonl")):
        assert set(o) == allowed
    assert not any(f.endswith((".webm", ".wav", ".txt")) for f in os.listdir(conf["dir"]) if f != "since.txt")


# ---- live send (mocked transport + ffmpeg) -------------------------------------------------------------------------

class FakeProc:
    def __init__(self, n):
        self.returncode, self.stdout = 0, b"\0" * n


def fake_ffmpeg(cmd):
    t = float(cmd[cmd.index("-t") + 1])
    return FakeProc(int(round(t * 16000)) * 2)


class Post:
    """Scripted transport: replies is a list (consumed in order, last repeats) of (status, body, err) or an exception."""
    def __init__(self, replies=None, words=False):
        self.replies, self.calls, self.words, self.sizes = replies, 0, words, []

    def __call__(self, wav, model, mode):
        self.sizes.append(len(wav))
        self.modes = (model, mode)
        r = self.replies[min(self.calls, len(self.replies) - 1)] if self.replies else (200, self.ok(), None)
        self.calls += 1
        if isinstance(r, Exception):
            raise r
        return r

    def ok(self):
        body = {"request_id": "rid_%d" % self.calls, "transcript": "t%d" % self.calls, "language_code": "hi-IN"}
        if self.words:
            body["timestamps"] = {"words": ["a", "b", "c"], "start_time_seconds": [0.5, 1.0, 3.0],
                                  "end_time_seconds": [0.9, 1.5, 3.4]}
        return body


def live_env(tmp_path, monkeypatch, n=1, **kw):
    conf = mk_conf(tmp_path, rows=[row(i) for i in range(n)], **kw)
    for i in range(n):
        pth = os.path.join(conf["tapes"], "room_a", "x_%s.webm" % i)
        os.makedirs(os.path.dirname(pth), exist_ok=True)
        open(pth, "wb").write(b"x")
    monkeypatch.setenv("OT_GATE_LEDGER_DIR", str(tmp_path / "ledger"))
    return conf


def at(h):
    return lambda: dt.datetime(2026, 10, 30, h, 0, tzinfo=UTC)


def live(conf, post, now=NOW, **kw):
    kw.setdefault("sleep", lambda s: None)
    return ot_send.run(conf, dry=False, now_fn=now, post_fn=post, run_ffmpeg=fake_ffmpeg, **kw)


def sent(conf):
    return lines(os.path.join(conf["dir"], "sent.jsonl"))


def test_live_stitches_offsets_into_chunk_time_with_word_timestamps(tmp_path, monkeypatch):
    conf = live_env(tmp_path, monkeypatch)
    put_decisions(conf, [dec("0", segs=((10.0, 12.0), (20.0, 22.0)))])   # two parts in one block
    post = Post(words=True)
    s = live(conf, post)
    assert s["chunks"] == 1 and s["blocks"] == 1 and post.modes == ("saaras:v4", "codemix")
    out = sent(conf)
    assert len(out) == 1 and out[0]["ok"] is True and out[0]["request_id"] == "rid_0" and out[0]["attempts"] == 1
    assert out[0]["offsets"] == [[0.0, 2.6, 9.7], [2.6, 5.2, 19.7]]
    assert "text" not in json.dumps(out[0]) and "transcript" not in out[0]
    tf = os.path.join(conf["dir"], "transcripts", "2026-10-30", "bc_0.json")
    doc = json.load(open(tf))
    assert doc["complete"] and doc["stt_model"] == "saaras:v4" and doc["stt_mode"] == "codemix"
    assert doc["stitched"] == [{"t0_s": 10.2, "t1_s": 11.2, "text": "a b", "lang": "hi-IN"},
                               {"t0_s": 20.1, "t1_s": 20.5, "text": "c", "lang": "hi-IN"}]
    st = doc["stitched"]
    assert st[0]["lang"] == "hi-IN" and doc["blocks"][0]["response"]["request_id"] == "rid_0"
    assert stat.S_IMODE(os.stat(tf).st_mode) == 0o600 and stat.S_IMODE(os.stat(conf["dir"] + "/sent.jsonl").st_mode) == 0o600
    assert stat.S_IMODE(os.stat(conf["dir"] + "/tmp").st_mode) == 0o700
    led = [x for x in lines(str(tmp_path / "ledger" / "2026-10-30.jsonl")) if x.get("phase") != "start"]
    assert led[0]["schema"] == "sarvam.ledger.job.v1" and led[0]["caller"] == "ot-drain" and led[0]["job_id"] == "rid_0" \
        and led[0]["audio_s"] == 5.2 and led[0]["ref"] == "ot-drain:bc_0:0"
    assert post.sizes == [44 + int(round(5.2 * 16000)) * 2]          # wav header + exactly the two parts, in order


def test_live_without_timestamps_maps_block_start_and_end(tmp_path, monkeypatch):
    conf = live_env(tmp_path, monkeypatch)
    put_decisions(conf, [dec("0", segs=((10.0, 12.0), (20.0, 22.0)))])
    live(conf, Post())
    doc = json.load(open(os.path.join(conf["dir"], "transcripts", "2026-10-30", "bc_0.json")))
    assert doc["stitched"] == [{"t0_s": 9.7, "t1_s": 22.3, "text": "t0", "lang": "hi-IN"}]


def test_stitch_words_group_per_part():
    offs = [[0.0, 2.6, 9.7], [2.6, 5.2, 19.7]]
    resp = {"language_code": "en-IN", "timestamps": {"words": ["a", "b", "c"], "start_time_seconds": [0.5, 1.0, 3.0],
                                                     "end_time_seconds": [0.9, 1.5, 3.4]}}
    assert ot_send.stitch_block(offs, 5.2, resp) == [
        {"t0_s": 10.2, "t1_s": 11.2, "text": "a b", "lang": "en-IN"},
        {"t0_s": 20.1, "t1_s": 20.5, "text": "c", "lang": "en-IN"}]


def test_live_retries_429_5xx_timeout_then_succeeds(tmp_path, monkeypatch):
    conf = live_env(tmp_path, monkeypatch)
    put_decisions(conf, [dec("0")])
    post = Post([(429, None, "slow"), TimeoutError("t"), (503, None, "x"), (200, {"request_id": "r", "transcript": "x"}, None)])
    sleeps = []
    live(conf, post, sleep=sleeps.append)
    assert post.calls == 3 and sleeps == [2.0, 4.0]       # 3 attempts max: 429, timeout, 503 -> gave up this run
    o = sent(conf)[0]
    assert o["ok"] is False and o["attempts"] == 3 and o["http_status"] == 503
    live(conf, post, now=at(7))                           # next run: attempt 1 gets the 200
    assert sent(conf)[-1]["ok"] is True and sent(conf)[-1]["attempts"] == 1


def test_live_other_4xx_is_not_retried_and_gives_up_after_three_runs(tmp_path, monkeypatch):
    conf = live_env(tmp_path, monkeypatch)
    put_decisions(conf, [dec("0")])
    post = Post([(400, None, "bad request")])
    for h in (6, 7, 8, 9, 10):
        live(conf, post, now=at(h))
    assert post.calls == 3                                # one attempt per run, 3 runs, then not retried
    assert all(r["attempts"] == 1 and r["ok"] is False for r in sent(conf)) and len(sent(conf)) == 3
    ev = lines(os.path.join(conf["dir"], "sender-events.jsonl"))
    assert [e["event"] for e in ev] == ["send_failed"] and ev[0]["chunk_id"] == "bc_0"
    assert not os.path.exists(os.path.join(conf["dir"], "transcripts"))


def test_live_partial_block_resume_sends_only_missing_blocks(tmp_path, monkeypatch):
    conf = live_env(tmp_path, monkeypatch)
    put_decisions(conf, [dec("0", segs=((10.0, 20.0), (40.0, 60.0)))])    # 2 blocks of 10.6 + 20.6? -> one block 31.2 > 28.5: 2 blocks
    post = Post([(200, {"request_id": "r0", "transcript": "a"}, None), (400, None, "no")])
    s1 = live(conf, post)
    assert s1["chunks"] == 0 and [(r["block_idx"], r["ok"]) for r in sent(conf)] == [(0, True), (1, False)]
    doc = json.load(open(os.path.join(conf["dir"], "transcripts", "2026-10-30", "bc_0.json")))
    assert doc["complete"] is False and len(doc["blocks"]) == 1
    post2 = Post([(200, {"request_id": "r1", "transcript": "b"}, None)])
    s2 = live(conf, post2, now=at(7))
    assert post2.calls == 1 and s2["chunks"] == 1
    doc = json.load(open(os.path.join(conf["dir"], "transcripts", "2026-10-30", "bc_0.json")))
    assert doc["complete"] is True and [b["block_idx"] for b in doc["blocks"]] == [0, 1] and len(doc["stitched"]) == 2
    post3 = Post()
    live(conf, post3, now=at(8))
    assert post3.calls == 0                                # idempotent: all blocks ok, never again


def test_live_cap_stop_mid_run_sends_whole_chunks_only(tmp_path, monkeypatch):
    conf = live_env(tmp_path, monkeypatch, n=3)
    put_decisions(conf, [dec(i, segs=((10.0, 20.0),)) for i in range(3)])   # 10.6 s each = 0.0866 INR
    post = Post()
    s = live(conf, post, cap=0.2)                         # two chunks fit (0.173), the third would reach 0.26
    assert s["chunks"] == 2 and s["stopped"] is True and post.calls == 2
    ev = lines(os.path.join(conf["dir"], "sender-events.jsonl"))
    assert [e["event"] for e in ev] == ["daily_cap_stop"] and ev[0]["backlog"] is False
    s2 = live(conf, Post(), now=at(7), cap=0.2)           # same IST day: cum counts the ok lines, still stopped, no second event
    assert s2["chunks"] == 0 and len(lines(os.path.join(conf["dir"], "sender-events.jsonl"))) == 1


def test_live_failed_attempts_cost_nothing_toward_cap(tmp_path, monkeypatch):
    conf = live_env(tmp_path, monkeypatch)
    put_decisions(conf, [dec("0")])
    live(conf, Post([(500, None, "x")]))
    s = live(conf, Post(), now=at(7))
    assert s["chunks"] == 1 and s["cum_inr"] == round(10.6 / 60 * 0.49, 4)


def test_live_send_all_kill_switch_works_on_the_live_path(tmp_path, monkeypatch):
    conf = live_env(tmp_path, monkeypatch, force=True)
    put_decisions(conf, [dec("0", decision="skip", segs=(), raw=57.0)])
    post = Post()
    live(conf, post)
    out = sent(conf)
    assert len(out) == 2 and all(o["forced"] and o["mode"] == "send_all" for o in out)
    assert abs(sum(o["block_s"] for o in out) - 57.0) < 1e-6 and post.calls == 2


def test_live_skip_decisions_are_never_sent(tmp_path, monkeypatch):
    conf = live_env(tmp_path, monkeypatch)
    put_decisions(conf, [dec("0", decision="skip", segs=())])
    post = Post()
    assert live(conf, post)["chunks"] == 0 and post.calls == 0


def test_live_missing_audio_is_a_failed_block_not_a_crash(tmp_path, monkeypatch):
    conf = live_env(tmp_path, monkeypatch)
    os.remove(os.path.join(conf["tapes"], "room_a", "x_0.webm"))
    put_decisions(conf, [dec("0")])
    post = Post()
    live(conf, post)
    assert post.calls == 0 and sent(conf)[0]["ok"] is False and sent(conf)[0]["error"] == "audio_missing"


def test_live_never_writes_under_tape_dir_and_uses_one_tmp_file(tmp_path, monkeypatch):
    conf = live_env(tmp_path, monkeypatch)
    put_decisions(conf, [dec("0", segs=((10.0, 20.0), (40.0, 60.0)))])
    before = sorted(os.listdir(os.path.join(conf["tapes"], "room_a")))
    live(conf, Post())
    assert sorted(os.listdir(os.path.join(conf["tapes"], "room_a"))) == before
    assert sorted(os.listdir(os.path.join(conf["dir"], "tmp"))) == ["block.wav", ]


def test_dry_path_writes_no_sent_file_and_needs_no_transport(tmp_path):
    conf = mk_conf(tmp_path)
    put_decisions(conf, [dec("a")])
    ot_send.run(conf, now_fn=NOW)
    assert not os.path.exists(os.path.join(conf["dir"], "sent.jsonl"))
    assert not os.path.exists(os.path.join(conf["dir"], "tmp"))


# ---- round 2 fixes (OTLIVE-OREF F1-F5) -----------------------------------------------------------------------------

def test_f1_transcripts_dir_is_0700_under_umask_022(tmp_path, monkeypatch):
    conf = live_env(tmp_path, monkeypatch)
    put_decisions(conf, [dec("0")])
    old = os.umask(0o022)
    try:
        live(conf, Post())
    finally:
        os.umask(old)
    root = os.path.join(conf["dir"], "transcripts")
    assert stat.S_IMODE(os.stat(root).st_mode) == 0o700
    assert stat.S_IMODE(os.stat(os.path.join(root, "2026-10-30")).st_mode) == 0o700


def test_f2_crash_in_post_leaves_a_start_ledger_line_without_finish(tmp_path, monkeypatch):
    conf = live_env(tmp_path, monkeypatch)
    put_decisions(conf, [dec("0")])

    def boom(wav, model, mode):
        raise KeyboardInterrupt()
    with pytest.raises(KeyboardInterrupt):
        live(conf, boom)
    led = lines(str(tmp_path / "ledger" / "2026-10-30.jsonl"))
    assert len(led) == 1 and led[0]["phase"] == "start" and led[0]["est_inr"] == 0.0 and led[0]["finished_at"] is None
    assert led[0]["ref"] == "ot-drain:bc_0:0"
    assert not os.path.exists(os.path.join(conf["dir"], "sent.jsonl"))


def test_f3_zero_length_chunk_gets_exactly_one_sent_line_across_runs(tmp_path, monkeypatch):
    conf = live_env(tmp_path, monkeypatch)
    put_decisions(conf, [dec("0", decision="send_segments", segs=((10.0, 10.0),), raw=300.0)])   # degenerate -> no blocks
    post = Post()
    for h in (6, 7, 8):
        live(conf, post, now=at(h))
    out = sent(conf)
    assert len(out) == 1 and out[0]["n_blocks"] == 0 and out[0]["ok"] is True and post.calls == 0


def test_f4_unparsable_2xx_is_called_once_per_run_and_recorded_bad_body(tmp_path, monkeypatch):
    conf = live_env(tmp_path, monkeypatch)
    put_decisions(conf, [dec("0")])
    post = Post([(200, None, "bad_json")])
    live(conf, post)
    assert post.calls == 1
    o = sent(conf)[0]
    assert o["ok"] is False and o["error"] == "bad_body" and o["attempts"] == 1 and o["http_status"] == 200


def test_f5_after_daily_cap_stop_a_later_same_day_run_sends_nothing(tmp_path, monkeypatch):
    conf = live_env(tmp_path, monkeypatch, n=2)
    put_decisions(conf, [dec("0", segs=((10.0, 70.0),))])          # ~61 s = 0.50 INR: over the 0.1 cap
    post = Post()
    s1 = live(conf, post, cap=0.1)
    assert s1["stopped"] is True and post.calls == 0
    put_decisions(conf, [dec("1", segs=((10.0, 11.0),), started="2026-10-30T05:00:00.000Z")])   # newer, 0.02 INR: would fit
    s2 = live(conf, post, now=at(7), cap=0.1)
    assert post.calls == 0 and s2["chunks"] == 0 and not os.path.exists(os.path.join(conf["dir"], "sent.jsonl"))
    live(conf, post, now=lambda: dt.datetime(2026, 10, 30, 19, 0, tzinfo=UTC), cap=0.1)   # 00:30 IST 31 Oct: resumes
    assert post.calls == 1


# ---- integration (real gate, 2 real chunks) ------------------------------------------------------------------------

@pytest.mark.integration
@pytest.mark.skipif(os.environ.get("OT_DRAIN_IT") != "1", reason="set OT_DRAIN_IT=1 on a host with the tapes and the gate venv")
def test_real_gate_on_two_chunks(tmp_path):
    conf = ot_gate.env_conf()
    conf["dir"] = str(tmp_path / "gate")
    conf["rooms"] = ["room_mah3aspr"]
    res = ot_gate.run(conf, limit=2)
    assert len(res) == 2
    for r in res:
        assert r["error"] is None, r["error"]
        assert r["decision"] in ("skip", "send_segments", "send_rescue") and len(r["model_sha256"]) == 64


# ---- refuter fixes (F1-F3) -----------------------------------------------------------------------------------------

def test_f1_lock_busy_returns_complete_result_and_main_exits_0(tmp_path, monkeypatch, capsys):
    import fcntl
    conf = mk_conf(tmp_path)
    put_decisions(conf, [dec("a")])
    held = os.open(os.path.join(conf["dir"], ".send.lock"), os.O_CREAT | os.O_RDWR, 0o600)
    fcntl.flock(held, fcntl.LOCK_EX)
    try:
        s = ot_send.run(conf, now_fn=NOW)
        for k in ("chunks", "blocks", "stopped", "day_ist", "cum_inr"):
            assert k in s
        assert s["chunks"] == 0 and s["lock_busy"] is True
        monkeypatch.setattr(ot_send, "env_conf", lambda: conf)
        monkeypatch.delenv("OT_GATE_DRY", raising=False)
        assert ot_send.main([]) == 0
        assert "lock_busy" in capsys.readouterr().err
    finally:
        os.close(held)
    assert not os.path.exists(os.path.join(conf["dir"], "dry-send.jsonl"))


def test_f2_error_row_without_duration_is_never_a_done_line(tmp_path):
    r = row("a")
    del r["duration_ms"]
    conf = mk_conf(tmp_path, rows=[r])
    ot_gate.run(conf, gate_fn=fake_gate({"a": RuntimeError("boom")}))
    d = lines(os.path.join(conf["dir"], "gate-decisions.jsonl"))[0]
    assert d["decision"] == "send_all" and d["raw_s"] == 0.0
    ot_send.run(conf, now_fn=NOW, probe_fn=lambda p: None)
    ot_send.run(conf, now_fn=NOW, probe_fn=lambda p: None)
    assert not os.path.exists(os.path.join(conf["dir"], "dry-send.jsonl"))          # still pending, no done line
    ev = lines(os.path.join(conf["dir"], "sender-events.jsonl"))
    assert [e["event"] for e in ev] == ["needs_duration"] and ev[0]["chunk_id"] == "bc_a"   # logged once
    seen = []
    s = ot_send.run(conf, now_fn=NOW, probe_fn=lambda p: seen.append(p) or 57.0)    # duration found -> sent whole
    out = lines(os.path.join(conf["dir"], "dry-send.jsonl"))
    assert s["chunks"] == 1 and abs(sum(o["block_s"] for o in out) - 57.0) < 1e-6 and seen[0].endswith("x_a.webm")


def test_f2_one_held_chunk_does_not_block_the_next(tmp_path):
    r = row("a", started="2026-10-30T03:00:00.000Z")
    del r["duration_ms"]
    conf = mk_conf(tmp_path, rows=[r, row("b")])
    put_decisions(conf, [dict(dec("a", decision="send_all", segs=(), raw=0.0), started_at="2026-10-30T03:00:00.000Z"), dec("b")])
    ot_send.run(conf, now_fn=NOW, probe_fn=lambda p: None)
    assert [o["chunk_id"] for o in lines(os.path.join(conf["dir"], "dry-send.jsonl"))] == ["bc_b"]


def test_f3_cap_uses_unrounded_cost(tmp_path):
    # 57 s send_all = two 28.5 s blocks; exact cost 0.4655, but each block rounds to 0.2327 (sum 0.4654)
    conf = mk_conf(tmp_path, mode="send_all")
    put_decisions(conf, [dec("a", decision="send_all", segs=(), raw=57.0)])
    s = ot_send.run(conf, cap=0.46545, now_fn=NOW)
    assert s["stopped"] is True and s["chunks"] == 0
    s = ot_send.run(conf, cap=0.4655, now_fn=NOW)
    assert s["chunks"] == 1
    assert [o["est_inr"] for o in lines(os.path.join(conf["dir"], "dry-send.jsonl"))] == [0.2327, 0.2327]


# ---- since filter and backlog policy -------------------------------------------------------------------------------

OLD = "2026-10-10T04:00:00.000Z"
NEW = "2026-10-30T04:00:00.000Z"


def gated_ids(conf, **kw):
    ot_gate.run(conf, gate_fn=lambda p, t: g([(10.0, 20.0)]), **kw)
    return [o["chunk_id"] for o in lines(os.path.join(conf["dir"], "gate-decisions.jsonl"))]


def test_since_default_creates_ist_midnight_file_and_reuses_it(tmp_path):
    conf = mk_conf(tmp_path, since=None, rows=[row("old", started=OLD), row("new", started=NEW)])
    ids = gated_ids(conf, now_fn=lambda: dt.datetime(2026, 10, 30, 6, 0, tzinfo=UTC))   # 11:30 IST on 30 Oct
    sp = os.path.join(conf["dir"], "since.txt")
    assert open(sp).read().strip() == "2026-10-30T00:00:00+05:30"
    assert stat.S_IMODE(os.stat(sp).st_mode) == 0o600
    assert ids == ["bc_new"]
    # a later day does not move the file: history stays history
    gated_ids(conf, now_fn=lambda: dt.datetime(2026, 11, 5, 6, 0, tzinfo=UTC))
    assert open(sp).read().strip() == "2026-10-30T00:00:00+05:30"


def test_explicit_since_overrides_and_rewrites_file(tmp_path):
    conf = mk_conf(tmp_path, since=None, rows=[row("old", started=OLD), row("new", started=NEW)])
    gated_ids(conf, now_fn=lambda: dt.datetime(2026, 10, 30, 6, 0, tzinfo=UTC))
    conf2 = dict(conf, since="2026-10-01T00:00:00")          # no offset -> IST
    ids = gated_ids(conf2)
    assert open(os.path.join(conf["dir"], "since.txt")).read().strip() == "2026-10-01T00:00:00+05:30"
    assert ids == ["bc_new", "bc_old"]
    with pytest.raises(ValueError):
        ot_gate.run(dict(conf, since="not-a-date"), gate_fn=lambda p, t: g([]))


def test_backlog_excluded_by_default_in_gate_and_sender(tmp_path):
    conf = mk_conf(tmp_path, rows=[row("old", started=OLD), row("new", started=NEW)], since="2026-10-30T00:00:00+05:30")
    assert gated_ids(conf) == ["bc_new"]
    conf2 = dict(conf, since="2026-10-30T00:00:00+05:30")
    put_decisions(conf2, [dec("old", started=OLD)])           # an old decision exists (earlier install)
    s = ot_send.run(conf2, now_fn=NOW)
    out = lines(os.path.join(conf["dir"], "dry-send.jsonl"))
    assert [o["chunk_id"] for o in out] == ["bc_new"] and s["chunks"] == 1 and not out[0]["backlog"]
    ot_send.run(conf2, now_fn=NOW)                             # idempotent
    assert len(lines(os.path.join(conf["dir"], "dry-send.jsonl"))) == 1


def test_backlog_mode_orders_live_newest_first_then_backlog_oldest_first(tmp_path):
    rows = [row("o1", started="2026-10-10T04:00:00.000Z"), row("o2", started="2026-10-11T04:00:00.000Z"),
            row("n1", started="2026-10-30T04:00:00.000Z"), row("n2", started="2026-10-30T05:00:00.000Z")]
    conf = mk_conf(tmp_path, rows=rows, since="2026-10-30T00:00:00+05:30", backlog=True)
    ids = gated_ids(conf)
    assert ids == ["bc_n2", "bc_n1", "bc_o1", "bc_o2"]
    dl = {o["chunk_id"]: o["backlog"] for o in lines(os.path.join(conf["dir"], "gate-decisions.jsonl"))}
    assert dl == {"bc_n2": False, "bc_n1": False, "bc_o1": True, "bc_o2": True}
    ot_send.run(conf, now_fn=NOW)
    assert [o["chunk_id"] for o in lines(os.path.join(conf["dir"], "dry-send.jsonl"))] == ["bc_n2", "bc_n1", "bc_o1", "bc_o2"]


def test_gate_limit_spends_on_live_before_backlog(tmp_path):
    rows = [row("o1", started=OLD), row("n1", started=NEW)]
    conf = mk_conf(tmp_path, rows=rows, since="2026-10-30T00:00:00+05:30", backlog=True)
    ot_gate.run(conf, gate_fn=lambda p, t: g([(10.0, 20.0)]), limit=1)
    assert [o["chunk_id"] for o in lines(os.path.join(conf["dir"], "gate-decisions.jsonl"))] == ["bc_n1"]


def test_backlog_cap_is_separate_from_live_cap(tmp_path):
    conf = mk_conf(tmp_path, since="2026-10-30T00:00:00+05:30", backlog=True)
    # each chunk = one 28.5 s block -> INR 0.2327
    put_decisions(conf, [dec("n%d" % i, segs=((0.0, 27.9),), started="2026-10-30T04:0%d:00.000Z" % i) for i in range(2)] +
                  [dec("o%d" % i, segs=((0.0, 27.9),), started="2026-10-1%dT04:00:00.000Z" % i) for i in range(5)])
    s = ot_send.run(conf, cap=0.5, backlog_cap=0.5, now_fn=NOW)
    assert s["chunks"] == 4 and s["stopped"] is True
    out = lines(os.path.join(conf["dir"], "dry-send.jsonl"))
    assert [o["backlog"] for o in out] == [False, False, True, True]
    assert abs(s["cum_inr"] - 0.4606) < 1e-3 and abs(s["backlog_cum_inr"] - 0.4606) < 1e-3
    ev = lines(os.path.join(conf["dir"], "sender-events.jsonl"))
    assert len(ev) == 1 and ev[0]["backlog"] is True and ev[0]["cap_inr"] == 0.5 and ev[0]["next_chunk_id"] == "bc_o2"
    ot_send.run(conf, cap=0.5, backlog_cap=0.5, now_fn=NOW)    # same day: no duplicate stop event, nothing more sent
    assert len(lines(os.path.join(conf["dir"], "dry-send.jsonl"))) == 4
    assert len(lines(os.path.join(conf["dir"], "sender-events.jsonl"))) == 1


def test_live_cap_stop_holds_backlog_and_backlog_spend_never_eats_live_cap(tmp_path):
    conf = mk_conf(tmp_path, since="2026-10-30T00:00:00+05:30", backlog=True)
    put_decisions(conf, [dec("n%d" % i, segs=((0.0, 27.9),), started="2026-10-30T04:0%d:00.000Z" % i) for i in range(3)] +
                  [dec("o0", segs=((0.0, 27.9),), started=OLD)])
    s = ot_send.run(conf, cap=0.3, backlog_cap=10.0, now_fn=NOW)
    out = lines(os.path.join(conf["dir"], "dry-send.jsonl"))
    assert [o["chunk_id"] for o in out] == ["bc_n2"] and s["stopped"] is True    # backlog waits behind unfinished live
    ev = lines(os.path.join(conf["dir"], "sender-events.jsonl"))
    assert len(ev) == 1 and ev[0]["backlog"] is False


# ---- rescue pass (second look at skipped chunks) -----------------------------------------------------------------------

def rg(main_segs, resc_segs, dur=300.0):
    """Fake gate result carrying the rescue key the real runner supplies (same probabilities, no second pass)."""
    d = g(main_segs, dur)
    d["rescue"] = {"threshold": 0.2, "speech_s": sum(b - a for a, b in resc_segs), "segments": resc_segs}
    return d


def test_rescue_skip_becomes_send_rescue_at_0_2(tmp_path):
    conf = dict(mk_conf(tmp_path, rows=[row("a"), row("b"), row("c")]), rescue_threshold=0.2)
    gate = fake_gate({"a": rg([], [[5.0, 8.0]]), "b": rg([], []), "c": rg([[1.0, 4.0]], [[1.0, 6.0]])})
    ot_gate.run(conf, gate_fn=gate)
    d = {r["chunk_id"]: r for r in lines(os.path.join(conf["dir"], "gate-decisions.jsonl"))}
    a = d["bc_a"]
    assert a["decision"] == "send_rescue" and a["segments"] == [[5.0, 8.0]] and a["rule"] == "rescue@0.2"
    assert a["main_speech_s"] == 0.0 and a["rescue_speech_s"] == 3.0 and a["n_segments"] == 1
    assert d["bc_b"]["decision"] == "skip" and d["bc_b"]["rescue_speech_s"] == 0.0     # still skipped, but checked
    assert d["bc_c"]["decision"] == "send_segments" and "rescue_speech_s" not in d["bc_c"]  # passed chunks untouched


def test_rescue_off_when_threshold_zero(tmp_path):
    conf = dict(mk_conf(tmp_path, rows=[row("a")]), rescue_threshold=0)
    ot_gate.run(conf, gate_fn=fake_gate({"a": rg([], [[5.0, 8.0]])}))
    r = lines(os.path.join(conf["dir"], "gate-decisions.jsonl"))[0]
    assert r["decision"] == "skip" and "rescue_speech_s" not in r and r["rule"] == "any_speech"


def test_rescue_falls_back_to_gate_fn_at_rescue_threshold(tmp_path):
    conf = dict(mk_conf(tmp_path, rows=[row("a")]), rescue_threshold=0.2)
    seen = []

    def gate(path, thr):
        seen.append(thr)
        return g([] if thr == 0.5 else [[2.0, 4.0]])
    ot_gate.run(conf, gate_fn=gate)
    assert seen == [0.5, 0.2]
    assert lines(os.path.join(conf["dir"], "gate-decisions.jsonl"))[0]["decision"] == "send_rescue"


def test_rescue_sent_like_segments_ledger_and_cap_carry_variant(tmp_path, monkeypatch):
    conf = live_env(tmp_path, monkeypatch, n=1)
    put_decisions(conf, [dict(dec(0, decision="send_rescue", segs=((10.0, 20.0),)), rule="rescue@0.2")])
    s = live(conf, Post())
    assert s["chunks"] == 1
    sl = sent(conf)
    assert sl[0]["variant"] == "rescue" and sl[0]["mode"] == "send_segments" and sl[0]["ok"] is True
    led = [json.loads(x) for f in os.listdir(str(tmp_path / "ledger")) for x in open(str(tmp_path / "ledger" / f))]
    assert led and all(x["variant"] == "rescue" for x in led)
    assert s["cum_inr"] == sl[0]["est_inr"]                      # counted in the same daily cap


def test_rescue_dry_line_carries_variant_and_cap_applies(tmp_path):
    conf = mk_conf(tmp_path)
    put_decisions(conf, [dec(0, decision="send_rescue")])
    ot_send.run(conf, now_fn=NOW)
    assert lines(os.path.join(conf["dir"], "dry-send.jsonl"))[0]["variant"] == "rescue"
    conf2 = mk_conf(tmp_path / "x")
    put_decisions(conf2, [dec(0, decision="send_rescue")])
    s = ot_send.run(conf2, cap=0.01, now_fn=NOW)
    assert s["stopped"] and s["chunks"] == 0


def test_backfill_touches_only_skips_and_is_idempotent(tmp_path):
    conf = dict(mk_conf(tmp_path, rows=[row("a"), row("b"), row("c"), row("old", started="2026-10-01T04:00:00.000Z")]),
                rescue_threshold=0.2)
    put_decisions(conf, [
        dict(dec("a", decision="skip", segs=()), started_at="2026-10-30T04:00:00.000Z", rule="any_speech", speech_s=0.0),
        dict(dec("b"), rule="any_speech", speech_s=10.0),
        dict(dec("c", decision="skip", segs=()), error="Boom"),
        dict(dec("old", decision="skip", segs=(), started="2026-10-01T04:00:00.000Z")),
    ])
    calls = []

    def gate(path, thr):
        calls.append(os.path.basename(path))
        return rg([], [[3.0, 6.0]])
    out = ot_gate.rescue_backfill(conf, "2026-10-20T00:00:00+05:30", gate_fn=gate)
    assert [r["chunk_id"] for r in out] == ["bc_a"] and calls == ["x_a.webm"]   # b passed, c errored, old before since
    assert out[0]["decision"] == "send_rescue" and out[0]["backfill"] is True
    assert ot_gate.rescue_backfill(conf, "2026-10-20T00:00:00+05:30", gate_fn=gate) == [] and len(calls) == 1
    ot_send.run(dict(conf, since="2000-01-01T00:00:00+05:30"), now_fn=NOW)
    sent_rows = lines(os.path.join(conf["dir"], "dry-send.jsonl"))
    assert {r["chunk_id"] for r in sent_rows} == {"bc_a", "bc_b"}              # rescued skip now sent; errored skip is not
    assert [r for r in sent_rows if r["chunk_id"] == "bc_a"][0]["variant"] == "rescue"


def test_backfill_skips_chunk_already_sent_ok_under_force_send_all(tmp_path, monkeypatch):
    """F2 (edge/e1): a skip sent whole under the sender kill switch has an ok row; backfill must not add a rescue plan."""
    conf = live_env(tmp_path, monkeypatch, n=2)
    conf["rescue_threshold"] = 0.2
    put_decisions(conf, [dec(0, decision="skip", segs=(), raw=60.0), dec(1, decision="skip", segs=(), raw=60.0)])
    post = Post()
    live(dict(conf, force_send_all=True), post, limit=1)
    sent_ids = {r["chunk_id"] for r in sent(conf) if r["ok"]}
    assert len(sent_ids) == 1
    calls = []

    def gate(path, thr):
        calls.append(os.path.basename(path))
        return rg([], [[3.0, 6.0]])
    out = ot_gate.rescue_backfill(conf, "2000-01-01T00:00:00+05:30", gate_fn=gate)
    assert [r["chunk_id"] for r in out] == [c for c in ("bc_0", "bc_1") if c not in sent_ids]
    n = post.calls
    live(conf, post)
    assert len([r for r in sent(conf) if r["ok"] and r["chunk_id"] in sent_ids]) == 3  # its 3 whole-chunk blocks, none re-posted
    assert post.calls == n + 1  # only the other chunk's rescue block
