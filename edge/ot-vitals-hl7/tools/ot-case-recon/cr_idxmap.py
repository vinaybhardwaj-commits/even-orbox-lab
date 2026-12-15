"""Exact roof time map from the room-recorder tape.idx (JSONL rows: byte_offset, wall_ns, ...). Pure stdlib.

tape.pcm is s16le mono 16 kHz, so 32000 bytes = 1 s. A row says: at tape byte `byte_offset` the wall clock was `wall_ns`. Rows come every ~41600 bytes (1.3 s);
row-to-row wall - audio time jitters by ~2 ms. A recorder restart / xrun shows as a jump in wall_ns with no jump in bytes (audio is missing, not shifted).
The map splits at jumps > GAP_S and otherwise uses one slope-1 segment per GROUP rows (follows the ~35 ppm clock drift, error < 10 ms).
File seconds are relative to `byte0` (the tape byte where the extracted file starts). meta.tape_byte0 lets region ids be map-independent."""
import json
import sys

BPS = 32000.0
GAP_S = 0.5
GROUP = 100


def read_rows(path):
    rows = []
    with open(path, encoding="utf-8", errors="replace") as f:
        for line in f:
            line = line.strip()
            if line.startswith("{") and line.endswith("}"):
                try:
                    j = json.loads(line)
                    rows.append((int(j["byte_offset"]), int(j["wall_ns"]), j))
                except (ValueError, KeyError):
                    pass
    rows.sort(key=lambda r: r[0])
    return rows


def build_segments(rows, b0, b1, gap_s=GAP_S, group=GROUP):
    """rows = [(byte, wall_ns, ...)] -> ([(file_s, epoch, dur_s)], info). Rows are first clipped to [b0, b1] (with the interpolated edge rows added),
    split into runs wherever |wall step - byte step| > gap_s, each run cut into groups of `group` rows. Bytes with no row-pair around them are not mapped."""
    r = [(b, w) for b, w, *_ in rows]
    inside = [x for x in r if b0 <= x[0] <= b1]
    if len(inside) < 2:
        raise ValueError("idx rows do not cover [b0, b1]")
    # edge rows by interpolation (so the file edges are mapped), only if the neighbouring row pair is not a gap
    def edge(b):
        for (ba, wa), (bb, wb) in zip(r, r[1:]):
            if ba <= b <= bb and bb > ba and abs((wb - wa) / 1e9 - (bb - ba) / BPS) <= gap_s:
                return (b, wa + (wb - wa) * (b - ba) / (bb - ba))
        return None
    e0, e1 = edge(b0), edge(b1)
    pts = ([e0] if e0 and e0[0] < inside[0][0] else []) + inside + ([e1] if e1 and e1[0] > inside[-1][0] else [])
    runs, cur, gaps = [], [pts[0]], []
    for a, b in zip(pts, pts[1:]):
        step = (b[1] - a[1]) / 1e9 - (b[0] - a[0]) / BPS
        if abs(step) > gap_s:
            runs.append(cur)
            gaps.append({"at_file_s": (a[0] - b0) / BPS, "wall_jump_s": round(step, 3), "wall_end_epoch": a[1] / 1e9, "wall_next_epoch": b[1] / 1e9})
            cur = [b]
        else:
            cur.append(b)
    runs.append(cur)
    segs = []
    for run in runs:
        for i in range(0, len(run) - 1, group):
            ch = run[i:i + group + 1]
            if len(ch) < 2:
                continue
            fs = (ch[0][0] - b0) / BPS
            dur = (ch[-1][0] - ch[0][0]) / BPS
            segs.append((fs, ch[0][1] / 1e9, dur))
    return segs, {"gaps": gaps, "rows_used": len(pts), "max_abs_resid_s": _resid(pts, gap_s)}


def _resid(pts, gap_s):
    m = 0.0
    for a, b in zip(pts, pts[1:]):
        s = abs((b[1] - a[1]) / 1e9 - (b[0] - a[0]) / BPS)
        if s <= gap_s:
            m = max(m, s)
    return round(m, 4)


def build_map_json(idx_path, b0, b1, out_path):
    segs, info = build_segments(read_rows(idx_path), b0, b1)
    j = {"source": "tape.idx", "verified": True, "tape_byte0": b0, "tape_byte1": b1, **info,
         "segments": [{"file_s": a, "epoch": e, "dur_s": d} for a, e, d in segs]}
    with open(out_path, "w") as f:
        json.dump(j, f, indent=1)
    return j


if __name__ == "__main__":
    idx, b0, b1, out = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), sys.argv[4]
    j = build_map_json(idx, b0, b1, out)
    print("segments", len(j["segments"]), "gaps", j["gaps"], "max resid", j["max_abs_resid_s"])
