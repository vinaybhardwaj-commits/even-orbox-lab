#!/usr/bin/env python3
"""micq_run.py - free local all-mic quality scoring for one IST day of one stream.
   python3 micq_run.py DAY [--stream ot3|ot2|ot3-old] [--out ~/eta-data/ot3-micq] [--dry]
Per chunk (resumable: out/DAY/<stream>/chunks/<chunk>.json) -> segments.jsonl + day.json + RESULT.md (rebuilt from the chunk files, so a re-run is idempotent).
Run it with the venv at ~/eta-data/ot3-micq/venv (torch/nemo of the nemotron venv on its path + onnxruntime + speechbrain). nice 10.
Nothing is deleted: aligned chunk FLACs and segment cuts are kept next to the results."""
from __future__ import annotations

import argparse
import concurrent.futures as cf
import datetime as dt
import json
import math
import os
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import micq_audio as A
import micq_metrics as M

H = os.path.expanduser("~")
EXCLUDE_IST = [("2026-11-06T16:30", "2026-11-06T17:05"), ("2026-11-07T07:16", "2026-11-07T07:28")]  # test windows (ot3-6mic brief)
LABCAP = [("o3-mic2",), ("o3-cam",), ("pi-cond",), ("pi-diag",), ("pi-down",)]
STREAMS = {
    "ot3": {"room": "room_jwyrr4dc", "gate": H + "/eta-data/tapes-ot3/ot-gate/gate-decisions.jsonl", "labcap": ["o3-mic2", "o3-cam", "pi-cond", "pi-diag", "pi-down"], "primary": "roof"},
    "ot2": {"room": "room_mah3aspr", "gate": H + "/eta-data/tapes/ot-gate/gate-decisions.jsonl", "labcap": [], "primary": "tape"},
    "ot3-old": {"room": "room_jwyrr4dc", "gate": None, "labcap": [], "primary": "side"},
}
SEG_PAD = 0.15
CHUNK_S = 300.0
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))


def ist_date(epoch):
    return dt.datetime.fromtimestamp(epoch, IST).strftime("%Y-%m-%d")


def excluded(epoch):
    s = dt.datetime.fromtimestamp(epoch, IST).strftime("%Y-%m-%dT%H:%M")
    return any(a <= s < b for a, b in EXCLUDE_IST)


def gate_file(stream):
    g = STREAMS[stream]["gate"]
    if g:
        return g
    for p in (H + "/eta-data/ot3-6mic/baseline-sep/gate/gate-decisions.jsonl", H + "/eta-data/ot3-micq/gate-sep/gate-decisions.jsonl"):
        if os.path.exists(p):
            return p
    raise SystemExit("no Sep gate decisions yet (ot3-6mic baseline-sep/gate or ot3-micq/gate-sep)")


def read_jsonl(p):
    out = []
    for l in open(p):
        l = l.strip()
        if l:
            try:
                out.append(json.loads(l))
            except ValueError:
                pass
    return out


def day_chunks(stream, day):
    """Gate rows with speech for the IST day, deduped by chunk id, time-ordered, test windows removed -> [(epoch, row)]."""
    room = STREAMS[stream]["room"]
    seen, out = {}, []
    for r in read_jsonl(gate_file(stream)):
        if r.get("room_id") != room or not r.get("segments"):
            continue
        t = A.parse_utc(r["started_at"])
        if ist_date(t) != day or excluded(t):
            continue
        seen[r["chunk_id"]] = (t, r)
    return sorted(seen.values(), key=lambda x: x[0])


def manifest_paths():
    m = {}
    for p in (H + "/eta-data/tapes/manifest.jsonl", H + "/eta-data/tapes-ot3/manifest.jsonl"):
        if os.path.exists(p):
            for r in read_jsonl(p):
                m[r["id"]] = os.path.join(os.path.dirname(p) if "tapes-ot3" in p else H + "/eta-data/tapes", r["path"])
    return m


def _atomic(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    json.dump(obj, open(tmp, "w"), sort_keys=True)
    os.replace(tmp, path)


def nz(v):
    return None if v is None or (isinstance(v, float) and not math.isfinite(v)) else v


class Eng:
    """Engine bundle; tests pass fakes with the same methods."""
    def __init__(self, asr, diar, emb, dnsmos, centroids, lock):
        self.asr, self.diar, self.emb, self.dnsmos, self.centroids, self.lock = asr, diar, emb, dnsmos, centroids, lock


def process_chunk(stream, t0, row, mic_audio, eng, out_dir, workers=3):
    """mic_audio: {mic: (aligned 300 s float32 array, align_info)}. Returns the chunk record (dict)."""
    cid = row["chunk_id"]
    segs = M.merge_segments(row["segments"])
    if not segs:
        return {"chunk_id": cid, "stream": stream, "skipped": "no_segment_ge_1s", "segments": []}
    n = int(CHUNK_S * A.SR)
    # padded gate speech mask (20 ms frames) for the noise floor
    mask = np.zeros(n // 320 + 1, bool)
    for s, e in row["segments"]:
        mask[max(0, int((s - 0.3) * 50)): int((e + 0.3) * 50) + 1] = True
    rec = {"chunk_id": cid, "t0": t0, "t0_ist": dt.datetime.fromtimestamp(t0, IST).isoformat(timespec="seconds"), "stream": stream, "segments": [], "diar": {}, "align": {}}
    jobs = []
    seg_rows = {}
    for k, (s, e, ng) in enumerate(segs):
        sid = f"{cid}_s{k:02d}"
        seg_rows[sid] = {"seg_id": sid, "start_s": s, "end_s": e, "dur_s": round(e - s, 3), "n_gate_segs": ng, "t_utc": dt.datetime.fromtimestamp(t0 + s, dt.timezone.utc).isoformat(timespec="seconds"), "mics": {}}
    for mic, (x, info) in mic_audio.items():
        rec["align"][mic] = info
        floor = M.noise_floor_power(x, mask)
        for k, (s, e, ng) in enumerate(segs):
            sid = f"{cid}_s{k:02d}"
            cut = x[int(max(0, s - SEG_PAD) * A.SR): int((e + SEG_PAD) * A.SR)]
            core = x[int(s * A.SR): int(e * A.SR)]
            path = os.path.join(out_dir, "cuts", cid, sid, mic + ".flac")
            if not os.path.exists(path):
                A.write_flac(path, cut)
            d = {"snr_db": nz(M.snr_db(core, floor)), "rms_dbfs": nz(float(20 * np.log10(np.sqrt(np.mean(core ** 2)) + 1e-9)))}
            d.update({k2: nz(v) for k2, v in eng.dnsmos.score(core).items()})
            seg_rows[sid]["mics"][mic] = d
            jobs.append((sid, mic, cut, e - s))
    # ASR (both engines) in a small thread pool, router twin is the slow one
    def asr(job):
        sid, mic, cut, dur = job
        wav = _wav(cut)
        return sid, mic, dur, eng.asr.whisper(wav)
    with cf.ThreadPoolExecutor(workers) as ex:
        for sid, mic, dur, w in ex.map(asr, jobs):
            d = seg_rows[sid]["mics"][mic]
            ww = M.words(w.get("text"))
            d.update({"whisper_words": len(ww), "whisper_avg_logprob": nz(w.get("avg_logprob")), "whisper_no_speech": nz(w.get("no_speech_prob")),
                      "lang": w.get("lang"), "asr_error": w.get("error")})
            ap = os.path.join(out_dir, "cuts", cid, sid, mic + ".asr.json")
            old = json.load(open(ap)) if os.path.exists(ap) else {}
            _atomic(ap, dict(old, whisper=w))
    # per segment: pairwise word overlap (router words), best mic
    for sid, sr in seg_rows.items():
        txt = {}
        for mic in sr["mics"]:
            j = json.load(open(os.path.join(out_dir, "cuts", cid, sid, mic + ".asr.json")))
            txt[mic] = M.words(j["whisper"].get("text"))
        for mic, d in sr["mics"].items():
            ov = [M.word_overlap(txt[mic], txt[o]) for o in txt if o != mic]
            ov = [v for v in ov if v == v]
            d["agree_jaccard"] = float(np.mean(ov)) if ov else None
        sr["best_mic"], sr["best_mic_hearing"] = best_mics(sr["mics"])
        rec["segments"].append(sr)
    rec["diar"] = diarize_chunk(mic_audio, eng, out_dir, cid)
    return rec


def _wav(x):
    from micq_engines import wav_bytes
    return wav_bytes(x)


def best_mics(mics):
    """Transcribability pick: most whisper words, ties to higher DNSMOS OVRL. Hearing pick: highest OVRL then SNR. None when no mic has words/scores."""
    cand = {m: d for m, d in mics.items()}
    tr = [m for m, d in cand.items() if d.get("whisper_words", 0) > 0]
    best_t = max(tr, key=lambda m: (cand[m]["whisper_words"], cand[m].get("ovrl") or -9, m)) if tr else None
    hr = [m for m, d in cand.items() if d.get("ovrl") is not None]
    best_h = max(hr, key=lambda m: (cand[m]["ovrl"], cand[m].get("snr_db") or -99, m)) if hr else None
    return best_t, best_h


def turns_embed_stats(x, turns, eng, max_turns=16, min_s=1.0):
    """Embed each long-enough turn of the mic's own diarization; return (embs, labels)."""
    use = sorted([t for t in turns if t[1] - t[0] >= min_s], key=lambda t: -(t[1] - t[0]))[:max_turns]
    embs, labs = [], []
    for s, e, l in use:
        seg = x[int(s * A.SR): int(e * A.SR)][: 20 * A.SR]
        embs.append(eng.emb.embed(seg)); labs.append(l)
    return embs, labs


def speaker_ids(x, turns, eng):
    """Per diarized speaker (>= 3 s of speech): best cosine to the clinician centroids and the margin over the 2nd best. IDs are opaque."""
    out = []
    if not eng.centroids:
        return out
    for l in sorted({t[2] for t in turns}):
        parts = [x[int(s * A.SR): int(e * A.SR)] for s, e, ll in turns if ll == l]
        a = np.concatenate(parts)[: 30 * A.SR] if parts else np.zeros(0)
        if len(a) < 3 * A.SR:
            continue
        v = eng.emb.embed(a)
        sc = sorted(((M.cosine(v, c), cid) for cid, c in eng.centroids.items()), reverse=True)
        out.append({"speech_s": round(len(a) / A.SR, 1), "best_cos": sc[0][0], "margin": sc[0][0] - sc[1][0] if len(sc) > 1 else None, "best_id": sc[0][1]})
    return out


def diarize_chunk(mic_audio, eng, out_dir, cid):
    nfr = int(CHUNK_S / M.FR)
    res, grids, turns_by = {}, {}, {}
    with eng.lock():
        for mic, (x, info) in mic_audio.items():
            p = os.path.join(out_dir, "aligned", cid, mic + ".flac")
            if not os.path.exists(p):
                A.write_flac(p, x)
            try:
                turns = eng.diar.diarize(p)
            except Exception as e:  # keep going; the mic is recorded as failed
                res[mic] = {"error": type(e).__name__}
                continue
            turns_by[mic] = turns
            g, labs = M.grid(turns, nfr)
            grids[mic] = g
            res[mic] = {"n_speakers": len(labs), "n_turns": len(turns), "speech_s": round(float((g >= 0).sum()) * M.FR, 1)}
        for mic, turns in turns_by.items():
            x = mic_audio[mic][0]
            embs, labs = turns_embed_stats(x, turns, eng)
            sil = M.silhouette_cosine(embs, labs) if embs else None
            ii = M.intra_inter(embs, labs) if embs else None
            res[mic].update({"silhouette": nz(sil), "n_emb_turns": len(embs), "intra_cos": nz(ii[0]) if ii else None, "inter_cos": nz(ii[1]) if ii else None, "speakers": speaker_ids(x, turns, eng)})
    # leave-one-out consensus DER (needs >= 2 other mics)
    for mic in grids:
        others = [g for m, g in grids.items() if m != mic]
        if len(others) >= 2:
            ref = M.consensus(others)
            d = M.der(grids[mic], ref)
            res[mic]["der_vs_consensus"] = nz(d["der"]); res[mic]["der_ref_frames"] = d["ref_frames"]
            res[mic].update({"der_miss": d["miss"], "der_fa": d["fa"], "der_conf": d["conf"]})
    return res


def build_mic_audio(stream, t0, row, roof_path, prior, labroot=H + "/eta-data/ot3-labcap", decoder=A.decode):
    """Aligned 300 s audio per mic for one chunk. prior: {mic: lag_s} updated in place."""
    cfg = STREAMS[stream]
    n = int(CHUNK_S * A.SR)
    ref = decoder(roof_path)
    ref = np.pad(ref, (0, max(0, n - len(ref))))[:n]
    out = {cfg["primary"]: (ref, {"lag_s": 0.0, "z": None, "source": "reference"})}
    for role in cfg["labcap"]:
        buf, cov = A.labcap_buffer(labroot, role, t0, t0 + CHUNK_S, decoder=decoder)
        if cov < 5.0:
            out[role] = (np.zeros(n, np.float32), {"lag_s": None, "z": None, "source": "no_audio", "covered_s": round(cov, 1)})
            continue
        pr = prior.get(role)
        line = A.chunk_lag_line(ref, buf, prior_s=pr if pr is not None else 0.0, max_lag_s=3.0 if pr is not None else 20.0)
        if line is None:
            line = {"a": pr if pr is not None else 0.0, "b": 0.0, "z": 0.0, "nblocks_ok": 0, "lags": []}
            src = "prior_unaligned"
        else:
            prior[role] = line["a"] + line["b"] * (CHUNK_S)  # lag at the chunk end carries into the next chunk
            src = "xcorr"
        out[role] = (A.apply_lag_line(buf, line["a"], line["b"]), {"lag_s": round(line["a"], 3), "drift_ppm": round(line["b"] * 1e6, 0), "z": round(line["z"], 1), "nblocks_ok": line["nblocks_ok"], "source": src, "covered_s": round(cov, 1)})
    return out


def run_day(stream, day, out_root, eng, limit=None, only=None, log=print, decoder=A.decode, labroot=H + "/eta-data/ot3-labcap"):
    out_dir = os.path.join(out_root, day, stream) if stream != "ot3" else os.path.join(out_root, day)
    os.makedirs(os.path.join(out_dir, "chunks"), exist_ok=True)
    chunks = day_chunks(stream, day)
    man = manifest_paths()
    prior = {}
    done = 0
    for t0, row in chunks:
        cp = os.path.join(out_dir, "chunks", row["chunk_id"] + ".json")
        if os.path.exists(cp):
            continue
        if limit is not None and done >= limit:
            break
        if only and row["chunk_id"] not in only:
            continue
        path = man.get(row["chunk_id"])
        if not path or not os.path.exists(path):
            _atomic(cp, {"chunk_id": row["chunk_id"], "skipped": "no_audio"}); continue
        if not M.merge_segments(row["segments"]):
            _atomic(cp, {"chunk_id": row["chunk_id"], "skipped": "no_segment_ge_1s"}); continue
        ma = build_mic_audio(stream, t0, row, path, prior, labroot=labroot, decoder=decoder)
        rec = process_chunk(stream, t0, row, ma, eng, out_dir)
        _atomic(cp, rec)
        done += 1
        log(f"{day} {stream} chunk {row['chunk_id']} {done}/{len(chunks)}")
    return aggregate(stream, day, out_dir)


# ---------- roll-ups (pure, from the chunk files) ----------
def wmean(vals, wts=None):
    v = [(x, (wts[i] if wts else 1.0)) for i, x in enumerate(vals) if x is not None and x == x]
    if not v:
        return None
    return float(sum(a * w for a, w in v) / sum(w for _, w in v)) if sum(w for _, w in v) else None


def aggregate(stream, day, out_dir):
    recs = []
    for f in sorted(os.listdir(os.path.join(out_dir, "chunks"))):
        if f.endswith(".json"):
            j = json.load(open(os.path.join(out_dir, "chunks", f)))
            if "segments" in j:
                recs.append(j)
    segs = [dict(s, chunk_id=r["chunk_id"], stream=stream) for r in recs for s in r["segments"]]
    for s in segs:  # router results are filled in a later pass (slow twin): merge whatever exists
        for mic, d in s["mics"].items():
            ap = os.path.join(out_dir, "cuts", s["chunk_id"], s["seg_id"], mic + ".asr.json")
            j = json.load(open(ap)) if os.path.exists(ap) else {}
            if "router" in j:
                d["router_words"] = len(M.words(j["router"].get("text"))); d["router_lang"] = j["router"].get("lang"); d["router_error"] = j["router"].get("error")
    with open(os.path.join(out_dir, "segments.jsonl.tmp"), "w") as f:
        for s in segs:
            f.write(json.dumps(s, sort_keys=True) + "\n")
    os.replace(os.path.join(out_dir, "segments.jsonl.tmp"), os.path.join(out_dir, "segments.jsonl"))
    mics = sorted({m for s in segs for m in s["mics"]}, key=lambda m: (m not in ("roof", "tape", "side"), m))
    tot_s = sum(s["dur_s"] for s in segs)
    day_j = {"day": day, "stream": stream, "n_chunks": len(recs), "n_segments": len(segs), "speech_s": round(tot_s, 1), "mics": {}, "best_mic_share": {}, "best_mic_hearing_share": {}}
    for m in mics:
        rows = [(s["dur_s"], s["mics"][m]) for s in segs if m in s["mics"]]
        dur = sum(d for d, _ in rows)
        rrows = [(d_, r) for d_, r in rows if "router_words" in r and not r.get("router_error")]
        rdur = sum(d_ for d_, _ in rrows)
        rw = sum(r.get("router_words", 0) for _, r in rrows); ww = sum(r.get("whisper_words", 0) for _, r in rows)
        dd = {"n_segments": len(rows), "speech_s": round(dur, 1),
              "snr_db": wmean([r.get("snr_db") for _, r in rows]), "sig": wmean([r.get("sig") for _, r in rows]), "bak": wmean([r.get("bak") for _, r in rows]), "ovrl": wmean([r.get("ovrl") for _, r in rows]),
              "router_n_segments": len(rrows), "router_wpm": rw / (rdur / 60) if rdur else None, "whisper_wpm": ww / (dur / 60) if dur else None,
              "router_empty_pct": 100 * sum(1 for _, r in rrows if r.get("router_words", 0) == 0) / len(rrows) if rrows else None,
              "whisper_empty_pct": 100 * sum(1 for _, r in rows if r.get("whisper_words", 0) == 0) / len(rows) if rows else None,
              "whisper_avg_logprob": wmean([r.get("whisper_avg_logprob") for _, r in rows if r.get("whisper_words", 0) > 0]),
              "whisper_no_speech": wmean([r.get("whisper_no_speech") for _, r in rows]),
              "agree_jaccard": wmean([r.get("agree_jaccard") for _, r in rows])}
        dr = [(r["diar"][m], r) for r in recs if m in r.get("diar", {}) and "error" not in r["diar"][m]]
        nsp = [d["n_speakers"] for d, _ in dr]
        dd["diar"] = {"chunks": len(dr), "n_speakers_mean": wmean(nsp), "n_turns_mean": wmean([d["n_turns"] for d, _ in dr]),
                      "der_vs_consensus": _der_roll([d for d, _ in dr]), "silhouette": wmean([d.get("silhouette") for d, _ in dr], [d.get("n_emb_turns", 1) for d, _ in dr]),
                      "intra_cos": wmean([d.get("intra_cos") for d, _ in dr]), "inter_cos": wmean([d.get("inter_cos") for d, _ in dr])}
        spk = [s for d, _ in dr for s in d.get("speakers", [])]
        dd["diar"]["clinician_best_cos_mean"] = wmean([s["best_cos"] for s in spk]); dd["diar"]["clinician_margin_mean"] = wmean([s["margin"] for s in spk])
        dd["diar"]["clinician_best_cos_max"] = max((s["best_cos"] for s in spk), default=None)
        al = [r["align"][m] for r in recs if m in r.get("align", {})]
        dd["align"] = {"xcorr_chunks": sum(1 for a in al if a.get("source") == "xcorr"), "unaligned_chunks": sum(1 for a in al if a.get("source") == "prior_unaligned"), "no_audio_chunks": sum(1 for a in al if a.get("source") == "no_audio"),
                       "z_median": float(np.median([a["z"] for a in al if a.get("z")])) if any(a.get("z") for a in al) else None}
        day_j["mics"][m] = dd
    for key, name in (("best_mic", "best_mic_share"), ("best_mic_hearing", "best_mic_hearing_share")):
        c = {}
        for s in segs:
            if s.get(key):
                c[s[key]] = c.get(s[key], 0) + 1
        n = sum(c.values())
        day_j[name] = {m: round(v / n, 3) for m, v in sorted(c.items())} if n else {}
    _atomic(os.path.join(out_dir, "day.json"), day_j)
    with open(os.path.join(out_dir, "RESULT.md"), "w") as f:
        f.write(result_md(day_j))
    return day_j


def _der_roll(ds):
    ok = [(d["der_vs_consensus"], d["der_ref_frames"]) for d in ds if d.get("der_vs_consensus") is not None and d.get("der_ref_frames")]
    return wmean([a for a, _ in ok], [w for _, w in ok]) if ok else None


def _f(v, p=2):
    return "-" if v is None else f"{v:.{p}f}"


def result_md(d):
    L = [f"# ot3-micq {d['day']} ({d['stream']})", "",
         f"{d['n_chunks']} chunks with gated speech, {d['n_segments']} utterance segments, {d['speech_s']} s speech. Segments = gate segments merged over gaps <= 1 s (1..30 s).",
         "SNR = speech-band (100-4000 Hz) power of the segment vs the 10th-percentile band floor of the aligned chunk (dB). DNSMOS P.835 (sig_bak_ovr.onnx). wpm = words per speech minute (whisper on every segment; router twin only on the sampled segments, see router n).",
         "DER = frame DER of the mic's Nemotron diarization against the leave-one-out consensus of the other mics (0.1 s frames, no collar). Silhouette = cosine, ECAPA turn embeddings.", "",
         "| mic | SNR dB | SIG | BAK | OVRL | spk/chunk | turns/chunk | DER vs cons | silhouette | whisper wpm | router wpm (n) | whisper empty % | router empty % | whisper logprob | agree |",
         "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|"]
    for m, x in d["mics"].items():
        g = x["diar"]
        L.append(f"| {m} | {_f(x['snr_db'],1)} | {_f(x['sig'])} | {_f(x['bak'])} | {_f(x['ovrl'])} | {_f(g['n_speakers_mean'],1)} | {_f(g['n_turns_mean'],1)} | {_f(g['der_vs_consensus'])} | {_f(g['silhouette'])} | "
                 f"{_f(x['whisper_wpm'],1)} | {_f(x['router_wpm'],1)} ({x['router_n_segments']}) | {_f(x['whisper_empty_pct'],0)} | {_f(x['router_empty_pct'],0)} | {_f(x['whisper_avg_logprob'])} | {_f(x['agree_jaccard'])} |")
    L += ["", "Best mic per segment (most whisper words, ties to OVRL): " + json.dumps(d["best_mic_share"]), "Best mic by hearing (OVRL): " + json.dumps(d["best_mic_hearing_share"]), "",
          "| mic | intra cos | inter cos | clinician best cos (mean/max) | margin | xcorr chunks | unaligned | no audio | z median |", "|---|---|---|---|---|---|---|---|---|"]
    for m, x in d["mics"].items():
        g, a = x["diar"], x["align"]
        L.append(f"| {m} | {_f(g['intra_cos'])} | {_f(g['inter_cos'])} | {_f(g['clinician_best_cos_mean'])}/{_f(g['clinician_best_cos_max'])} | {_f(g['clinician_margin_mean'])} | {a['xcorr_chunks']} | {a['unaligned_chunks']} | {a['no_audio_chunks']} | {_f(a['z_median'],1)} |")
    return "\n".join(L) + "\n"


def router_fill(stream, day, out_root, eng, n_segs, workers=2, log=print):
    """Second pass: the router twin takes ~15-90 s per clip (and is shared), so it runs on a deterministic sample of n_segs segments (stable hash of
    seg_id) across ALL mics. Idempotent: clips that already have a router result are skipped. Re-aggregates at the end."""
    import hashlib
    out_dir = os.path.join(out_root, day, stream) if stream != "ot3" else os.path.join(out_root, day)
    segs = [json.loads(l) for l in open(os.path.join(out_dir, "segments.jsonl"))]
    pick = sorted(segs, key=lambda s: hashlib.sha1(s["seg_id"].encode()).hexdigest())[:n_segs]
    todo = []
    for s in pick:
        for mic in s["mics"]:
            ap = os.path.join(out_dir, "cuts", s["chunk_id"], s["seg_id"], mic + ".asr.json")
            j = json.load(open(ap)) if os.path.exists(ap) else {}
            if "router" not in j or j["router"].get("error"):
                todo.append((s, mic, ap))
    def one(t):
        s, mic, ap = t
        import soundfile as sf
        x, _ = sf.read(os.path.join(out_dir, "cuts", s["chunk_id"], s["seg_id"], mic + ".flac"), dtype="float32")
        r = eng.asr.router(_wav(x))
        j = json.load(open(ap)) if os.path.exists(ap) else {}
        _atomic(ap, dict(j, router=r))
        return r
    n = 0
    with cf.ThreadPoolExecutor(workers) as ex:
        for _ in ex.map(one, todo):
            n += 1
            if n % 20 == 0:
                log(f"router {n}/{len(todo)}")
    return aggregate(stream, day, out_dir)


def real_engines_asr_only():
    import micq_engines as E
    return Eng(E.Asr(), None, None, None, {}, None)


def real_engines():
    import micq_engines as E
    os.nice(10)
    return Eng(E.Asr(), E.Diar(), E.Embedder(), M.Dnsmos(E.DNSMOS_PATH), E.load_centroids(), E.gpu_lock)


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("day"); ap.add_argument("--stream", default="ot3", choices=list(STREAMS))
    ap.add_argument("--out", default=H + "/eta-data/ot3-micq"); ap.add_argument("--limit", type=int); ap.add_argument("--chunk", action="append"); ap.add_argument("--biggest", type=int); ap.add_argument("--router-segs", type=int, default=0, help="after the day: router twin on this many sampled segments (all mics)")
    a = ap.parse_args(argv)
    os.environ.setdefault("TQDM_DISABLE", "1")
    only = a.chunk
    if a.biggest:
        only = [r["chunk_id"] for _, r in sorted(day_chunks(a.stream, a.day), key=lambda x: -x[1]["speech_s"])[: a.biggest]]
    d = run_day(a.stream, a.day, a.out, real_engines(), limit=a.limit, only=only)
    print(json.dumps({k: d[k] for k in ("day", "stream", "n_chunks", "n_segments", "speech_s")}))
    if a.router_segs:
        d = router_fill(a.stream, a.day, a.out, real_engines_asr_only(), a.router_segs)


if __name__ == "__main__":
    main()
