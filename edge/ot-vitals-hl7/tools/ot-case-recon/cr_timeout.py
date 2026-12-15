"""Adapter: feed regions.jsonl (roof Sarvam text + exact times) from ot-case-recon into ot-timeout (read-only import, that branch is not edited).

RegionsRoom duck-types ot_timeout.data.Room for the parts of ot_timeout.pipeline that score_case/run_window use:
  name, segments(a, b) -> [(t0, t1, text, lang)] (aware UTC datetimes), coverage(a, b), speech_low_in_sent(a, b), noise_events(...).
Coverage: our roof tape is the capture, so a minute is 'sent' where the tape exists (maps), 'missing' where it has a hole (restart); no gate here ('gated' = 0).
Text: roof Sarvam only, runs of > 3 repeated tokens collapsed, loop regions dropped. Everything is a transcript: output files are *.admin.* only.
CLI:  python3 cr_timeout.py --case-dir D --window 06:00-07:30 [--window 11:50-12:30 ...] [--day 2026-11-09] [--dry]
Needs python3 (stdlib) and the llm-pool token file; text only goes to the t4 llm-pool gateway (as ot-timeout always does)."""
import argparse
import datetime as dt
import glob
import json
import os
import sys

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
OT_TIMEOUT_DIR = os.path.expanduser(os.environ.get("CR_OT_TIMEOUT_DIR", "~/wt/ot-timeout/tools/ot-timeout"))
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))
UTC = dt.timezone.utc


def _clean(text):
    from cr_core import clean_text, is_loop
    if text is None or is_loop(text):
        return None
    t, _ = clean_text(text)
    return t.strip() or None


class RegionsRoom:
    name = "OT3"

    def __init__(self, regions, tape_spans, hole_gaps=(), name="OT3"):
        """regions: dicts with t0, t1 (epoch), dur_s, speech_s_thr, texts{roof:{sarvam}}. tape_spans: [(epoch0, epoch1)] where roof audio exists."""
        self.name = name
        self.segs = []
        self.speech = []
        for r in regions:
            self.speech.append((r["t0"], r["t1"], float(r.get("speech_s_thr") or 0)))
            txt = _clean(((r.get("texts") or {}).get("roof") or {}).get("sarvam"))
            if txt:
                self.segs.append((dt.datetime.fromtimestamp(r["t0"], UTC), dt.datetime.fromtimestamp(r["t1"], UTC), txt, None))
        self.segs.sort()
        self.spans = sorted(tape_spans)

    @staticmethod
    def _e(d):
        return d.timestamp()

    def segments(self, a, b):
        return [s for s in self.segs if s[1] > a and s[0] < b]

    def coverage(self, a, b):
        ea, eb = self._e(a), self._e(b)
        cov = sum(max(0.0, min(eb, y) - max(ea, x)) for x, y in self.spans)
        sp = sum(s * max(0.0, min(eb, t1) - max(ea, t0)) / max(t1 - t0, 1e-6) for t0, t1, s in self.speech if t1 > ea and t0 < eb)
        total = (eb - ea) / 60
        return {"total_min": round(total, 1), "sent_min": round(cov / 60, 1), "gated_min": 0.0,
                "missing_min": round(max(0.0, total - cov / 60), 1), "gate_speech_s": round(sp)}

    def speech_low_in_sent(self, a, b):
        return 0.0

    def noise_events(self, a, b, cls):
        return []

    def noise_end(self):
        return None


def load_room(case_dir):
    """All parts under case_dir (part*/regions.jsonl + part*/roof-map.json)."""
    regs, spans = [], []
    for p in sorted(glob.glob(os.path.join(case_dir, "part[0-9]*", "regions.jsonl"))):
        if "wrongmap" in p:
            continue
        regs += [json.loads(l) for l in open(p, encoding="utf-8") if l.strip()]
        mp = os.path.join(os.path.dirname(p), "roof-map.json")
        if os.path.exists(mp):
            from cr_core import TimeMap
            tm = TimeMap.load(mp)
            spans += [(e, e + d) for _, e, d in tm.seg]
    return RegionsRoom(regs, spans)


def parse_window(day, s):
    a, b = s.split("-")
    f = lambda x: dt.datetime.fromisoformat("%sT%s:00" % (day, x)).replace(tzinfo=IST).astimezone(UTC)
    return f(a), f(b)


def fmt(d):
    return d.astimezone(IST).strftime("%H:%M:%S")


def line_span(room, rec):
    """First/last transcript line actually sent to the scorer for this case (its scoring window holds the padded range; the lines are what counts)."""
    segs = room.segments(*rec["window"])
    return (segs[0][0], segs[-1][0]) if segs else None


def render_md(recs, windows, room=None):
    L = ["# Time Out scoring, OT3 case (ADMIN: transcript quotes, may contain names)", "",
         "Source: roof tape Sarvam saaras:v4 codemix (ot-case-recon regions.jsonl), scored by ot-timeout (read-only import). Windows: " + ", ".join(windows), ""]
    for r in recs:
        L += ["## %s  verdict: %s" % (r["case_id"], r["verdict"]),
              "- case %s -> %s IST; anchor: %s (%s) at %s" % (fmt(r["case_start"]), fmt(r["case_end"]), r["anchor"]["kind"], r["anchor"]["strength"],
                                                              fmt(r["anchor"]["t"]) if r["anchor"].get("t") else "unknown"),
              "- lines sent to the scorer: %d, %s; padded scoring window %s -> %s; coverage (padded window) %s" % (
                  r["n_lines"], ("%s -> %s IST" % tuple(fmt(x) for x in line_span(room, r))) if room is not None and line_span(room, r) else "span unknown",
                  fmt(r["window"][0]), fmt(r["window"][1]), r["coverage"]["scoring_window"]),
              "- missing: %s; flags: %s; pause: %s" % (r.get("missing"), ", ".join(f["type"] for f in r.get("flags", [])) or "none", r.get("time_out_pause"))]
        for k, it in (r.get("items") or {}).items():
            ev = "; ".join("%s \"%s\"" % (fmt(e["t"]), e["quote"][:100]) for e in it["evidence"] if e["verified"])
            L.append("  - %s %s%s" % (k, it["status"], (" — " + ev) if ev else ""))
        L.append("")
    if not recs:
        L.append("No case found in the given windows (no transcript lines or no case identified).")
    return "\n".join(L) + "\n"


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--case-dir", required=True)
    ap.add_argument("--window", action="append", required=True, help="HH:MM-HH:MM IST")
    ap.add_argument("--day", default="2026-11-09")
    ap.add_argument("--dry", action="store_true", help="print the line counts per window, no LLM call")
    a = ap.parse_args(argv)
    room = load_room(a.case_dir)
    wins = [parse_window(a.day, w) for w in a.window]
    if a.dry:
        for (s, e), w in zip(wins, a.window):
            print(w, "lines", len(room.segments(s, e)), room.coverage(s, e))
        return 0
    sys.path.insert(0, OT_TIMEOUT_DIR)
    from ot_timeout import llm, pipeline
    client = llm.PoolClient()
    outdir = os.path.join(a.case_dir, "timeout")
    recs = []
    for (s, e), w in zip(wins, a.window):
        got = pipeline.run_window(room, {"start": s, "end": e, "source": "activity", "booking": None, "status": "activity"}, client, outdir)
        if not got and room.segments(s, e):   # the model found no case in sparse/noisy text: score the whole window as ONE case, flagged
            got = pipeline.run_window(room, {"start": s, "end": e, "source": "ot-expect", "booking": None, "status": "forced"}, client, outdir)
            for r in got:
                r.setdefault("flags", []).append({"type": "FORCED_WINDOW_CASE", "severity": "medium", "detail": "LLM split found no case; window scored as one case"})
        recs += got
    md = render_md(recs, a.window, room)
    p = os.path.join(a.case_dir, "timeout.admin.md")
    fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(md)
    print("wrote", p, "cases", len(recs), "llm calls", client.usage["calls"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
