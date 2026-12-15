#!/usr/bin/env python3
"""ot-case-recon: reconstruct everything said in an OT3 case from the roof mic tape + the labcap mics. Idempotent and resumable.

  case_reconstruct.py --roof-file F --roof-map MAP --t0 IST --t1 IST --out DIR [--cap INR] [--vad-thr 0.2] [--stages vad,regions,cut,send,diar,report]

Stages run in the interpreter each needs (each stage is `case_reconstruct.py --stage X ...` re-invoked):
  vad      ~/vad/venv      Silero probabilities over the roof window (stored; thresholds are applied later, so 0.2 and 0.5 are both free)
  regions  python3         merge speech at --vad-thr (gap 1 s, pad 0.3 s, 1-30 s); record the 0.5 score too
  cut      python3         cut roof, align every labcap mic to the roof per region (GCC-PHAT, mm_align z rules), cut all, SNR per mic
  send     ~/.venv-sarvam  Sarvam saaras:v4 codemix on roof (+ best other mic within 3 dB), own ledger + cap; router twin on every cut
  diar     micq venv       Nemotron Sortformer on the roof in 5-min windows under ~/gpu.lock
  report   python3         regions.jsonl, transcript.admin.md, SUMMARY.md
Roof map (--roof-map): JSON {"segments":[{"file_s","epoch","dur_s"}], ...}; `--roof-map end-aligned:<epoch>` = one segment ending at <epoch>.
Nothing here is written outside --out. Audio leaves the box only to Sarvam (ot-drain Gateway) and the local router twin."""
import argparse
import json
import os
import subprocess
import sys

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
H = os.path.expanduser("~")
MM_DIR = os.path.expanduser(os.environ.get("CR_MM_DIR", H + "/wt/ot3-6mic-stt/tools/ot-multimic-stt"))
MICQ_DIR = os.path.expanduser(os.environ.get("CR_MICQ_DIR", H + "/wt/ot3-micq/tools/ot-micq"))
LABCAP = os.path.expanduser(os.environ.get("CR_LABCAP", H + "/eta-data/ot3-labcap"))
LABCAP_MICS = ["o3-mic2", "pi-cond", "pi-diag", "pi-down"]
PY = {"vad": H + "/vad/venv/bin/python", "send": H + "/.venv-sarvam/bin/python", "diar": H + "/eta-data/ot3-micq/venv/bin/python"}
STAGES = ["vad", "regions", "cut", "send", "diar", "report"]


def jl_read(path):
    out = []
    if os.path.exists(path):
        for line in open(path, encoding="utf-8"):
            line = line.strip()
            if line:
                out.append(json.loads(line))
    return out


def write_json(path, obj, indent=1):
    os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
    tmp = path + ".part"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump(obj, f, indent=indent)
    os.rename(tmp, path)


def load_map(spec, roof_file):
    import cr_core as C
    if spec.startswith("end-aligned:"):
        import subprocess as sp
        dur = float(sp.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", roof_file],
                           capture_output=True, text=True).stdout.strip())
        return C.TimeMap.end_aligned(dur, float(spec.split(":", 1)[1]), {"source": "end_aligned_assumption", "verified": False})
    return C.TimeMap.load(spec)


def window_file_segments(tm, t0, t1):
    return tm.clip(t0, t1)   # [(file_s, epoch, dur)]


# ---------------- stage: vad (vad venv) ----------------
def stage_vad(a):
    import numpy as np
    import torch
    from silero_vad import load_silero_vad
    import cr_core as C
    tm = load_map(a.roof_map, a.roof_file)
    model = load_silero_vad()
    for i, (fs, du) in enumerate(tm.file_runs(a.t0e, a.t1e)):
        outp = os.path.join(a.out, "vad", "probs-%.0f-%.0f.npy" % (fs, fs + du))
        if os.path.exists(outp):
            continue
        os.makedirs(os.path.dirname(outp), exist_ok=True)
        p = subprocess.Popen(["ffmpeg", "-v", "error", "-ss", "%.3f" % fs, "-t", "%.3f" % du, "-i", a.roof_file, "-ac", "1", "-ar", "16000",
                              "-f", "s16le", "-"], stdout=subprocess.PIPE)
        probs, buf = [], b""
        model.reset_states()
        while True:
            d = p.stdout.read(1 << 20)
            if not d:
                break
            buf += d
            n = len(buf) // (2 * C.VAD_WIN) * (2 * C.VAD_WIN)
            x = torch.from_numpy(np.frombuffer(buf[:n], "<i2").astype(np.float32) / 32768.0).view(-1, C.VAD_WIN)
            buf = buf[n:]
            with torch.no_grad():
                for fr in x:
                    probs.append(float(model(fr, 16000)))
        p.wait()
        np.save(outp + ".tmp.npy", np.asarray(probs, np.float16))
        os.rename(outp + ".tmp.npy", outp)
        write_json(outp[:-4] + ".json", {"file_s": fs, "dur_s": du, "frames": len(probs), "frame_s": C.VAD_WIN / C.SR})
        print("vad run", i, "frames", len(probs), flush=True)


# ---------------- stage: regions ----------------
def rid_of(tm, file_s, epoch):
    """Region id. With an idx map it is the tape position in tenths of a second (map-independent: a better map renames nothing); else the IST clock."""
    import cr_core as C
    ts = tm.tape_s(file_s)
    if ts is not None:
        return "t%08d" % int(round(ts * 10))
    return "r" + C.ist_str(epoch).replace(":", "") + "_%d" % (int(round((epoch % 1) * 10)) % 10)


def stage_regions(a):
    import glob
    import numpy as np
    import cr_core as C
    tm = load_map(a.roof_map, a.roof_file)
    path = os.path.join(a.out, "regions.base.jsonl")
    rows, s05_total, s02_total = [], 0.0, 0.0
    fs_ = C.VAD_WIN / C.SR
    gp = tm.gap_points()
    for jp in sorted(glob.glob(os.path.join(a.out, "vad", "probs-*.json"))):
        meta = json.load(open(jp))
        pr = np.load(jp[:-5] + ".npy").astype(np.float32)
        f0 = meta["file_s"]
        segs02 = C.raw_segments(pr, a.vad_thr, fs_)
        segs05 = C.raw_segments(pr, 0.5, fs_)
        s05_total += sum(b - a_ for a_, b in segs05)
        s02_total += sum(b - a_ for a_, b in segs02)
        for r0, r1 in C.merge_regions(segs02, limit=len(pr) * fs_):
            for g0, g1 in C.split_at_points((f0 + r0, f0 + r1), gp):
                if g1 - g0 < C.MIN_REGION_S:
                    continue
                e0 = tm.to_epoch(g0)
                if e0 is None:
                    continue
                i0 = int((g0 - f0) / fs_)
                i1 = max(int((g1 - f0) / fs_), i0 + 1)
                seg = pr[i0:i1]
                rows.append({"rid": rid_of(tm, g0, e0), "t0": round(e0, 3), "t1": round(e0 + g1 - g0, 3), "dur_s": round(g1 - g0, 3),
                             "file_s0": round(g0, 3), "vad_max": round(float(seg.max()), 3),
                             "speech_s_thr": round(float((seg >= a.vad_thr).sum() * fs_), 2),
                             "speech_s_05": round(float((seg >= 0.5).sum() * fs_), 2)})
    rows.sort(key=lambda r: r["t0"])
    with open(path + ".part", "w") as f:
        for r in rows:
            f.write(json.dumps(r) + "\n")
    os.rename(path + ".part", path)
    write_json(os.path.join(a.out, "vad", "totals.json"), {"thr": a.vad_thr, "raw_speech_s_thr": round(s02_total, 1), "raw_speech_s_05": round(s05_total, 1),
                                                         "regions": len(rows), "region_s": round(sum(r["dur_s"] for r in rows), 1)})
    print("regions", len(rows), "speech_min thr %.1f 0.5: %.1f" % (s02_total / 60, s05_total / 60))


# ---------------- stage: cut (numpy) ----------------
Z_STRONG = 12.0      # a lock this clear is accepted on its own; weaker ones (>= mm Z_MIN) must agree with the lag track within TRACK_TOL_S
TRACK_TOL_S = 0.3
TRACK_MAX_AGE_S = 1800.0
SHORT_STRONG_S = 2.0   # regions shorter than this need track agreement even for a strong lock


def lag_track(anchors, t, k=5):
    """anchors = [(t, lag)] strong locks of one mic. -> (median lag of the k nearest-in-time anchors, age of the nearest) or (None, None)."""
    if not anchors:
        return None, None
    near = sorted(anchors, key=lambda x: abs(x[0] - t))[:k]
    lags = sorted(l for _, l in near)
    return lags[len(lags) // 2], abs(near[0][0] - t)


def choose_lag(lag, z, dur, zmin, tl, age):
    """-> (lag, source) or (None, None). A lock with z >= Z_STRONG is accepted alone for regions >= 2 s; for shorter regions (a short ref can lock
    strongly on the wrong moment: six 1.0-1.5 s regions were 2-4 s off, refuter F7) it must also agree with the lag track within TRACK_TOL_S.
    Weaker locks (>= zmin) always need that agreement once a track exists. Else the track's lag when it is recent, else nothing."""
    agrees = tl is None or (lag is not None and abs(lag - tl) <= TRACK_TOL_S)
    if lag is not None and ((z >= Z_STRONG and (dur >= SHORT_STRONG_S or agrees)) or (z >= zmin and agrees)):
        return lag, "xcorr"
    if tl is not None and age is not None and age <= TRACK_MAX_AGE_S:
        return tl, "track"
    return None, None


def recut_aside(out, rids, choose, labmics=None):
    """For the given region ids, move aside (never delete) the labcap cuts whose lag choice changed: <rid>/superseded-N/ gets the cut FLAC, cut.json,
    sarvam.json and mini.json of that mic, so the next cut/send runs recreate and re-send them. choose(rid, mic) -> new lag or None. -> [(rid, mic)]."""
    moved = []
    for rid in rids:
        d = os.path.join(out, "regions", rid)
        for m in (labmics or LABCAP_MICS):
            sc = os.path.join(d, m + ".cut.json")
            if not os.path.exists(sc):
                continue
            old = json.load(open(sc)).get("lag_s")
            new = choose(rid, m)
            if (old is None) == (new is None) and (old is None or abs(old - new) < 0.1):
                continue
            n = 1
            while os.path.exists(os.path.join(d, "superseded-%d" % n)):
                n += 1
            sd = os.path.join(d, "superseded-%d" % n)
            os.makedirs(sd, mode=0o700)
            for fn in sorted(os.listdir(d)):
                if fn.startswith(m + ".") and os.path.isfile(os.path.join(d, fn)):
                    os.rename(os.path.join(d, fn), os.path.join(sd, fn))
            moved.append((rid, m))
    return moved


def stage_cut(a):
    import functools
    sys.path.insert(0, MM_DIR)
    import mm_align
    import mm_audio as A
    import mm_cut as MC
    import cr_core as C
    A.decode = functools.lru_cache(maxsize=8)(A.decode)   # labcap pieces are re-read by neighbouring regions
    rows = jl_read(os.path.join(a.out, "regions.base.jsonl"))
    days = sorted({C.dt.datetime.fromtimestamp(a.t0e + k * 43200, C.IST).strftime("%Y-%m-%d") for k in range(-2, 5)})
    idx = {m: A.labcap_index(LABCAP, m, days) for m in LABCAP_MICS}
    roof = [None]

    def roof_x(r):
        if roof[0] is None:
            roof[0] = A.decode(a.roof_file)
        return roof[0][int(round(r["file_s0"] * A.SR)): int(round((r["file_s0"] + r["dur_s"]) * A.SR))]

    # phase A: raw GCC-PHAT lock per region and mic (stored; resumable)
    al_path = {m: os.path.join(a.out, "align", m + ".jsonl") for m in LABCAP_MICS}
    os.makedirs(os.path.join(a.out, "align"), mode=0o700, exist_ok=True)
    al = {m: {x["rid"]: x for x in jl_read(al_path[m])} for m in LABCAP_MICS}
    n = 0
    for r in rows:
        for m in LABCAP_MICS:
            if r["rid"] in al[m]:
                continue
            x = roof_x(r)
            c, s = (MC.COND_CENTER_S, MC.COND_SEARCH_S) if m == "pi-cond" else (0.0, MC.SEARCH_S)
            try:
                lag, z, cov = MC.locate(x, idx[m], r["t0"], c, s)
                rec = {"rid": r["rid"], "t": r["t0"], "lag": lag, "z": round(float(z), 2), "cov": round(cov, 2)}
            except Exception as e:
                rec = {"rid": r["rid"], "t": r["t0"], "lag": None, "z": 0.0, "cov": 0.0, "error": type(e).__name__}
            al[m][r["rid"]] = rec
            with open(al_path[m], "a") as f:
                f.write(json.dumps(rec) + "\n")
        n += 1
        if n % 100 == 0:
            print("align", n, "regions", flush=True)
    # phase B: lag track from strong locks, final lag per region, cuts
    anchors = {m: [(v["t"], v["lag"]) for v in al[m].values() if v["lag"] is not None and v["z"] >= Z_STRONG] for m in LABCAP_MICS}
    if a.recut:
        byrid = {r["rid"]: r for r in rows}

        def newlag(rid, m):
            r = byrid[rid]
            tl, age = lag_track(anchors[m], r["t0"])
            v = al[m][rid]
            return choose_lag(v["lag"], v["z"], r["dur_s"], MC.Z_MIN if r["dur_s"] >= MC.SHORT_REF_S else MC.Z_MIN_SHORT, tl, age)[0]
        print("recut moved aside:", recut_aside(a.out, [x for x in a.recut.split(",") if x in byrid], newlag), flush=True)
    done = 0
    for r in rows:
        d = os.path.join(a.out, "regions", r["rid"])
        if all(os.path.exists(os.path.join(d, m + ".cut.json")) for m in ["roof"] + LABCAP_MICS):
            continue
        x = roof_x(r)
        os.makedirs(d, mode=0o700, exist_ok=True)
        if not os.path.exists(os.path.join(d, "roof.cut.json")):
            A.write_flac(os.path.join(d, "roof.flac"), x)
            write_json(os.path.join(d, "roof.cut.json"), {"mic": "roof", "status": "ok", "block_s": r["dur_s"], "snr_db": round(C.band_snr_db(x), 2),
                                                          "lag_s": 0.0, "z": None, "audio": "roof.flac"})
        zmin = MC.Z_MIN if r["dur_s"] >= MC.SHORT_REF_S else MC.Z_MIN_SHORT
        for m in LABCAP_MICS:
            sc = os.path.join(d, m + ".cut.json")
            if os.path.exists(sc):
                continue
            v = al[m][r["rid"]]
            side = {"mic": m, "block_s": r["dur_s"], "raw_lag_s": v["lag"], "raw_z": v["z"]}
            try:
                tl, age = lag_track(anchors[m], r["t0"])
                lag, src = choose_lag(v["lag"], v["z"], r["dur_s"], zmin, tl, age)
                if lag is None:
                    side.update(status="unaligned", lag_s=None, z=v["z"], reason="no_lock")
                else:
                    y, cov2 = A.load_window(idx[m], r["t0"] + lag, r["t0"] + lag + r["dur_s"])
                    y = y[: len(x)]
                    if cov2 < 0.5 * r["dur_s"]:
                        side.update(status="no_coverage", lag_s=round(lag, 4), z=v["z"], coverage_s=round(cov2, 2))
                    else:
                        A.write_flac(os.path.join(d, m + ".flac"), y)
                        side.update(status="ok", lag_s=round(lag, 4), z=v["z"] if src == "xcorr" else None, lag_source=src,
                                    coverage_s=round(cov2, 2), snr_db=round(C.band_snr_db(y), 2), audio=m + ".flac")
            except Exception as e:   # one bad mic never stops the case
                side.update(status="error", error=type(e).__name__)
            write_json(sc, side)
        done += 1
        if done % 100 == 0:
            print("cut", done, "regions", flush=True)
    print("cut done", done)


# ---------------- stage: send (sarvam venv) ----------------
def region_choice(a, r):
    import cr_core as C
    d = os.path.join(a.out, "regions", r["rid"])
    snr, ok = {}, {}
    for m in ["roof"] + LABCAP_MICS:
        try:
            j = json.load(open(os.path.join(d, m + ".cut.json")))
        except OSError:
            continue
        ok[m] = j
        snr[m] = j.get("snr_db") if j.get("status") == "ok" else None
    return snr, C.pick_send_mics(snr) if snr.get("roof") is not None else [], d


def stage_send(a):
    sys.path.insert(0, MM_DIR)
    import mm_send as S
    import cr_core as C
    rows = jl_read(os.path.join(a.out, "regions.base.jsonl"))
    led = S.Ledger(os.path.join(a.out, "ledger"))
    day = "case"
    pairs = []
    for r in rows:
        snr, sel, d = region_choice(a, r)
        for m in sel:
            if os.path.exists(os.path.join(d, m + ".flac")):
                pairs.append(((r["rid"], m), r["dur_s"], d))
    local = {k for k, _, _ in pairs}
    done = {(x.get("seg_id"), x.get("mic")) for x in led.rows() if x.get("ok") and x.get("engine") == "sarvam"}
    done = {k for k in done if k not in local or os.path.exists(os.path.join(os.path.join(a.out, "regions", k[0]), k[1] + ".sarvam.json"))}   # a superseded cut is re-sent
    fails = {}
    for x in led.rows():
        if not x.get("ok") and x.get("engine") == "sarvam":
            fails[(x["seg_id"], x["mic"])] = fails.get((x["seg_id"], x["mic"]), 0) + 1
    spent = led.spent(day)
    todo = [p for p in pairs if fails.get(p[0], 0) < S.MAX_FAILED_RUNS]
    to_send, over, est_all, proj = C.plan_spend([(k, s) for k, s, _ in todo], done, a.cap, spent, S.ot_send.est_inr)
    print("SARVAM estimate: %d cuts to send, %.1f min audio, est INR %.2f (already spent %.2f, cap %.2f, projected %.2f); %d cuts over cap"
          % (len(to_send), sum(s for k, s, _ in todo if k in set(to_send)) / 60, est_all, spent, a.cap, proj, len(over)), flush=True)
    if a.dry_run:
        return
    from ot_sarvam import Gateway
    gw = Gateway()
    dirs = {k: d for k, _, d in pairs}
    secs = {k: s for k, s, _ in pairs}
    sent = failed = 0
    for k in to_send:
        seg, mic = k
        flac = os.path.join(dirs[k], mic + ".flac")
        est = round(S.ot_send.est_inr(secs[k]), 4)
        if spent + est > a.cap + 1e-9:
            S.append(led.path, {"ts_utc": S.iso(S.now_utc()), "event": "daily_cap_stop", "engine": "sarvam", "day_ist": day, "cum_inr": round(spent, 4), "cap_inr": a.cap})
            break
        t = S.now_utc()
        r = S.ot_send.send_block(lambda w: gw.post_stt(w, S.ot_send.STT_MODEL, S.ot_send.STT_MODE_DEFAULT), S.flac_to_wav_bytes(flac))
        S.append(led.path, {"ts_utc": S.iso(t), "day_ist": day, "seg_id": seg, "mic": mic, "engine": "sarvam", "block_s": secs[k],
                            "est_inr": est if r["ok"] else 0.0, "ok": r["ok"], "http_status": r["http_status"], "attempts": r["attempts"], "error": r["error"]})
        if r["ok"]:
            S.write_private(os.path.join(dirs[k], mic + ".sarvam.json"), {"engine": "sarvam", "model": S.ot_send.STT_MODEL, "sent_utc": S.iso(t), "response": r["resp"]})
            spent += est
            sent += 1
        else:
            failed += 1
    print("sarvam sent", sent, "failed", failed, "spent", round(spent, 2))
    # router twin on every cut (free, local)
    rs = rf = 0
    for r in rows:
        d = os.path.join(a.out, "regions", r["rid"])
        for m in (["roof"] if a.router_mics == "roof" else ["roof"] + LABCAP_MICS):
            fl, rp = os.path.join(d, m + ".flac"), os.path.join(d, m + ".mini.json")
            if not os.path.exists(fl) or os.path.exists(rp):
                continue
            if sum(1 for x in led.rows() if not x.get("ok") and x.get("engine") == "mini" and x.get("seg_id") == r["rid"] and x.get("mic") == m) >= S.MAX_FAILED_RUNS:
                continue
            t = S.now_utc()
            try:
                status, resp, err = S.mini_post(S.flac_to_wav_bytes(fl))
            except Exception as e:
                status, resp, err = None, None, type(e).__name__
            S.append(led.path, {"ts_utc": S.iso(t), "day_ist": day, "seg_id": r["rid"], "mic": m, "engine": "mini", "block_s": r["dur_s"], "est_inr": 0.0,
                                "ok": resp is not None, "http_status": status, "error": err})
            if resp is not None:
                S.write_private(rp, {"engine": "mini-router", "sent_utc": S.iso(t), "response": resp})
                rs += 1
            else:
                rf += 1
    print("router twin sent", rs, "failed", rf)


# ---------------- stage: diar (micq venv) ----------------
def stage_diar(a):
    import soundfile as sf  # noqa: F401  (the Diar engine needs it in this venv)
    sys.path.insert(0, MICQ_DIR)
    import micq_engines as E
    tm = load_map(a.roof_map, a.roof_file)
    eng = None
    W = 300.0
    for fs, du in tm.file_runs(a.t0e, a.t1e):
        k = 0
        while k * W < du:
            ws, we = k * W, min((k + 1) * W, du)
            k += 1
            f0 = fs + ws
            outp = os.path.join(a.out, "diar", "w-%d.json" % int(round(f0)))
            if os.path.exists(outp) or we - ws < 5:
                continue
            os.makedirs(os.path.dirname(outp), mode=0o700, exist_ok=True)
            wav = os.path.join(a.out, "diar", "w-%d.wav.tmp" % int(round(f0)))
            r = subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", "%.3f" % f0, "-t", "%.3f" % (we - ws), "-i", a.roof_file, "-ac", "1", "-ar", "16000", "-f", "wav", wav],
                               capture_output=True)
            if r.returncode != 0:
                continue
            if eng is None:
                eng = E.Diar()
            with E.gpu_lock():
                turns = eng.diarize(wav)
            os.remove(wav)       # temp copy of our own window, never an original
            write_json(outp, {"file_s0": f0, "dur_s": we - ws, "model": eng.model, "turns": [[round(s, 3), round(e, 3), l] for s, e, l in turns]})
            print("diar window", int(f0), len(turns), "turns", flush=True)


# ---------------- stage: report ----------------
def stage_report(a):
    import glob
    sys.path.insert(0, MM_DIR)
    import mm_score as MS
    import cr_core as C
    rows = jl_read(os.path.join(a.out, "regions.base.jsonl"))
    tm = load_map(a.roof_map, a.roof_file)
    turns = []
    for p in sorted(glob.glob(os.path.join(a.out, "diar", "w-*.json"))):
        j = json.load(open(p))
        turns += [(j["file_s0"] + s, j["file_s0"] + e, l) for s, e, l in j["turns"]]
    led = jl_read(os.path.join(a.out, "ledger", "send.jsonl"))
    spent = sum(x.get("est_inr", 0.0) for x in led if x.get("ok") and x.get("engine") == "sarvam")
    out, best_count, speech_min_loopfree = [], {}, 0.0
    n_loop = n_sv = 0
    for r in rows:
        d = os.path.join(a.out, "regions", r["rid"])
        mics, texts, snr = {}, {}, {}
        for m in ["roof"] + LABCAP_MICS:
            try:
                cj = json.load(open(os.path.join(d, m + ".cut.json")))
            except OSError:
                continue
            mics[m] = {"status": cj.get("status"), "snr_db": cj.get("snr_db"), "z": cj.get("z"), "lag_s": cj.get("lag_s")}
            snr[m] = cj.get("snr_db") if cj.get("status") == "ok" else None
            t = {}
            for eng, fn, getter in (("sarvam", ".sarvam.json", MS.sarvam_text), ("router", ".mini.json", MS.mini_text)):
                try:
                    t[eng] = getter(json.load(open(os.path.join(d, m + fn)))) or ""
                except OSError:
                    pass
            if t:
                texts[m] = t
        bm = C.best_snr_mic(snr)
        if bm:
            best_count[bm] = best_count.get(bm, 0) + 1
        # speaker: turn with the largest overlap
        ov = {}
        for s, e, l in turns:
            o = min(e, r["file_s0"] + r["dur_s"]) - max(s, r["file_s0"])
            if o > 0:
                ov[l] = ov.get(l, 0) + o
        spk = max(ov, key=ov.get) if ov else None
        flags = []
        rt = (texts.get("roof") or {}).get("sarvam")
        if rt is not None and C.is_loop(rt):
            flags.append("loop")
            n_loop += 1
        if rt is not None and C.clean_text(rt)[1]:
            flags.append("run_collapsed")
        if rt is not None and not rt.strip():
            flags.append("roof_empty")
        if r["vad_max"] < 0.5:
            flags.append("low_conf_vad")
        if "roof" in texts and "sarvam" not in texts["roof"]:
            flags.append("roof_not_sent")
        if rt is not None:
            n_sv += 1
        if "loop" not in flags:
            speech_min_loopfree += r["speech_s_thr"] / 60
        out.append(dict(r, time_ist=C.ist_str(r["t0"]), mics=mics, best_snr_mic=bm, texts=texts, speaker=spk, flags=flags))
    with open(os.path.join(a.out, "regions.jsonl"), "w") as f:
        for o in out:
            f.write(json.dumps(o, ensure_ascii=False) + "\n")
    with open(os.path.join(a.out, "transcript.admin.md"), "w") as f:
        f.write("# OT3 case transcript (ADMIN: may contain names; opaque speaker labels; roof = Sarvam saaras:v4 codemix)\n\n")
        for o in out:
            tx = o["texts"]
            roof = (tx.get("roof") or {}).get("sarvam")
            line = "**%s** [%s] " % (o["time_ist"], o["speaker"] or "?")
            line += C.clean_text(roof)[0] if roof else ("_(roof not sent)_" if "roof" in tx else "_(no text)_")
            alt = [(m, t.get("sarvam")) for m, t in tx.items() if m != "roof" and t.get("sarvam")]
            for m, t in alt:
                if t.strip() != (roof or "").strip():
                    line += "\n  - alt `%s`: %s" % (m, C.clean_text(t)[0])
            rr = (tx.get("roof") or {}).get("router")
            if rr and rr.strip() != (roof or "").strip():
                line += "\n  - router: %s" % C.clean_text(rr)[0]
            if o["flags"]:
                line += "\n  - flags: %s" % ", ".join(o["flags"])
            f.write(line + "\n\n")
    tot = json.load(open(os.path.join(a.out, "vad", "totals.json"))) if os.path.exists(os.path.join(a.out, "vad", "totals.json")) else {}
    with open(os.path.join(a.out, "SUMMARY.md"), "w") as f:
        a0, a1 = tm.span()
        f.write("# SUMMARY (%s -> %s IST)\n\n" % (C.ist_str(a.t0e), C.ist_str(a.t1e)))
        f.write("- roof map: %s (verified: %s); roof span %s -> %s\n" % (tm.meta.get("source", tm.meta.get("kind")), tm.meta.get("verified"), C.ist_str(a0), C.ist_str(a1)))
        f.write("- Silero speech minutes: thr %.1f = %.1f, thr 0.5 = %.1f; regions %d (%.1f min of audio); regions excluding loops: %.1f speech-min\n"
                % (tot.get("thr", 0), tot.get("raw_speech_s_thr", 0) / 60, tot.get("raw_speech_s_05", 0) / 60, len(rows), sum(r["dur_s"] for r in rows) / 60, speech_min_loopfree))
        f.write("- Sarvam INR spent: %.2f; roof texts %d; loop regions %d\n" % (spent, n_sv, n_loop))
        ns = [o["rid"] for o in out if "roof_not_sent" in o["flags"]]
        capstops = sum(1 for x in led if x.get("event") == "daily_cap_stop")
        f.write("- regions with NO roof Sarvam text: %d (%s); cap stops in the ledger: %d%s\n" % (
            len(ns), ", ".join(ns[:20]) + (" ..." if len(ns) > 20 else "") if ns else "none", capstops,
            "  <- THESE WERE DROPPED FOR THE CAP" if capstops else ""))
        f.write("- best-SNR mic share: %s\n" % ", ".join("%s %d (%.0f%%)" % (m, n, 100 * n / max(1, sum(best_count.values()))) for m, n in sorted(best_count.items(), key=lambda x: -x[1])))
        f.write("- coverage gaps: tape holes %s\n" % (["%s-%s" % (C.ist_str(g0), C.ist_str(g1)) for g0, g1 in tm.gaps()] or "none"))
        for m in LABCAP_MICS:
            n_ok = sum(1 for o in out if (o["mics"].get(m) or {}).get("status") == "ok")
            f.write("- %s: aligned+cut in %d / %d regions\n" % (m, n_ok, len(out)))
    print("report written", len(out), "regions")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--roof-file", required=True)
    ap.add_argument("--roof-map", required=True)
    ap.add_argument("--t0", required=True)
    ap.add_argument("--t1", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--cap", type=float, default=100.0, help="total Sarvam INR for the whole case (all parts share one cumulative ledger); 100 since 13:45 on 9 Nov")
    ap.add_argument("--vad-thr", type=float, default=0.2)
    ap.add_argument("--stages", default=",".join(STAGES))
    ap.add_argument("--stage")
    ap.add_argument("--router-mics", default="roof", choices=["all", "roof"], help="send stage: router twin on every cut, or on the roof cuts only (it runs ~4 cuts/min)")
    ap.add_argument("--recut", default="", help="cut stage: comma list of region ids whose labcap cuts are re-decided; changed ones are moved to superseded-N/ and re-cut")
    ap.add_argument("--dry-run", action="store_true", help="send stage: print the estimate only")
    a = ap.parse_args(argv)
    import cr_core as C
    a.t0e, a.t1e = C.parse_ist(a.t0), C.parse_ist(a.t1)
    a.out = os.path.abspath(os.path.expanduser(a.out))
    os.umask(0o077)
    os.makedirs(a.out, mode=0o700, exist_ok=True)
    if a.stage:
        globals()["stage_" + a.stage](a)
        return 0
    for st in a.stages.split(","):
        py = PY.get(st, sys.executable)
        cmd = [py, os.path.abspath(__file__), "--stage", st] + [x for x in sys.argv[1:] if x not in ("--stages",) and not (x == a.stages)]
        if st == "diar" and not os.path.exists(py):
            print("diar: interpreter missing", py); continue
        print("== stage", st, flush=True)
        rc = subprocess.run(cmd).returncode
        if rc != 0:
            print("stage %s failed rc=%d (continuing with the others)" % (st, rc), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
