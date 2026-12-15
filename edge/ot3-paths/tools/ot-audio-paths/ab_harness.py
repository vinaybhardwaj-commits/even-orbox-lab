"""A/B harness: raw OT audio vs the speech path, on OT2 windows already gated by ot-drain. Stages (each in the venv that has its deps):
  select  (any python)                 pick chunks/blocks from gate-decisions.jsonl           -> OUT/plan.json
  speech  (~/venvs/ot-drain: numpy+onnxruntime)  speech path + Silero raw/processed, write wavs  -> OUT/speech.jsonl
  sarvam  (~/.venv-sarvam: requests+google)       send raw/processed blocks via ot-drain's Gateway/send_block -> OUT/sarvam.jsonl
  tone    (~/venvs/ot-vitals: numpy+scipy)       tone path raw vs speech-path audio vs ot-vitals nightly beats -> OUT/tone.jsonl
  report  (any python)                 metrics only -> stdout
Data is KEPT under OUT (default ~/eta-data/ot-audio-paths; never in git): processed wavs, block wavs, Sarvam responses. Audio only
goes to Sarvam through ot-drain's own gateway code (no new route). No transcript text in logs/reports; metrics are chars/words/keys."""
import argparse
import json
import os
import subprocess
import sys
import wave

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
DRAIN = os.environ.get("OT_DRAIN_DIR", os.path.expanduser("~/oc/ot-drain-main/tools/ot-drain"))
GATE_PKG = os.environ.get("OT_GATE_PKG", os.path.expanduser("~/oc/ot-drain-main/tools/ot-speech-gate"))
OUT = os.path.expanduser(os.environ.get("OT_PATHS_OUT", "~/eta-data/ot-audio-paths"))
TAPES = os.path.expanduser("~/eta-data/tapes")
DECISIONS = os.path.join(TAPES, "ot-gate", "gate-decisions.jsonl")
LEDGER_DIR = os.path.expanduser("~/eta-data/sarvam-ledger/ot-audio-paths")
INR_PER_MIN = 0.49
BUDGET_CAP_INR = float(os.environ.get("OT_PATHS_BUDGET_INR", "150"))
SR = 16000


class BudgetStop(Exception):
    pass


class Budget:
    """Persistent INR counter. charge() raises BudgetStop BEFORE a request that would take the total past the cap."""

    def __init__(self, path, cap=BUDGET_CAP_INR):
        self.path, self.cap = path, cap
        try:
            with open(path) as f:
                self.spent = float(json.load(f).get("spent_inr", 0.0))
        except (OSError, ValueError):
            self.spent = 0.0

    def would_exceed(self, inr):
        return self.spent + inr > self.cap + 1e-9

    def charge(self, inr):
        if self.would_exceed(inr):
            raise BudgetStop("budget cap %.2f INR reached at %.4f" % (self.cap, self.spent))
        self.spent += inr
        os.makedirs(os.path.dirname(self.path) or ".", exist_ok=True)
        tmp = self.path + ".tmp"
        with open(tmp, "w") as f:
            json.dump({"spent_inr": round(self.spent, 4), "cap_inr": self.cap}, f)
        os.replace(tmp, self.path)


def est_inr(block_s):
    return block_s / 60.0 * INR_PER_MIN


def jl_read(p):
    try:
        with open(p) as f:
            return [json.loads(l) for l in f if l.strip()]
    except FileNotFoundError:
        return []


def jl_append(p, row):
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "a") as f:
        f.write(json.dumps(row, separators=(",", ":")) + "\n")


def write_wav(path, x):
    import numpy as np
    os.makedirs(os.path.dirname(path), exist_ok=True)
    pcm = (np.clip(x, -1, 1) * 32767).astype("<i2").tobytes()
    with wave.open(path, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes(pcm)


def decode_f32(path):
    import numpy as np
    r = subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-i", path, "-vn", "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
                       capture_output=True, check=True)
    return np.frombuffer(r.stdout, "<f4").astype("float32")


def manifest_paths():
    m = {}
    for r in jl_read(os.path.join(TAPES, "manifest.jsonl")):
        m[r["id"]] = r["path"]
    return m


# ---------------------------------------------------------------- select
def cmd_select(a):
    sys.path.insert(0, DRAIN)
    from ot_send import pack_segments
    mp = manifest_paths()
    rows = [d for d in jl_read(DECISIONS) if d["decision"] == "send_segments" and d["started_at"].startswith(a.day)
            and d["speech_s"] >= a.min_speech_s and d["chunk_id"] in mp]
    rows.sort(key=lambda d: d["started_at"])
    step = max(1, len(rows) // a.n_chunks)
    pick = rows[::step][:a.n_chunks]
    plan = []
    for d in pick:
        blocks = pack_segments(d["segments"], d["raw_s"])
        plan.append({"chunk_id": d["chunk_id"], "started_at": d["started_at"], "path": mp[d["chunk_id"]], "raw_s": d["raw_s"],
                     "segments": d["segments"], "blocks": blocks, "est_inr": round(sum(est_inr(b["block_s"]) for b in blocks) * 2, 4)})
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, "plan.json"), "w") as f:
        json.dump(plan, f)
    print("chunks", len(plan), "blocks", sum(len(p["blocks"]) for p in plan), "audio_s",
          round(sum(b["block_s"] for p in plan for b in p["blocks"]), 1), "est_inr_raw+proc", round(sum(p["est_inr"] for p in plan), 2))


# ---------------------------------------------------------------- speech stage
def cut_offsets(x, offsets):
    import numpy as np
    parts = []
    for bs, be, cs in offsets:
        seg = x[int(round(cs * SR)):int(round((cs + (be - bs)) * SR))]
        want = int(round((be - bs) * SR))
        parts.append(np.pad(seg, (0, max(0, want - len(seg))))[:want])
    return np.concatenate(parts)


def cmd_speech(a):
    sys.path.insert(0, GATE_PKG)
    import speech_gate as sg
    import ot_audio_paths as op
    plan = json.load(open(os.path.join(OUT, "plan.json")))
    done = {r["chunk_id"] for r in jl_read(os.path.join(OUT, "speech.jsonl"))}
    for p in plan:
        if p["chunk_id"] in done:
            continue
        x = decode_f32(os.path.join(TAPES, p["path"]))
        raw_g = sg.gate_samples(x)
        y, info = op.speech_path([x], speech_segments_s=raw_g["segments"])
        proc_g = sg.gate_samples(y)
        write_wav(os.path.join(OUT, "proc", p["chunk_id"] + ".wav"), y)
        for i, b in enumerate(p["blocks"]):
            write_wav(os.path.join(OUT, "blocks", "%s_%d_raw.wav" % (p["chunk_id"], i)), cut_offsets(x, b["offsets"]))
            write_wav(os.path.join(OUT, "blocks", "%s_%d_proc.wav" % (p["chunk_id"], i)), cut_offsets(y, b["offsets"]))
        import numpy as np
        # speech-band SNR proxy: mean over Silero-speech frames vs speech-free frames of the raw segmentation
        def lvl(z):
            m = op.speech_free_mask(len(z), raw_g["segments"])
            sp = z[~m] if (~m).any() else z
            ns = z[m] if m.any() else z
            return float(10 * np.log10((np.mean(sp ** 2) + 1e-12) / (np.mean(ns ** 2) + 1e-12)))
        jl_append(os.path.join(OUT, "speech.jsonl"), {
            "chunk_id": p["chunk_id"], "dur_s": round(len(x) / SR, 1),
            "raw_speech_s": raw_g["speech_s"], "raw_frac": raw_g["speech_frac"], "raw_n_seg": len(raw_g["segments"]),
            "proc_speech_s": proc_g["speech_s"], "proc_frac": proc_g["speech_frac"], "proc_n_seg": len(proc_g["segments"]),
            "sp_to_noise_db_raw": round(lvl(x), 2), "sp_to_noise_db_proc": round(lvl(y), 2), "info": info})
        print("speech", p["chunk_id"], raw_g["speech_s"], "->", proc_g["speech_s"], flush=True)


# ---------------------------------------------------------------- sarvam stage
def cmd_sarvam(a):
    sys.path.insert(0, DRAIN)
    import ot_send
    from ot_sarvam import Gateway
    plan = json.load(open(os.path.join(OUT, "plan.json")))
    bud = Budget(os.path.join(OUT, "budget.json"))
    done = {(r["chunk_id"], r["block_idx"], r["variant"]) for r in jl_read(os.path.join(OUT, "sarvam.jsonl")) if r.get("ok")}
    gw = Gateway()
    mode = ot_send.stt_mode()
    for p in plan:
        for i, b in enumerate(p["blocks"]):
            for var in ("raw", "proc"):
                if (p["chunk_id"], i, var) in done:
                    continue
                wp = os.path.join(OUT, "blocks", "%s_%d_%s.wav" % (p["chunk_id"], i, var))
                if not os.path.exists(wp):
                    continue
                est = est_inr(b["block_s"])
                try:
                    bud.charge(est)
                except BudgetStop as e:
                    jl_append(os.path.join(OUT, "sarvam.jsonl"), {"event": "budget_stop", "spent_inr": round(bud.spent, 4)})
                    print("STOP", e)
                    return
                wav = open(wp, "rb").read()
                res = ot_send.send_block(lambda w: gw.post_stt(w, ot_send.STT_MODEL, mode), wav)
                resp = res["resp"] if res["ok"] else None
                row = {"chunk_id": p["chunk_id"], "block_idx": i, "variant": var, "block_s": b["block_s"], "ok": res["ok"],
                       "http_status": res["http_status"], "error": res["error"], "est_inr": round(est, 4)}
                if resp:
                    t = (resp.get("transcript") or "").strip()
                    row.update(chars=len(t), words=len(t.split()), lang=resp.get("language_code"),
                               resp_keys=sorted(resp.keys()),
                               lang_prob=resp.get("language_probability"))
                    d = os.path.join(OUT, "sarvam")
                    os.makedirs(d, exist_ok=True)
                    with open(os.path.join(d, "%s_%d_%s.json" % (p["chunk_id"], i, var)), "w", encoding="utf-8") as f:
                        json.dump(resp, f, ensure_ascii=False)
                jl_append(os.path.join(OUT, "sarvam.jsonl"), row)
                try:
                    ln = ot_send.ledger_line(p["chunk_id"], i, b["block_s"], round(est, 4) if res["ok"] else 0.0,
                                             (resp or {}).get("request_id"), "", "", res["http_status"], res["error"], mode)
                    ln.update(caller="ot-audio-paths", ref="ot-audio-paths:%s:%d:%s" % (p["chunk_id"], i, var), variant=var)
                    jl_append(os.path.join(LEDGER_DIR, __import__("datetime").date.today().isoformat() + ".jsonl"), ln)
                except OSError:
                    pass
    print("sarvam done, spent_inr", round(bud.spent, 3))


# ---------------------------------------------------------------- tone stage
def beats_for(start_iso, dur_s):
    """ot-vitals nightly beats (pulse kind) inside [start, start+dur) from ~/eta-data/ot-vitals/<day>/<UTC hour>/beats.jsonl, or None."""
    import datetime as dt
    t0 = dt.datetime.strptime(start_iso[:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=dt.timezone.utc)
    t1 = t0 + dt.timedelta(seconds=dur_s)
    n, found = 0, False
    for h in {t0.strftime("%Y%m%dT%H"), t1.strftime("%Y%m%dT%H")}:
        for day in os.listdir(os.path.expanduser("~/eta-data/ot-vitals")) if os.path.isdir(os.path.expanduser("~/eta-data/ot-vitals")) else []:
            f = os.path.expanduser("~/eta-data/ot-vitals/%s/%s/beats.jsonl" % (day, h))
            if not os.path.exists(f):
                continue
            found = True
            for r in jl_read(f):
                tw = dt.datetime.strptime(r["t_wall"][:19], "%Y-%m-%dT%H:%M:%S").replace(tzinfo=dt.timezone.utc)
                if t0 <= tw < t1 and r.get("kind") == "pulse":
                    n += 1
    return n if found else None


def cmd_tone(a):
    import ot_audio_paths as op
    plan = json.load(open(os.path.join(OUT, "plan.json")))
    done = {r["chunk_id"] for r in jl_read(os.path.join(OUT, "tone.jsonl"))}
    for p in plan:
        if p["chunk_id"] in done:
            continue
        x = decode_f32(os.path.join(TAPES, p["path"]))
        yp = os.path.join(OUT, "proc", p["chunk_id"] + ".wav")
        y = decode_f32(yp) if os.path.exists(yp) else None
        mins = len(x) / SR / 60.0
        ev_raw = op.tone_path(x, "ot2")
        ev_proc = op.tone_path(y, "ot2-speechpath") if y is not None else None
        os.makedirs(os.path.join(OUT, "tone"), exist_ok=True)
        with open(os.path.join(OUT, "tone", p["chunk_id"] + ".jsonl"), "w") as f:
            for e in ev_raw:
                f.write(json.dumps(e) + "\n")
        n = lambda ev, k="pulse": sum(1 for e in ev if e["kind"] == k)
        jl_append(os.path.join(OUT, "tone.jsonl"), {
            "chunk_id": p["chunk_id"], "minutes": round(mins, 2),
            "tone_pulse": n(ev_raw), "tone_alarm": n(ev_raw, "alarm"),
            "speechpath_pulse": None if ev_proc is None else n(ev_proc), "speechpath_alarm": None if ev_proc is None else n(ev_proc, "alarm"),
            "ot_vitals_pulse": beats_for(p["started_at"], len(x) / SR)})
        print("tone", p["chunk_id"], flush=True)


# ---------------------------------------------------------------- report
def cmd_report(a):
    sp, sv, tn = (jl_read(os.path.join(OUT, f)) for f in ("speech.jsonl", "sarvam.jsonl", "tone.jsonl"))
    s = lambda v: round(sum(v), 2)
    print("SPEECH chunks", len(sp), "raw_speech_s", s([r["raw_speech_s"] for r in sp]), "proc_speech_s", s([r["proc_speech_s"] for r in sp]),
          "raw_frac_mean", round(sum(r["raw_frac"] for r in sp) / max(1, len(sp)), 4),
          "proc_frac_mean", round(sum(r["proc_frac"] for r in sp) / max(1, len(sp)), 4))
    ok = [r for r in sv if r.get("ok")]
    pair = {}
    for r in ok:
        pair.setdefault((r["chunk_id"], r["block_idx"]), {})[r["variant"]] = r
    both = [v for v in pair.values() if "raw" in v and "proc" in v]
    print("SARVAM blocks_pairs", len(both), "audio_s", s([v["raw"]["block_s"] for v in both]),
          "chars_raw", sum(v["raw"]["chars"] for v in both), "chars_proc", sum(v["proc"]["chars"] for v in both),
          "words_raw", sum(v["raw"]["words"] for v in both), "words_proc", sum(v["proc"]["words"] for v in both),
          "proc_more", sum(v["proc"]["chars"] > v["raw"]["chars"] for v in both), "proc_less", sum(v["proc"]["chars"] < v["raw"]["chars"] for v in both),
          "keys", sorted({k for r in ok for k in r.get("resp_keys", [])}))
    print("BUDGET spent_inr", json.load(open(os.path.join(OUT, "budget.json"))) if os.path.exists(os.path.join(OUT, "budget.json")) else None,
          "stopped", any(r.get("event") == "budget_stop" for r in sv))
    m = sum(r["minutes"] for r in tn) or 1
    vit = [r for r in tn if r["ot_vitals_pulse"] is not None]
    print("TONE minutes", round(m, 1), "pulse/min tone", round(sum(r["tone_pulse"] for r in tn) / m, 2),
          "speechpath", round(sum(r["speechpath_pulse"] or 0 for r in tn) / m, 2), "| on ot-vitals-covered chunks:", len(vit),
          "tone", sum(r["tone_pulse"] for r in vit), "speechpath", sum(r["speechpath_pulse"] or 0 for r in vit),
          "ot_vitals", sum(r["ot_vitals_pulse"] for r in vit))


def main(argv=None):
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("select"); s.add_argument("--day", default="2026-11-04"); s.add_argument("--n-chunks", type=int, default=25)
    s.add_argument("--min-speech-s", type=float, default=3.0)
    for c in ("speech", "sarvam", "tone", "report"):
        sub.add_parser(c)
    a = ap.parse_args(argv)
    globals()["cmd_" + a.cmd](a)


if __name__ == "__main__":
    main()
