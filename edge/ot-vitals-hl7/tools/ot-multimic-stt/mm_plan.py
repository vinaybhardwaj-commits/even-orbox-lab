"""Which OT3 speech blocks exist on an IST day, and what the roof said in each. Stdlib only (imports the ot-drain packer read-only)."""
import datetime as dt
import glob
import json
import os
import sys

sys.dont_write_bytecode = True
OT_DRAIN = os.path.expanduser(os.environ.get("MM_OT_DRAIN_DIR", "~/oc/ot-drain-main/tools/ot-drain"))
if OT_DRAIN not in sys.path:
    sys.path.insert(0, OT_DRAIN)
import ot_send  # noqa: E402  (pack_segments / plan_chunk / est_inr / send_block: reused, never modified)

IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
H = os.path.expanduser("~")
CONF = {
    "decisions": os.path.expanduser(os.environ.get("MM_DECISIONS", H + "/eta-data/tapes-ot3/ot-gate/gate-decisions.jsonl")),
    "transcripts": os.path.expanduser(os.environ.get("MM_TRANSCRIPTS", H + "/eta-data/tapes-ot3/ot-gate/transcripts")),
    "manifest": os.path.expanduser(os.environ.get("MM_MANIFEST", H + "/eta-data/tapes/manifest.jsonl")),
    "tapes": os.path.expanduser(os.environ.get("MM_TAPES", H + "/eta-data/tapes")),
    "labcap": os.path.expanduser(os.environ.get("MM_LABCAP", H + "/eta-data/ot3-labcap")),
    "out": os.path.expanduser(os.environ.get("MM_OUT", H + "/eta-data/ot3-6mic")),
    "rooms": [r for r in os.environ.get("MM_ROOMS", "room_jwyrr4dc,room_7egw2my6").split(",") if r],
}
# Test windows excluded from every selection (IST).
EXCLUDE_IST = [("2026-11-06T16:30:00", "2026-11-06T17:05:00"), ("2026-11-07T07:16:00", "2026-11-07T07:28:00")]


def parse_utc(s):
    return dt.datetime.strptime(s, "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=dt.timezone.utc)


def ist_day(t):
    return t.astimezone(IST).strftime("%Y-%m-%d")


def day_bounds_utc(day):
    a = dt.datetime.strptime(day, "%Y-%m-%d").replace(tzinfo=IST)
    return a.astimezone(dt.timezone.utc), (a + dt.timedelta(days=1)).astimezone(dt.timezone.utc)


def excluded(t0, t1, windows=EXCLUDE_IST):
    """True if the UTC interval [t0, t1] (aware datetimes) touches an excluded IST window."""
    for a, b in windows:
        wa = dt.datetime.fromisoformat(a).replace(tzinfo=IST)
        wb = dt.datetime.fromisoformat(b).replace(tzinfo=IST)
        if t0 < wb and t1 > wa:
            return True
    return False


def read_jsonl(path):
    out = []
    try:
        with open(path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if line:
                    try:
                        out.append(json.loads(line))
                    except ValueError:
                        pass
    except FileNotFoundError:
        pass
    return out


def manifest_paths(conf=None):
    c = conf or CONF
    return {r["id"]: r for r in read_jsonl(c["manifest"]) if r.get("room_id") in c["rooms"]}


def latest_decisions(conf=None):
    """Latest gate row per chunk (a rescue line supersedes an earlier skip), same rule as ot_send.run."""
    c = conf or CONF
    latest = {}
    for r in read_jsonl(c["decisions"]):
        if r.get("room_id") not in c["rooms"]:
            continue
        if r.get("chunk_id") not in latest or latest[r["chunk_id"]].get("decision") == "skip":
            latest[r["chunk_id"]] = r
    return latest


def roof_words(conf, chunk_id):
    """{block_idx: n_words} of the roof's own Sarvam transcript for a chunk, from any day dir (counts only; no text kept)."""
    c = conf or CONF
    out = {}
    for f in glob.glob(os.path.join(c["transcripts"], "*", chunk_id + ".json")):
        try:
            with open(f, encoding="utf-8") as fh:
                d = json.load(fh)
        except (OSError, ValueError):
            continue
        for b in d.get("blocks") or []:
            resp = b.get("response")
            if isinstance(resp, dict):
                out[b.get("block_idx")] = len((resp.get("transcript") or "").split())
    return out


def speech_in_block(offsets, segments):
    """UNPADDED gated speech seconds of a block: the gate segments (chunk time, merged) intersected with the block's parts
    [chunk_start, chunk_start + part_len). No segments (send_all) -> the whole block."""
    if not segments:
        return round(sum(be - bs for bs, be, _cs in offsets), 3)
    merged = []
    for a, b in sorted([float(a), float(b)] for a, b in segments if float(b) > float(a)):
        if merged and a <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], b)
        else:
            merged.append([a, b])
    tot = 0.0
    for bs, be, cs in offsets:
        lo, hi = cs, cs + (be - bs)
        tot += sum(max(0.0, min(hi, b) - max(lo, a)) for a, b in merged)
    return round(tot, 3)


def day_blocks(day, conf=None, with_words=False):
    """Blocks (the same packing ot-drain sends to Sarvam) of every chunk that started on the IST day, time-ordered.
    -> [{seg_id, chunk_id, day_ist, started_at (ISO), chunk_epoch, block_idx, block_s, offsets, roof_words?, path}]"""
    c = conf or CONF
    lo, hi = day_bounds_utc(day)
    man = manifest_paths(c)
    out = []
    for cid, dec in latest_decisions(c).items():
        if dec.get("decision") not in ("send_segments", "send_rescue") or not dec.get("segments"):
            continue
        st = parse_utc(dec["started_at"])
        if not (lo <= st < hi) or cid not in man:
            continue
        eff, blocks = ot_send.plan_chunk(dec, "send_segments", False)
        words = roof_words(c, cid) if with_words else {}
        for i, b in enumerate(blocks):
            row = {"seg_id": "%s_b%d" % (cid, i), "chunk_id": cid, "day_ist": day, "started_at": dec["started_at"],
                   "chunk_epoch": st.timestamp(), "block_idx": i, "block_s": b["block_s"], "offsets": b["offsets"],
                   "speech_s": speech_in_block(b["offsets"], dec.get("segments")),
                   "path": os.path.join(c["tapes"], man[cid]["path"])}
            if with_words:
                row["roof_words"] = words.get(i)
            out.append(row)
    out.sort(key=lambda r: (r["chunk_epoch"], r["block_idx"]))
    return out


def block_window(blk):
    """UTC interval covered by a block's parts."""
    t0 = blk["chunk_epoch"] + blk["offsets"][0][2]
    t1 = blk["chunk_epoch"] + blk["offsets"][-1][2] + (blk["offsets"][-1][1] - blk["offsets"][-1][0])
    return dt.datetime.fromtimestamp(t0, dt.timezone.utc), dt.datetime.fromtimestamp(t1, dt.timezone.utc)
